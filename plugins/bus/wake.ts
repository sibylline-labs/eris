/**
 * The Claude Code wake bridge: `eris bus run` wakes
 * an idle `claude --bg` session that a waking channel frame (`queue` or `steer`) names, by running
 * `claude --bg --resume <full session uuid> <WAKE_PROMPT>`.
 *
 * Invariants:
 *  - Only a full lowercase session UUID reaches a resume (`ClaudeSessionId`): a short id opens a
 *    picker in a forked copy.
 *  - A session is resumed only while parked: absent from `claude agents --json`, the list of live
 *    sessions. A resume on a live session forks a copy and the copy gets the turn, so a live session
 *    is held and re-checked every `recheckMs` until it parks or `holdMaxMs` passes. A `claude` that
 *    cannot be asked is never read as "parked".
 *  - Single flight per session: one check-or-resume runs at a time; a `wake` meanwhile coalesces into
 *    one re-check after it settles. The newest unhandled wake is re-read after the parked check and
 *    just before the resume, and a session is resumed at most once per newest wake
 *    (`resumedThrough`, set only after a resume exits 0), so a session that parks without acking is
 *    not woken again for the same frame.
 *  - The resume carries `WAKE_PROMPT`, never a message body: the body reaches the session only as
 *    the `pending.sh` hook's untrusted context. The child env drops `CLAUDECODE`, `CLAUDE_CODE_*`,
 *    `CLAUDE_JOB_DIR` and `CLAUDE_PID`, which a daemon started inside a session inherits.
 *  - The state of a session is the closed union `WakeState`, changed only by `enter`; every
 *    non-terminal state exits (a held session by recheck or expiry, a running one when its runner
 *    settles or times out).
 *  - Log lines carry the session id, the wake's `c_seq` and reason codes only.
 */

import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { fn } from "@sibylline-labs/hera/cli";
import { withoutCapabilities } from "../../src/cli/gateway";
import { HeraSchema } from "@sibylline-labs/hera/core";
import type { Runner } from "../../src/cli/gateway";
import type { BusLog } from "./log-events";

/** A Claude Code session id as `claude agents --json` prints it: the full lowercase UUID. */
export const ClaudeSessionId = Schema.String.check(
  Schema.isPattern(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/, { expected: "a full lowercase Claude session uuid" }),
).pipe(Schema.brand("ClaudeSessionId"));
export type ClaudeSessionId = typeof ClaudeSessionId.Type;

const decodeSessionId = HeraSchema.decodeResultStrict(ClaudeSessionId);

/** `raw` as a `ClaudeSessionId`, or null when it is not a full lowercase UUID. */
export function decodeClaudeSessionId(raw: string): ClaudeSessionId | null {
  const decoded = decodeSessionId(raw);
  return Result.isSuccess(decoded) ? decoded.success : null;
}

/** The user turn a resume starts: fixed text, so no publisher's words reach argv or a turn. */
export const WAKE_PROMPT =
  "eris-bus: a channel message is waiting for this session. Read it in the [eris-bus pending] context, act on it, then ack it with eris bus ack c<seq>.";

/** How often a held (live) session is checked again. */
export const WAKE_RECHECK_MS = 20_000;
/** How long a wake waits for a live session to park before it gives up. */
export const WAKE_HOLD_MAX_MS = 30 * 60_000;
const AGENTS_TIMEOUT_MS = 10_000;
const RESUME_TIMEOUT_MS = 30_000;

/** What a session's wake is doing. */
type WakeState =
  | { readonly tag: "idle" }
  | { readonly tag: "checking" }
  | { readonly tag: "held"; readonly since: number; readonly timer: ReturnType<typeof setTimeout> }
  | { readonly tag: "resuming" };

interface Slot {
  state: WakeState;
  /** A `wake` arrived while checking or resuming: check once more when it settles. */
  again: boolean;
  /** The newest wake `c_seq` a resume was run for. */
  resumedThrough: number;
}

export interface ClaudeWakerOptions {
  readonly runner: Runner;
  /** The newest unhandled waking `c_seq` stored for `session`, or null when none waits. */
  readonly newestWake: (session: ClaudeSessionId) => number | null;
  /** Where the session runs (its binding's cwd), or null when unknown. */
  readonly cwdOf: (session: ClaudeSessionId) => string | null;
  readonly log: BusLog;
  /** The env the `claude` children start from; `process.env` when absent. */
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
  readonly recheckMs?: number | undefined;
  readonly holdMaxMs?: number | undefined;
  readonly now?: (() => number) | undefined;
}

export interface ClaudeWaker {
  /** A waking frame was stored for `session`: resume it once it is parked. */
  wake(session: ClaudeSessionId): void;
  /** Resolves when no session is checking, held or resuming. */
  whenIdle(): Promise<void>;
  /** Clear every hold; nothing new starts after it. */
  stop(): void;
}

/** The env a `claude` child gets: the base without the variables that mark a running session or the daemon starter's capabilities. */
function claudeEnv(base: Readonly<Record<string, string | undefined>>): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(withoutCapabilities(base))) {
    if (k === "CLAUDECODE" || k === "CLAUDE_JOB_DIR" || k === "CLAUDE_PID" || k.startsWith("CLAUDE_CODE_")) continue;
    env[k] = v;
  }
  return env;
}

/** The session ids `claude agents --json` lists as live, or null when its output is not that list. */
function parseActiveSessions(stdout: string): ReadonlySet<string> | null {
  let raw: unknown;
  try {
    raw = JSON.parse(stdout);
  } catch {
    return null;
  }
  if (!Array.isArray(raw)) return null;
  const ids = new Set<string>();
  for (const row of raw) {
    if (typeof row === "object" && row !== null && "sessionId" in row && typeof row.sessionId === "string") ids.add(row.sessionId);
  }
  return ids;
}

/** The copy id a resume names when it forked instead of waking (`started a copy … as <id>`), else null. */
function forkedCopy(stdout: string): string | null {
  const m = /started a copy[^\n]*? as ([0-9a-f]{8})/.exec(stdout);
  return m === null ? null : (m[1] ?? null);
}

export function createClaudeWaker(options: ClaudeWakerOptions): ClaudeWaker {
  const { runner, log } = options;
  const recheckMs = options.recheckMs ?? WAKE_RECHECK_MS;
  const holdMaxMs = options.holdMaxMs ?? WAKE_HOLD_MAX_MS;
  const now = options.now ?? Date.now;
  const env = claudeEnv(options.env ?? process.env);
  const slots = new Map<ClaudeSessionId, Slot>();
  let stopped = false;
  let idleWaiters: Array<() => void> = [];

  const settleIdle = (): void => {
    if ([...slots.values()].some((s) => s.state.tag !== "idle")) return;
    const waiters = idleWaiters;
    idleWaiters = [];
    for (const w of waiters) w();
  };

  const enter = (slot: Slot, state: WakeState): void => {
    if (slot.state.tag === "held" && state.tag !== "held") clearTimeout(slot.state.timer);
    slot.state = state;
    if (state.tag === "idle") settleIdle();
  };

  /** The live session ids, or null when `claude agents --json` could not be read. */
  const listActive = fn("BusWake.listActive")(function* () {
    const r = yield* Effect.promise(() => runner.run(["claude", "agents", "--json"], { timeoutMs: AGENTS_TIMEOUT_MS, env }));
    return r.kind === "ok" ? parseActiveSessions(r.stdout.toString("utf8")) : null;
  });

  /** Start one check for `session` in the background; it settles the slot itself. */
  const start = (session: ClaudeSessionId, slot: Slot, heldSince: number | null): void => {
    Effect.runFork(check(session, slot, heldSince));
  };

  /** One check (and resume when parked) for `session`; the slot is `checking` on entry. */
  const check = fn("BusWake.check")(function* (session: ClaudeSessionId, slot: Slot, heldSince: number | null) {
    const due = options.newestWake(session);
    if (due === null || due <= slot.resumedThrough) return finish(session, slot);
    const active = yield* listActive();
    if (stopped) return enter(slot, { tag: "idle" });
    if (active === null) {
      log.warn("bus.wake_failed", { session, c_seq: due, reason: "claude_agents_unavailable" });
      return finish(session, slot);
    }
    if (active.has(session)) {
      const since = heldSince ?? now();
      if (now() - since >= holdMaxMs) {
        log.warn("bus.wake_expired", { session, c_seq: due, held_ms: now() - since });
        return finish(session, slot);
      }
      if (heldSince === null) log.info("bus.wake_held", { session, c_seq: due });
      const timer = setTimeout(() => {
        if (stopped || slot.state.tag !== "held") return;
        enter(slot, { tag: "checking" });
        start(session, slot, since);
      }, recheckMs);
      return enter(slot, { tag: "held", since, timer });
    }
    // Parked. The wake may have been handled while the list was read.
    const still = options.newestWake(session);
    if (still === null || still <= slot.resumedThrough) return finish(session, slot);
    const cwd = options.cwdOf(session);
    if (cwd === null) {
      log.warn("bus.wake_failed", { session, c_seq: still, reason: "no_cwd" });
      return finish(session, slot);
    }
    enter(slot, { tag: "resuming" });
    const r = yield* Effect.promise(() => runner.run(["claude", "--bg", "--resume", session, WAKE_PROMPT], { timeoutMs: RESUME_TIMEOUT_MS, env, cwd }));
    if (r.kind === "ok") {
      slot.resumedThrough = still;
      const copy = forkedCopy(r.stdout.toString("utf8"));
      if (copy !== null) log.error("bus.wake_forked", { session, c_seq: still, copy });
      else log.info("bus.wake_resumed", { session, c_seq: still });
    } else {
      log.warn("bus.wake_failed", { session, c_seq: still, reason: r.kind === "exit" ? `exit_${r.code}` : r.kind });
    }
    return finish(session, slot);
  });

  /** Settle a check or resume: idle, or one more check when a `wake` arrived meanwhile. */
  const finish = (session: ClaudeSessionId, slot: Slot): void => {
    if (slot.again && !stopped) {
      slot.again = false;
      enter(slot, { tag: "checking" });
      start(session, slot, null);
      return;
    }
    slot.again = false;
    enter(slot, { tag: "idle" });
  };

  return {
    wake(session) {
      if (stopped) return;
      let slot = slots.get(session);
      if (slot === undefined) {
        slot = { state: { tag: "idle" }, again: false, resumedThrough: 0 };
        slots.set(session, slot);
      }
      if (slot.state.tag === "checking" || slot.state.tag === "resuming") {
        slot.again = true;
        return;
      }
      // A held session keeps its hold: its recheck reads the newest wake.
      if (slot.state.tag === "held") return;
      enter(slot, { tag: "checking" });
      start(session, slot, null);
    },
    whenIdle() {
      return new Promise<void>((resolve) => {
        idleWaiters.push(resolve);
        settleIdle();
      });
    },
    stop() {
      stopped = true;
      for (const slot of slots.values()) enter(slot, { tag: "idle" });
    },
  };
}
