/**
 * check-run.ts — reports a check's verdict to `POST /v1/checks/runs` (docs/CHECKS.md).
 *
 * A check's body calls `note` once it has a verdict, once per check when it runs several; `withCheckRun`
 * times the body and sends the runs together when it ends. A body that never calls `note` (help, a usage error, a failed precondition) reached no
 * verdict and sends nothing.
 *
 * Invariants:
 *  - Reporting never changes a check: `withCheckRun` answers the body's own status, or throws what the
 *    body threw, and `sendCheckRun` never throws.
 *  - One attempt, and at most `CHECK_UPLOAD_TIMEOUT_MS` for the whole exchange.
 *  - A run that was not recorded is one WARN on stderr, however many runs met the same reason, and none
 *    under `ERIS_QUIET_NOTICES=1`.
 *  - One run per check name: a second note for the same `tool` replaces the first.
 *  - The bearer is `resolveChecksBearer`'s, sent to the URL paired with it and never past a redirect.
 */

import { homedir } from "node:os";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import { decodeResult, fn } from "@sibylline-labs/hera/cli";
import { resolveChecksBearer } from "../runtime/credentials";
import { warn } from "../runtime/logging";
import { nodeRunner, type Runner } from "../runtime/process";
import { CHECK_COUNT_MAX, CHECK_DURATION_MAX_MS, CHECK_RUNS_PATH, CHECK_SLUGS_MAX, CheckRunSubmission, type CheckSource, type CheckVerdict } from "./checks-contract";
import { authorization, httpAnswer, jsonOf, loginBearer, readEnv, remoteSlug, sanitizeDisplay, type VerbContext, withoutBearers } from "./gateway";

export const CHECK_UPLOAD_TIMEOUT_MS = 1500;
const GIT_TIMEOUT_MS = 2000;
const REPLY_MAX_BYTES = 64 * 1024;
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** One thing that made a check fail, `count` times (default 1). A finding with no slug counts in the total alone. */
export interface CheckFinding {
  readonly slug: string | null;
  readonly count?: number | undefined;
}

/** What a check decided. */
export interface CheckResult {
  /** The check's name, `eris-<command>` for eris's own. */
  readonly tool: string;
  readonly verdict: CheckVerdict;
  /** What made it fail, and only that: a warning listed here would read as caught once the check passes. */
  readonly findings: readonly CheckFinding[];
}

export type NoteCheck = (result: CheckResult) => void;

/** What a test substitutes; each field defaults to the process's own. */
export interface CheckRunDeps {
  readonly home?: string | undefined;
  readonly cwd?: string | undefined;
  readonly fetch?: typeof globalThis.fetch | undefined;
  readonly runner?: Runner | undefined;
}

type Env = VerbContext["env"];
const set = (env: Env, name: string): string | undefined => {
  const value = readEnv(env, name);
  return value === undefined || value === "" ? undefined : value;
};

/** Who ran the check: CI, a coding agent's session, or a person. */
export function checkSource(env: Env): CheckSource {
  const ci = set(env, "CI")?.toLowerCase();
  if (ci === "true" || ci === "1") return "ci";
  const agent = ["OPENCODE_SESSION_ID", "CLAUDECODE", "ERIS_LOOP_SESSION"].some((name) => set(env, name) !== undefined);
  return agent ? "local-agent" : "local-human";
}

/**
 * The repository, ref and commit of the checkout at `cwd`. GitHub Actions checks a pull request out
 * detached, so its own variables fill what git cannot say. Any other detached checkout is named by its
 * commit: a shared name would pair one commit's failure with another's pass.
 */
const readCheckout = fn("Checks.checkout")(function* (env: Env, cwd: string, runner: Runner) {
  const git = fn("Checks.git")(function* (...args: string[]) {
    const r = yield* Effect.promise(() => runner.run(["git", "-C", cwd, ...args], { timeoutMs: GIT_TIMEOUT_MS, env: withoutBearers(env) }));
    const out = r.kind === "ok" ? r.stdout.toString("utf8").trim() : "";
    return out === "" ? undefined : out;
  });
  const reads = [git("remote", "get-url", "origin"), git("symbolic-ref", "--short", "-q", "HEAD"), git("rev-parse", "-q", "--verify", "HEAD")] as const;
  const [origin, branch, sha] = yield* Effect.all(reads, { concurrency: reads.length });
  const hosted = set(env, "GITHUB_ACTIONS") === "true";
  const slug = origin === undefined ? undefined : (remoteSlug(origin) ?? undefined);
  return {
    repo: slug ?? (hosted ? set(env, "GITHUB_REPOSITORY") : undefined),
    ref: branch ?? (hosted ? (set(env, "GITHUB_HEAD_REF") ?? set(env, "GITHUB_REF_NAME")) : undefined) ?? sha,
    sha,
  };
});

/** `findings` as the contract takes them: usable slugs, largest first, cut to its maxima; the total still counts the rest. */
function countsOf(findings: readonly CheckFinding[]): Pick<CheckRunSubmission, "finding_counts" | "total_findings"> {
  const counts = new Map<string, number>();
  let total = 0;
  for (const { slug, count = 1 } of findings) {
    total += count;
    if (slug !== null && slug.length <= 64 && SLUG.test(slug) && count >= 1) counts.set(slug, (counts.get(slug) ?? 0) + count);
  }
  const kept = [...counts].sort((a, b) => b[1] - a[1]).slice(0, CHECK_SLUGS_MAX);
  return { finding_counts: Object.fromEntries(kept), total_findings: Math.min(CHECK_COUNT_MAX, total) };
}

const LOGGED_OUT = "not logged in — this check run won't show in your metrics (run 'eris login', or set ERIS_QUIET_NOTICES=1 to silence)";
const notRecorded = (why: string): string => `this check run won't show in your metrics: ${why} (set ERIS_QUIET_NOTICES=1 to silence)`;

/** The machine code of a problem+json refusal, when it is one. */
function refusalCode(text: string): string {
  const body = jsonOf(text);
  const code = typeof body === "object" && body !== null && "code" in body ? body.code : undefined;
  return typeof code === "string" && /^[a-z0-9_.-]{1,64}$/.test(code) ? `, ${code}` : "";
}

/** Send one run: null when it was recorded, else the notice that says why not. */
const upload = fn("Checks.upload")(function* (ctx: VerbContext, result: CheckResult, durationMs: number, deps: CheckRunDeps) {
  const cwd = deps.cwd ?? process.cwd();
  const bearer = yield* Effect.promise(() => resolveChecksBearer({ home: deps.home ?? ctx.env.HOME ?? homedir(), env: ctx.env, cwd }));
  if ("reason" in bearer) return bearer.slug === "eris-login-required" ? LOGGED_OUT : notRecorded(bearer.reason);

  const at = yield* readCheckout(ctx.env, cwd, deps.runner ?? nodeRunner);
  if (at.repo === undefined) return notRecorded("this directory has no 'origin' remote that names an owner/name repository");
  if (at.ref === undefined) return notRecorded("this checkout has no commit yet");
  const run = decodeResult(CheckRunSubmission, {
    tool: result.tool,
    verdict: result.verdict,
    source: checkSource(ctx.env),
    repo: at.repo,
    ref: at.ref,
    ...(at.sha !== undefined ? { commit_sha: at.sha } : {}),
    duration_ms: Math.min(CHECK_DURATION_MAX_MS, Math.max(0, Math.round(durationMs))),
    ...countsOf(result.findings),
  });
  if (run._tag === "Failure") return notRecorded("its repository, branch or check name is not one the service takes");

  const sent = yield* Effect.promise(() =>
    httpAnswer({
      method: "POST",
      url: `${bearer.value.url.replace(/\/+$/, "")}${CHECK_RUNS_PATH}`,
      headers: { authorization: authorization(loginBearer(bearer.value.token)), accept: "application/json, application/problem+json", "content-type": "application/json" },
      body: JSON.stringify(run.success),
      timeoutMs: CHECK_UPLOAD_TIMEOUT_MS,
      maxBytes: REPLY_MAX_BYTES,
      fetch: deps.fetch,
    }),
  );
  if (sent.kind === "timeout") return notRecorded(`the gateway gave no answer within ${CHECK_UPLOAD_TIMEOUT_MS / 1000}s`);
  if (sent.kind === "unreachable") return notRecorded("the gateway could not be reached");
  if (sent.status === 201) return null;
  if (sent.status === 401) return notRecorded("the gateway rejected this login; run 'eris login'");
  return notRecorded(`the gateway answered HTTP ${sent.status}${refusalCode(sent.text)}`);
});

/** Send one run: the notice that says why it was not recorded, else null. Never throws. */
async function attempt(ctx: VerbContext, result: CheckResult, durationMs: number, deps: CheckRunDeps): Promise<string | null> {
  const exit = await Effect.runPromiseExit(upload(ctx, result, durationMs, deps));
  if (Exit.isSuccess(exit)) return exit.value;
  const defect = Cause.squash(exit.cause);
  return notRecorded(`eris failed to send it (${defect instanceof Error ? defect.name : "unknown error"})`);
}

async function sendCheckRuns(ctx: VerbContext, results: readonly CheckResult[], durationMs: number, deps: CheckRunDeps): Promise<void> {
  const notices = new Set(await Promise.all(results.map((result) => attempt(ctx, result, durationMs, deps))));
  if (readEnv(ctx.env, "ERIS_QUIET_NOTICES") === "1") return;
  for (const notice of notices) if (notice !== null) warn(sanitizeDisplay(notice), ctx.stderr);
}

/** Send one run, and WARN when it was not recorded. Never throws. */
export function sendCheckRun(ctx: VerbContext, result: CheckResult, durationMs: number, deps: CheckRunDeps = {}): Promise<void> {
  return sendCheckRuns(ctx, [result], durationMs, deps);
}

/** Run a check and report each verdict it notes. Answers the body's status, or throws what the body threw. */
export async function withCheckRun(ctx: VerbContext, body: (note: NoteCheck) => Promise<number>, deps: CheckRunDeps = {}): Promise<number> {
  const started = performance.now();
  const noted = new Map<string, CheckResult>();
  try {
    return await body((result) => void noted.set(result.tool, result));
  } finally {
    if (noted.size > 0) await sendCheckRuns(ctx, [...noted.values()], performance.now() - started, deps);
  }
}
