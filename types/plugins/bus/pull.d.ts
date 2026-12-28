/**
 * `eris bus pull`'s hub client: one `bus-wire@2` WebSocket to the gateway's connect
 * route, asked for a `replay` of the newest stored rows, closed again. It is a one-shot reader of
 * the hub's log under its own machine id (`pullMachineId`, `pull-<host>`), never the daemon's.
 *
 * Invariants:
 *  - It sends `replay` frames and nothing else (`PullFrame`): no ack, so no cursor moves. The hub
 *    registers the machine id on its first connect with its cursor at the head, and that cursor
 *    stays there.
 *  - It imports no daemon, singleton or store module and opens no local socket: it needs no
 *    `eris bus run`.
 *  - The token goes into the upgrade's `authorization` header and nowhere else.
 *  - Every server frame is `unknown` until `readFrame` decodes it as `BusServerFrame`, within
 *    `HUB_FRAME_MAX_BYTES`; one that does not is dropped.
 *  - It tries once. The scan is bounded: `PULL_SCAN_MAX` rows, one page request at a time; the last
 *    allowed page ends the run with the rows read, and a page that does not advance fails it. The deadline resets on every server frame and the
 *    socket closes on every exit path.
 */
import * as Result from "effect/Result";
import type { BusEnvelope } from "../../packages/bus-contract/src/index";
import type { BusClientFrame, BusMachineId } from "../../packages/bus-contract/src/index";
/** The most rows one pull scans: 20 pages of `BUS_REPLAY_PAGE`. */
export declare const PULL_SCAN_MAX: number;
/** How long the hub may stay silent before the pull gives up. */
export declare const PULL_DEADLINE_MS = 10000;
export declare const PULL_LIMIT_DEFAULT = 20;
export declare const PULL_LIMIT_MAX = 200;
/** The only frame pull sends. */
export type PullFrame = Extract<BusClientFrame, {
    readonly t: "replay";
}>;
export interface PulledEvent {
    readonly seq: number;
    readonly envelope: BusEnvelope;
}
export interface PullOk {
    readonly head: number;
    /** The log's floor from `hello`. */
    readonly floor: number;
    /** The seq the scan started after. */
    readonly from: number;
    readonly events: readonly PulledEvent[];
}
export type PullFailure = {
    readonly reason: "refused";
    readonly status: number;
} | {
    readonly reason: "invalid_url";
    readonly what: string;
} | {
    readonly reason: "unreachable" | "replaced" | "timeout" | "protocol";
};
export interface PullOptions {
    readonly url: string;
    readonly token: string;
    readonly machine: BusMachineId;
    /** Where the scan starts, given the log's head and floor: the highest seq to skip. */
    readonly after: (position: {
        readonly head: number;
        readonly floor: number;
    }) => number;
    readonly deadlineMs?: number | undefined;
}
export declare function pullFromHub(options: PullOptions): Promise<Result.Result<PullOk, PullFailure>>;
