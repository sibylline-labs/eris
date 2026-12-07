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
import { readEnv } from "../../src/cli/gateway";
import { ErisError, fn } from "@sibylline-labs/hera/cli";
import { bearerOriginProblem } from "../../src/cli/gateway";
import { decodeBusChannelMessage, parseLease, refuseSecretPrefixes } from "eris/bus-contract";
import type { BusChannelMessage, BusSecretPrefix } from "eris/bus-contract";
import { decodeBusClientFrameV3 } from "eris/bus-contract";
import type { BusChannelClientFrame, BusMachineId, BusWireV3ErrorCode } from "eris/bus-contract";
import { connectHub } from "./hub";
import type { ChannelEventFrame, ConnectHubOptions, HubLink, HubRefusal } from "./hub";
import type { BusLog } from "./log-events";

export const BUS_DIRECT_ENV = "ERIS_BUS_DIRECT";
export const BUS_LEASE_ENV = "ERIS_BUS_LEASE";
export const BUS_URL_ENV = "ERIS_BUS_URL";

/** The one lease a session holds and the origin it may be sent to. */
export interface DirectConfig {
  readonly url: string;
  readonly lease: string;
}

export type Transport = { readonly kind: "local" } | { readonly kind: "direct" } | { readonly kind: "refused"; readonly value: string };

type Env = Readonly<Record<string, string | undefined>>;

/**
 * Which transport the environment selects. `ERIS_BUS_DIRECT=1` is direct and `0` is local. Unset or empty, it is
 * direct only when `ERIS_BUS_LEASE` is set and no daemon answers (`daemonAnswers`), else local. Any other value is refused.
 */
export function selectTransport(env: Env, daemonAnswers: boolean): Transport {
  const raw = readEnv(env, BUS_DIRECT_ENV);
  if (raw === "1") return { kind: "direct" };
  if (raw === "0") return { kind: "local" };
  if (raw !== undefined && raw !== "") return { kind: "refused", value: raw };
  const lease = readEnv(env, BUS_LEASE_ENV);
  return lease !== undefined && lease !== "" && !daemonAnswers ? { kind: "direct" } : { kind: "local" };
}

const docs = (slug: string) => `docs/ERRORS.md#${slug}`;

/** The refusal for an `ERIS_BUS_DIRECT` value that is neither `1` nor `0`. */
export function directEnvRefusal(): ErisError {
  return ErisError.precondition("bus-direct-env-invalid", {
    what: `${BUS_DIRECT_ENV} is neither 1 nor 0`,
    fix: `Set ${BUS_DIRECT_ENV}=1 to connect straight to the gateway with a lease, or 0 (or unset it) to use the local bus daemon.`,
    docs: docs("bus-direct-env-invalid"),
  });
}

/** The lease and the origin to send it to, from `ERIS_BUS_LEASE` and `ERIS_BUS_URL`; nothing opens before both pass. */
export const directConfig = fn("BusDirect.config")(function* (env: Env) {
  const lease = readEnv(env, BUS_LEASE_ENV);
  if (lease === undefined || lease === "" || parseLease(lease) === null) {
    return yield* ErisError.precondition("bus-lease-invalid", {
      what: `${BUS_LEASE_ENV} ${lease === undefined || lease === "" ? "is not set" : "is not an obl_ lease"}`,
      fix: `Mint one with 'eris bus lease --subscribe <pattern>' and export it as ${BUS_LEASE_ENV}.`,
      docs: docs("bus-lease-invalid"),
    });
  }
  const url = readEnv(env, BUS_URL_ENV);
  if (url === undefined || url === "") {
    return yield* ErisError.precondition("bus-direct-url-required", {
      what: `${BUS_LEASE_ENV} is set but ${BUS_URL_ENV} is not, so the lease is not sent anywhere`,
      fix: `Set ${BUS_URL_ENV} to the gateway's https URL the lease was minted against.`,
      docs: docs("bus-direct-url-required"),
    });
  }
  const insecure = bearerOriginProblem(url, BUS_URL_ENV);
  if (insecure !== null) {
    return yield* ErisError.precondition("bus-direct-url-required", {
      what: insecure.replace("the token is not sent", "the lease is not sent"),
      fix: `Set ${BUS_URL_ENV} to the gateway's https URL (http only for localhost, 127.0.0.1 or [::1]).`,
      docs: docs("bus-direct-url-required"),
    });
  }
  return { url, lease } satisfies DirectConfig;
});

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
export type ScreenRefusal = { readonly reason: "bad_message" } | { readonly reason: "secret_in_payload"; readonly prefix: BusSecretPrefix | "mnd_" | "mct_" };

export type PublishRefusal = ScreenRefusal | { readonly reason: "not_connected" };

/**
 * The client-side screen every publish passes before it is sent (a direct socket's and `eris bus
 * send`'s): it decodes as a `bus-channel@1` message, and its body carries no `BUS_SECRET_PREFIXES`
 * token and no mandate handle or claim token. The hub screens again; this keeps a credential from leaving the machine at all.
 */
export function screenPublish(raw: unknown): Result.Result<BusChannelMessage, ScreenRefusal> {
  const message: Result.Result<BusChannelMessage, unknown> = decodeBusChannelMessage(raw);
  if (Result.isFailure(message)) return Result.fail({ reason: "bad_message" });
  const verdict = refuseSecretPrefixes(message.success.body);
  if (!verdict.ok) return Result.fail({ reason: "secret_in_payload", prefix: verdict.prefix });
  const mandate = /(?:^|[^A-Za-z0-9])(mnd_|mct_)[A-Za-z0-9_-]{8,}/.exec(message.success.body);
  if (mandate !== null) return Result.fail({ reason: "secret_in_payload", prefix: mandate[1] as "mnd_" | "mct_" });
  return Result.succeed(message.success);
}

export interface DirectLink {
  /** Send one message as this session; its id is the hub's dedupe key. Nothing is queued. */
  publish(message: unknown): Result.Result<{ readonly id: string }, PublishRefusal>;
  state(): ReturnType<HubLink["state"]>;
  refusal(): HubRefusal | null;
  /** `session_detach`, then close 1000; nothing reconnects after it. */
  stop(): Promise<void>;
}

/** The machine id a direct socket connects as: `sbx-` plus the session id, clipped to a `BusMachineId`. */
export function directMachineId(session: string): BusMachineId {
  return `sbx-${session}`.slice(0, 64);
}

/** The frames a connect sends first, decoded under the hub's strict decoder, or `null` when one is malformed. */
function openingFrames(session: DirectSession, patterns: readonly string[]): readonly BusChannelClientFrame[] | null {
  const attach = {
    t: "session_attach",
    session: session.id,
    runtime: session.runtime,
    ...(session.agent === undefined ? {} : { agent: session.agent }),
    ...(session.repo === undefined ? {} : { repo: session.repo }),
    ...(session.issue === undefined ? {} : { issue: session.issue }),
    ...(session.lane === undefined ? {} : { lane: session.lane }),
    ...(session.caller_session === undefined ? {} : { caller_session: session.caller_session }),
  };
  const subscribe = { t: "subscribe", session: session.id, patterns: [...patterns] };
  const frames: BusChannelClientFrame[] = [];
  for (const raw of [attach, subscribe]) {
    const decoded = decodeBusClientFrameV3(raw);
    if (Result.isFailure(decoded)) return null;
    frames.push(decoded.success as BusChannelClientFrame);
  }
  return frames;
}

/**
 * Open the direct socket. `null` when the session or patterns do not decode as `bus-wire@3` frames
 * (nothing is opened). The socket then connects, and reconnects, until `stop()` or a terminal refusal.
 */
// bearer upgrade, decoded frames, capped-backoff reconnect
export function openDirect(options: OpenDirectOptions): DirectLink | null {
  const opening = openingFrames(options.session, options.patterns);
  if (opening === null) return null;
  const sessionId = options.session.id;
  const hub = connectHub({
    url: options.config.url,
    token: options.config.lease,
    machine: directMachineId(sessionId),
    log: options.log,
    backoff: options.backoff,
    pingIntervalMs: options.pingIntervalMs,
    livenessBoundMs: options.livenessBoundMs,
    now: options.now,
    backoffResetOn: "open",
    onOpen: (link) => {
      for (const frame of opening) link.send(frame);
    },
    ...(options.onChannelEvent === undefined ? {} : { onChannelEvent: options.onChannelEvent }),
    onError: (code, ref) => {
      options.log.warn("bus.hub_error", { code });
      options.onError?.(code, ref);
    },
  });
  return {
    publish(raw) {
      const message = screenPublish(raw);
      if (Result.isFailure(message)) return Result.fail(message.failure);
      const id = crypto.randomUUID();
      return hub.send({ t: "publish", id, session: sessionId, message: message.success })
        ? Result.succeed({ id })
        : Result.fail({ reason: "not_connected" });
    },
    state: () => hub.state(),
    refusal: () => hub.refusal(),
    async stop() {
      hub.send({ t: "session_detach", session: sessionId });
      await hub.stop();
    },
  };
}
