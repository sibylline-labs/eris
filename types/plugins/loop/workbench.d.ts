/**
 * workbench.ts — the Linear Workbench half of `eris loop`: the sessions `eris acp` registered
 * (`~/.eris/workbench/sessions/`, src/runtime/workbench-sessions.ts), listed beside the Rex ones,
 * opened in Rex at their checkout, and kept safe from reap (docs/LOOP.md#workbench-sessions).
 *
 * Invariants:
 *  - a session's checkout is what `linear-local-coding-worker sessions checkout <id>` names, else the
 *    directory its record holds; one that is not a directory on this machine is no checkout;
 *  - `open` attaches a new Rex window at the checkout and never touches the Workbench session, its
 *    claim or its worktree; the window's idempotency key is the session's id, so a repeat finds it;
 *  - every worker call runs through `runChild` under a deadline, and one that fails reads as no answer.
 */
import { type WorkbenchSession } from "../../src/cli/gateway";
import { type Run } from "./deps";
import { type RexCoords } from "./rex";
/** The registered sessions that have not expired. */
export declare const workbenchSessions: (run: Run) => ReadonlyArray<WorkbenchSession>;
/** The registered sessions `ref` names. */
export declare const workbenchMatches: (run: Run, ref: string) => ReadonlyArray<WorkbenchSession>;
/** The session's name: the loop's own form for a loop on an issue. */
export declare const workbenchName: (s: WorkbenchSession) => string;
/** The session's checkout on this machine, or null. */
export declare function checkoutOf(run: Run, s: WorkbenchSession): Promise<string | null>;
/** Every directory a registered session works in: its record's and the worker's (each only when it is a directory). */
export declare function workbenchCheckouts(run: Run): Promise<ReadonlyArray<string>>;
export interface WorkbenchOpened {
    readonly session: string;
    readonly name: string;
    readonly rex: RexCoords;
}
/** Open a Rex window at `ref`'s session's checkout and focus it. */
export declare function openWorkbench(run: Run, ref: string, matches: ReadonlyArray<WorkbenchSession>, app?: string): Promise<WorkbenchOpened>;
