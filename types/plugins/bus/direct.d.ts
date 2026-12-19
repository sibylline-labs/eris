/**
 * The direct sandbox transport: one `bus-wire@3` WebSocket from a
 * cloud sandbox straight to the gateway's connect route, authenticated by an `obl_` lease, with no
 * `eris bus run` daemon, no `bus.sock` and no `eris login`. A session attaches, subscribes and
 * publishes on it; the reconnecting socket is `connectHub`, shared with the daemon.
 *
 * Invariants:
 *  - The lease goes only to the host `ERIS_BUS_URL` names, over https (http only on a loopback host).
 *    A lease with no URL is refused before any socket opens, never sent to a default
 *    host, and an unrecognised `ERIS_BUS_DIRECT` is refused, not guessed.
 *  - The lease is the upgrade's `authorization` bearer and nowhere else: not the URL, not a log line,
 *    not an error. The machine id is `sbx-` plus the session id; nothing derived from the secret.
 *  - A publish is decoded as a `bus-channel@1` message and screened with `refuseSecretPrefixes` before
 *    any frame is built, so a credential-bearing body is never sent.
 *  - A publish while no socket is open is refused (`not_connected`), never queued: a reconnect cannot
 *    replay a stale publish id.
 *  - Every connect, first or after a drop, sends `session_attach` then `subscribe`, in that order; a
 *    lease socket gets no `hello`, so the reconnect backoff resets on open.
 */
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import { ErisError } from "@sibylline-labs/hera/cli";
import type { BusChannelMessage, BusSecretPrefix } from "../../packages/bus-contract/src/index";
import type { BusMachineId, BusWireV3ErrorCode } from "../../packages/bus-contract/src/index";
import type { ChannelEventFrame, ConnectHubOptions, HubLink, HubRefusal } from "./hub";
import type { BusLog } from "./log-events";
export declare const BUS_DIRECT_ENV = "ERIS_BUS_DIRECT";
export declare const BUS_LEASE_ENV = "ERIS_BUS_LEASE";
export declare const BUS_URL_ENV = "ERIS_BUS_URL";
/** The one lease a session holds and the origin it may be sent to. */
export interface DirectConfig {
    readonly url: string;
    readonly lease: string;
}
export type Transport = {
    readonly kind: "local";
} | {
    readonly kind: "direct";
} | {
    readonly kind: "refused";
    readonly value: string;
};
type Env = Readonly<Record<string, string | undefined>>;
/**
 * Which transport the environment selects. `ERIS_BUS_DIRECT=1` is direct and `0` is local. Unset or empty, it is
 * direct only when `ERIS_BUS_LEASE` is set and no daemon answers (`daemonAnswers`), else local. Any other value is refused.
 */
export declare function selectTransport(env: Env, daemonAnswers: boolean): Transport;
/** The refusal for an `ERIS_BUS_DIRECT` value that is neither `1` nor `0`. */
export declare function directEnvRefusal(): ErisError;
/** The lease and the origin to send it to, from `ERIS_BUS_LEASE` and `ERIS_BUS_URL`; nothing opens before both pass. */
export declare const directConfig: (env: Readonly<Record<string, string | undefined>>) => Effect.Effect<{
    url: string;
    lease: string;
}, ErisError, never>;
/** The session a direct socket speaks for (`bus-wire@3` `session_attach`). */
export interface DirectSession {
    readonly id: string;
    readonly runtime: "claude-code" | "opencode" | "sdk";
    readonly agent?: string;
    readonly repo?: string;
    readonly issue?: string;
    readonly lane?: string;
    readonly caller_session?: string | null;
}
export interface OpenDirectOptions {
    readonly config: DirectConfig;
    readonly session: DirectSession;
    /** Subjects or lease-covered patterns to subscribe (1 to `BUS_CHANNEL_SUBS_MAX`). */
    readonly patterns: readonly string[];
    readonly log: BusLog;
    readonly onChannelEvent?: (frame: ChannelEventFrame) => void;
    readonly onError?: (code: BusWireV3ErrorCode, ref?: string) => void;
    readonly backoff?: ConnectHubOptions["backoff"];
    readonly pingIntervalMs?: number;
    readonly livenessBoundMs?: number;
    readonly now?: () => number;
}
/** Why a message was refused before it left the machine. */
export type ScreenRefusal = {
    readonly reason: "bad_message";
} | {
    readonly reason: "secret_in_payload";
    readonly prefix: BusSecretPrefix | "mnd_" | "mct_";
};
export type PublishRefusal = ScreenRefusal | {
    readonly reason: "not_connected";
};
/**
 * The client-side screen every publish passes before it is sent (a direct socket's and `eris bus
 * send`'s): it decodes as a `bus-channel@1` message, and its body carries no `BUS_SECRET_PREFIXES`
 * token and no mandate handle or claim token. The hub screens again; this keeps a credential from leaving the machine at all.
 */
export declare function screenPublish(raw: unknown): Result.Result<BusChannelMessage, ScreenRefusal>;
export interface DirectLink {
    /** Send one message as this session; its id is the hub's dedupe key. Nothing is queued. */
    publish(message: unknown): Result.Result<{
        readonly id: string;
    }, PublishRefusal>;
    state(): ReturnType<HubLink["state"]>;
    refusal(): HubRefusal | null;
    /** `session_detach`, then close 1000; nothing reconnects after it. */
    stop(): Promise<void>;
}
/** The machine id a direct socket connects as: `sbx-` plus the session id, clipped to a `BusMachineId`. */
export declare function directMachineId(session: string): BusMachineId;
/**
 * Open the direct socket. `null` when the session or patterns do not decode as `bus-wire@3` frames
 * (nothing is opened). The socket then connects, and reconnects, until `stop()` or a terminal refusal.
 */
export declare function openDirect(options: OpenDirectOptions): DirectLink | null;
export {};
