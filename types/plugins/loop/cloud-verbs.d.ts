/**
 * cloud-verbs.ts — tending a loop on a Demeter cloud run (docs/LOOP.md#cloud-runs): `status`, `open`, `stop`
 * and `reap` for a pointer whose host is `demeter`. route.ts sends such a ref here.
 *
 * Invariants:
 *  - a run counts as finished only when the service says so. No answer, a status this build does not know,
 *    or "no such run" from an org the pointer does not name each change nothing;
 *  - the claim is this machine's own: it is released only when the ledger binds it to that very run, and a
 *    pointer whose claim could not be released is kept, so the next reap tries again;
 *  - `stop` releases once the service says the run is stopping or ended, never because a cancel was sent.
 */
import { type Run } from "./deps";
import { type Opened } from "./open";
import { type LoopPointer } from "./pointers";
/** The status text: the run's own record, and the claim this machine holds for it. */
export declare function cloudStatus(run: Run, p: LoopPointer, alsoHere: ReadonlyArray<string>): Promise<string>;
/** Show the run in this machine's Rex app: its live window, else a new one running `eris demeter attach`. */
export declare function cloudOpen(run: Run, p: LoopPointer, app: string | undefined): Promise<Opened>;
/** Cancel the run, then release the claim, move the issue and forget the run, as `stop` does for a loop here. */
export declare function cloudStop(run: Run, p: LoopPointer, force: boolean): Promise<string>;
export interface CloudReaped {
    readonly lines: ReadonlyArray<string>;
    /** Whether every cloud loop was asked about and tidied: false leaves at least one as it was. */
    readonly complete: boolean;
}
/**
 * Release the claim of each cloud run that has ended, and forget it; then release each reservation whose
 * start never bound a run. A claim is this machine's, so a bare `reap` does this too, and makes no request
 * when no cloud loop was launched here.
 */
export declare function reapCloud(run: Run, dryRun: boolean): Promise<CloudReaped>;
/** A cloud run ends for good: there is no session to continue. */
export declare const cloudResume: (p: LoopPointer) => never;
