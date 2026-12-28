/**
 * failure-record.ts — the JSON answer a failing command owes a caller that asked
 * for JSON (docs/OUTPUT-CONTRACT.md#41-the-json-failure-record).
 *
 * `main` wraps the command's two streams once, so no verb renders its own. The
 * record is read back from the failure text the command wrote to stderr, whose
 * grammar is itself a contract (§4), so the two streams cannot disagree and an
 * unslugged `ERROR` line is answered too.
 *
 * Invariants:
 *   - stderr passes through byte for byte, and the exit code is the caller's.
 *   - A command that wrote anything to stdout has given its one document: no
 *     record follows it.
 */

import type { Sink } from "../main";

interface FailureRecord {
  readonly error: {
    /** The block's slug, or null for a failure that carries none (an unknown flag or command). */
    readonly slug: string | null;
    /** The `ERROR` line's message. */
    readonly reason: string;
    /** The `fix:` lines, newline-joined, or null when there are none. */
    readonly fix: string | null;
    /** The published docs URL, or null when the failure names no docs. */
    readonly docs: string | null;
  };
}

/** The last failure in `chunk`, or null when it holds no `ERROR` line. */
function readFailure(chunk: string): FailureRecord | null {
  const lines = chunk.replace(/\n$/, "").split("\n");
  const start = lines.map((l) => l.startsWith("ERROR ")).lastIndexOf(true);
  if (start === -1) return null;
  const block = lines.slice(start);
  const values = (prefix: string): string[] => block.filter((l) => l.startsWith(prefix)).map((l) => l.slice(prefix.length));
  // An unslugged failure is its message alone, however many lines that runs to.
  const slugAt = block.findIndex((l) => l.startsWith("slug: "));
  const reason = block.slice(0, slugAt === -1 ? block.length : slugAt).join("\n").slice("ERROR ".length);
  if (slugAt === -1) return { error: { slug: null, reason, fix: null, docs: null } };
  const fix = values("fix: ");
  return {
    error: {
      slug: values("slug: ")[0]!,
      reason,
      fix: fix.length > 0 ? fix.join("\n") : null,
      // The local path comes first and the published URL last.
      docs: values("docs: ").at(-1) ?? null,
    },
  };
}

/** A command's two streams, wrapped so that its failure is also answered on stdout. */
export class FailureRecorder {
  #answered = false;
  #last: FailureRecord | null = null;

  constructor(
    private readonly out: Sink,
    private readonly err: Sink,
  ) {}

  readonly stdout: Sink = {
    write: (chunk) => {
      if (chunk.length > 0) this.#answered = true;
      return this.out.write(chunk);
    },
  };

  readonly stderr: Sink = {
    write: (chunk) => {
      this.#last = readFailure(chunk) ?? this.#last;
      return this.err.write(chunk);
    },
  };

  /** Called once with the command's exit code, after its last write. */
  finish(code: number): void {
    if (code !== 0) this.#answer(this.#last);
  }

  /** Called instead of `finish` when the command threw; the caller reports `message` itself. */
  crashed(message: string): void {
    this.#answer({ error: { slug: null, reason: message, fix: null, docs: null } });
  }

  #answer(record: FailureRecord | null): void {
    if (record !== null && !this.#answered) this.stdout.write(`${JSON.stringify(record)}\n`);
  }
}
