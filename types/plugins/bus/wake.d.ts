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
import * as Schema from "effect/Schema";
import type { Runner } from "../../src/cli/gateway";
import type { BusLog } from "./log-events";
/** A Claude Code session id as `claude agents --json` prints it: the full lowercase UUID. */
export declare const ClaudeSessionId: Schema.brand<Schema.String, "ClaudeSessionId">;
export type ClaudeSessionId = typeof ClaudeSessionId.Type;
/** `raw` as a `ClaudeSessionId`, or null when it is not a full lowercase UUID. */
export declare function decodeClaudeSessionId(raw: string): ClaudeSessionId | null;
/** The user turn a resume starts: fixed text, so no publisher's words reach argv or a turn. */
export declare const WAKE_PROMPT = "eris-bus: a channel message is waiting for this session. Read it in the [eris-bus pending] context, act on it, then ack it with eris bus ack c<seq>.";
/** How often a held (live) session is checked again. */
export declare const WAKE_RECHECK_MS = 20000;
/** How long a wake waits for a live session to park before it gives up. */
export declare const WAKE_HOLD_MAX_MS: number;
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
export declare function createClaudeWaker(options: ClaudeWakerOptions): ClaudeWaker;
