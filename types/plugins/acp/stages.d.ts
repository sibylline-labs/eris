/**
 * stages.ts — a loop's plan: the work profile's stages as ACP `plan` entries, and the line the agent
 * writes to say which stage it is on.
 *
 * The runtime sends no plan of its own, so the agent is asked to write `eris-stage: <id>` on a line by
 * itself when it starts a stage. The line is taken out of the message and moves the live plan. It is what
 * the agent says, shown to the operator; a gate receipt is what proves a stage. The same filter takes out
 * `eris-door: <what>` lines (doors.ts) and the worker's quiet marker, which the proxy puts back only
 * when the turn may end quietly. From a reviewer it also takes `eris-finding: {json}` lines and the
 * `eris-review: done` that ends them (review.ts).
 *
 * Invariants:
 *  - text that is not a line the filter takes reaches the host whole and in order, however it was split
 *    into chunks; only a line that may still become one is held, and `flush` lets go of it;
 *  - a plan starts with every entry pending: nothing is shown as begun before the agent says so.
 */
import { type GateDoctrinePolicy } from "../../packages/gates-contract/src/index";
export interface Stage {
    readonly id: string;
    readonly title: string;
}
/** The stage id that marks the whole plan finished. */
export declare const DONE = "done";
/** The stages of a loop: the profile's gates that the posture leaves on, with the work between planning and verification. */
export declare function stagesOf(gates: ReadonlyArray<string>, policy: GateDoctrinePolicy | null, profile?: string): ReadonlyArray<Stage>;
/** A plan update for `stages` with the agent on `current` (null: not started; `done`: finished). */
export declare function planUpdate(stages: ReadonlyArray<Stage>, current: string | null): {
    sessionUpdate: "plan";
    entries: {
        content: string;
        priority: "medium";
        status: "pending" | "in_progress" | "completed";
    }[];
};
/** The worker's marker that finishes a reply without notifying anyone. */
export declare const QUIET_MARKER = "<!-- linear:status:quiet -->";
/** The worker's marker that finishes a reply without notifying anyone and keeps listening for what the session says next. */
export declare const WAITING_MARKER = "<!-- linear:status:waiting -->";
/** The longest door a line may name; the rest is cut. */
export declare const DOOR_TEXT_MAX = 500;
export interface Taken {
    readonly text: string;
    readonly stages: ReadonlyArray<string>;
    readonly doors: ReadonlyArray<string>;
    /** The text of each `eris-choice:` line. */
    readonly choices: ReadonlyArray<string>;
    /** The JSON of each finding line. */
    readonly findings: ReadonlyArray<string>;
    /** The message held the line that ends a review. */
    readonly reviewed: boolean;
    /** The message held the quiet marker on a line of its own. */
    readonly quiet: boolean;
}
/** Takes stage lines, door lines and the quiet marker out of one message's streamed text. */
export declare class StageFilter {
    private readonly review;
    private held;
    /** `review`: also take a reviewer's finding lines and the line that ends them; no other role's text loses them. */
    constructor(review?: boolean);
    private lineStart;
    push(text: string): Taken;
    /** What was held when the message ended: a line to take out with no newline, or text to show. */
    flush(): Taken;
    private take;
}
