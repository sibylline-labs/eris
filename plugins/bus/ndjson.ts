/**
 * Line framing for `bus.sock`, shared by the daemon and its clients: bytes in, whole
 * lines out; lines in, bytes out through a socket that may take only part of a write.
 *
 * Invariants:
 *  - Lines are split on `\n` in bytes and decoded as UTF-8 only once whole, so a character split
 *    across two reads is never mangled.
 *  - A partial line is never buffered past `maxBytes`: the reader reports `"oversize"` and the
 *    caller closes, so a peer cannot grow the buffer without bound.
 *  - A write the socket only partly accepted keeps its remainder, in order, until `drain`; the
 *    backlog is bounded, and past it the writer reports `"backlog"` for the caller to close. A line
 *    with nothing waiting ahead of it is never a backlog, whatever its size (a full `status` reply).
 */

const NEWLINE = 0x0a;

export type LineFeed = (chunk: Uint8Array) => "ok" | "oversize";

/** A reader that calls `onLine` with each whole line (newline excluded) as chunks arrive. */
// line-framed request/reply and push over a 0600 socket
export function lineReader(maxBytes: number, onLine: (line: string) => void): LineFeed {
  let pending: Buffer = Buffer.alloc(0);
  return (chunk) => {
    pending = pending.length === 0 ? Buffer.from(chunk) : Buffer.concat([pending, chunk]);
    for (let end = pending.indexOf(NEWLINE); end !== -1; end = pending.indexOf(NEWLINE)) {
      const line = pending.subarray(0, end).toString("utf8");
      pending = pending.subarray(end + 1);
      onLine(line);
    }
    return pending.length > maxBytes ? "oversize" : "ok";
  };
}

/** The part of a Bun socket a writer needs. */
export interface WritableSocket {
  write(data: Uint8Array): number;
}

export interface LineWriter {
  /** Queue `text` behind anything not yet written; `"backlog"` once more than the bound waits, unless `text` is all that waits. */
  write(text: string): "ok" | "backlog";
  /** Write what the socket will take now; call from the socket's `drain`. */
  drain(): void;
}

// line-framed request/reply and push over a 0600 socket
export function lineWriter(socket: WritableSocket, maxBacklogBytes: number): LineWriter {
  const queue: Buffer[] = [];
  let queued = 0;

  const flush = (): void => {
    while (queue.length > 0) {
      const head = queue[0] as Buffer;
      const written = socket.write(head);
      if (written >= head.length) {
        queue.shift();
        queued -= head.length;
        continue;
      }
      if (written > 0) {
        queue[0] = head.subarray(written);
        queued -= written;
      }
      return;
    }
  };

  return {
    write(text) {
      const behind = queued > 0;
      const bytes = Buffer.from(text, "utf8");
      queue.push(bytes);
      queued += bytes.length;
      flush();
      return behind && queued > maxBacklogBytes ? "backlog" : "ok";
    },
    drain: flush,
  };
}
