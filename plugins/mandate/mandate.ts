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

import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { ErisError, HeraCli, fn } from "@sibylline-labs/hera/cli";
import { canonicalMandateScope, type MandateScope } from "./wire";
import { ok, renderFailureBlock } from "../../src/cli/gateway";
import { MandateAdapter, toErisError } from "./adapter";
import { mandateHandleFromInput, requireMandateHandle } from "./handle";
import { heraCtx } from "../../src/cli/gateway";
import { groupArgs, usageLine } from "./verbs";
import type { VerbContext } from "../../src/cli/gateway";
import {
  CanonicalScopeArg,
  safeSessionArg,
  liveLayer,
  readMandateArgs,
  resolveMandateSession,
  scrubDiagnostic,
  type MandateDeps,
} from "./common";

export { resolveMandateSession, type MandateDeps };

const USAGE = `Usage: eris mandate <command>

Spend a Mandate bearer handle online against the mandate service, for
agent hooks and CI jobs.

Commands:
  use --scope <sri> [--mandate <mnd_ handle>] [--session <id>] [--output json]
      Spend one use of a Mandate handle for a canonical scope; prints the use id
      (or the granted record under --output json)
  request --scope <sri>... [--wait] [--expires <dur>] [--max-uses <n>] [--max-depth <n>]
      Ask a member to sign a passkey root; --wait polls and prints the minted handle
  mint --scope <sri>... [--parent <mnd_ handle>] [--expires <dur>] [--max-uses <n>]
      Attenuate a parent handle into a child handle for a subagent or loop
  revoke <mandate_id> [--mandate <mnd_ handle>] [--session <id>]
      End a mandate and every live child
  inspect [<mandate_id>] [--mandate <mnd_ handle>] [--session <id>] [--output json]
      Read a mandate's scopes, expiry and uses; spends nothing
  list [--session <id>] [--output json]
      List the mandates this login may read; spends nothing
  tree [--session <id>] [--output json]
      Show the mandates this login may read as a delegation tree; spends nothing
  status [--output json]
      Show the org's mandate governance state, active break-glass and your signer roles
  signers <list|revoke> ...
      List org signer grants or revoke a signer grant
  break-glass veto <break_glass_id> [--output json]
      Veto a pending break-glass request
  requests <list|reject> ...
      List signer-visible root requests or reject a pending request
  policy <get|set> ...
      Read or update the org's mandate policy (widening hands off to passkey approval)
  passkeys remove <credential_id> [--output json]
      Remove one of your enrolled passkeys

Handles and claim tokens print only as the payload of request --wait, request and mint.

Config: 'eris login' (or ERIS_YAKS_TOKEN with ERIS_YAKS_URL), the same sign-in as
'eris gate'. Handle: --mandate or ERIS_MANDATE (kept redacted; never printed).
See docs/MANDATE.md.
`;

const USE_HELP = `Usage: ${usageLine("mandate use")}

Spend one use of a Mandate bearer handle against the mandate service.
One call makes one attempt and is never auto-retried, so a counted mandate chain
is never charged twice.

Flags:
  --scope <sri>          Required. Canonical sr:us:mandate:<domain>:<action>[?k=v]
                         scope to spend (query params are canonicalized before send)
  --mandate <handle>     The mnd_<org>_<secret> handle (default: ERIS_MANDATE;
                         --mandate takes precedence over ERIS_MANDATE)
  --session <id>         Presenting session id (default: session:<CLAUDE_CODE_SESSION_ID>
                         or session:<OPENCODE_SESSION_ID>; must not carry mnd_/mct_)
  --output json          Print the MandateUseGranted JSON object (id, use_id, root_id,
                         scope, chain_digest, attestation, used_at) with empty stderr

In text mode, stdout prints <use_id> alone and stderr prints one summary line.
The handle is never written to stdout, stderr, logs, or error messages.

Exit status: 0 granted; 2 invalid arguments (mandate-usage, nothing sent); 3 not
signed in, missing/malformed handle, missing session, refused by the Mandate
service, rate limited, unreachable, or contract mismatch, with no payload on stdout.
See docs/MANDATE.md.
`;

const UseArgs = Schema.Struct({
  scope: CanonicalScopeArg,
  session: Schema.optionalKey(safeSessionArg()),
});

async function runUse(args: string[], ctx: VerbContext, deps: MandateDeps): Promise<number> {
  const parsedArgs = readMandateArgs("mandate use", args, ctx, USE_HELP);
  if (Result.isFailure(parsedArgs)) return parsedArgs.failure;
  const a = parsedArgs.success;
  if (a === null) return 0;
  const f = a.flags;
  const handleRead = mandateHandleFromInput(f, ctx.env);
  const layer = liveLayer(ctx, deps);
  const verb = HeraCli.verb({
    name: "eris mandate use",
    slug: "mandate-usage",
    args: UseArgs,
    layer,
    handler: (parsed, hctx) =>
      fn("MandateCli.use")(function* () {
        const canonical = canonicalMandateScope(parsed.scope);
        if (canonical === null) {
          return yield* ErisError.usage("mandate-usage", {
            what: "mandate use: --scope is not a canonical sr:us:mandate:<domain>:<action>[?k=v] scope",
            fix: `Pass a valid scope SRI: ${usageLine("mandate use")}`,
            docs: "docs/ERRORS.md#mandate-usage",
          });
        }
        const mandateHandle = yield* requireMandateHandle(handleRead);
        const session = resolveMandateSession(parsed.session, ctx.env);
        if (session === null) {
          return yield* ErisError.precondition("mandate-session-required", {
            what: "mandate use: no presenting session id is available (neither --session nor CLAUDE_CODE_SESSION_ID / OPENCODE_SESSION_ID)",
            fix: "Run inside a Claude Code / OpenCode session, or pass --session <id> (e.g. a CI run id).",
            docs: "docs/ERRORS.md#mandate-session-required",
          });
        }
        const api = yield* MandateAdapter.current;
        const granted = yield* Effect.mapError(
          api.use({ mandateHandle, session, scope: canonical as MandateScope }),
          toErisError,
        );
        if (hctx.isJson) {
          hctx.stdout(`${JSON.stringify(granted)}\n`);
        } else {
          hctx.stdout(`${granted.use_id}\n`);
          ok(`mandate use granted (${granted.use_id}, mandate ${granted.id}, scope ${granted.scope})`, ctx.stderr);
        }
      })(),
  });
  const raw = {
    ...(f["--scope"] !== undefined ? { scope: f["--scope"] } : {}),
    ...(f["--session"] !== undefined ? { session: f["--session"] } : {}),
  };
  return verb.run(raw, heraCtx(ctx, deps.cwd));
}

export async function runMandate(args: string[], ctx: VerbContext, deps: MandateDeps = {}): Promise<number> {
  const g = groupArgs("mandate", args);
  switch (g.kind) {
    case "bare":
    case "help":
      ctx.stdout.write(USAGE);
      return 0;
    case "sub":
      switch (g.sub) {
        case "request":
          return (await import("./issue")).runMandateRequest(g.rest, ctx, deps);
        case "mint":
          return (await import("./issue")).runMandateMint(g.rest, ctx, deps);
        case "revoke":
          return (await import("./issue")).runMandateRevoke(g.rest, ctx, deps);
        case "inspect":
          return (await import("./inspect")).runMandateInspect(g.rest, ctx, deps);
        case "list":
          return (await import("./list")).runMandateList(g.rest, ctx, deps);
        case "tree":
          return (await import("./list")).runMandateTree(g.rest, ctx, deps);
        case "status":
          return (await import("./admin")).runMandateStatus(g.rest, ctx, deps);
        case "signers":
          return (await import("./admin")).runMandateSigners(g.rest, ctx, deps);
        case "break-glass":
          return (await import("./admin")).runMandateBreakGlass(g.rest, ctx, deps);
        case "requests":
          return (await import("./admin")).runMandateRequests(g.rest, ctx, deps);
        case "policy":
          return (await import("./policy")).runMandatePolicy(g.rest, ctx, deps);
        case "passkeys":
          return (await import("./admin")).runMandatePasskeys(g.rest, ctx, deps);
        default:
          return runUse(g.rest, ctx, deps);
      }
    case "unknown":
      ctx.stderr.write(
        renderFailureBlock(
          {
            slug: "mandate-usage",
            what: `Unknown mandate command: ${scrubDiagnostic(g.sub)}`,
            fix: "Run 'eris mandate --help' to list the mandate commands.",
            docs: "docs/ERRORS.md#mandate-usage",
          },
          ctx.erisDir,
        ),
      );
      return 2;
  }
}
