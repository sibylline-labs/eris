/**
 * list.ts — `eris mandate list`: the mandates this login may read. It spends nothing.
 *
 *   eris mandate list [--session <id>] [--output json]
 *
 * Invariants:
 *  - It presents the login only: no handle is read, so an ambient `ERIS_MANDATE` is never sent.
 *  - `--output json` prints the service's list without each node's `jws`: the wire schema does not
 *    decode it. The adapter refuses a reply holding anything shaped like a handle or claim token.
 *
 * Exit status: 0 printed; 2 `mandate-usage` (nothing sent); 3 a precondition or a refusal, with empty stdout.
 */

import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { fn, HeraCli } from "@sibylline-labs/hera/cli";
import { heraCtx, type VerbContext } from "../../src/cli/gateway";
import { MandateAdapter, toErisError } from "./adapter";
import { liveLayer, type MandateDeps, readMandateArgs, resolveMandateSession, safeSessionArg } from "./common";
import { usageLine } from "./verbs";
import type { MandateList } from "./wire";

const HELP = `Usage: ${usageLine("mandate list")}

List the mandates this login may read. Reading spends nothing, and no handle is
presented: ERIS_MANDATE in the environment is ignored.

  --session <id>         Presenting session id (default: session:<CLAUDE_CODE_SESSION_ID>
                         or session:<OPENCODE_SESSION_ID>). A member sees the mandates
                         its role or tree covers; a service token only those its session holds
  --output json          {visibility, nodes, uses}: each node is {id, parent_id, root_id, digest,
                         claims, revoked, revoked_at, uses_spent, signer_grant_id, created_at}
                         and each use {use_id, mandate_id, scope, used_at, widened_by}.
                         The signed attestation (jws) is never printed

Text prints one line per mandate, TAB-separated, nothing for an empty list:
  <id> <revoked: yes|no> <expires: ISO time> <uses: spent/max> <max_depth> <scope>...
with each scope in its own trailing column.

Exit status: 0 printed; 2 invalid arguments (mandate-usage); 3 not signed in, refused,
unreachable or contract mismatch.
See docs/MANDATE.md.
`;

const Args = Schema.Struct({ session: Schema.optionalKey(safeSessionArg()) });

const iso = (seconds: number): string => new Date(seconds * 1000).toISOString();

/** The text rendering: one tab-separated line per mandate. */
export function listLines(list: MandateList): string[] {
  return list.nodes.map((n) =>
    [n.id, n.revoked ? "yes" : "no", iso(n.claims.exp), `${n.uses_spent}/${n.claims.max_uses}`, n.claims.max_depth, ...n.claims.scopes].join("\t"),
  );
}

export async function runMandateList(args: string[], ctx: VerbContext, deps: MandateDeps = {}): Promise<number> {
  const parsed = readMandateArgs("mandate list", args, ctx, HELP);
  if (Result.isFailure(parsed)) return parsed.failure;
  if (parsed.success === null) return 0;
  const { flags } = parsed.success;
  const verb = HeraCli.verb({
    name: "eris mandate list",
    slug: "mandate-usage",
    args: Args,
    layer: liveLayer(ctx, deps),
    handler: (a, hctx) =>
      fn("MandateCli.list")(function* () {
        const api = yield* MandateAdapter.current;
        const list = yield* Effect.mapError(api.listNodes({ session: resolveMandateSession(a.session, ctx.env) }), toErisError);
        const lines = listLines(list);
        hctx.stdout(hctx.isJson ? `${JSON.stringify(list)}\n` : lines.length === 0 ? "" : `${lines.join("\n")}\n`);
      })(),
  });
  return verb.run({ ...(flags["--session"] !== undefined ? { session: flags["--session"] } : {}) }, heraCtx(ctx, deps.cwd));
}
