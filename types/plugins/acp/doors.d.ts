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
 *  - a sign URL is shown only when it is a plain https URL on an allow-listed Mandate signing host
 *    with no credentials, query, or fragment;
 *  - text bound for the receipt passes `AcpSanitizer.outbound` first: a secret in it records nothing;
 *  - Workbench doors are non-unlock only (`merge`, `deploy`, and `effect` unlock sign-offs require a
 *    committed, pushed artifact on the PR branch), and `followUp` refuses to tell the agent to go ahead
 *    whenever `recordSignoff` fails.
 */
import * as Effect from "effect/Effect";
import { type GitCtx } from "../../src/cli/gateway";
import type { DoorSignoff } from "./contract";
/** How long a form waits for the operator before the door reads as unanswered. */
export declare const DOOR_FORM_TIMEOUT_MS: number;
/** How many doors one prompt of the operator's may ask in forms; past it they go to the chat. */
export declare const DOORS_PER_PROMPT = 3;
/** Default allow-list of Mandate signing hosts (`host` or `host:port`, lowercased). */
export declare const DEFAULT_SIGN_HOSTS: ReadonlySet<string>;
export interface Door {
    readonly issue: string | undefined;
    readonly what: string;
    readonly signUrl: string | undefined;
}
/** Derive the Mandate signing host allow-list from a configured gateway URL (`undefined`/blank -> `DEFAULT_SIGN_HOSTS`; `null` or malformed/non-`https:`/query/fragment -> empty fail-closed; default gateway -> `DEFAULT_SIGN_HOSTS`; custom `https:` gateway -> its host). */
export declare function signHostsForGateway(gatewayUrl: string | null | undefined): ReadonlySet<string>;
/** The door an `eris-door:` line's text names. Strips every `sign:` URL anywhere in the line so rejected URLs never leak into `what`. */
export declare function parseDoor(text: string, allowedHosts?: ReadonlySet<string> | ReadonlyArray<string>): Door;
/** The question the form asks. */
export declare function formMessage(d: Door): string;
/** The chat message for a host that cannot show the form, or an answer that was not a decision. */
export declare function chatQuestion(d: Door, why: string): string;
/** Outcome of attempting to record a Workbench `door-signoff` receipt. */
export interface DoorRecordResult {
    readonly ok: boolean;
    readonly message: string;
}
/** Pre-flight classification of a parsed Workbench door before showing a form or chat prompt. */
export type DoorPreflight = {
    readonly kind: "ok";
    readonly what: string;
    readonly signUrl: string | undefined;
} | {
    readonly kind: "credential";
} | {
    readonly kind: "unlock";
    readonly action: string;
    readonly message: string;
};
export interface DoorPreflightOptions {
    /** Raw `eris-door:` text before `sign:` stripping, so credentials inside stripped or disallowed `sign:` URLs still fail closed. */
    readonly raw?: string | undefined;
    /** Allowed Mandate signing hosts; defaults to `DEFAULT_SIGN_HOSTS`. */
    readonly allowedSignHosts?: ReadonlySet<string> | ReadonlyArray<string> | undefined;
}
/** Validate a Workbench door before showing it to the operator or recording a sign-off. */
export declare function doorPreflight(d: Door, opts?: DoorPreflightOptions): DoorPreflight;
/** What the agent is told when a Workbench door is refused before soliciting operator approval. */
export declare function doorBlocked(d: Door, why: string): string;
/** What the agent is told once the operator has answered, or not. */
export declare function followUp(d: Door, answer: DoorSignoff, recorded?: DoorRecordResult): string;
export interface RecordInput {
    readonly door: Door;
    readonly cwd: string;
    readonly git: GitCtx;
    readonly env: Readonly<Record<string, string | undefined>>;
    /** Pre-form HEAD SHA snapshotted before waiting on the operator (`null` for unborn HEAD); refuses if HEAD moved. */
    readonly expectedHead?: string | null | undefined;
}
/** Current git HEAD commit SHA for `cwd`, or null when `cwd` is not a git repo or has no commit yet. */
export declare const headShaOf: (git: GitCtx, cwd: string) => Effect.Effect<string | null, never, never>;
/** Record `door-signoff` for an approved non-unlock door; returns structured pass/fail with the message for the agent and log. */
export declare const recordSignoff: (i: RecordInput) => Effect.Effect<DoorRecordResult, never, never>;
