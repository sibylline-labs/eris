/**
 * linear-review.ts — `eris gate linear-review`: request a Linear Review of a pull request's head,
 * wait for it, and record the `linear-review` receipt bound to that head (docs/GATE.md).
 *
 * Linear Review in Manual mode runs when someone comments `@linear review` on the PR, and bills each
 * run, so the trigger is posted at most once per head: a review already completed for the head is
 * recorded as is, and one already requested (a trigger newer than every Linear Review comment) is
 * waited on, never asked for again. What the comments say is read by `classifyLinearReview`
 * (gates-contract), which never reads a stopped, credit-exhausted, unparseable or other-head review
 * as a pass.
 *
 * The receipt's artifact is a summary written under `<git-dir>/eris/linear-review-<sha12>.md`
 * (outside the worktree, so it is a file artifact with its copy in the record); its first evidence
 * line `pr: <N> @ <headSha>` is what `eris gate check --unlock` binds to the PR head. PASS on no open
 * finding, BLOCKING otherwise.
 *
 * Every subprocess (`git`, `gh`) runs through the `Git` runner with its deadline.
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  classifyLinearReview,
  type ContractFailure,
  LINEAR_REVIEW_GATE,
  LINEAR_REVIEW_TRIGGER,
  type LinearReviewComment,
  linearReviewEvidence,
  type LinearReviewState,
} from "eris/gates-contract";
import { readArgs, renderFailureBlock, type RunResult, type VerbContext, type VerbHandler } from "../../src/cli/plugin";
import { GateFailure, precondition, usage } from "./failure";
import { type GateDeps, linkNote, resolveActorWith, verbFor, writeRun } from "./gate";
import { type Git, ok, originSlug, run } from "./git";
import { GATE_SUBCOMMAND_ROWS, type GateDefaults } from "./index";
import { recordGate } from "./record";

/** A captured stream as trimmed UTF-8 text. */
const captured = (b: Buffer): string => b.toString("utf8").trim();

/** The deadline of one `gh` call. */
const GH_TIMEOUT_MS = 60_000;
export const DEFAULT_TIMEOUT_S = 600;
export const DEFAULT_POLL_S = 15;

const ROW = "gate linear-review" as const;

const USAGE = `Usage: eris ${ROW} ${GATE_SUBCOMMAND_ROWS[ROW].usage}

Request a Linear Review of pull request <N>'s head (one '${LINEAR_REVIEW_TRIGGER}'
comment per head, never a second), wait for it, and record the linear-review
receipt bound to that head: PASS with no open finding, BLOCKING otherwise.

  --issue        The issue the receipt is recorded on (ABC-123)
  --pr           The pull request number
  --repo         owner/repo (default: this checkout's origin)
  --wait         Poll until the review completes (default)
  --no-wait      Read once: record a completed review, else exit 3
  --timeout      Seconds to wait (default ${DEFAULT_TIMEOUT_S})
  --poll         Seconds between reads (default ${DEFAULT_POLL_S})
  --no-request   Never post the request: wait for a run asked for another way
                 (Linear's own request_linear_review tool, say)
  --dry-run      Say what it would do; post and record nothing
  --actor        Who is recording the receipt (default: session:<id>)

stdout: one tab-separated row (linear-review, the state, the head sha, the
open findings, the receipt comment id), or one JSON object with --output json.
Needs gh signed in with read and comment access to the repository.
`;

/** What one run reads and writes through; the live ones are `gh`, the gate store and the clock. */
export interface LinearReviewIo {
  /** Run `gh <args>`: its result, never a throw. */
  readonly gh: (args: readonly string[]) => Promise<RunResult>;
  readonly sleep: (ms: number) => Promise<void>;
  readonly now: () => number;
  /** Write the summary and record the receipt; answers the receipt's comment id. */
  readonly record: (input: { readonly verdict: "PASS" | "BLOCKING"; readonly summary: string; readonly short: string; readonly evidence: readonly string[] }) => Promise<string>;
  readonly note: (line: string) => void;
}

export interface LinearReviewInput {
  readonly issue: string;
  readonly pr: number;
  readonly repo: string;
  readonly wait: boolean;
  readonly timeoutS: number;
  readonly pollS: number;
  readonly dryRun: boolean;
  /** The run was requested some other way: post no trigger, wait for its comment. */
  readonly noRequest?: boolean | undefined;
}

export type LinearReviewOutcome =
  | { readonly kind: "recorded"; readonly verdict: "PASS" | "BLOCKING"; readonly headSha: string; readonly openCount: number; readonly reviewUrl: string | null; readonly commentId: string; readonly triggered: boolean }
  | { readonly kind: "dry-run"; readonly state: LinearReviewState["state"]; readonly headSha: string; readonly wouldTrigger: boolean };

function ghFailed(what: string, r: RunResult): never {
  const detail = r.kind === "exit" ? `exit ${r.code}: ${captured(r.stderr).slice(0, 300)}` : r.kind;
  return precondition("gate-linear-review-gh", `${what} (${detail})`, "Check 'gh auth status' and that the token can read and comment on the repository's pull requests, then re-run.");
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** The PR's current head sha, whether it is open, and when the head commit was made (when gh names it). */
async function headOf(io: LinearReviewIo, input: LinearReviewInput): Promise<{ readonly head: string; readonly open: boolean; readonly committedAt?: string }> {
  const r = await io.gh(["pr", "view", String(input.pr), "-R", input.repo, "--json", "headRefOid,state,commits"]);
  if (!ok(r)) return ghFailed(`gh could not read pull request #${input.pr} on ${input.repo}`, r);
  let parsed: unknown;
  try {
    parsed = JSON.parse(captured(r.stdout));
  } catch {
    parsed = null;
  }
  const head = isRecord(parsed) && typeof parsed.headRefOid === "string" ? parsed.headRefOid.toLowerCase() : "";
  if (!/^[0-9a-f]{40}$/.test(head)) return precondition("gate-linear-review-gh", `gh named no 40-hex head for pull request #${input.pr} on ${input.repo}`, "Check the PR number and repository, then re-run.");
  const commits = isRecord(parsed) && Array.isArray(parsed.commits) ? parsed.commits : [];
  const last = commits.at(-1);
  const committedAt = isRecord(last) && typeof last.committedDate === "string" ? last.committedDate : undefined;
  return { head, open: isRecord(parsed) && parsed.state === "OPEN", ...(committedAt !== undefined ? { committedAt } : {}) };
}

/** Every comment on the PR's conversation, oldest first; one JSON object per line from `gh --jq`. */
async function commentsOf(io: LinearReviewIo, input: LinearReviewInput): Promise<LinearReviewComment[]> {
  const r = await io.gh([
    "api",
    "--paginate",
    `repos/${input.repo}/issues/${input.pr}/comments?per_page=100`,
    "--jq",
    ".[] | {id: (.id|tostring), author: (.user.login // \"\"), authorType: (.user.type // \"\"), body: (.body // \"\"), createdAt: .created_at, updatedAt: .updated_at}",
  ]);
  if (!ok(r)) return ghFailed(`gh could not list the comments on pull request #${input.pr}`, r);
  const out: LinearReviewComment[] = [];
  for (const line of captured(r.stdout).split("\n")) {
    if (line.trim() === "") continue;
    let c: unknown;
    try {
      c = JSON.parse(line);
    } catch {
      return precondition("gate-linear-review-gh", `gh returned a comment line that is not JSON on pull request #${input.pr}`, "Re-run; check the gh version supports --jq with --paginate.");
    }
    if (
      !isRecord(c) ||
      typeof c.id !== "string" ||
      typeof c.author !== "string" ||
      (c.authorType !== undefined && typeof c.authorType !== "string") ||
      typeof c.body !== "string" ||
      typeof c.createdAt !== "string" ||
      typeof c.updatedAt !== "string"
    ) {
      return precondition("gate-linear-review-gh", `gh returned a comment without id, author, body or timestamps on pull request #${input.pr}`, "Re-run; check the gh version.");
    }
    out.push({
      id: c.id,
      author: c.author,
      ...(c.authorType !== undefined ? { authorType: c.authorType } : {}),
      body: c.body,
      createdAt: c.createdAt,
      updatedAt: c.updatedAt,
    });
  }
  return out;
}

/** The deterministic summary a receipt's artifact holds. */
export function summaryOf(input: Pick<LinearReviewInput, "issue" | "pr" | "repo">, review: Extract<LinearReviewState, { state: "completed" }>, verdict: string): string {
  const rows = review.findings.map((f) => `| ${f.severity} | ${f.id} | ${f.title.replace(/\|/g, "\\|")} |`);
  return [
    `# Linear Review: ${input.repo}#${input.pr} @ ${review.headSha}`,
    "",
    `- issue: ${input.issue}`,
    `- verdict: ${verdict}`,
    `- review: ${review.reviewUrl ?? "(no link in the comment)"}`,
    `- comment: ${review.commentId}`,
    `- open findings: ${review.openCount}`,
    "",
    ...(rows.length > 0 ? ["| severity | id | title |", "|---|---|---|", ...rows, ""] : []),
  ].join("\n");
}

/** Stop on a state that can never become a pass at this head without a human. */
function refuseTerminal(s: LinearReviewState, input: LinearReviewInput, head: string): void {
  const at = `pull request #${input.pr} at ${head.slice(0, 12)}`;
  if (s.state === "stopped") {
    precondition("gate-linear-review-stopped", `the Linear Review of ${at} was stopped${s.reviewUrl !== null ? ` (${s.reviewUrl})` : ""}`, `A human decides whether to spend another run: comment '${LINEAR_REVIEW_TRIGGER}' on the PR, then re-run this command (it waits for that run).`);
  }
  if (s.state === "credits-exhausted") {
    precondition("gate-linear-review-credits", `Linear Review on ${at} reports the workspace is out of review credits (comment ${s.commentId})`, "Top up Linear Review credits, comment '@linear review' on the PR, then re-run this command.");
  }
  if (s.state === "unknown") {
    precondition("gate-linear-review-unknown", `the Linear Review comments on ${at} could not be read: ${s.why}`, "Open the PR's Linear Review comment; if it is a new format, update the parser. Nothing was recorded.");
  }
}

/** One run: read, trigger at most once, wait, record. */
export async function linearReview(io: LinearReviewIo, input: LinearReviewInput): Promise<LinearReviewOutcome> {
  const { head, open, committedAt } = await headOf(io, input);
  let state = classifyLinearReview({ comments: await commentsOf(io, input), headSha: head, headCommittedAt: committedAt });
  if (state.state !== "completed") refuseTerminal(state, input, head);
  if (input.dryRun) return { kind: "dry-run", state: state.state, headSha: head, wouldTrigger: state.state === "not-requested" && input.noRequest !== true };

  let triggered = false;
  if (state.state === "not-requested" && input.noRequest !== true) {
    if (!open) return precondition("gate-linear-review-gh", `pull request #${input.pr} on ${input.repo} is not open, so no review is requested on it`, "Request a review only on an open pull request.");
    const r = await io.gh(["pr", "comment", String(input.pr), "-R", input.repo, "--body", LINEAR_REVIEW_TRIGGER]);
    if (!ok(r)) return ghFailed(`gh could not post '${LINEAR_REVIEW_TRIGGER}' on pull request #${input.pr}`, r);
    triggered = true;
    io.note(`INFO requested a Linear Review of #${input.pr} at ${head.slice(0, 12)}`);
    state = { state: "in-progress", why: "requested now" };
  }

  const deadline = io.now() + input.timeoutS * 1000;
  while (state.state !== "completed") {
    if (!input.wait) {
      return precondition("gate-linear-review-pending", `the Linear Review of pull request #${input.pr} at ${head.slice(0, 12)} has not completed (${state.state})`, `Re-run without --no-wait (it waits up to --timeout), or later: eris gate linear-review --issue ${input.issue} --pr ${input.pr}`);
    }
    if (io.now() >= deadline) {
      return precondition("gate-linear-review-timeout", `the Linear Review of pull request #${input.pr} at ${head.slice(0, 12)} did not complete within ${input.timeoutS}s`, `Re-run later: it waits on the same request and never posts a second one (eris gate linear-review --issue ${input.issue} --pr ${input.pr}).`);
    }
    await io.sleep(input.pollS * 1000);
    const now = (await headOf(io, input)).head;
    if (now !== head) {
      return precondition("gate-linear-review-head-moved", `pull request #${input.pr} moved from ${head.slice(0, 12)} to ${now.slice(0, 12)} while its review was pending`, `Re-run at the new head: eris gate linear-review --issue ${input.issue} --pr ${input.pr}`);
    }
    state = classifyLinearReview({ comments: await commentsOf(io, input), headSha: head, headCommittedAt: committedAt });
    if (state.state === "not-requested" && (triggered || input.noRequest === true)) state = { state: "in-progress", why: "awaiting the review comment" };
    if (state.state !== "completed") refuseTerminal(state, input, head);
  }

  const verdict = state.openCount === 0 ? "PASS" : "BLOCKING";
  const commentId = await io.record({ verdict, summary: summaryOf(input, state, verdict), short: head.slice(0, 12), evidence: linearReviewEvidence(input.pr, state) });
  return { kind: "recorded", verdict, headSha: head, openCount: state.openCount, reviewUrl: state.reviewUrl, commentId, triggered };
}

const positive = (raw: string | undefined, flag: string, dflt: number): number => {
  if (raw === undefined) return dflt;
  if (!/^[1-9][0-9]{0,5}$/.test(raw)) usage(`${ROW}: ${flag} ${raw}: not a whole number of seconds`, `usage: eris ${ROW} ${GATE_SUBCOMMAND_ROWS[ROW].usage}`);
  return Number(raw);
};

/** The `origin` remote's `owner/repo`. */
async function originRepo(g: Git, cwd: string): Promise<string> {
  return (await originSlug(g, cwd)) ?? usage(`${ROW}: this checkout has no hosted origin to name the repository`, "Pass --repo <owner/repo>.");
}

/** What a test substitutes for `linearReviewHandler` (the gate deps plus optional `gh`, clock or record fakes). */
export type LinearReviewDeps = GateDeps & { readonly io?: Partial<LinearReviewIo> };

/** The handler, with what the build supplies; `deps` is what a test substitutes. */
export function linearReviewHandler(defaults: GateDefaults = {}, deps: LinearReviewDeps = {}): VerbHandler {
  return async (args: string[], ctx: VerbContext) => {
    try {
      const a = readArgs(GATE_SUBCOMMAND_ROWS, ROW, args, ctx, { help: USAGE });
      if (a === null) return 0;
      const f = a.flags;
      const missing = (["--issue", "--pr"] as const).filter((k) => f[k] === undefined);
      if (missing.length > 0) usage(`${ROW}: missing ${missing.join(", ")}`, `usage: eris ${ROW} ${GATE_SUBCOMMAND_ROWS[ROW].usage}`);
      if (!/^[1-9][0-9]{0,9}$/.test(f["--pr"]!)) usage(`${ROW}: --pr ${f["--pr"]}: not a pull request number`, "Pass --pr <N>.");
      if (f["--wait"] === true && f["--no-wait"] === true) usage(`${ROW}: --wait and --no-wait are exclusive`, "Pass one of them.");
      const v = await verbFor(ctx, defaults, deps, f["--issue"]);
      const repo = f["--repo"] ?? (await originRepo(v.g, v.cwd));
      if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) usage(`${ROW}: --repo ${repo}: not owner/repo`, "Pass --repo <owner/repo>.");
      const input: LinearReviewInput = {
        issue: f["--issue"]!,
        pr: Number(f["--pr"]),
        repo,
        wait: f["--no-wait"] !== true,
        timeoutS: positive(f["--timeout"], "--timeout", DEFAULT_TIMEOUT_S),
        pollS: positive(f["--poll"], "--poll", DEFAULT_POLL_S),
        dryRun: f["--dry-run"] === true,
        noRequest: f["--no-request"] === true,
      };
      const io: LinearReviewIo = {
        gh: (ghArgs) => v.g.run(["gh", ...ghArgs], { timeoutMs: GH_TIMEOUT_MS }),
        sleep: deps.sleep ?? ((ms) => Bun.sleep(ms)),
        now: () => Date.now(),
        note: (l) => ctx.stderr.write(`${l}\n`),
        record: async (rec) => {
          const gd = await run(v.g, v.cwd, ["rev-parse", "--absolute-git-dir"]);
          if (!ok(gd)) return precondition("gate-linear-review-gh", "git could not name this checkout's git dir for the review summary", "Run from inside a git checkout.");
          const dir = join(captured(gd.stdout), "eris");
          mkdirSync(dir, { recursive: true });
          const path = join(dir, `linear-review-${rec.short}.md`);
          writeFileSync(path, rec.summary);
          const who = await resolveActorWith(defaults, { flag: f["--actor"], g: v.g, cwd: v.cwd });
          const link = defaults.receiptLink?.(ctx) ?? null;
          const res = await recordGate(await writeRun(v), {
            gate: LINEAR_REVIEW_GATE,
            issue: input.issue,
            verdict: rec.verdict,
            artifact: path,
            doctrine: v.pulled?.doctrineFile,
            evidence: rec.evidence.map((content) => ({ kind: "text" as const, content })),
            actor: who.actor,
            actorInfo: who.actorInfo,
            receiptLink: link,
          });
          ctx.stderr.write(`INFO ✓ recorded ${LINEAR_REVIEW_GATE} ${res.receipt.verdict} on ${input.issue} (artifact sha256 ${res.receipt.artifact.sha256.slice(0, 12)}${linkNote(link, res)})\n`);
          return res.commentId;
        },
        ...deps.io,
      };
      const out = await linearReview(io, input);
      if (ctx.format === "json") {
        ctx.stdout.write(`${JSON.stringify({ gate: LINEAR_REVIEW_GATE, issue: input.issue, repo, pr: input.pr, ...out })}\n`);
      } else if (out.kind === "dry-run") {
        ctx.stdout.write(`${LINEAR_REVIEW_GATE}\t${out.state}\t${out.headSha}\t${out.wouldTrigger ? "would-trigger" : "no-trigger"}\n`);
      } else {
        ctx.stdout.write(`${LINEAR_REVIEW_GATE}\t${out.verdict}\t${out.headSha}\t${out.openCount} open\t${out.commentId}\n`);
      }
      return 0;
    } catch (e) {
      if (!(e instanceof GateFailure)) throw e;
      const f: ContractFailure = e.failure;
      ctx.stderr.write(renderFailureBlock({ slug: f.slug, what: f.what, fix: f.fix, docs: f.docs }, ctx.erisDir));
      return f.exit;
    }
  };
}
