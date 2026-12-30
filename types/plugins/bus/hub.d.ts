/**
 * The machine's one `bus-wire@2` WebSocket to the gateway's connect route:
 * upgrade with the `eris login` bearer, decode every server frame, send `ack` and
 * `replay` frames, and reconnect with capped backoff whenever the socket drops, until `stop()`.
 *
 * Invariants:
 *  - The token goes into the upgrade's `authorization` header and nowhere else: not the URL, not a
 *    log line.
 *  - Every server frame is `unknown` until it decodes as `BusServerFrameV3` (tolerant, per the
 *    envelope's reader rule). A binary frame, one over `HUB_FRAME_MAX_BYTES` (checked before
 *    parse), one that is not JSON, or one that does not decode is dropped and logged
 *    `bus.frame_refused`; its handler is never called, so its seq is never acked.
 *  - Exactly one socket is live at a time: a reconnect is scheduled only from the previous
 *    socket's close or liveness expiry, and frames from a socket this client has let go of are
 *    ignored.
 *  - An open socket sends a WebSocket ping every `pingIntervalMs` (`HUB_PING_INTERVAL_MS`); if no
 *    server frame or pong arrives within `livenessBoundMs` (`HUB_LIVENESS_BOUND_MS`), the socket is
 *    terminated, `bus.hub_lost` is logged at warn, and a backoff reconnect is scheduled.
 *  - A socket that never opened is probed once with a plain GET of the same URL (the runtime gives a
 *    refused upgrade no status), carrying the same bearer in the same header. A 401 or 403 stops the
 *    reconnect loop (`refused`, `bus.hub_refused`): the same token would be refused again. Any other
 *    answer, or none, keeps the backoff, with the status and problem `code` on `bus.connect_failed`.
 *    The logged `code` is a stable code that matched `ProblemCode`; response text is never logged.
 *  - A close `1000 "unsubscribed"` on an open socket (`eris bus unsubscribe` or Dash removed this
 *    machine's row) is terminal (`unsubscribed`, `bus.hub_unsubscribed`): reconnecting would register the
 *    row again at the head. Nothing reconnects after it.
 *  - A connect proves nothing while the link is at fault: after `fail` (the store refused a write) or
 *    `REPLACED_LIMIT` closes `1000 "replaced"` within `REPLACED_WINDOW_MS` (another machine uses this machine id),
 *    neither a `hello` nor an open resets the backoff. `recovered()` ends a store fault; a socket that then holds for
 *    `HUB_SETTLED_MS` ends either (`bus.hub_settled`). A released link never reconnects, so a handover is never counted.
 *  - `stop()` clears a pending reconnect and liveness timers, cancels a probe in flight and closes
 *    1000; nothing reconnects after it, and a probe result that arrives after it is dropped.
 *  - `release(deadlineMs)` keeps the live socket open, so the hub keeps pushing to it, until the
 *    hub closes it (another daemon for this machine replaced it) or liveness expires; nothing
 *    reconnects after it, and at the deadline it closes 1000 itself, whether or not a close ever
 *    arrived.
 */
import type { BusEnvelope } from "../../packages/bus-contract/src/index";
import { BusServerFrameV3 } from "../../packages/bus-contract/src/index";
import type { BusClientFrameV3, BusMachineId, BusWireV3ErrorCode } from "../../packages/bus-contract/src/index";
import type { BusLog } from "./log-events";
/**
 * The largest server frame read, in UTF-8 bytes. An envelope is about 5.5 KB at most; the largest
 * frame is a full `roster` (`BUS_ROSTER_MAX` sessions, about 180 KB at the contract's widest fields,
 * a test pins the arithmetic).
 */
export declare const HUB_FRAME_MAX_BYTES: number;
/** How often an open hub socket sends an RFC 6455 ping frame. */
export declare const HUB_PING_INTERVAL_MS = 20000;
/** How long the hub link may go without a server frame or pong before it is treated as dead. */
export declare const HUB_LIVENESS_BOUND_MS = 45000;
/** The longest reconnect wait; `eris bus channel` also reads it as a session's settle time. */
export declare const BACKOFF_CAP_MS = 30000;
/** The close the hub sends a socket whose machine row was removed (`DELETE /v1/bus/machines/<machine>`). */
export declare const HUB_UNSUBSCRIBED_CLOSE: {
    readonly code: 1000;
    readonly reason: "unsubscribed";
};
/** What an operator does once the hub removed this machine's row. */
export declare const HUB_UNSUBSCRIBED_FIX = "eris bus run --replace";
/** How long a socket holds before a fault is over: twice the longest wait, so a peer waiting its turn never looks like health. */
export declare const HUB_SETTLED_MS: number;
/** What an operator does when two machines share a machine id; `eris bus status` and `bus.hub_contested` carry it. */
export declare const HUB_CONTESTED_FIX = "on the machine that was copied or restored from the other: eris bus run --new-machine-id --detach";
/** The `docs/ERRORS.md` heading for a machine id two machines use. */
export declare const HUB_CONTESTED_SLUG = "bus-machine-duplicate";
/** What an operator does about a refused hub token; `eris bus status` and `bus.hub_refused` carry it. */
export declare const HUB_REFUSED_FIX = "re-run eris login, then eris bus run --replace";
/** The `docs/ERRORS.md` heading for a hub that refused the token. */
export declare const HUB_REFUSED_SLUG = "bus-hub-refused";
/** What a refused upgrade answered: its HTTP status and, when the body was problem+json, its `code`. */
export interface HubAnswer {
    readonly status: number;
    readonly code?: string;
}
/** A hub that refused the token for good: the answer and when it was seen. */
export interface HubRefusal extends HubAnswer {
    readonly at: string;
}
/** The problem `code` of a refusal body, or `undefined` when it is not problem+json with a stable code. */
export declare function problemCode(body: string | undefined): string | undefined;
/** The WebSocket base of a login URL: `https:` → `wss:`, `http:` → `ws:`, no trailing `/`. */
export declare function wsUrl(url: string): string;
/**
 * Where `machine` connects for a login URL. `ephemeral` marks a one-shot connection (`bus pull`, the
 * doctor probe) that the hub must not record as a subscriber row; the daemon never sets it.
 */
export declare function connectUrl(url: string, machine: string, opts?: {
    readonly ephemeral?: boolean;
}): string;
/** The wait before reconnect `attempt` (0-based): 1 s doubling, ±20 % jitter, never over 30 s. */
export declare function backoffMs(attempt: number, random?: () => number): number;
/** A `replayed` frame: the end of one replay page. */
export type ReplayedFrame = Omit<Extract<BusServerFrameV3, {
    readonly t: "replayed";
}>, "t">;
/**
 * What a hub socket's frames reach. A frame that decoded but has no handler here is dropped without a
 * `bus.frame_refused` line: this client does not consume it (a lease socket gets no `hello`, `event`,
 * `replayed` or `acked`; the daemon consumes no `channel_event`, and keeps only the last `roster`).
 */
export interface HubHandlers {
    readonly onHello?: (position: {
        readonly seq_head: number;
        readonly cursor: number;
        readonly floor: number;
    }) => void;
    readonly onEvent?: (seq: number, envelope: BusEnvelope) => void;
    readonly onReplayed?: (page: ReplayedFrame) => void;
    readonly onAcked?: (cursor: number) => void;
    readonly onError?: (code: BusWireV3ErrorCode, ref?: string) => void;
    readonly onChannelEvent?: (frame: ChannelEventFrame) => void;
    readonly onRoster?: (frame: RosterFrame) => void;
    readonly onPublished?: (frame: PublishedFrame) => void;
    /** The current socket is gone (closed, silent past the liveness bound, or released); may run twice for one socket. */
    readonly onDisconnect?: () => void;
    readonly onSessionEvent?: (frame: SessionEventFrame) => void;
    readonly onSessionHandover?: (frame: SessionHandoverFrame) => void;
}
/** A `channel_event` frame without its tag. */
export type ChannelEventFrame = Omit<Extract<BusServerFrameV3, {
    readonly t: "channel_event";
}>, "t">;
/** A `session_event` frame without its tag. */
export type SessionEventFrame = Omit<Extract<BusServerFrameV3, {
    readonly t: "session_event";
}>, "t">;
/** A `session_handover` frame without its tag. */
export type SessionHandoverFrame = Omit<Extract<BusServerFrameV3, {
    readonly t: "session_handover";
}>, "t">;
/** A `published` frame without its tag. */
export type PublishedFrame = Omit<Extract<BusServerFrameV3, {
    readonly t: "published";
}>, "t">;
/** A `roster` frame without its tag. */
export type RosterFrame = Omit<Extract<BusServerFrameV3, {
    readonly t: "roster";
}>, "t">;
/** A store that refused a write: its error's code and when the first refusal was. */
export interface StoreFault {
    readonly code: string;
    readonly since: string;
}
export interface ConnectHubOptions extends HubHandlers {
    readonly url: string;
    readonly token: string;
    readonly machine: BusMachineId;
    readonly log: BusLog;
    /** The wait before reconnect `attempt`; `backoffMs` when absent. */
    readonly backoff?: ((attempt: number) => number) | undefined;
    /** How often an open socket sends a ping frame; `HUB_PING_INTERVAL_MS` when absent. */
    readonly pingIntervalMs?: number | undefined;
    /** Silence bound before a socket is terminated as lost; `HUB_LIVENESS_BOUND_MS` when absent. */
    readonly livenessBoundMs?: number | undefined;
    /** How long a socket holds before a fault is over; `HUB_SETTLED_MS` when absent. */
    readonly settleMs?: number | undefined;
    /** Clock in ms; `Date.now` when absent. */
    readonly now?: (() => number) | undefined;
    /** Runs on every socket open, first connect and each reconnect, with the link: a session re-sends its attach and subscribe here. */
    readonly onOpen?: ((link: HubLink) => void) | undefined;
    /** What proves a connection healthy enough to reset the reconnect backoff: the hub's `hello` (a member socket, the default) or the open itself (a lease socket gets no `hello`). */
    readonly backoffResetOn?: "hello" | "open" | undefined;
}
export interface HubLink {
    /** Send `{t:"ack",seq}` on the live socket; `false` when none is open (the next hello resyncs). */
    ack(seq: number): boolean;
    /** Send `{t:"replay",after}` on the live socket; `false` when none is open (the next hello asks again). */
    replay(after: number): boolean;
    /** Send one `bus-wire@3` client frame on the live socket; `false` when none is open. */
    send(frame: BusClientFrameV3): boolean;
    /** The store refused a write with `code`: close the live socket 1011 and reconnect after a growing backoff, reading none of its later frames. */
    fail(code: string): void;
    /** The store took a new event: the fault is over. */
    recovered(): void;
    /** The store fault the link backs off for, or `null`. */
    storeFault(): StoreFault | null;
    /** Since when another machine has been taking this machine id's socket, or `null`. */
    contestedSince(): string | null;
    /** Milliseconds since the last server frame or pong when older than `livenessBoundMs`, else `null`. */
    staleMs(): number | null;
    /** Close 1000 and never reconnect. */
    stop(): Promise<void>;
    /** `connected` while a socket is open, `refused` after a 401/403 stopped the retries, `unsubscribed` after the hub removed this machine's row, else `connecting` (between attempts, or before the first). */
    state(): "connected" | "connecting" | "refused" | "unsubscribed";
    /** The refusal that stopped the retries, or `null`. */
    refusal(): HubRefusal | null;
    /** Hold the live socket until the hub closes it, then never reconnect; `stop()` at `deadlineMs`. */
    release(deadlineMs: number): Promise<"closed" | "deadline">;
}
/**
 * The hub socket, opened on a login or a bus lease.
 *
 * @pragma:calls
 *   calls: srn:entrypoint:olympus-gateway/bus
 *   gated_by:
 *     - srn:contract:olympus/object/token
 *     - srn:contract:olympus/object/bus-lease
 */
export declare function connectHub(options: ConnectHubOptions): HubLink;
