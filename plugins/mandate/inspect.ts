/**
 * inspect.ts — `eris mandate inspect`: read one mandate and what it has spent. It spends nothing.
 *
 *   eris mandate inspect <mandate_id> [--session <id>]      by public id, as the login sees it
 *   eris mandate inspect [--mandate <mnd_ handle>] [--session <id>]   the mandate a handle holds
 *
 * Invariants:
 *  - An id wins over `ERIS_MANDATE` in the environment, so naming a mandate never presents a handle;
 *    an id beside an explicit `--mandate` is refused, since the two may name different mandates.
 *  - The handle stays `Redacted` and only the service's public view is printed. The adapter refuses a
 *    reply that echoes the handle it was sent.
 *
 * Exit status: 0 printed; 2 `mandate-usage` (nothing sent); 3 a precondition or a refusal, with empty stdout.
 */

import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { ErisError, fn, HeraCli } from "@sibylline-labs/hera/cli";
import { heraCtx, type VerbContext } from "../../src/cli/gateway";
import { MandateAdapter, toErisError } from "./adapter";
import { liveLayer, type MandateDeps, readMandateArgs, resolveMandateSession, safeSessionArg } from "./common";
import { mandateFlagGiven, mandateHandleFromInput, requireMandateHandle } from "./handle";
import { usageLine } from "./verbs";
import { MandateId, type MandateNodeRead } from "./wire";

const HELP = `Usage: ${usageLine("mandate inspect")}

Read one mandate: its scopes, expiry, uses spent, delegation depth and whether it
was revoked. Reading spends nothing.

  <mandate_id>           The mandate to read (its public id, not a handle). A login
                         sees the mandates its role or its own tree covers
  --mandate <handle>     Read the mandate this mnd_<org>_<secret> handle holds
                         (default with no <mandate_id>: ERIS_MANDATE)
  --session <id>         Presenting session id (default: session:<CLAUDE_CODE_SESSION_ID>
                         or session:<OPENCODE_SESSION_ID>). Needed with a handle
  --output json          The service's record: {claims, digest, revoked, uses_spent, uses}

Text prints one '<field><TAB><value>' line per field, a 'scope' line per scope and a
'use' line per recorded use. A handle is never printed.

Exit status: 0 printed; 2 invalid arguments (mandate-usage); 3 not signed in,
missing/malformed handle, missing session, refused, unreachable or contract mismatch.
See docs/MANDATE.md.
`;

const Args = Schema.Struct({ id: Schema.optionalKey(MandateId), session: Schema.optionalKey(safeSessionArg()) });

const iso = (seconds: number): string => new Date(seconds * 1000).toISOString();

/** The text rendering: one tab-separated line per fact. */
export function inspectLines(node: MandateNodeRead): string[] {
  const c = node.claims;
  const row = (field: string, ...values: ReadonlyArray<string | number>) => [field, ...values].join("\t");
  return [
    row("id", c.id),
    row("root", c.root_id),
    row("parent", c.parent?.id ?? "-"),
    row("revoked", node.revoked ? "yes" : "no"),
    row("issued", iso(c.iat)),
    row("expires", iso(c.exp)),
    row("uses", `${node.uses_spent}/${c.max_uses}`),
    row("max_depth", c.max_depth),
    row("principal", c.principal._tag === "member" ? c.principal.member_id : c.principal.session_id),
    row("holder_session", c.holder_session ?? "-"),
    ...c.scopes.map((s) => row("scope", s)),
    ...node.uses.map((u) => row("use", u.used_at, u.use_id, u.scope)),
  ];
}

export async function runMandateInspect(args: string[], ctx: VerbContext, deps: MandateDeps = {}): Promise<number> {
  const parsed = readMandateArgs("mandate inspect", args, ctx, HELP);
  if (Result.isFailure(parsed)) return parsed.failure;
  if (parsed.success === null) return 0;
  const { flags, pos } = parsed.success;
  const [id] = pos;
  const explicitHandle = mandateFlagGiven(flags);
  const handleRead = mandateHandleFromInput(flags, ctx.env);
  const verb = HeraCli.verb({
    name: "eris mandate inspect",
    slug: "mandate-usage",
    args: Args,
    layer: liveLayer(ctx, deps),
    handler: (a, hctx) =>
      fn("MandateCli.inspect")(function* () {
        if (a.id !== undefined && explicitHandle) {
          return yield* ErisError.usage("mandate-usage", {
            what: "mandate inspect: <mandate_id> and --mandate name a mandate each",
            fix: `Pass one of them: ${usageLine("mandate inspect")}`,
            docs: "docs/ERRORS.md#mandate-usage",
          });
        }
        const session = resolveMandateSession(a.session, ctx.env);
        const api = yield* MandateAdapter.current;
        if (a.id !== undefined) {
          return yield* print(hctx, yield* Effect.mapError(api.readNode({ _tag: "id", mandateId: a.id, session }), toErisError));
        }
        const mandateHandle = yield* requireMandateHandle(handleRead, "mandate inspect", "<mandate_id>, --mandate or ERIS_MANDATE");
        if (session === null) {
          return yield* ErisError.precondition("mandate-session-required", {
            what: "mandate inspect: reading by handle needs the presenting session (neither --session nor CLAUDE_CODE_SESSION_ID / OPENCODE_SESSION_ID)",
            fix: "Run inside a Claude Code / OpenCode session, or pass --session <id>.",
            docs: "docs/ERRORS.md#mandate-session-required",
          });
        }
        return yield* print(hctx, yield* Effect.mapError(api.readNode({ _tag: "handle", mandateHandle, session }), toErisError));
      })(),
  });
  return verb.run({ ...(id !== undefined ? { id } : {}), ...(flags["--session"] !== undefined ? { session: flags["--session"] } : {}) }, heraCtx(ctx, deps.cwd));
}

const print = (hctx: { readonly isJson: boolean; readonly stdout: (t: string) => void }, node: MandateNodeRead): Effect.Effect<void> =>
  Effect.sync(() => hctx.stdout(hctx.isJson ? `${JSON.stringify(node)}\n` : `${inspectLines(node).join("\n")}\n`));
