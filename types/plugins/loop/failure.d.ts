/**
 * failure.ts — how a loop verb stops: one thrown `LoopFailure` carrying the slugged block, caught once
 * in the handler (handlers.ts) and rendered with the SDK's `renderFailureBlock`. A failure the gates
 * client returns (an `Outcome`) is thrown as one too, unchanged, so its slug and exit reach the caller.
 *
 * Exit codes: 1 the runtime failed to start or stop, or a hand-back reached no target; 2 an operand was
 * refused before anything was claimed or spawned; 3 a precondition (not signed in, the issue claimed
 * by another loop, the org's policy tree edited, the ledger unwritable, a tpm loop with open PRs, an issue at its review round cap).
 */
import type { ContractFailure, Outcome } from "../../packages/gates-contract/src/index";
/** The `docs/ERRORS.md` slugs the loop verbs raise themselves (`tests/errors-doc.test.ts`). */
export type LoopSlug = "loop-usage" | "loop-unknown" | "loop-launch-failed" | "loop-hand-back-failed" | "loop-session-not-found" | "loop-session-ambiguous" | "loop-claim-ledger-unwritable" | "loop-secret-detected" | "loop-stack-on-unresolved" | "loop-host-unknown" | "loop-host-unusable" | "loop-hosts-invalid" | "loop-no-capacity" | "loop-tpm-open-prs" | "gate-review-round-cap";
/** A slugged failure with the loop's wider exit range (the client's are 2 or 3). */
export interface LoopBlock extends Omit<ContractFailure, "exit"> {
    readonly exit: 1 | 2 | 3;
}
export declare class LoopFailure extends Error {
    readonly failure: LoopBlock;
    constructor(failure: LoopBlock);
}
export declare const block: (slug: LoopSlug, what: string, fix: string, exit: 1 | 2 | 3) => LoopBlock;
/** Stop with `f` as it stands (a client failure, or one built here). */
export declare function stop(f: LoopBlock): never;
/** An operand was refused (exit 2): nothing was claimed or spawned. */
export declare function usage(what: string, fix?: string): never;
/** The runtime failed to start or stop (exit 1). */
export declare function launchFailed(what: string): never;
/** The value, or stop with the failure. */
export declare function unwrap<A>(o: Outcome<A>): A;
