/**
 * admin.ts — the org administration and signer verbs of `eris mandate`:
 *
 *   eris mandate status [--output json]
 *   eris mandate signers list [--output json]
 *   eris mandate signers revoke <grant_id> [--output json]
 *   eris mandate break-glass veto <break_glass_id> [--output json]
 *   eris mandate requests list [--output json]
 *   eris mandate requests reject <request_id> [--output json]
 *   eris mandate passkeys remove <credential_id> [--output json]
 *
 * Invariants:
 *  - None of these verbs reads or presents `ERIS_MANDATE`: every call authenticates with the
 *    `eris login` bearer alone.
 *  - Every positional id is validated before any login credential is read or network call sent
 *    (exit 2 `mandate-usage`).
 *  - Writes make one attempt and are never retried; the adapter refuses any 200 carrying a
 *    bearer-shaped string (`mandate-contract-mismatch`).
 *
 * Exit status: 0 done; 2 `mandate-usage` (nothing sent); 3 precondition or service refusal,
 * with empty stdout in text mode.
 */
import { type VerbContext } from "../../src/cli/gateway";
import { type MandateDeps } from "./common";
import { type MandateRequestsList, type MandateSignersList, type MandateStatus } from "./wire";
/** Text rendering for `eris mandate status`. */
export declare function statusLines(s: MandateStatus): string[];
/** Text rendering for `eris mandate signers list`. */
export declare function signersLines(list: MandateSignersList): string[];
/** Text rendering for `eris mandate requests list`. */
export declare function requestsLines(list: MandateRequestsList): string[];
export declare function runMandateStatus(args: string[], ctx: VerbContext, deps?: MandateDeps): Promise<number>;
export declare function runMandateSigners(args: string[], ctx: VerbContext, deps?: MandateDeps): Promise<number>;
export declare function runMandateBreakGlass(args: string[], ctx: VerbContext, deps?: MandateDeps): Promise<number>;
export declare function runMandateRequests(args: string[], ctx: VerbContext, deps?: MandateDeps): Promise<number>;
export declare function runMandatePasskeys(args: string[], ctx: VerbContext, deps?: MandateDeps): Promise<number>;
