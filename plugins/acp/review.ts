/**
 * review.ts — what `eris acp review` does with the findings its agent names: one GitHub review on the
 * pull request, with the risk score and attribution Linear reads, and an `eris-review` receipt.
 *
 * The agent writes each finding as an `eris-finding: {json}` line and ends with `eris-review: done`
 * (stages.ts takes both out of the message). It never posts anything itself.
 *
 * Invariants:
 *  - every text bound for GitHub passes `AcpSanitizer.outbound` first; a credential in any of them posts
 *    nothing, and the refusal names the field and rule only;
 *  - a finding that does not read posts nothing: a review missing a finding would look clean;
 *  - the review is a comment, never an approval or a request for changes, and is bound to the commit that
 *    was reviewed, whatever the branch's head is by then;
 *  - text from the agent cannot mention an account, ask Linear for a paid review, or carry a
 *    `linear:extension` block of its own;
 *  - the receipt is its own gate, `eris-review`. It has no review-report@1, so it never stands in for
 *    `adversarial-review` on an unlock bar, nor replaces a receipt that does.
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { fn } from "@sibylline-labs/hera/cli";
import { HeraSchema } from "@sibylline-labs/hera/schema";
import { GATE_BLOCKING_SEVERITIES, GATE_FINDING_SEVERITIES, GateFindingSeverity } from "eris/gates-contract";
import { childEnv, runGit, selfArgv, statusPorcelain, withoutBearers } from "../../src/cli/gateway";
import { extensionBlock, onBehalfOf, oneLine, type Risk, type RiskLevel, riskScore } from "./linear-extension";
import type { PullInput, PullRequest, ReviewScope } from "./pull-request";
import { AcpSanitizer } from "./sanitizer";

/** The gate a session's own review is recorded under. */
export const ERIS_REVIEW_GATE = "eris-review";
/** The most findings one review carries. */
export const FINDINGS_MAX = 50;
const TITLE_MAX = 200;
const BODY_MAX = 4000;
const POST_TIMEOUT_MS = 60_000;

const Finding = Schema.Struct({
  severity: GateFindingSeverity,
  path: Schema.String.check(Schema.isPattern(/^[^\s`][^\r\n`]{0,1023}$/, { expected: "a repository-relative path" })),
  line: Schema.optionalKey(Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(1))),
  title: Schema.String.check(Schema.isPattern(/\S/)),
  body: Schema.optionalKey(Schema.String),
});
export type Finding = typeof Finding.Type;
const decodeFinding = HeraSchema.decodeResult(Finding);

/** The findings the agent's lines name, or why they cannot be posted. */
export function readFindings(lines: ReadonlyArray<string>): Result.Result<ReadonlyArray<Finding>, string> {
  if (lines.length > FINDINGS_MAX) return Result.fail(`it names ${lines.length} findings, over the ${FINDINGS_MAX} one review carries`);
  const out: Finding[] = [];
  for (const [n, line] of lines.entries()) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      return Result.fail(`finding ${n + 1} is not one line of JSON`);
    }
    const f = decodeFinding(parsed);
    if (Result.isFailure(f)) return Result.fail(`finding ${n + 1} needs severity (${GATE_FINDING_SEVERITIES.join(", ")}), path and title`);
    out.push(f.success);
  }
  return Result.succeed(out);
}

const LEVEL: Readonly<Record<GateFindingSeverity, RiskLevel>> = { blocking: 4, major: 3, minor: 2, nit: 1 };
/** A registered surface is worth a close look however clean its review. */
const SURFACE_LEVEL: RiskLevel = 3;

const countText = (findings: ReadonlyArray<Finding>): string =>
  findings.length === 0 ? "no findings" : GATE_FINDING_SEVERITIES.map((s) => [findings.filter((f) => f.severity === s).length, s] as const).filter(([n]) => n > 0).map(([n, s]) => `${n} ${s}`).join(", ");

/** The risk of a change: an area per crossed surface, one for findings elsewhere, and the highest of them overall. */
export function riskOf(scope: Pick<ReviewScope, "door" | "surfaces" | "why">, findings: ReadonlyArray<Finding>): Risk {
  const worst = (fs: ReadonlyArray<Finding>, floor: RiskLevel): RiskLevel => fs.reduce<RiskLevel>((l, f) => (LEVEL[f.severity] > l ? LEVEL[f.severity] : l), floor);
  const areas = scope.surfaces.map((s) => {
    const on = findings.filter((f) => s.files.includes(f.path));
    return { name: s.name, level: worst(on, SURFACE_LEVEL), explanation: `Registered surface, ${s.files.length} changed file${s.files.length === 1 ? "" : "s"}; ${countText(on)}` };
  });
  if (scope.door === "one-way" && areas.length === 0) areas.push({ name: "Surfaces unknown", level: SURFACE_LEVEL, explanation: scope.why });
  const covered = new Set(scope.surfaces.flatMap((s) => s.files));
  const elsewhere = findings.filter((f) => !covered.has(f.path));
  if (elsewhere.length > 0) areas.push({ name: "Findings", level: worst(elsewhere, 1), explanation: countText(elsewhere) });
  const level = areas.reduce<RiskLevel>((l, a) => (a.level > l ? a.level : l), 1);
  return { level, explanations: [`Eris review: ${countText(findings)}; ${scope.why}`], areas };
}

/** Agent text made inert in a comment: it opens no HTML comment and names no account. */
const inert = (s: string): string => s.replaceAll("<!--", "&lt;!--").replace(/@(?=[A-Za-z0-9])/g, "@​");

export interface ReviewRun {
  readonly scope: ReviewScope;
  readonly findings: ReadonlyArray<Finding>;
  readonly agent: string;
  readonly model: string | undefined;
}

export interface ReviewPayload {
  /** One line per finding for the operator, from the scanned text. Not sent to GitHub. */
  readonly summary: ReadonlyArray<string>;
  readonly commit_id: string;
  readonly event: "COMMENT";
  readonly body: string;
  readonly comments: ReadonlyArray<{ readonly path: string; readonly line: number; readonly side: "RIGHT"; readonly body: string }>;
}

/** The review to post, its findings on their lines where `inline` and they name a changed file; or why nothing may be posted. */
export function reviewPayload(pr: PullRequest, run: ReviewRun, inline: boolean): Result.Result<ReviewPayload, string> {
  const risk = riskOf(run.scope, run.findings);
  // One field per text, so a refusal says which. The scan sees the text whole; cutting comes after.
  const raw: Record<string, string> = {};
  run.findings.forEach((f, n) => {
    raw[`finding ${n + 1} path`] = f.path;
    raw[`finding ${n + 1} title`] = f.title;
    raw[`finding ${n + 1} body`] = f.body ?? "";
  });
  risk.areas.forEach((a, n) => {
    raw[`area ${n + 1} name`] = a.name;
    raw[`area ${n + 1} explanation`] = a.explanation;
  });
  risk.explanations.forEach((e, n) => {
    raw[`explanation ${n + 1}`] = e;
  });
  raw.model = run.model ?? "";
  const scanned = AcpSanitizer.outbound(raw);
  if (scanned.kind === "secret") return Result.fail(`it looks like it holds a credential (${[...new Set(scanned.hits.map((h) => `${h.field}: ${h.rule}`))].join("; ")})`);
  const clean = (field: string): string => scanned.fields[field] ?? "";
  const block = extensionBlock([
    riskScore(pr.headSha, {
      level: risk.level,
      explanations: risk.explanations.map((_, n) => clean(`explanation ${n + 1}`)),
      areas: risk.areas.map((a, n) => ({ name: clean(`area ${n + 1} name`), level: a.level, explanation: clean(`area ${n + 1} explanation`) })),
    }),
    onBehalfOf(run.agent, clean("model")),
  ]);
  if (block === null) return Result.fail("its risk score does not fit the format Linear reads");

  const comments: ReviewPayload["comments"][number][] = [];
  const rest: string[] = [];
  const summary: string[] = [];
  run.findings.forEach((f, n) => {
    const said = `**${f.severity}**: ${inert(oneLine(clean(`finding ${n + 1} title`), TITLE_MAX))}`;
    const why = inert(clean(`finding ${n + 1} body`).trim().slice(0, BODY_MAX));
    const path = clean(`finding ${n + 1} path`);
    summary.push(`- ${said} (\`${inert(path)}${f.line === undefined ? "" : `:${f.line}`}\`)`);
    if (inline && f.line !== undefined && path === f.path && run.scope.files.includes(f.path)) comments.push({ path, line: f.line, side: "RIGHT", body: why === "" ? said : `${said}\n\n${why}` });
    else rest.push(`- ${said} (\`${inert(path)}${f.line === undefined ? "" : `:${f.line}`}\`)${why === "" ? "" : `\n\n  ${why.replaceAll("\n", "\n  ")}`}`);
  });
  const body = [`### Eris review: ${countText(run.findings)}`, `Reviewed \`${pr.headSha.slice(0, 12)}\`.`, ...rest, block].join("\n\n");
  return Result.succeed({ summary, commit_id: pr.headSha, event: "COMMENT", body, comments });
}

const Posted = Schema.Struct({ html_url: Schema.String });
const readPosted = HeraSchema.decodeResult(Posted);

const postOnce = fn("Acp.postReview")(function* (i: PullInput, pr: PullRequest, payload: Omit<ReviewPayload, "summary">) {
  const r = yield* Effect.promise(() =>
    i.runner.run(["gh", "api", "--method", "POST", `repos/${pr.repo}/pulls/${pr.number}/reviews`, "--input", "-"], { timeoutMs: POST_TIMEOUT_MS, cwd: i.cwd, env: childEnv(withoutBearers(i.env)), input: JSON.stringify(payload) }),
  );
  if (r.kind === "ok") {
    let body: unknown;
    try {
      body = JSON.parse(r.stdout.toString("utf8"));
    } catch {
      body = undefined;
    }
    const p = readPosted(body);
    return { kind: "posted", url: Result.isFailure(p) ? pr.url : p.success.html_url } as const;
  }
  // GitHub refuses the whole review (422) when one comment's line is not in the diff.
  const refused = r.kind === "exit" && /HTTP 422/.test(r.stderr.toString("utf8"));
  return { kind: refused ? "refused" : "failed" } as const;
});

/** HEAD and the uncommitted paths of `cwd`: what a review must leave as it found them. */
export const treeState = fn("Acp.treeState")(function* (i: Pick<PullInput, "git" | "cwd">) {
  const head = yield* Effect.promise(() => runGit(i.git, i.cwd, ["rev-parse", "HEAD"]));
  const status = yield* statusPorcelain(i.git, i.cwd);
  return `${head.kind === "ok" ? head.stdout.toString("utf8").trim() : "-"}\n${(status ?? []).join("\n")}`;
});

/** Record the review on `issue`; the sentence saying what happened. */
const recordReview = fn("Acp.recordReview")(function* (i: PullInput, pr: PullRequest, issue: string, run: ReviewRun, payload: ReviewPayload, url: string) {
  const dir = yield* Effect.promise(() => runGit(i.git, i.cwd, ["rev-parse", "--absolute-git-dir"]));
  if (dir.kind !== "ok") return "This folder is not a git repository, so no receipt was recorded.";
  const note = join(dir.stdout.toString("utf8").trim(), "eris", `${ERIS_REVIEW_GATE}-${pr.number}-${pr.headSha.slice(0, 12)}.md`);
  const wrote = yield* Effect.try({
    try: () => {
      mkdirSync(join(note, ".."), { recursive: true });
      writeFileSync(note, `${[`# ${pr.repo}#${pr.number} @ ${pr.headSha}`, payload.body, ...payload.comments.map((c) => `- ${c.path}:${c.line}\n\n${c.body}`)].join("\n\n")}\n`, { mode: 0o600 });
    },
    catch: () => "unwritable",
  }).pipe(Effect.as(true), Effect.orElseSucceed(() => false));
  if (!wrote) return "The review note could not be written, so no receipt was recorded.";
  const blocking = run.findings.some((f) => (GATE_BLOCKING_SEVERITIES as readonly string[]).includes(f.severity));
  const evidence = [`pr: ${pr.number} @ ${pr.headSha}`, `review: ${url}`, `findings: ${countText(run.findings)}`];
  const argv = [...selfArgv(), "gate", "record", ERIS_REVIEW_GATE, "--issue", issue, "--verdict", blocking ? "BLOCKING" : "PASS", "--artifact", note, ...evidence.flatMap((e) => ["--evidence", e])];
  const r = yield* Effect.promise(() => i.runner.run(argv, { timeoutMs: POST_TIMEOUT_MS, cwd: i.cwd, env: { ...i.env } }));
  return r.kind === "ok" ? `An ${ERIS_REVIEW_GATE} receipt was recorded on ${issue}.` : `Recording the ${ERIS_REVIEW_GATE} receipt on ${issue} failed.`;
});

export interface PublishInput {
  readonly scope: ReviewScope;
  readonly lines: ReadonlyArray<string>;
  readonly agent: string;
  readonly model: string | undefined;
  /** The issue to record the receipt on: the one the operator named, when someone is signed in. */
  readonly issue: string | undefined;
  /** `treeState` as the prompt began. */
  readonly before: string;
}

/** Post the review the agent finished, then record it; the message the operator sees. */
export const publishReview = fn("Acp.publishReview")(function* (i: PullInput, p: PublishInput) {
  const { pr } = p.scope;
  const none = (why: string): string => `**No review was posted**: ${why}.`;
  if (pr === null) return none("no pull request was found to post it on");
  const findings = readFindings(p.lines);
  if (Result.isFailure(findings)) return none(findings.failure);
  const run: ReviewRun = { scope: p.scope, findings: findings.success, agent: p.agent, model: p.model };
  let payload = reviewPayload(pr, run, true);
  if (Result.isFailure(payload)) return none(payload.failure);
  const send = (p: ReviewPayload) => postOnce(i, pr, { commit_id: p.commit_id, event: p.event, body: p.body, comments: p.comments });
  let posted = yield* send(payload.success);
  if (posted.kind === "refused" && payload.success.comments.length > 0) {
    payload = reviewPayload(pr, run, false);
    if (Result.isFailure(payload)) return none(payload.failure);
    posted = yield* send(payload.success);
  }
  if (posted.kind !== "posted") return none(`GitHub did not take it; check 'gh auth status' and that the account can comment on ${pr.repo}`);
  const said = [`Posted the review on ${pr.url} (${countText(run.findings)}): ${posted.url}`, ...payload.success.summary];
  if (p.issue !== undefined) said.push("", yield* recordReview(i, pr, p.issue, run, payload.success, posted.url));
  if ((yield* treeState(i)) !== p.before) said.push("", "**This checkout changed while the review ran**, and a review changes nothing: look at `git status` and the last commits.");
  return said.join("\n");
});
