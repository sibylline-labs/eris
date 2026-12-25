/**
 * choices.ts — a routine pick the agent puts to the operator with an `eris-choice:` line: what to ask,
 * what to tell the agent afterwards.
 *
 * The agent writes `eris-choice: <question>` on a line by itself for a yes/no step (a repair to apply, a
 * harmonize to run), or `eris-choice: <question> | <option> | <option> ...` for a pick among several.
 * The first becomes a two-button form (Approve, Skip); the second is asked in the chat, because a form
 * with more than two options is not known to render on every Workbench host.
 *
 * Invariants:
 *  - a choice records nothing: this module imports no gateway, runs no process and writes no file, so an
 *    answer never becomes a gate receipt (a one-way door is `eris-door:`, doors.ts);
 *  - only an exact `approve` reads `approved`; a skip, a decline, a cancel, a timeout and a host with no
 *    forms read as not approved;
 *  - text shown to the operator or handed back to the agent passes `AcpSanitizer.outbound` first, and a
 *    question that looks like it holds a credential is not shown.
 */
import { type ElicitationCreateParams } from "./contract";
/** How long a form waits for the operator before the choice reads as unanswered. */
export declare const CHOICE_FORM_TIMEOUT_MS: number;
/** How many choices one prompt of the operator's may ask in forms; past it they go to the chat. */
export declare const CHOICES_PER_PROMPT = 3;
/** The longest question or option a line may carry; the rest is cut. */
export declare const CHOICE_TEXT_MAX = 400;
/** The most options a pick lists. */
export declare const CHOICE_OPTIONS_MAX = 8;
export declare const CHOICE_FIELD = "choice";
export interface Choice {
    readonly question: string;
    /** Empty for a yes/no choice; the listed options for a pick. */
    readonly options: ReadonlyArray<string>;
}
export type ChoiceAnswer = "approved" | "skipped" | "cancelled";
/** The choice an `eris-choice:` line's text names. */
export declare function parseChoice(text: string): Choice;
/** A choice a form can carry: yes/no only. */
export declare const isBinary: (c: Choice) => boolean;
/** The question as shown, or null when it looks like it holds a credential. */
export declare function shown(c: Choice): Choice | null;
/** The two-button form for a yes/no choice. */
export declare function choiceForm(sessionId: string, c: Choice): ElicitationCreateParams;
/** What a choice form's answer says. Anything short of an exact approve or skip is not an answer. */
export declare function readChoice(answer: unknown): ChoiceAnswer;
/** The chat message for a host that cannot show the form, a pick among several, or an answer that was not a decision. */
export declare function chatChoice(c: Choice, why: string): string;
/** What the agent is told once the operator has answered each choice of the turn, or not. */
export declare function choiceFollowUp(answered: ReadonlyArray<{
    readonly choice: Choice;
    readonly answer: ChoiceAnswer | "chat";
}>): string;
