/**
 * stall.ts — which of a TPM's children are still owed a report, and for how long. A child that hangs ends
 * no turn, so the worker reports nothing and `list_agents` gives a status with no time: eris keeps the
 * clock, and past the doctrine's `policy.tpm.child_stall_minutes` the proxy has the agent look.
 *
 * Invariants:
 *  - a child is watched from the call that started or messaged it, and again from each report that says it
 *    is still at work; a report that hands something back, fails or asks ends the watch;
 *  - a child is checked once for each silence, so one stall is told once;
 *  - a tool call this does not recognise watches nothing.
 */
import type { ChildReport } from "./tpm";
/** How often the proxy looks for a child past its deadline. */
export declare const STALL_TICK_MS = 15000;
/** How long the agent has to look at its children before eris tells the user itself. */
export declare const STALL_CHECK_TIMEOUT_MS = 120000;
export interface LateChild {
    readonly name: string;
    readonly minutes: number;
}
export declare class StallWatch {
    private readonly since;
    /** Names by agent id, learned from reports: `message_agent` takes only the id. */
    private readonly names;
    private readonly calls;
    /** This turn started or messaged a child. */
    started: boolean;
    get size(): number;
    /** Read one `tool_call` or `tool_call_update`. */
    saw(update: unknown, now: number): void;
    private called;
    private watch;
    /** Read the reports of one prompt, in order. */
    reported(reports: ReadonlyArray<ChildReport>, now: number): void;
    /** The children silent for `afterMs` or longer, which are then no longer watched. */
    takeLate(now: number, afterMs: number): ReadonlyArray<LateChild>;
    clear(): void;
}
/** What eris asks the agent when children are past the deadline. */
export declare const stallPrompt: (late: ReadonlyArray<LateChild>, quiet: string) => string;
/** What eris tells the user itself when the agent could not look. */
export declare const stallNotice: (late: ReadonlyArray<LateChild>, why: string) => string;
