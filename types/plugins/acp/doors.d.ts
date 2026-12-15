/**
 * doors.ts — a one-way door the agent names with an `eris-door:` line: what to ask the operator, what
 * to tell the agent afterwards, and the `door-signoff` receipt an approval records.
 *
 * The agent writes `eris-door: [KEY] <what> [sign: <https url>]` on a line by itself and ends its turn.
 * The proxy asks the host with `doorSignoffForm` and passes the answer back in a follow-up prompt.
 *
 * Invariants:
 *  - only `readDoorSignoff`'s `approved` records a receipt; a deny, a cancel, a timeout and a host with
 *    no forms record nothing;
 *  - the receipt's grant is the operator's form answer, never the agent's words, and it is recorded by
 *    this eris, not by the agent;
 *  - a sign URL is shown only when it is a plain https URL with no credentials in it;
 *  - text bound for the receipt passes `AcpSanitizer.outbound` first: a secret in it records nothing.
 */
import * as Effect from "effect/Effect";
import { type GitCtx } from "../../src/cli/gateway";
import type { DoorSignoff } from "./contract";
/** How long a form waits for the operator before the door reads as unanswered. */
export declare const DOOR_FORM_TIMEOUT_MS: number;
/** How many doors one prompt of the operator's may ask in forms; past it they go to the chat. */
export declare const DOORS_PER_PROMPT = 3;
export interface Door {
    readonly issue: string | undefined;
    readonly what: string;
    readonly signUrl: string | undefined;
}
/** The door an `eris-door:` line's text names. */
export declare function parseDoor(text: string): Door;
/** The question the form asks. */
export declare function formMessage(d: Door): string;
/** The chat message for a host that cannot show the form, or an answer that was not a decision. */
export declare function chatQuestion(d: Door, why: string): string;
/** What the agent is told once the operator has answered, or not. */
export declare function followUp(d: Door, answer: DoorSignoff, recorded: string): string;
export interface RecordInput {
    readonly door: Door;
    readonly cwd: string;
    readonly git: GitCtx;
    readonly env: Readonly<Record<string, string | undefined>>;
}
/** Record `door-signoff` for an approved door; the line saying what happened, for the agent and the log. */
export declare const recordSignoff: (i: RecordInput) => Effect.Effect<string, never, never>;
