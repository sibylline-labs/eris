/**
 * mandate.ts — `eris mandate <command>`: `use` here; request, mint and revoke in issue.ts;
 * inspect in inspect.ts; list and tree in list.ts; status, signers, break-glass, requests and
 * passkeys in admin.ts; policy in policy.ts.
 * `use` spends one use of a mandate bearer handle online, for hooks and CI.
 *
 *   eris mandate use --scope <sri> [--mandate <mnd_ handle>] [--session <id>] [--output json]
 *
 * The verb runs on `HeraCli.verb` over a `MandateAdapter` layer: the
 * mandate service on the `eris login` credential in production, or any layer a
 * test injects.
 *
 * Handle confinement: `--mandate` / `ERIS_MANDATE` is read and wrapped in
 * `effect/Redacted` only by `mandateHandleFromInput` in `handle.ts`,
 * never indexed here and never passed into `HeraCli.verb` args so a schema
 * decode failure can never echo it (rules `mandate-handle-confined` and
 * `mandate-handle-unprinted`). Any argument error scrubs `mnd_`/`mct_` tokens
 * and flattens newlines before printing a `mandate-usage` failure block.
 *
 * Exit status: 0 granted (stdout: `<use_id>` in text mode, `MandateUseGranted`
 * JSON under `--output json`); 2 `mandate-usage` (bad args, scope, or session,
 * nothing sent); 3 precondition or refusal (not signed in, missing/malformed
 * handle, missing session, refused by the Mandate service, rate limited,
 * unreachable, contract mismatch), with empty stdout. Never retried.
 */
import type { VerbContext } from "../../src/cli/gateway";
import { resolveMandateSession, type MandateDeps } from "./common";
export { resolveMandateSession, type MandateDeps };
export declare function runMandate(args: string[], ctx: VerbContext, deps?: MandateDeps): Promise<number>;
