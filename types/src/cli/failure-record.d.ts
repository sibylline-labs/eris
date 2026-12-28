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
/** A command's two streams, wrapped so that its failure is also answered on stdout. */
export declare class FailureRecorder {
    #private;
    private readonly out;
    private readonly err;
    constructor(out: Sink, err: Sink);
    readonly stdout: Sink;
    readonly stderr: Sink;
    /** Called once with the command's exit code, after its last write. */
    finish(code: number): void;
    /** Called instead of `finish` when the command threw; the caller reports `message` itself. */
    crashed(message: string): void;
}
