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

import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { HeraHttp, HeraHttpError, RateLimitedError } from "@sibylline-labs/hera/cli";
import { HeraSchema } from "@sibylline-labs/hera/core";
import { bearerOriginProblem, loginUrlRefused } from "../../src/cli/gateway";
import type { BusEnvelope } from "eris/bus-contract";
import {
  BUS_CONNECT_PATH,
  BUS_EPHEMERAL_QUERY,
  BUS_MACHINE_QUERY,
  BusServerFrameV3,
} from "eris/bus-contract";
import type { BusClientFrameV3, BusMachineId, BusWireV3ErrorCode } from "eris/bus-contract";
import type { BusLog } from "./log-events";

/**
 * The largest server frame read, in UTF-8 bytes. An envelope is about 5.5 KB at most; the largest
 * frame is a full `roster` (`BUS_ROSTER_MAX` sessions, about 180 KB at the contract's widest fields,
 * a test pins the arithmetic).
 */
export const HUB_FRAME_MAX_BYTES = 256 * 1024;

/** How often an open hub socket sends an RFC 6455 ping frame. */
export const HUB_PING_INTERVAL_MS = 20_000;
/** How long the hub link may go without a server frame or pong before it is treated as dead. */
export const HUB_LIVENESS_BOUND_MS = 45_000;

const BACKOFF_BASE_MS = 1000;
/** The longest reconnect wait; `eris bus channel` also reads it as a session's settle time. */
export const BACKOFF_CAP_MS = 30_000;
const BACKOFF_JITTER = 0.2;
/** How long `stop()` waits for the close handshake before it gives up on it. */
const STOP_GRACE_MS = 1000;

/** A refusal that no retry with the same token can cure. */
const TERMINAL_REFUSALS: ReadonlySet<number> = new Set([401, 403]);
/** How long the refusal probe may take before the attempt is treated as unreachable. */
const PROBE_TIMEOUT_MS = 5000;
/** The most of a refusal body read: a problem+json is a few hundred bytes. */
const PROBE_MAX_BYTES = 4096;

/** The close the hub sends a socket whose machine row was removed (`DELETE /v1/bus/machines/<machine>`). */
export const HUB_UNSUBSCRIBED_CLOSE = { code: 1000, reason: "unsubscribed" } as const;
/** What an operator does once the hub removed this machine's row. */
export const HUB_UNSUBSCRIBED_FIX = "eris bus run --replace";

/** The close the hub sends a socket when another connection takes its machine id. */
const HUB_REPLACED_CLOSE = { code: 1000, reason: "replaced" } as const;
/** This many replaced sockets within `REPLACED_WINDOW_MS` mean another machine uses this machine id. */
const REPLACED_LIMIT = 3;
const REPLACED_WINDOW_MS = 60_000;
/** How long a socket holds before a fault is over: twice the longest wait, so a peer waiting its turn never looks like health. */
export const HUB_SETTLED_MS = 2 * BACKOFF_CAP_MS;
/** What an operator does when two machines share a machine id; `eris bus status` and `bus.hub_contested` carry it. */
export const HUB_CONTESTED_FIX = "on the machine that was copied or restored from the other: eris bus run --new-machine-id --detach";
/** The `docs/ERRORS.md` heading for a machine id two machines use. */
export const HUB_CONTESTED_SLUG = "bus-machine-duplicate";

/** What an operator does about a refused hub token; `eris bus status` and `bus.hub_refused` carry it. */
export const HUB_REFUSED_FIX = "re-run eris login, then eris bus run --replace";
/** The `docs/ERRORS.md` heading for a hub that refused the token. */
export const HUB_REFUSED_SLUG = "bus-hub-refused";

const CLOSE_NORMAL = 1000;
const CLOSE_INTERNAL = 1011;

/** Tolerant (an added optional field is stripped) and value-stripping: a refused frame's issues never carry its content. */
const decodeServerFrame = HeraSchema.decodeResult(BusServerFrameV3);

/** A problem+json `code` the logs may carry: a short stable identifier, never free text. */
const ProblemCode = Schema.Struct({ code: Schema.String.check(Schema.isPattern(/^[a-z0-9_.-]{1,64}$/)) });
const decodeProblemCode = HeraSchema.decodeResult(ProblemCode);

/** What a refused upgrade answered: its HTTP status and, when the body was problem+json, its `code`. */
export interface HubAnswer {
  readonly status: number;
  readonly code?: string;
}

/** A hub that refused the token for good: the answer and when it was seen. */
export interface HubRefusal extends HubAnswer {
  readonly at: string;
}

// consumer-side read of an upstream problem+json `code`
/** The problem `code` of a refusal body, or `undefined` when it is not problem+json with a stable code. */
export function problemCode(body: string | undefined): string | undefined {
  if (body === undefined) return undefined;
  let raw: unknown;
  try {
    raw = JSON.parse(body);
  } catch {
    return undefined;
  }
  const decoded = decodeProblemCode(raw);
  return Result.isSuccess(decoded) ? decoded.success.code : undefined;
}

/** The WebSocket base of a login URL: `https:` → `wss:`, `http:` → `ws:`, no trailing `/`. */
// bearer upgrade, decoded frames, capped-backoff reconnect
export function wsUrl(url: string): string {
  return url.replace(/^https:/i, "wss:").replace(/^http:/i, "ws:").replace(/\/+$/, "");
}

/**
 * Where `machine` connects for a login URL. `ephemeral` marks a one-shot connection (`bus pull`, the
 * doctor probe) that the hub must not record as a subscriber row; the daemon never sets it.
 */
export function connectUrl(url: string, machine: string, opts: { readonly ephemeral?: boolean } = {}): string {
  return `${wsUrl(url)}${BUS_CONNECT_PATH}?${BUS_MACHINE_QUERY}=${encodeURIComponent(machine)}${opts.ephemeral === true ? `&${BUS_EPHEMERAL_QUERY}=1` : ""}`;
}

/** The HTTP form of `connectUrl`, which the refusal probe GETs. */
function probeUrl(url: string, machine: string): string {
  return `${url.replace(/\/+$/, "")}${BUS_CONNECT_PATH}?${BUS_MACHINE_QUERY}=${encodeURIComponent(machine)}`;
}

/** The wait before reconnect `attempt` (0-based): 1 s doubling, ±20 % jitter, never over 30 s. */
export function backoffMs(attempt: number, random: () => number = Math.random): number {
  const base = Math.min(BACKOFF_CAP_MS, BACKOFF_BASE_MS * 2 ** Math.max(0, attempt));
  return Math.min(BACKOFF_CAP_MS, base * (1 - BACKOFF_JITTER + 2 * BACKOFF_JITTER * random()));
}

/** A `replayed` frame: the end of one replay page. */
export type ReplayedFrame = Omit<Extract<BusServerFrameV3, { readonly t: "replayed" }>, "t">;

/**
 * What a hub socket's frames reach. A frame that decoded but has no handler here is dropped without a
 * `bus.frame_refused` line: this client does not consume it (a lease socket gets no `hello`, `event`,
 * `replayed` or `acked`; the daemon consumes no `channel_event`, and keeps only the last `roster`).
 */
export interface HubHandlers {
  readonly onHello?: (position: { readonly seq_head: number; readonly cursor: number; readonly floor: number }) => void;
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
export type ChannelEventFrame = Omit<Extract<BusServerFrameV3, { readonly t: "channel_event" }>, "t">;
/** A `session_event` frame without its tag. */
export type SessionEventFrame = Omit<Extract<BusServerFrameV3, { readonly t: "session_event" }>, "t">;
/** A `session_handover` frame without its tag. */
export type SessionHandoverFrame = Omit<Extract<BusServerFrameV3, { readonly t: "session_handover" }>, "t">;
/** A `published` frame without its tag. */
export type PublishedFrame = Omit<Extract<BusServerFrameV3, { readonly t: "published" }>, "t">;
/** A `roster` frame without its tag. */
export type RosterFrame = Omit<Extract<BusServerFrameV3, { readonly t: "roster" }>, "t">;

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

interface LiveWebSocket extends WebSocket {
  ping(): void;
  terminate(): void;
}

/** Bun's client takes upgrade headers and exposes `ping`/`terminate`; the DOM constructor type in this tsconfig does not say so. */
const BunWebSocket = WebSocket as unknown as new (url: string, options: Bun.WebSocketOptions) => LiveWebSocket;

type Refusal = "binary" | "oversize" | "not_json" | "schema";

/** The seq an undecodable frame names, when it names one, for the refusal line. */
function claimedSeq(raw: unknown): number | undefined {
  if (typeof raw !== "object" || raw === null || !("seq" in raw)) return undefined;
  const seq = raw.seq;
  return typeof seq === "number" && Number.isSafeInteger(seq) && seq > 0 ? seq : undefined;
}

function readFrame(data: unknown): Result.Result<BusServerFrameV3, { readonly reason: Refusal; readonly seq?: number }> {
  if (typeof data !== "string") return Result.fail({ reason: "binary" });
  if (data.length > HUB_FRAME_MAX_BYTES || Buffer.byteLength(data, "utf8") > HUB_FRAME_MAX_BYTES) {
    return Result.fail({ reason: "oversize" });
  }
  let raw: unknown;
  try {
    raw = JSON.parse(data);
  } catch {
    return Result.fail({ reason: "not_json" });
  }
  const frame = decodeServerFrame(raw);
  if (Result.isSuccess(frame)) return Result.succeed(frame.success);
  const seq = claimedSeq(raw);
  return Result.fail(seq === undefined ? { reason: "schema" } : { reason: "schema", seq });
}

// HTTP status and problem code of a refused WebSocket upgrade
/** One GET of the connect URL as an upgrade request: the refusal's status and code, or `null` when it was not refused or nothing answered. */
function probeRefusal(options: ConnectHubOptions, signal: AbortSignal): Promise<HubAnswer | null> {
  const request = HeraHttp.get(probeUrl(options.url, options.machine), {
    headers: { authorization: `Bearer ${options.token}`, upgrade: "websocket", connection: "Upgrade" },
    timeoutMs: PROBE_TIMEOUT_MS,
    maxBytes: PROBE_MAX_BYTES,
    redirect: "manual",
  });
  return Effect.runPromise(
    Effect.match(request, {
      onSuccess: (): HubAnswer | null => null,
      onFailure: (err): HubAnswer | null => {
        if (!RateLimitedError.is(err) && !(HeraHttpError.is(err) && (err.reason === "HttpStatusError" || err.reason === "RedirectRefused"))) return null;
        if (err.status === undefined) return null;
        const code = problemCode(err.body);
        return code === undefined ? { status: err.status } : { status: err.status, code };
      },
    }),
    { signal },
  ).catch(() => null);
}

// bearer upgrade, decoded frames, capped-backoff reconnect
/**
 * The hub socket, opened on a login or a bus lease.
 *
 * @pragma:calls
 *   calls: srn:entrypoint:olympus-gateway/bus
 *   gated_by:
 *     - srn:contract:olympus/object/token
 *     - srn:contract:olympus/object/bus-lease
 */
export function connectHub(options: ConnectHubOptions): HubLink {
  const originProblem = bearerOriginProblem(options.url, "the bus hub URL");
  if (originProblem !== null) throw loginUrlRefused(originProblem);
  const { log } = options;
  const backoff = options.backoff ?? ((attempt: number) => backoffMs(attempt));
  const pingIntervalMs = options.pingIntervalMs ?? HUB_PING_INTERVAL_MS;
  const livenessBoundMs = options.livenessBoundMs ?? HUB_LIVENESS_BOUND_MS;
  const now = options.now ?? Date.now;
  const resetOn = options.backoffResetOn ?? "hello";
  const settleMs = options.settleMs ?? HUB_SETTLED_MS;
  const startedAt = now();
  let fault: StoreFault | null = null;
  let contested: string | null = null;
  let replacedAt: number[] = [];
  let lastFrameAt: number | null = null;
  let live: LiveWebSocket | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let clearSocketTimers: (() => void) | null = null;
  let attempt = 0;
  let stopped = false;
  let refused: HubRefusal | null = null;
  let unsubscribed = false;
  let probe: AbortController | null = null;
  let onStopped: (() => void) | null = null;
  let onReleased: (() => void) | null = null;

  /** Count a replaced socket; the one that reaches the limit marks the machine id contested. */
  const noteReplaced = (): void => {
    const at = now();
    replacedAt = [...replacedAt.filter((t) => at - t < REPLACED_WINDOW_MS), at];
    if (contested !== null || replacedAt.length < REPLACED_LIMIT) return;
    contested = new Date(at).toISOString();
    log.warn("bus.hub_contested", { replaced: replacedAt.length, window_ms: REPLACED_WINDOW_MS, fix: HUB_CONTESTED_FIX });
  };

  /** Handle one frame; `proven` runs when it proves the connection. */
  const receive = (data: unknown, proven: () => void): void => {
    const read = readFrame(data);
    if (Result.isFailure(read)) {
      log.warn("bus.frame_refused", { ...read.failure });
      return;
    }
    const frame = read.success;
    switch (frame.t) {
      case "hello":
        if (resetOn === "hello") proven();
        options.onHello?.({ seq_head: frame.seq_head, cursor: frame.cursor, floor: frame.floor });
        return;
      case "replayed":
        options.onReplayed?.({ through: frame.through, floor: frame.floor, more: frame.more });
        return;
      case "event":
        options.onEvent?.(frame.seq, frame.envelope);
        return;
      case "acked":
        options.onAcked?.(frame.cursor);
        return;
      case "error":
        options.onError?.(frame.code, frame.ref);
        return;
      case "channel_event": {
        const { t: _t, ...rest } = frame;
        options.onChannelEvent?.(rest);
        return;
      }
      case "published": {
        const { t: _t, ...rest } = frame;
        options.onPublished?.(rest);
        return;
      }
      case "roster": {
        const { t: _t, ...rest } = frame;
        options.onRoster?.(rest);
        return;
      }
      case "session_event": {
        const { t: _t, ...rest } = frame;
        options.onSessionEvent?.(rest);
        return;
      }
      case "session_handover": {
        const { t: _t, ...rest } = frame;
        options.onSessionHandover?.(rest);
        return;
      }
    }
  };

  const open = (): void => {
    timer = null;
    const url = connectUrl(options.url, options.machine);
    const proxy = url.startsWith("wss:") ? (process.env.https_proxy ?? process.env.HTTPS_PROXY) : undefined;
    const ws = new BunWebSocket(url, {
      headers: { authorization: `Bearer ${options.token}` },
      ...(proxy ? { proxy } : {}),
    });
    live = ws;
    let opened = false;
    let evicted = false;
    let lastActivityAt = now();
    let pingTimer: ReturnType<typeof setInterval> | null = null;
    let livenessTimer: ReturnType<typeof setTimeout> | null = null;
    let settleTimer: ReturnType<typeof setTimeout> | null = null;

    const stopTimers = (): void => {
      if (settleTimer !== null) {
        clearTimeout(settleTimer);
        settleTimer = null;
      }
      if (pingTimer !== null) {
        clearInterval(pingTimer);
        pingTimer = null;
      }
      if (livenessTimer !== null) {
        clearTimeout(livenessTimer);
        livenessTimer = null;
      }
      options.onDisconnect?.();
    };
    clearSocketTimers = stopTimers;

    /** The connection is up: reset the backoff, or, at fault, only once this socket has held for `settleMs`. */
    const proven = (): void => {
      if (fault === null && contested === null) {
        attempt = 0;
        return;
      }
      settleTimer ??= setTimeout(() => {
        settleTimer = null;
        if (live !== ws || evicted) return;
        if (fault !== null || contested !== null) log.info("bus.hub_settled", {});
        fault = null;
        contested = null;
        replacedAt = [];
        attempt = 0;
      }, settleMs);
    };

    const armLiveness = (): void => {
      if (livenessTimer !== null) clearTimeout(livenessTimer);
      livenessTimer = setTimeout(() => {
        livenessTimer = null;
        if (evicted || stopped || live !== ws) return;
        evicted = true;
        live = null;
        stopTimers();
        if (clearSocketTimers === stopTimers) clearSocketTimers = null;
        if (onReleased !== null) {
          // Released: a silent socket is as good as closed, and nothing reconnects after a release.
          stopped = true;
          try {
            ws.terminate();
          } catch {
            // already closed
          }
          onReleased();
          return;
        }
        const delay = backoff(attempt);
        const silentMs = Math.max(0, now() - lastActivityAt);
        log.warn("bus.hub_lost", { silent_ms: Math.round(silentMs), attempt, retry_ms: Math.round(delay) });
        attempt += 1;
        timer = setTimeout(open, delay);
        try {
          ws.terminate();
        } catch {
          // already closed
        }
      }, livenessBoundMs);
    };

    armLiveness();
    pingTimer = setInterval(() => {
      if (live !== ws || evicted || ws.readyState !== WebSocket.OPEN) return;
      try {
        ws.ping();
      } catch {
        // livenessTimer handles a dead socket
      }
    }, pingIntervalMs);

    ws.onopen = () => {
      if (live !== ws || evicted) return;
      opened = true;
      if (resetOn === "open") proven();
      lastActivityAt = now();
      armLiveness();
      options.onOpen?.(link);
    };
    ws.addEventListener("pong", () => {
      if (live !== ws || evicted) return;
      const t = now();
      lastFrameAt = t;
      lastActivityAt = t;
      armLiveness();
    });
    ws.onmessage = (event) => {
      if (live !== ws || evicted) return;
      const t = now();
      lastFrameAt = t;
      lastActivityAt = t;
      armLiveness();
      receive(event.data, proven);
    };
    ws.onclose = (event) => {
      stopTimers();
      if (clearSocketTimers === stopTimers) clearSocketTimers = null;
      if (evicted) return;
      if (live === ws) live = null;
      if (onReleased !== null) {
        stopped = true;
        onReleased();
        return;
      }
      if (stopped) {
        onStopped?.();
        return;
      }
      if (opened && event.code === HUB_UNSUBSCRIBED_CLOSE.code && event.reason === HUB_UNSUBSCRIBED_CLOSE.reason) {
        stopped = true;
        unsubscribed = true;
        log.warn("bus.hub_unsubscribed", { fix: HUB_UNSUBSCRIBED_FIX });
        return;
      }
      if (opened && event.code === HUB_REPLACED_CLOSE.code && event.reason === HUB_REPLACED_CLOSE.reason) noteReplaced();
      const delay = backoff(attempt);
      if (opened) {
        log.warn("bus.disconnected", { code: event.code, attempt, retry_ms: Math.round(delay) });
        attempt += 1;
        timer = setTimeout(open, delay);
        return;
      }
      // A socket that never opened is a refused upgrade (401/403/402/429 from the gateway) or an
      // unreachable host; the runtime exposes no status for either, so one probe asks the gateway.
      const controller = new AbortController();
      probe = controller;
      void probeRefusal(options, controller.signal).then((answer) => {
        if (probe === controller) probe = null;
        if (stopped || controller.signal.aborted) return;
        if (answer !== null && TERMINAL_REFUSALS.has(answer.status)) {
          refused = { ...answer, at: new Date(now()).toISOString() };
          log.warn("bus.hub_refused", {
            status: answer.status,
            ...(answer.code === undefined ? {} : { problem_code: answer.code }),
            attempt,
            fix: HUB_REFUSED_FIX,
          });
          return;
        }
        log.warn("bus.connect_failed", {
          code: event.code,
          attempt,
          retry_ms: Math.round(delay),
          ...(answer === null ? {} : { status: answer.status }),
          ...(answer?.code === undefined ? {} : { problem_code: answer.code }),
        });
        attempt += 1;
        timer = setTimeout(open, delay);
      });
    };
  };

  open();

  /** Send one client frame on the live socket; `false` when none is open. */
  const send = (frame: BusClientFrameV3): boolean => {
    if (live === null || live.readyState !== WebSocket.OPEN) return false;
    live.send(JSON.stringify(frame));
    return true;
  };

  const link: HubLink = {
    state() {
      if (refused !== null) return "refused";
      if (unsubscribed) return "unsubscribed";
      return live !== null && live.readyState === WebSocket.OPEN ? "connected" : "connecting";
    },

    refusal() {
      return refused;
    },

    ack(seq) {
      return send({ t: "ack", seq });
    },

    replay(after) {
      return send({ t: "replay", after });
    },

    send,

    fail(code) {
      fault = { code, since: fault?.since ?? new Date(now()).toISOString() };
      const ws = live;
      if (ws === null) return;
      live = null;
      clearSocketTimers?.();
      clearSocketTimers = null;
      ws.close(CLOSE_INTERNAL, "store write failed");
      const grace = setTimeout(() => {
        try {
          ws.terminate();
        } catch {
          // already closed
        }
      }, STOP_GRACE_MS);
      grace.unref?.();
    },

    recovered() {
      if (fault === null) return;
      fault = null;
      if (contested === null) attempt = 0;
    },

    storeFault() {
      return fault;
    },

    contestedSince() {
      return contested;
    },

    staleMs() {
      const age = now() - (lastFrameAt ?? startedAt);
      return age > livenessBoundMs ? Math.max(1, Math.round(age)) : null;
    },

    // bearer upgrade, decoded frames, capped-backoff reconnect
    release(deadlineMs) {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      const ws = live;
      if (stopped || ws === null || ws.readyState === WebSocket.CLOSED) {
        stopped = true;
        return Promise.resolve("closed" as const);
      }
      return new Promise((resolve) => {
        const deadline = setTimeout(() => {
          onReleased = null;
          void link.stop().then(() => resolve("deadline"));
        }, deadlineMs);
        onReleased = () => {
          clearTimeout(deadline);
          onReleased = null;
          resolve("closed");
        };
      });
    },

    // bearer upgrade, decoded frames, capped-backoff reconnect
    stop() {
      stopped = true;
      probe?.abort();
      probe = null;
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      clearSocketTimers?.();
      clearSocketTimers = null;
      const ws = live;
      live = null;
      if (ws === null || ws.readyState === WebSocket.CLOSED) return Promise.resolve();
      return new Promise<void>((resolve) => {
        const grace = setTimeout(() => {
          try {
            ws.terminate();
          } catch {
            // already closed
          }
          resolve();
        }, STOP_GRACE_MS);
        onStopped = () => {
          clearTimeout(grace);
          resolve();
        };
        ws.close(CLOSE_NORMAL, "stopped");
      });
    },
  };
  return link;
}
