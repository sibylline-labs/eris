/**
 * workbench.ts — the Linear Workbench half of `eris loop`: the sessions `eris acp` registered
 * (`~/.eris/workbench/sessions/`, src/runtime/workbench-sessions.ts), listed beside the Rex ones,
 * opened in Rex at their checkout, and kept safe from reap (docs/LOOP.md#workbench-sessions).
 *
 * Invariants:
 *  - a session's checkout is what `linear-local-coding-worker sessions checkout <id>` names, else the
 *    directory its record holds; one that is not a directory on this machine is no checkout;
 *  - `open` attaches a new Rex window at the checkout and never touches the Workbench session, its
 *    claim or its worktree; the window's idempotency key is the session's id, so a repeat finds it;
 *  - every worker call runs through `runChild` under a deadline, and one that fails reads as no answer.
 */

import { statSync } from "node:fs";
import * as Effect from "effect/Effect";
import { findWorker, matchWorkbenchSessions, readEnv, readWorkbenchSessions, type Exec, type WorkbenchSession, workerCheckout } from "../../src/cli/gateway";
import { childEnv, type Run, runChild } from "./deps";
import { launchFailed, usage } from "./failure";
import { type RexCoords, normaliseRexSession, openRexWindow, resolveMultiplexer, rexOpenInApp, rexUnsetNames } from "./rex";
import { sessionAmbiguous } from "./claude";

/** The worker answers at once; one that does not is not running. */
const WORKER_TIMEOUT_MS = 10_000;
/** The most registered sessions reap asks the worker about. */
const REAP_SESSIONS_MAX = 50;

const execOf =
  (run: Run): Exec =>
  async (argv) => {
    const r = await runChild(run, argv, { timeoutMs: WORKER_TIMEOUT_MS });
    return r.kind === "exited" ? { code: r.code, stdout: r.stdout } : null;
  };

const isDir = (p: string): boolean => {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
};

/** The registered sessions that have not expired. */
export const workbenchSessions = (run: Run): ReadonlyArray<WorkbenchSession> => readWorkbenchSessions(run.home, run.now());

/** The registered sessions `ref` names. */
export const workbenchMatches = (run: Run, ref: string): ReadonlyArray<WorkbenchSession> => matchWorkbenchSessions(workbenchSessions(run), ref);

/** The session's name: the loop's own form for a loop on an issue. */
export const workbenchName = (s: WorkbenchSession): string => (s.role === "loop" && s.issue !== null ? `eris-loop-workbench-${s.issue.toLowerCase()}` : `eris-${s.role}-workbench`);

/** The session's checkout on this machine, or null. */
export async function checkoutOf(run: Run, s: WorkbenchSession): Promise<string | null> {
  const bin = findWorker(run.env);
  const named = bin === null ? null : await Effect.runPromise(workerCheckout(execOf(run), bin, s.session_id));
  for (const p of [named, s.cwd]) if (p !== null && isDir(p)) return p;
  return null;
}

/** Every directory a registered session works in: its record's and the worker's (each only when it is a directory). */
export async function workbenchCheckouts(run: Run): Promise<ReadonlyArray<string>> {
  const out = new Set<string>();
  const bin = findWorker(run.env);
  for (const s of workbenchSessions(run).slice(0, REAP_SESSIONS_MAX)) {
    if (isDir(s.cwd)) out.add(s.cwd);
    const named = bin === null ? null : await Effect.runPromise(workerCheckout(execOf(run), bin, s.session_id));
    if (named !== null && isDir(named)) out.add(named);
  }
  return [...out];
}

export interface WorkbenchOpened {
  readonly session: string;
  readonly name: string;
  readonly rex: RexCoords;
}

/** Open a Rex window at `ref`'s session's checkout and focus it. */
export async function openWorkbench(run: Run, ref: string, matches: ReadonlyArray<WorkbenchSession>, app?: string): Promise<WorkbenchOpened> {
  if (matches.length > 1) sessionAmbiguous(ref, matches.map((m) => m.session_id));
  const s = matches[0]!;
  const path = await checkoutOf(run, s);
  if (path === null) usage(`Workbench session ${s.session_id} has no checkout on this machine (${s.cwd} is not a directory)`, "Open it from Linear Workbench, or remove it by archiving the session.");
  const host = (await resolveMultiplexer(run, "rex")) ?? launchFailed("Rex is not usable, so the Workbench checkout cannot be opened in it");
  const env = childEnv(run.env, run.scrub);
  const coords = await openRexWindow(run, {
    host,
    sessionLabel: normaliseRexSession(undefined),
    windowLabel: `workbench-${s.issue ?? s.session_id.slice(0, 8)}`,
    cwd: path,
    argv: [readEnv(run.env, "SHELL") || "/bin/sh"],
    env,
    unset: rexUnsetNames(run.env, run.scrub, env),
    idempotencyKey: `eris-workbench:${s.session_id}`,
  });
  await rexOpenInApp(run, coords, app);
  return { session: s.session_id, name: workbenchName(s), rex: coords };
}
