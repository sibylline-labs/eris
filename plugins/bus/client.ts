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

import type { Socket } from "bun";
import * as Result from "effect/Result";
import { LOCAL_LINE_MAX, LOCAL_REPLY_MAX, decodeLocalReply, encodeLocal } from "./local-wire";
import { keyField } from "./local-wire";
import type { LocalChannelFrame, LocalErrorCode, LocalEvent, LocalReply, LocalRequest } from "./local-wire";
import { lineReader, lineWriter } from "./ndjson";
import type { LineWriter } from "./ndjson";

/** How long a one-shot request (or a session's attach) waits for its answer. */
export const REQUEST_DEADLINE_MS = 5000;

/** The most pushed events a session holds for a consumer that has not taken them. */
export const BUFFERED_MAX = 4096;

/** Why a request or an attach did not get its answer. `not_running`: nothing listens on the path. */
export type BusClientFailure =
  | { readonly reason: "not_running" | "timeout" | "closed" | "bad_reply" }
  | { readonly reason: "refused"; readonly code: LocalErrorCode };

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

interface Exchange {
  readonly onOpen: (socket: Socket<undefined>) => void;
  readonly onReply: (reply: LocalReply) => void;
  readonly onFailure: (failure: BusClientFailure) => void;
  readonly onClose: () => void;
}

/** Connect to `sockPath`, send `request`, and hand each decoded reply line (at most `replyMax` bytes) to `handlers`. */
function exchange(sockPath: string, request: LocalRequest, handlers: Exchange, replyMax: number = LOCAL_REPLY_MAX): void {
  let writer: LineWriter | null = null;
  const feed = lineReader(replyMax, (line) => {
    const reply = decodeLocalReply(line, replyMax);
    if (Result.isFailure(reply)) handlers.onFailure({ reason: "bad_reply" });
    else handlers.onReply(reply.success);
  });
  Bun.connect({
    unix: sockPath,
    socket: {
      open(socket) {
        handlers.onOpen(socket);
        writer = lineWriter(socket, LOCAL_LINE_MAX);
        writer.write(encodeLocal(request));
      },
      data(socket, chunk) {
        if (feed(chunk) === "oversize") {
          handlers.onFailure({ reason: "bad_reply" });
          socket.end();
        }
      },
      drain() {
        writer?.drain();
      },
      close() {
        handlers.onClose();
      },
      error() {
        handlers.onFailure({ reason: "closed" });
      },
      connectError() {
        handlers.onFailure({ reason: "not_running" });
      },
    },
  }).catch(() => handlers.onFailure({ reason: "not_running" }));
}

// line-framed request/reply and push over a 0600 socket
export function requestBus(
  sockPath: string,
  request: LocalRequest,
  deadlineMs: number = REQUEST_DEADLINE_MS,
  replyMax: number = LOCAL_REPLY_MAX,
): Promise<Result.Result<LocalReply, BusClientFailure>> {
  return new Promise((resolve) => {
    let socket: Socket<undefined> | null = null;
    let settled = false;
    const settle = (result: Result.Result<LocalReply, BusClientFailure>): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket?.end();
      resolve(result);
    };
    const timer = setTimeout(() => settle(Result.fail({ reason: "timeout" })), deadlineMs);
    exchange(sockPath, request, {
      onOpen(opened) {
        socket = opened;
        if (settled) opened.end();
      },
      onReply: (reply) => settle(Result.succeed(reply)),
      onFailure: (failure) => settle(Result.fail(failure)),
      onClose: () => settle(Result.fail({ reason: "closed" })),
    }, replyMax);
  });
}

/**
 * Attach as `pid`'s session (under `sessionKey` when given); its events arrive on `events` until either side closes.
 * A `channel_event` the daemon pushes (the session was bound with its ancestry) goes to `onChannelFrame`, in order.
 */
// line-framed request/reply and push over a 0600 socket
export function attachSession(
  sockPath: string,
  pid: number,
  deadlineMs: number = REQUEST_DEADLINE_MS,
  sessionKey?: string,
  bufferedMax: number = BUFFERED_MAX,
  onChannelFrame?: (frame: LocalChannelFrame) => void,
): Promise<Result.Result<BusSession, BusClientFailure>> {
  return new Promise((resolve) => {
    const buffered: LocalEvent[] = [];
    let ended = false;
    let wake: (() => void) | null = null;
    let socket: Socket<undefined> | null = null;
    let attached = false;
    let settled = false;
    let closedResolve: () => void = () => {};
    const closed = new Promise<void>((done) => {
      closedResolve = done;
    });

    const end = (): void => {
      if (ended) return;
      ended = true;
      wake?.();
      closedResolve();
    };
    const settle = (result: Result.Result<BusSession, BusClientFailure>): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (Result.isFailure(result)) {
        socket?.end();
        end();
      }
      resolve(result);
    };
    const timer = setTimeout(() => settle(Result.fail({ reason: "timeout" })), deadlineMs);

    // line-framed request/reply and push over a 0600 socket
    async function* events(): AsyncGenerator<LocalEvent> {
      for (;;) {
        const next = buffered.shift();
        if (next !== undefined) {
          yield next;
          continue;
        }
        if (ended) return;
        await new Promise<void>((done) => {
          wake = done;
        });
        wake = null;
      }
    }

    const session: BusSession = {
      pid,
      ...(sessionKey === undefined ? {} : { sessionKey }),
      events: { [Symbol.asyncIterator]: events },
      closed,
      close() {
        socket?.end();
        end();
      },
    };

    exchange(sockPath, { op: "attach", pid, ...keyField(sessionKey) }, {
      onOpen(opened) {
        socket = opened;
        if (settled && !attached) opened.end();
      },
      onReply(reply) {
        if (!attached) {
          if (reply.op === "attached" && reply.pid === pid && reply.session_key === sessionKey) {
            attached = true;
            settle(Result.succeed(session));
          } else if (reply.op === "error") {
            settle(Result.fail({ reason: "refused", code: reply.code }));
          } else {
            settle(Result.fail({ reason: "bad_reply" }));
          }
          return;
        }
        if (reply.op === "channel_event" && !ended) {
          const { op: _op, ...frame } = reply;
          onChannelFrame?.(frame);
          return;
        }
        if (reply.op !== "event" || ended) return;
        if (buffered.length >= bufferedMax) {
          session.close();
          return;
        }
        buffered.push(reply);
        wake?.();
      },
      onFailure(failure) {
        if (!attached) settle(Result.fail(failure));
        else session.close();
      },
      onClose() {
        if (!attached) settle(Result.fail({ reason: "closed" }));
        end();
      },
    });
  });
}
