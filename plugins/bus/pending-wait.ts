/**
 * pending-wait.ts — the wait behind `eris bus pending --wait`: hold until the session has an event or
 * channel message no `--new` listing has shown it, then return that listing. A Claude Code `Stop` hook
 * with `asyncRewake` runs it, so an idle session whose channel is not registered still gets a turn.
 *
 * Invariants:
 *  - It waits only for a session that subscribed: one with no subject pattern returns at once.
 *  - One waiter per session: `<bus dir>/waiters/<session>` names the newest waiter's PID, and an older
 *    one returns empty when it reads another PID there. A hook that fires each turn never piles up.
 *  - It never outlives its session: it returns once the PID the session is attached under is gone.
 *  - A daemon that is being replaced (`bus-not-running`) is waited for; any other refusal ends the wait.
 *  - The channel binding expires a day after its last bind, and only a prompt renews it, so a waiter
 *    binds again every `BIND_REFRESH_MS`: a session idle for days stays wakeable.
 */

import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import { type ErisError, fn } from "@sibylline-labs/hera/cli";
import { pidAlive } from "./daemon";
import type { BusSend } from "./verb-common";
import { parseTerm, subjectPatternsOf } from "./subscription-filter";
import { decodeClaudeSessionId } from "./wake";

/** How often a waiter asks the daemon. */
export const WAIT_POLL_MS = 5_000;
/** How long a waiter gives the session's channel server to attach. */
const ATTACH_GRACE_MS = 60_000;
/** How often a waiter renews the session's channel binding, well inside its one-day retention. */
const BIND_REFRESH_MS = 12 * 60 * 60_000;

export interface WaitInput {
  readonly send: BusSend;
  /** The bus directory the waiter file lives in. */
  readonly dir: string;
  readonly channelSession: string;
  readonly ancestry: readonly number[];
  readonly sessionKey?: string | undefined;
  readonly cwd: string;
  /** One `--new` listing; empty when nothing is fresh. */
  readonly list: Effect.Effect<readonly string[], ErisError>;
}

/** The waiter file for `session`: its id with anything but `[A-Za-z0-9._-]` replaced, so it is one path segment. */
const waiterFile = (dir: string, session: string): string => join(dir, "waiters", `${session.replace(/[^A-Za-z0-9._-]/g, "_")}.pid`);

/** Name this process the session's waiter. */
function claimWaiter(file: string): void {
  mkdirSync(join(file, ".."), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}`;
  writeFileSync(tmp, String(process.pid), { mode: 0o600 });
  renameSync(tmp, file);
}

function isWaiter(file: string): boolean {
  try {
    return readFileSync(file, "utf8") === String(process.pid);
  } catch {
    return false;
  }
}

/** `effect`, or null while the daemon is away. */
const unlessAway = <A>(effect: Effect.Effect<A, ErisError>): Effect.Effect<A | null, ErisError> =>
  Effect.catch(effect, (err: ErisError) => (err.slug === "bus-not-running" ? Effect.succeed(null) : Effect.fail(err)));

interface HeldSession {
  readonly pid: number;
  readonly session_key?: string;
  readonly patterns: readonly string[];
}

/**
 * The session `ancestry` holds under exactly `key`, as its PID and whether it subscribed. A keyed
 * lookup whose ancestry misses (a harness that detaches its shell) takes the sole session under
 * `key`; none or several give null, and a keyless lookup is ancestry-only.
 */
export function holderIn(
  sessions: readonly HeldSession[],
  ancestry: readonly number[],
  key: string | undefined,
): { readonly pid: number; readonly subscribed: boolean } | null {
  const subscribedOf = (s: HeldSession) => subjectPatternsOf(s.patterns.flatMap((p) => parseTerm(p) ?? [])).length > 0;
  const keyed = (s: HeldSession) => s.session_key === key;
  for (const pid of ancestry) {
    const held = sessions.find((s) => s.pid === pid && keyed(s));
    if (held !== undefined) return { pid, subscribed: subscribedOf(held) };
  }
  if (key === undefined) return null;
  const sole = sessions.filter(keyed);
  return sole.length === 1 ? { pid: sole[0]!.pid, subscribed: subscribedOf(sole[0]!) } : null;
}

/** The PID the session is attached under and whether it subscribed, or null when it is not attached. */
const holderOf = fn("BusCli.waitHolder")(function* (w: WaitInput) {
  const status = yield* unlessAway(w.send({ op: "status" }, "status"));
  return status === null ? null : holderIn(status.sessions, w.ancestry, w.sessionKey);
});

/** The first fresh listing for the session, or empty when there is nothing left to wait for. */
export const waitForFresh = fn("BusCli.waitForFresh")(function* (w: WaitInput) {
  const none: readonly string[] = [];
  const file = waiterFile(w.dir, w.channelSession);
  claimWaiter(file);
  const attachBy = Date.now() + ATTACH_GRACE_MS;
  let holder = yield* holderOf(w);
  while (holder === null) {
    if (Date.now() >= attachBy || !isWaiter(file)) return none;
    yield* Effect.sleep(WAIT_POLL_MS);
    holder = yield* holderOf(w);
  }
  let boundAt = Date.now();
  while (holder.subscribed && isWaiter(file) && pidAlive(holder.pid)) {
    const blocks = yield* unlessAway(w.list);
    if (blocks !== null && blocks.length > 0) {
      rmSync(file, { force: true });
      return blocks;
    }
    if (Date.now() - boundAt >= BIND_REFRESH_MS && decodeClaudeSessionId(w.channelSession) !== null) {
      const bound = yield* unlessAway(w.send({ op: "channel_bind", session: w.channelSession, runtime: "claude-code", cwd: w.cwd }, "channel_bound"));
      if (bound !== null) boundAt = Date.now();
    }
    yield* Effect.sleep(WAIT_POLL_MS);
  }
  return none;
});
