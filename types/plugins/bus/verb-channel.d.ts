/**
 * verb-channel.ts — `eris bus channel [--session <pid>]`: the Claude Code
 * channel. Claude Code spawns it over stdio (the `eris-bus` Claude Code plugin); it answers the
 * MCP handshake declaring `claude/channel`, attaches to the bus directory's `bus.sock` as its parent's PID (the
 * Claude Code process, which `eris bus subscribe` and `ack` find in their own ancestry), and emits
 * each pushed event as one `notifications/claude/channel` notification.
 *
 * Invariants:
 *  - stdout carries only the MCP stream; every diagnostic is a `bus.channel_*` JSON line on stderr
 *    carrying PIDs, ids and reason codes, never an envelope or the content.
 *  - Nothing attaches before `notifications/initialized`, and one attach loop runs per process.
 *  - The process ends when stdin ends or closes (the SDK's stdio transport never watches for it),
 *    on SIGINT/SIGTERM, or when a notification cannot be written; it never outlives its session.
 *  - A lost or refused attach retries with `backoffMs`; the attempt count resets only after a
 *    session held for `BACKOFF_CAP_MS`, so two channels evicting each other under one PID swap at
 *    most once per cap instead of spinning.
 *  - An event that arrives after shutdown began is dropped unacked: the daemon keeps it unhandled.
 *  - An attach that finds no daemon runs the ensure step once before its backoff: it
 *    starts a daemon owned by no session, so the channel's own exit never stops it.
 *  - A `bus-wire@3` channel frame is one `notifications/claude/channel` whose body is the
 *    quoted, untrusted `renderChannelFrame` text. Locally the channel binds `CLAUDE_CODE_SESSION_ID`
 *    with its attach ancestry after every attach (keeping a stored identity), so the daemon pushes each
 *    frame to it and marks it shown, and it forwards the session's not-yet-shown backlog once; direct
 *    (`ERIS_BUS_DIRECT=1`, or a lease and no daemon) it holds the lease socket for that session and
 *    forwards what the hub pushes. Without a session id it forwards events only. A frame's body is
 *    never logged.
 */
import type { DirectConfig } from "./direct";
import type { BusLog } from "./log-events";
import type { LocalChannelFrame, LocalEvent } from "./local-wire";
import type { VerbContext } from "../../src/cli/gateway";
/** The `<channel>` tag's attributes. */
export interface ChannelMeta {
    readonly id: string;
    readonly type: string;
    readonly action: string;
    readonly subject: string;
    readonly actor_trust: string;
}
export interface ChannelEvent {
    readonly content: string;
    readonly meta: ChannelMeta;
}
/** The channel notification params for one pushed event. */
export declare function renderChannelEvent(event: LocalEvent): ChannelEvent;
/**
 * The text a session is shown for one channel message: a header of pattern-checked fields
 * (`c_seq`, kind, delivery, sender, time), the body with every line quoted `> ` so no line of it can
 * pass for the header or the ack line, and the ack line. The body is the only prose and is the
 * sender's: the hook frames the whole block as untrusted.
 */
export declare function renderChannelFrame(frame: LocalChannelFrame): string;
/** The channel notification params for one channel frame: `renderChannelFrame`'s text, tagged as untrusted. */
export declare function renderChannelFrameEvent(frame: LocalChannelFrame): ChannelEvent;
/** The next retry's attempt number, after a session (or attempt) that held for `heldMs`. */
export declare function nextAttempt(attempt: number, heldMs: number): number;
export interface ChannelOptions {
    readonly pid: number;
    readonly socket: string;
    /** This Claude Code session's full id (`CLAUDE_CODE_SESSION_ID`); null when the channel runs outside one. */
    readonly sessionId?: string | null | undefined;
    /** Where a bound session's working directory is recorded (absolute). */
    readonly cwd?: string | undefined;
    /** Hold the lease socket instead of attaching to `bus.sock`. */
    readonly direct?: DirectConfig | undefined;
    readonly log: BusLog;
    /** Resolves when the process should stop for a reason outside the MCP stream (a signal). */
    readonly signalled: Promise<void>;
    /** Start a daemon when none answers: null once one does, else the failure's slug. */
    readonly ensure?: (() => Promise<string | null>) | undefined;
}
export declare function runBusChannel(args: string[], ctx: VerbContext): Promise<number>;
