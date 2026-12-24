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
import { HeraSchema } from "@sibylline-labs/hera/core";
import { bearerOriginProblem } from "../../src/cli/gateway";
import type { BusEnvelope } from "eris/bus-contract";
import { BUS_REPLAY_PAGE, BusServerFrame } from "eris/bus-contract";
import type { BusClientFrame, BusMachineId } from "eris/bus-contract";
import { HUB_FRAME_MAX_BYTES, connectUrl } from "./hub";

/** The most rows one pull scans: 20 pages of `BUS_REPLAY_PAGE`. */
export const PULL_SCAN_MAX = 20 * BUS_REPLAY_PAGE;
/** How long the hub may stay silent before the pull gives up. */
export const PULL_DEADLINE_MS = 10_000;
export const PULL_LIMIT_DEFAULT = 20;
export const PULL_LIMIT_MAX = 200;

/** The only frame pull sends. */
export type PullFrame = Extract<BusClientFrame, { readonly t: "replay" }>;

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

export type PullFailure =
  | { readonly reason: "refused"; readonly status: number }
  | { readonly reason: "invalid_url"; readonly what: string }
  | { readonly reason: "unreachable" | "replaced" | "timeout" | "protocol" };

export interface PullOptions {
  readonly url: string;
  readonly token: string;
  readonly machine: BusMachineId;
  /** Where the scan starts, given the log's head and floor: the highest seq to skip. */
  readonly after: (position: { readonly head: number; readonly floor: number }) => number;
  readonly deadlineMs?: number | undefined;
}

interface LiveWebSocket extends WebSocket {
  terminate(): void;
}
const BunWebSocket = WebSocket as unknown as new (url: string, options: Bun.WebSocketOptions) => LiveWebSocket;

/** Tolerant and value-stripping, as `hub.ts` reads a frame: an added optional field is dropped. */
const decodeServerFrame = HeraSchema.decodeResult(BusServerFrame);

/** A text frame within the size bound that decodes as `BusServerFrame`, else `null` (dropped, never acted on). */
function readFrame(data: unknown): BusServerFrame | null {
  if (typeof data !== "string" || Buffer.byteLength(data, "utf8") > HUB_FRAME_MAX_BYTES) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(data);
  } catch {
    return null;
  }
  const frame = decodeServerFrame(raw);
  return Result.isSuccess(frame) ? frame.success : null;
}

const REFUSED_UPGRADE = /Expected 101 status code: (\d{3})/;

// bearer WebSocket upgrade, one request, paged reply, deadline
export function pullFromHub(options: PullOptions): Promise<Result.Result<PullOk, PullFailure>> {
  const originProblem = bearerOriginProblem(options.url, "the bus hub URL");
  if (originProblem !== null) {
    return Promise.resolve(Result.fail({ reason: "invalid_url", what: originProblem }));
  }
  const deadlineMs = options.deadlineMs ?? PULL_DEADLINE_MS;
  const maxPages = PULL_SCAN_MAX / BUS_REPLAY_PAGE;
  return new Promise((resolve) => {
    const rows = new Map<number, BusEnvelope>();
    let timer: ReturnType<typeof setTimeout> | null = null;
    let settled = false;
    let head = 0;
    let floor = 0;
    let from = 0;
    let cursor = 0;
    let pages = 0;
    const url = connectUrl(options.url, options.machine, { ephemeral: true });
    const proxy = url.startsWith("wss:") ? (process.env.https_proxy ?? process.env.HTTPS_PROXY) : undefined;
    const ws = new BunWebSocket(url, {
      headers: { authorization: `Bearer ${options.token}` },
      ...(proxy ? { proxy } : {}),
    });

    const settle = (result: Result.Result<PullOk, PullFailure>): void => {
      if (settled) return;
      settled = true;
      if (timer !== null) clearTimeout(timer);
      try {
        ws.close(1000);
      } catch {
        // already closed
      }
      try {
        ws.terminate();
      } catch {
        // already closed
      }
      resolve(result);
    };
    const fail = (failure: PullFailure): void => settle(Result.fail(failure));
    const finish = (): void =>
      settle(
        Result.succeed({
          head,
          floor,
          from,
          events: [...rows].map(([seq, envelope]) => ({ seq, envelope })).sort((a, b) => a.seq - b.seq),
        }),
      );
    const arm = (): void => {
      if (timer !== null) clearTimeout(timer);
      timer = setTimeout(() => fail({ reason: "timeout" }), deadlineMs);
    };
    const request = (after: number): void => {
      const frame: PullFrame = { t: "replay", after };
      cursor = after;
      pages += 1;
      ws.send(JSON.stringify(frame));
    };

    arm();
    ws.addEventListener("error", (event) => {
      const status = REFUSED_UPGRADE.exec(String((event as { message?: unknown }).message ?? ""))?.[1];
      fail(status === undefined ? { reason: "unreachable" } : { reason: "refused", status: Number(status) });
    });
    ws.addEventListener("close", (event) => fail({ reason: (event as CloseEvent).code === 1000 ? "replaced" : "unreachable" }));
    ws.addEventListener("message", (event) => {
      arm();
      const frame = readFrame(event.data);
      if (frame === null) return;
      switch (frame.t) {
        case "hello":
          head = frame.seq_head;
          floor = frame.floor;
          from = options.after({ head, floor });
          if (from >= head) return finish();
          return request(from);
        case "event":
          if (frame.seq > from) rows.set(frame.seq, frame.envelope);
          return;
        case "replayed":
          // `floor` stays the log's own, from `hello`: a tenant may raise `replayed.floor` for withheld rows, which says
          // nothing about whether this scan reached the start of the log.
          if (!frame.more) return finish();
          // At the page cap the scan ends with the rows it has; `verb-pull` notes the unsearched older rows.
          if (pages >= maxPages) return finish();
          if (frame.through <= cursor) return fail({ reason: "protocol" });
          return request(frame.through);
        case "acked":
          return;
        case "error":
          return fail({ reason: "protocol" });
      }
    });
  });
}
