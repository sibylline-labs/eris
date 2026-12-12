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

import { spawn, type ChildProcess } from "node:child_process";
import type { Readable } from "node:stream";
import * as Effect from "effect/Effect";
import { fn } from "@sibylline-labs/hera/cli";
import { childEnv, signalTree } from "./process";

/** One line of a stream, its newline removed. */
export type Line = { readonly kind: "line"; readonly text: string } | { readonly kind: "tooLong"; readonly head: string };

/** How much of an over-long line is kept, enough to name the request it was. */
const HEAD_BYTES = 512;
const NEWLINE = 10;

/** Splits chunks into lines, holding no more than one line of at most `maxLineBytes`. */
export class LineSplitter {
  private held: Buffer[] = [];
  private size = 0;
  private head: string | null = null;

  constructor(private readonly maxLineBytes: number) {}

  push(chunk: Buffer): Line[] {
    const out: Line[] = [];
    let from = 0;
    for (let at = chunk.indexOf(NEWLINE); at !== -1; at = chunk.indexOf(NEWLINE, from)) {
      this.hold(chunk.subarray(from, at));
      out.push(this.take());
      from = at + 1;
    }
    this.hold(chunk.subarray(from));
    return out;
  }

  /** The last line when the stream ended without a newline. */
  end(): Line[] {
    return this.size === 0 && this.head === null ? [] : [this.take()];
  }

  private hold(part: Buffer): void {
    if (this.head !== null || part.length === 0) return;
    this.held.push(part);
    this.size += part.length;
    if (this.size <= this.maxLineBytes) return;
    this.head = Buffer.concat(this.held).subarray(0, HEAD_BYTES).toString("utf8");
    this.held = [];
    this.size = 0;
  }

  private take(): Line {
    const line: Line = this.head === null ? { kind: "line", text: Buffer.concat(this.held).toString("utf8") } : { kind: "tooLong", head: this.head };
    this.held = [];
    this.size = 0;
    this.head = null;
    return line;
  }
}

/** Run `onLine` for each line of `stream`, one at a time and in order, until it ends. */
export const eachLine = fn("Duplex.eachLine")(function* <E>(stream: Readable, maxLineBytes: number, onLine: (line: Line) => Effect.Effect<void, E>) {
  const split = new LineSplitter(maxLineBytes);
  const chunks = stream[Symbol.asyncIterator]() as AsyncIterator<Buffer | string>;
  for (;;) {
    // A stream destroyed under the reader ends it, as a close does.
    const next = yield* Effect.promise(() => chunks.next().catch(() => ({ done: true as const, value: undefined })));
    const lines = next.done === true ? split.end() : split.push(Buffer.from(next.value as Buffer));
    for (const line of lines) yield* onLine(line);
    if (next.done === true) return;
  }
});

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

const SIGNALS: readonly NodeJS.Signals[] = ["SIGINT", "SIGTERM", "SIGHUP"];

/** Whether `ended` settled within `ms`. */
const endedWithin = fn("Duplex.endedWithin")(function* (ended: Promise<ChildEnd>, ms: number) {
  const r = yield* Effect.timeoutOption(Effect.promise(() => ended), ms);
  return r._tag === "Some";
});

/** Start `argv` for the life of the enclosing scope; fails with the errno when it cannot start. */
export const openDuplex = fn("Duplex.open")(function* (argv: readonly string[], opts: DuplexOptions) {
  const [cmd = "", ...args] = argv;
  const child: ChildProcess = yield* Effect.callback<ChildProcess, { readonly errno: string }>((resume) => {
    const c = spawn(cmd, args, { cwd: opts.cwd, env: childEnv({ ...opts.env }), stdio: ["pipe", "pipe", "inherit"] });
    c.once("spawn", () => resume(Effect.succeed(c)));
    c.once("error", (e: NodeJS.ErrnoException) => resume(Effect.fail({ errno: e.code ?? "UNKNOWN" })));
  });
  // `exit`, not `close`: a grandchild that kept the pipe would hold `close` back forever.
  const ended = new Promise<ChildEnd>((done) => void child.once("exit", (code, signal) => done({ code, signal })));
  child.stdin!.on("error", () => {}); // EPIPE once the child has gone
  const pid = child.pid!;

  const onSignal = (sig: NodeJS.Signals): void => {
    signalTree([pid], "SIGTERM");
    for (const s of SIGNALS) process.removeListener(s, onSignal);
    process.kill(process.pid, sig);
  };
  for (const s of SIGNALS) process.on(s, onSignal);

  yield* Effect.addFinalizer(
    fn("Duplex.close")(function* () {
      child.stdin!.end();
      if (!(yield* endedWithin(ended, opts.graceMs))) {
        const known = signalTree([pid], "SIGTERM");
        if (!(yield* endedWithin(ended, opts.graceMs))) signalTree([pid], "SIGKILL", known);
      }
      child.stdout!.destroy();
      for (const s of SIGNALS) process.removeListener(s, onSignal);
    }),
  );

  return {
    stdout: child.stdout!,
    write: (line) => void (child.stdin!.writable && child.stdin!.write(line)),
    closeInput: () => void child.stdin!.end(),
    ended,
  } satisfies Duplex;
});
