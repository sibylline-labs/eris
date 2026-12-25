/**
 * The hub side of a keyed session: its event patterns and cursor mirrored to the hub, and the handoff
 * that moves it to another machine of the same member and back (`eris bus pause`, `eris bus resume`).
 * `run` (daemon.ts) owns the sockets and the log; this module decides what a session is owed.
 *
 * A session here is one whose local key is its bus session id (an OpenCode session). Its states:
 *   local   delivered here. A session that never left is delivered from the log.
 *   paused  delivered nowhere. Its user is moving it; the hub still lists it here until the new owner attaches.
 *   away    another machine holds it. Nothing is sent, stored or delivered for it.
 *
 * Invariants:
 *  - Any `session_attach` takes the session from its owner, so `attachable` is false while it is paused or
 *    away, whatever asks (a bind, an ack, a reconnect). Only `resume` changes that.
 *  - The hub's `session_handover` moves it to away. A daemon whose socket was down when it was sent learns
 *    it from the next roster: a paused session this connection did not attach and the hub lists is held elsewhere.
 *  - `event_ack` settles everything up to its seq and local acks come in any order, so the ack sent is the
 *    highest seq with no unsettled event below it. An event is settled when the session handled it, its
 *    filter drops it, none of its subjects select it, or it is older than every pattern that selects it.
 *  - A session that has been away is driven: only the hub knows what the other owner acked, so only what
 *    arrives as `session_event` is delivered. A stored match that did not is settled by the hub, and a
 *    later `session_event` for it reopens it, so neither frame has to come first.
 *  - Patterns go to the hub with `from_now` the first time and never again: a second one would move the cursor.
 *  - The owed set is per connection: the hub re-sends what was not acked after each attach.
 *  - A pause whose mover died ends after `PAUSE_MAX_MS`, but only while this connection has held the
 *    session throughout. After a lost connection another machine may hold it.
 */
import type { BusClientFrameV3, BusEnvelope } from "../../packages/bus-contract/src/index";
import type { SessionTable } from "./daemon";
import type { SessionEventFrame } from "./hub";
import type { SessionRef } from "./local-wire";
import type { BusLog } from "./log-events";
import type { BusStore, HandoffState } from "./store";
/** How long a pause waits for another machine to take the session. */
export declare const PAUSE_MAX_MS: number;
export interface SessionSyncOptions<C> {
    readonly store: BusStore;
    readonly sessions: SessionTable<C>;
    readonly log: BusLog;
    readonly send: (frame: BusClientFrameV3) => boolean;
    /** The local session under `session`'s key, attached or kept in the store; null when neither. */
    readonly refOf: (session: string) => SessionRef | null;
    /** Whether the session has a live channel binding to attach. */
    readonly bound: (session: string) => boolean;
    /** Attach the session's binding on the hub now. */
    readonly attach: (session: string) => void;
    /** Deliver what the local session was not sent while it was paused. */
    readonly catchUp: (session: string, ref: SessionRef) => void;
    /** The log cursor: no `event` frame at or below it is read again. */
    readonly logCursor: () => number;
    readonly push: (conn: C, seq: number, envelope: BusEnvelope) => void;
    readonly now: () => Date;
    readonly pauseMaxMs?: number | undefined;
}
export interface SessionSync {
    state(session: string): HandoffState;
    /** Whether a `session_attach` may be sent for the session. */
    attachable(session: string): boolean;
    /** Whether the log path must leave `ref` alone: it is paused, away or driven. */
    quiet(ref: SessionRef): boolean;
    /** A hub connection opened: nothing is attached on it yet. */
    opened(): void;
    /** This connection attached the session. */
    attached(session: string): void;
    /** Bring the hub's patterns and filter for `ref`'s session in line with the local ones. */
    mirror(ref: SessionRef): void;
    /** Drop patterns a driven session may hold only on the hub; all of them when `patterns` is undefined. */
    dropOnHub(ref: SessionRef, patterns?: readonly string[]): void;
    /** `ref` attached locally: settle what the hub does not owe it, then deliver what it does. */
    reattached(ref: SessionRef): void;
    /** The log stored `seq` and dispatched it. */
    stored(seq: number, envelope: BusEnvelope): void;
    /** Send the hub the session's event ack when it moved. */
    settle(ref: SessionRef): void;
    onSessionEvent(frame: SessionEventFrame): void;
    onHandover(session: string): void;
    onRoster(listed: ReadonlySet<string>): void;
    pause(session: string): HandoffState;
    resume(session: string): HandoffState;
    stop(): void;
}
export declare function createSessionSync<C>(options: SessionSyncOptions<C>): SessionSync;
