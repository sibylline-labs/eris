/**
 * failure.ts — how a gate verb stops: one thrown `GateFailure` carrying the slugged block, caught once
 * in the handler (gate.ts) and rendered with the SDK's `renderFailureBlock`. A failure the gates client
 * returns (an `Outcome`) is thrown as one too, unchanged, so its slug and exit reach the caller.
 *
 * Exit codes: 2 when the command line is wrong (`gate-usage`, evidence that is too large or holds a secret), 3 when a
 * file, receipt or remote answer the verb needs is missing or does not hold.
 */
import type { ContractFailure, Outcome } from "../../packages/gates-contract/src/index";
/** The `docs/ERRORS.md` slugs the gate verbs raise themselves (`tests/errors-doc.test.ts`). */
export type GateSlug = "gate-usage" | "gate-actor-override" | "gate-profile-unknown" | "gate-file-unreadable" | "gate-evidence-too-large" | "gate-secret-detected" | "gate-artifact-uncommitted" | "gate-door-signoff-unauthorized" | "gate-skip-unauthorized" | "gate-receipt-unseen" | "gate-check-failed" | "gate-impact-below-floor" | "gate-burden-unreadable" | "gate-burden-unresolved" | "gate-frontend-unresolved" | "gate-ladder-invalid" | "gate-ci-event-invalid" | "gate-issue-missing" | "gate-ci-bot-surface" | "gate-ci-write-refused" | "gate-surfaces-invalid" | "gate-mega-slice-uncarved" | "gate-evidence-incomplete" | "gate-monotone-wider" | "gate-monotone-unresolved" | "gate-ratchet-invalid" | "gate-unlock-human" | "gate-unlock-unresolved" | "gate-linear-review-gh" | "gate-linear-review-stopped" | "gate-linear-review-credits" | "gate-linear-review-unknown" | "gate-linear-review-pending" | "gate-linear-review-timeout" | "gate-linear-review-head-moved" | "gate-parity-diff" | "gate-parity-runner-failed" | "gate-parity-corpus-invalid" | "gate-parity-empty-output" | "gate-parity-output-unwritable" | "surface-lock-unauthorized" | "asks-listing-truncated" | "mandate-handle-malformed" | "mandate-not-stamped" | "mandate-session-required" | "mandate-act-unsupported";
export declare class GateFailure extends Error {
    readonly failure: ContractFailure;
    constructor(failure: ContractFailure);
}
/** The slugged block for `slug`, not yet thrown. */
export declare const block: (slug: GateSlug, what: string, fix: string, exit: ContractFailure["exit"]) => ContractFailure;
/** Stop with `f` as it stands (a client failure, or one built here). */
export declare function stop(f: ContractFailure): never;
/** The command line is wrong: exit 2. */
export declare function usage(what: string, fix: string, slug?: GateSlug): never;
/** Something the verb needs is missing or does not hold: exit 3. */
export declare function precondition(slug: GateSlug, what: string, fix: string): never;
/** The value, or stop with the failure. */
export declare function unwrap<A>(o: Outcome<A>): A;
/** Build a fail-closed `gate-contract-mismatch` block when a receipt listing's `invalid` marker count is not `0`. */
export declare function invalidListingFailure(issue: string, invalid: number, verb: string, fixVerb: string): ContractFailure | null;
/** Fail closed (`gate-contract-mismatch`, exit 3) when a receipt listing's `invalid` marker count is not `0`. */
export declare function assertValidListing(issue: string, invalid: number, verb: string, fixVerb: string): void;
