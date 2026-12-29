/**
 * active.ts — the active doctrine posture as `eris doctrine check` and `gates` read it: the file's
 * read (or none), its first problem as a failure, the active posture, its policy hash and
 * citation, and the ask settings with their defaults filled.
 */
import { type ContractFailure, type Outcome } from "./failure";
import { type DoctrineRead, type Posture } from "./file";
import { type AskDigest, type AskMode, type DoctrinePolicy } from "./policy";
export type Mode = NonNullable<DoctrinePolicy["gates"]>[string];
/** The doctrine file's read, or null when there is no file at `file`. */
export declare function readDoctrineFile(file: string): Outcome<DoctrineRead | null>;
/** `doctrine-policy-invalid` naming `read`'s first problem, or null when it has none. */
export declare function invalidDoctrine(file: string, read: DoctrineRead): ContractFailure | null;
/** The posture `active:` names, when it has a section. */
export declare function activePosture(read: DoctrineRead | null): Posture | undefined;
/**
 * The 12-hex policy hash of `p`'s `policy:` block, or null when `p` has no `policy:` block.
 * Computed over the `policy:` block only, so editing an inactive posture or prose bullets leaves
 * it unchanged.
 */
export declare function policyHash(p: Pick<Posture, "policy_sha256">): string | null;
/**
 * The human citation of a posture: `<Display name> (<slug>@<policy-hash>)`, or
 * `<Display name> (<slug>)` when the posture has no `policy:` block.
 */
export declare function citePosture(p: Pick<Posture, "slug" | "name" | "policy_sha256">): string;
/** A posture's ask controls with the defaults filled in. */
export interface EffectiveAsk {
    /** Whether a loop may put its questions to the operator as asks. */
    readonly mode: AskMode;
    /** Hours a two-way ask with a recommendation waits before the doctrine answers it; null is no timeout. */
    readonly two_way_timeout_hours: number | null;
    readonly digest: AskDigest;
    readonly session_budget: number;
}
/**
 * The posture's `ask` block with defaults applied: active mode, no timeout, no digest, the default
 * session budget. Total, unlike `effectiveRemediate`: the budget applies whether or not a block (or
 * a doctrine file) exists.
 */
export declare function effectiveAsk(policy: DoctrinePolicy | null | undefined): EffectiveAsk;
/** One `[key, value]` per effective ask setting, in a fixed order (`@ask` rows of `doctrine gates`). */
export declare function askRows(policy: DoctrinePolicy | null | undefined): [string, string][];
