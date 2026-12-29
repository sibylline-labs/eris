/**
 * cloud.ts — `eris loop launch --host demeter`: a loop on a Demeter cloud run (docs/LOOP.md#cloud-runs).
 * launch.ts claims, composes, binds and moves the issue exactly as for a loop here; this file is the place
 * it runs: which operands a run takes, the one start request, and what an unanswered start leaves behind.
 * Every request goes through the Demeter plugin's own client (`demeterRunsGateway`).
 *
 * This machine holds the claim, because no other eris can: the service knows nothing of claims, and the
 * sandbox may comment on an issue but not release one. cloud-verbs.ts releases it when the run is stopped
 * or has ended.
 *
 * An attempt, `~/.eris/loop/cloud/<ISSUE>-<slug>.json`, is written before its start is sent and removed
 * once a run answered it. Its id is both the claim id and the start's idempotency key.
 *
 * Invariants:
 *  - a start is sent once per launch. One whose answer is lost fails the launch, which releases the claim,
 *    and leaves its attempt: the next launch of that loop on that issue claims under the same id and sends
 *    the same key, so the service answers the run it started, if it did, and starts no second one;
 *  - a refusal removes the attempt it answered, unless an earlier send of it is still unanswered;
 *  - an operand a cloud run cannot honour is refused before any request, never dropped;
 *  - a run is read in the org it was started in, whatever org this directory acts as now.
 */

import { randomUUID } from "node:crypto";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type { ErisError } from "@sibylline-labs/hera/cli";
import { type DemeterModel, demeterRunRules, type DemeterRun, demeterRunsGateway, type DemeterRunsGateway } from "../../src/cli/gateway";
import { originKey } from "./delegate";
import { login, type Run, runChild } from "./deps";
import { block, launchFailed, type LoopBlock, stop, usage } from "./failure";
import { HOST_DEMETER } from "./host";
import { listPointers, type LoopPointer } from "./pointers";
import { decodeOr, type Multiplexer, parseJson, writeOwnerOnly } from "./rex";
import type { LoopRuntimeFlags } from "./runtime";

/** The one runtime a cloud run has. */
export const CLOUD_RUNTIME = "opencode";

/** Statuses in which a run does no more work. A status this build does not know counts as at work. */
const ENDED: ReadonlySet<string> = new Set(["succeeded", "failed"]);
const STOPPING: ReadonlySet<string> = new Set(["cancelled", "budget_exceeded", "settling"]);
export const hasEnded = (status: string): boolean => ENDED.has(status);
export const isWinding = (status: string): boolean => ENDED.has(status) || STOPPING.has(status);

const RUN_ID_RE = /^[0-7][0-9A-HJKMNP-TV-Z]{25}$/;
/** Failures that leave a write's outcome unknown: no answer, a 5xx, or a 2xx this build cannot read. */
const UNANSWERED: ReadonlySet<string> = new Set(["demeter-unreachable", "demeter-contract-mismatch"]);

export const usd = (micro: number): string => `$${(micro / 1_000_000).toFixed(2)}`;

// ---------------------------------------------------------------------------------------- requests

/** A Demeter failure as this verb's own, its slug, fix and exit kept. */
export const blockOf = (e: ErisError): LoopBlock => ({ slug: e.slug, what: e.what, fix: e.fix ?? "Fix what the line names, then re-run.", docs: e.docs ?? `docs/ERRORS.md#${e.slug}`, exit: e.exitCode === 1 || e.exitCode === 2 ? e.exitCode : 3 });

export type Answer = { readonly ok: true; readonly run: DemeterRun } | { readonly ok: false; readonly error: ErisError };

export async function answerOf(call: Effect.Effect<DemeterRun, ErisError>): Promise<Answer> {
  const r = await Effect.runPromise(Effect.result(call));
  return r._tag === "Success" ? { ok: true, run: r.success } : { ok: false, error: r.failure };
}

export interface CloudApi {
  readonly api: DemeterRunsGateway;
  /** The org the bearer acts as; absent when the bearer names none. */
  readonly org: string | undefined;
}

/** The run calls on the bearer of the org `cwd` acts as. */
export async function cloudApi(run: Run, cwd: string): Promise<CloudApi> {
  const bearer = await login(run, cwd);
  return { api: await Effect.runPromise(demeterRunsGateway({ baseUrl: bearer.url, token: bearer.token, fetch: run.fetch })), org: bearer.org ?? undefined };
}

/** `run` acting as the org the pointer's run was started in. */
export const inOrgOf = (run: Run, p: LoopPointer): Run => (p.org === undefined ? run : { ...run, env: { ...run.env, ERIS_ORG: p.org } });

/** Whether `e` says the pointer's org holds no such run: the only answer that means a run is gone. */
export const isGone = (p: LoopPointer, e: ErisError): boolean => p.org !== undefined && e.cause === "run_not_found";

export const cloudPointers = (home: string): ReadonlyArray<LoopPointer> => listPointers(home).filter((p) => p.host === HOST_DEMETER);

/** The pointer's run as the service has it now. */
export async function readRun(run: Run, p: LoopPointer): Promise<Answer> {
  const { api } = await cloudApi(inOrgOf(run, p), p.cwd);
  return answerOf(api.getRun(p.session_id));
}

// ---------------------------------------------------------------------------------------- operands

export interface CloudOperands {
  readonly cwd: string;
  readonly runtime: string | undefined;
  readonly runtimeFlags: LoopRuntimeFlags;
  readonly model: string | undefined;
  readonly budgetUsd: string | undefined;
  readonly multiplexer: Multiplexer;
  readonly rexSession: string | undefined;
  readonly callerSession: string | undefined;
}

/** What the run is started with, beside its prompt. */
export interface CloudPlan {
  readonly repo: string;
  /** `--model` as typed; "" for the service's default. */
  readonly model: string;
  readonly modelRef: DemeterModel | undefined;
  readonly budgetMicroUsd: number | undefined;
}

/** `--cwd`'s repository as `owner/repo` on github.com, the only place a run clones from. */
async function repoOf(run: Run, cwd: string): Promise<string> {
  const r = await runChild(run, ["git", "remote", "get-url", "origin"], { cwd });
  const key = r.kind === "exited" && r.code === 0 ? originKey(r.stdout) : null;
  const slug = /^github\.com\/([a-z0-9][a-z0-9-]{0,38}\/[a-z0-9._-]{1,100})$/.exec(key ?? "")?.[1];
  return slug ?? usage(`--host demeter works on a github.com repository, and the origin of --cwd ${cwd} is ${key ?? "not readable"}`, "Pass the checkout of a github.com repository as --cwd.");
}

/** The launch's operands as a cloud run takes them, or a refusal; no request is made. */
export async function planCloud(run: Run, o: CloudOperands): Promise<CloudPlan> {
  const runtime = o.runtime ?? CLOUD_RUNTIME;
  if (runtime !== CLOUD_RUNTIME) usage(`--host demeter runs loops on OpenCode, not on ${JSON.stringify(runtime)}`, `Drop --runtime (it is ${CLOUD_RUNTIME} there), or run the loop on ${JSON.stringify(runtime)} with --host local or a Rex host.`);
  const local = [
    ...Object.entries(o.runtimeFlags).flatMap(([flag, value]) => (value === undefined ? [] : [flag])),
    ...(o.multiplexer === "rex" ? ["--multiplexer rex"] : []),
    ...(o.rexSession === undefined ? [] : ["--rex-session"]),
  ];
  if (local.length > 0) usage(`${local.join(" and ")} ${local.length === 1 ? "has" : "have"} no effect on a cloud run`, `Drop ${local.length === 1 ? "it" : "them"}. 'eris loop open <ref>' shows the run in a Rex window once it is running.`);
  if (o.callerSession !== undefined) usage("--caller-session: a cloud run cannot wake a session by its id", "Drop it, and subscribe that session to the issue: 'eris bus subscribe --from-now linear:issue:<KEY>'.");
  const rules = await demeterRunRules();
  const model = o.model?.trim() ?? "";
  const modelRef = model === "" ? undefined : (rules.runModel(model) ?? usage(`--model ${JSON.stringify(o.model)} is not a cloud model`, "Pass <provider>/<model>[#variant], or drop --model for the service's default."));
  const budgetMicroUsd = o.budgetUsd === undefined ? undefined : (rules.budgetMicroUsd(o.budgetUsd.trim()) ?? usage(`${JSON.stringify(o.budgetUsd)}: expected ${rules.BUDGET_EXPECTED}`));
  return { repo: await repoOf(run, o.cwd), model, modelRef, budgetMicroUsd };
}

/** Refuse while a cloud loop this machine launched on `issue` is at work, or may be (with `slug`, only that loop's). */
export async function refuseLiveCloud(run: Run, issue: string, slug: string | undefined): Promise<void> {
  for (const p of cloudPointers(run.home)) {
    if (p.issue !== issue || (slug !== undefined && p.loop !== slug)) continue;
    const r = await readRun(run, p);
    if (r.ok && isWinding(r.run.status)) continue;
    if (r.ok) usage(`${issue} already has a live loop session: ${p.session_id} · ${p.name} · ${r.run.status} on demeter`, `Stop it ('eris loop stop ${p.session_id}'), or relaunch with --force.`);
    if (isGone(p, r.error)) continue;
    const f = blockOf(r.error);
    stop({ ...f, what: `${f.what}. Whether the cloud loop ${p.session_id} on ${issue} is still at work is unknown, so nothing was launched`, fix: `${f.fix} Or relaunch with --force to start another beside it.` });
  }
}

// ----------------------------------------------------------------------------------------- attempts

const AttemptRecord = Schema.Struct({ id: Schema.String.check(Schema.isPattern(/^[0-9a-f-]{36}$/, { expected: "a UUID" })), created_at: Schema.String });

export interface Attempt {
  /** The claim id, and what the start's idempotency key is made from. */
  readonly id: string;
  /** An earlier launch sent this start and never read its answer. */
  readonly repeat: boolean;
}

export const attemptsDir = (home: string): string => join(home, ".eris", "loop", "cloud");
const attemptFile = (home: string, issue: string, slug: string): string => join(attemptsDir(home), `${issue}-${slug}.json`);

/**
 * The attempt this launch makes: the unanswered one of the same loop and issue, else a new one. `force`
 * never repeats. A record that is there and cannot be read refuses, since its run may be going under a key
 * nobody here knows.
 */
export function attemptFor(run: Run, issue: string, slug: string, force: boolean): Attempt {
  const file = attemptFile(run.home, issue, slug);
  let held: typeof AttemptRecord.Type | null;
  try {
    held = decodeOr(AttemptRecord, parseJson(readFileSync(file, "utf8")));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return { id: randomUUID(), repeat: false };
    held = null;
  }
  if (force) {
    run.warn(`eris loop: an earlier cloud start of loop ${slug} on ${issue}${held === null ? "" : ` (${held.created_at})`} was never answered, and may be running; 'eris demeter runs' lists it`);
    return { id: randomUUID(), repeat: false };
  }
  if (held === null) {
    return stop(block("loop-launch-failed", `an earlier cloud start of loop ${slug} on ${issue} was never answered, and its record ${file} cannot be read, so nothing was launched`, "Look for its run with 'eris demeter runs', then launch again with --force.", 1));
  }
  run.warn(`eris loop: repeating the cloud start of ${held.created_at}, whose answer was lost: if it went through, this is that run, with the operands it was started with`);
  return { id: held.id, repeat: true };
}

/** Forget an answered attempt. */
export const settleAttempt = (run: Run, issue: string, slug: string): void => rmSync(attemptFile(run.home, issue, slug), { force: true });

/** Start the run, once. Any failure throws, and launch.ts then releases the claim. */
export async function startCloud(run: Run, input: { readonly plan: CloudPlan; readonly attempt: Attempt; readonly issue: string; readonly slug: string; readonly cwd: string; readonly prompt: string }): Promise<{ readonly run: DemeterRun; readonly org: string | undefined }> {
  const { plan, attempt, issue, slug } = input;
  const rules = await demeterRunRules();
  const body = {
    repo: plan.repo,
    prompt: input.prompt,
    idempotency_key: `eris-loop:${attempt.id}`,
    // A loop outlasts the service's 45 minutes; its spend cap is what bounds it.
    max_wall_seconds: rules.DEMETER_RUN_WALL_MAX_S,
    ...(plan.modelRef === undefined ? {} : { model: plan.modelRef }),
    ...(plan.budgetMicroUsd === undefined ? {} : { budget_micro_usd: plan.budgetMicroUsd }),
  };
  if (rules.startTooLarge(body)) usage(`the composed prompt for loop ${slug} on ${issue} exceeds a cloud run's ${rules.START_CAPS}`, "Shorten the loop body in the org's Gates settings, or the --context, or run the loop with --host local.");
  const { api, org } = await cloudApi(run, input.cwd);
  if (!attempt.repeat) {
    try {
      writeOwnerOnly(attemptsDir(run.home), attemptFile(run.home, issue, slug), JSON.stringify({ id: attempt.id, created_at: new Date(run.now()).toISOString() }));
    } catch (e) {
      return launchFailed(`could not record the start before sending it (${(e as Error).message}), so nothing was sent`);
    }
  }
  const r = await answerOf(api.startRun(body));
  if (!r.ok && !UNANSWERED.has(r.error.slug)) {
    if (!attempt.repeat) settleAttempt(run, issue, slug);
    return stop(blockOf(r.error));
  }
  if (!r.ok || !RUN_ID_RE.test(r.run.run_id)) {
    const why = r.ok ? "the Demeter API answered the start with no run id this build can read" : r.error.what;
    return stop(
      block(
        "loop-launch-failed",
        `${why}. A cloud run may have started and be spending`,
        `Run the same launch again: it repeats this start under the same key, so it takes over that run and never starts a second. 'eris demeter runs' lists what is running.`,
        1,
      ),
    );
  }
  if (isWinding(r.run.status)) {
    settleAttempt(run, issue, slug);
    return stop(block("loop-launch-failed", `the earlier start did go through: cloud run ${r.run.run_id} is already ${r.run.status}`, `Read it with 'eris demeter get ${r.run.run_id}', then run the launch again to start a new one.`, 1));
  }
  return { run: r.run, org };
}

/** What the launch says on stderr about the run it started. */
export const cloudNote = (r: DemeterRun, wakeOn: string): string =>
  `eris loop: cloud run ${r.run_id} may spend up to ${usd(r.budget_micro_usd)}. To be woken by its hand-back or its end: eris bus subscribe --from-now linear:issue:${wakeOn} demeter:run:${r.run_id}\n`;

/** The header line that tells a loop it is in a cloud sandbox. */
export const cloudHostLine = (stacked: boolean): string =>
  `Host: ${HOST_DEMETER} — you run in a cloud sandbox, in a fresh checkout of the repo on a branch of its own. Work there, with no worktree, and push that branch with \`git push origin HEAD\`: a push to any other branch is refused.` +
  (stacked ? " Reset it to the head the Stack on: line names before you change anything." : "") +
  " The machine that launched you holds the claim and releases it once this run ends, so your hand-back is done when its comments are posted, even if it warns that it could not release the claim.";

