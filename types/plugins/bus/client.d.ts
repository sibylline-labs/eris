/**
 * The local side of `bus.sock`: one-shot requests (`eris bus subscribe`, `eris bus ack`)
 * and the long-lived session attach the Claude Code channel server holds.
 *
 * Invariants:
 *  - Every reply line is `unknown` until `decodeLocalReply` accepts it; a reply
 *    that does not decode, or a partial line past `LOCAL_REPLY_MAX`, fails the request.
 *  - A one-shot request writes one line and settles on the first line back, the deadline, or the
 *    socket closing, whichever comes first, and closes the socket when it settles.
 *  - A session is attached only once the daemon answers `attached`; after that its events end when
 *    the daemon closes the connection (a re-attach of the PID elsewhere, or `bus run` stopping).
 *  - A session holds at most `BUFFERED_MAX` events its consumer has not taken; one more closes it,
 *    as the daemon drops a session past its backlog: nothing grows without bound.
 */
import * as Result from "effect/Result";
import type { LocalChannelFrame, LocalErrorCode, LocalEvent, LocalReply, LocalRequest } from "./local-wire";
/** How long a one-shot request (or a session's attach) waits for its answer. */
export declare const REQUEST_DEADLINE_MS = 5000;
/** The most pushed events a session holds for a consumer that has not taken them. */
export declare const BUFFERED_MAX = 4096;
/** Why a request or an attach did not get its answer. `not_running`: nothing listens on the path. */
export type BusClientFailure = {
    readonly reason: "not_running" | "timeout" | "closed" | "bad_reply";
} | {
    readonly reason: "refused";
    readonly code: LocalErrorCode;
};
export interface BusSession {
    readonly pid: number;
    /** The key it attached under; absent for a keyless session. */
    readonly sessionKey?: string;
    /** Every event the daemon pushes to this session, in order; one consumer. Ends on close. */
    readonly events: AsyncIterable<LocalEvent>;
    /** Settles when the connection closes, from either side. */
    readonly closed: Promise<void>;
    close(): void;
}
export declare function requestBus(sockPath: string, request: LocalRequest, deadlineMs?: number, replyMax?: number): Promise<Result.Result<LocalReply, BusClientFailure>>;
/**
 * Attach as `pid`'s session (under `sessionKey` when given); its events arrive on `events` until either side closes.
 * A `channel_event` the daemon pushes (the session was bound with its ancestry) goes to `onChannelFrame`, in order.
 */
export declare function attachSession(sockPath: string, pid: number, deadlineMs?: number, sessionKey?: string, bufferedMax?: number, onChannelFrame?: (frame: LocalChannelFrame) => void): Promise<Result.Result<BusSession, BusClientFailure>>;
