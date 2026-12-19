/**
 * duplex.ts — a child process a verb talks to for as long as it runs: lines in, lines out
 * (`eris acp` in front of its runtime). `nodeRunner` (process.ts) runs a command to its end under a
 * deadline; this child has none, because its session lasts as long as its caller's, so its life is
 * tied to the scope instead.
 *
 * Invariants:
 *  - argv only, never a shell; the child's stderr is the caller's own;
 *  - leaving the scope ends the child: its stdin closes, and after `graceMs` its whole tree gets TERM,
 *    then KILL after the same wait again;
 *  - SIGINT, SIGTERM or SIGHUP while it runs ends the tree, then ends this process by that signal;
 *  - a line is at most `maxLineBytes`. A longer one arrives as `tooLong` with its first bytes, and the
 *    rest is dropped as it is read, so a runaway line cannot fill memory.
 */
import type { Readable } from "node:stream";
import * as Effect from "effect/Effect";
/** One line of a stream, its newline removed. */
export type Line = {
    readonly kind: "line";
    readonly text: string;
} | {
    readonly kind: "tooLong";
    readonly head: string;
};
/** Splits chunks into lines, holding no more than one line of at most `maxLineBytes`. */
export declare class LineSplitter {
    private readonly maxLineBytes;
    private held;
    private size;
    private head;
    constructor(maxLineBytes: number);
    push(chunk: Buffer): Line[];
    /** The last line when the stream ended without a newline. */
    end(): Line[];
    private hold;
    private take;
}
/** Run `onLine` for each line of `stream`, one at a time and in order, until it ends. */
export declare const eachLine: <E>(stream: Readable, maxLineBytes: number, onLine: (line: Line) => Effect.Effect<void, E>) => Effect.Effect<void, E, never>;
/** How a child ended. */
export interface ChildEnd {
    readonly code: number | null;
    readonly signal: string | null;
}
export interface Duplex {
    readonly stdout: Readable;
    /** Write one already-terminated line; a child that has gone drops it. */
    readonly write: (line: string) => void;
    readonly closeInput: () => void;
    readonly ended: Promise<ChildEnd>;
}
export interface DuplexOptions {
    readonly cwd?: string | undefined;
    readonly env: Readonly<Record<string, string | undefined>>;
    readonly graceMs: number;
}
/** Start `argv` for the life of the enclosing scope; fails with the errno when it cannot start. */
export declare const openDuplex: (argv: readonly string[], opts: DuplexOptions) => Effect.Effect<{
    stdout: Readable;
    write: (line: string) => undefined;
    closeInput: () => undefined;
    ended: Promise<ChildEnd>;
}, {
    readonly errno: string;
}, import("effect/Scope").Scope>;
