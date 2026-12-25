/**
 * mandate-issue.ts — `eris mandate request | mint | revoke`:
 * the verbs that open a passkey root, attenuate a child handle and end a mandate.
 *
 *   eris mandate request --scope <sri>... [--expires <dur>] [--max-uses <n>] [--max-depth <n>] [--wait [--timeout <dur>]]
 *   eris mandate mint --scope <sri>... [--parent <mnd_ handle>] [--expires <dur>] [--max-uses <n>] [--max-depth <n>] [--session <id>]
 *   eris mandate revoke <mandate_id> [--mandate <mnd_ handle> [--session <id>]] [--invalidate]
 *
 * Each runs on `HeraCli.verb` over a `MandateAdapter` layer, the way `mandate use` does.
 *
 * Bearer handling: handles and claim tokens stay `Redacted` from the adapter to
 * `handoff.ts`, the one place either is printed (the verb's stdout payload). A claim is
 * never retried, since a lost answer may already have minted the handle: the next claim is
 * `mandate-already-claimed`. `--wait` therefore polls only while the answer is `pending`.
 *
 * Every argument a verb can refuse locally (scopes, bounds, `--timeout` without `--wait`,
 * `--invalidate`) is refused before the `eris login` layer is read, so a signed-out caller with a
 * bad argument gets `mandate-usage`, not `eris-login-required`.
 *
 * Exit status: 0 done; 2 `mandate-usage` (nothing sent); 3 precondition or refusal (not signed in,
 * missing/malformed handle, missing session, a service refusal, rate limited, unreachable, contract
 * mismatch, `--invalidate`), with empty stdout; 124 `--wait` ended before the signer approved.
 */
import type { VerbContext } from "../../src/cli/gateway";
import { type MandateDeps, type MandateNow } from "./common";
/** The deps the issue verbs add over `MandateDeps`: a clock and a poll interval (tests). */
export interface MandateIssueDeps extends MandateDeps {
    /** Milliseconds since the epoch. */
    now?: MandateNow;
    /** `request --wait`'s poll interval in ms (default 2000). */
    pollMs?: number;
}
export declare function runMandateRequest(args: string[], ctx: VerbContext, deps?: MandateIssueDeps): Promise<number>;
export declare function runMandateMint(args: string[], ctx: VerbContext, deps?: MandateIssueDeps): Promise<number>;
export declare function runMandateRevoke(args: string[], ctx: VerbContext, deps?: MandateIssueDeps): Promise<number>;
