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
export type LineFeed = (chunk: Uint8Array) => "ok" | "oversize";
/** A reader that calls `onLine` with each whole line (newline excluded) as chunks arrive. */
export declare function lineReader(maxBytes: number, onLine: (line: string) => void): LineFeed;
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
export declare function lineWriter(socket: WritableSocket, maxBacklogBytes: number): LineWriter;
