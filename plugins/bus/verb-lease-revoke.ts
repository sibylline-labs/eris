/**
 * verb-lease-revoke.ts — `eris bus lease revoke <lease id>`: end one sandbox lease before it
 * expires (`DELETE /v1/bus/leases/<id>`). It authenticates with the `eris login` bearer and needs no
 * daemon, session or `bus.sock`. The gateway lets only the lease's issuer or an org admin revoke it.
 *
 * stdout is `<lease id>\t<closed>` (the sockets the revoke closed), or with `--output json` one
 * object with `lease_id` and `closed`; diagnostics go to stderr.
 */

import { homedir } from "node:os";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { ErisError, HeraCli, HeraHttp, RateLimitedError, fn } from "@sibylline-labs/hera/cli";
import { BUS_LEASES_PATH } from "eris/bus-contract";
import { loginCredential, loginRequired, rateLimitedText } from "../../src/cli/gateway";
import { readVerbArgs, usageLine } from "./verbs";
import type { VerbContext } from "../../src/cli/gateway";
import { heraCtx } from "../../src/cli/gateway";

const HELP = `Usage: ${usageLine("bus lease revoke")}

End a sandbox lease before it expires: the sandbox holding it loses its connection and
cannot reconnect. Use the lease id 'eris bus lease' printed on stderr when it minted
the lease (the id, never the obl_ secret). It calls the gateway with your 'eris login':
no daemon or session is needed.

Operand:
  <lease id>   The lease's id, 26 uppercase Crockford characters (a ULID)

Only the member who minted the lease or an org admin may revoke it.

Prints <lease id><TAB><sockets closed>. --output json prints one object with lease_id
and closed.

Exit status: 0 revoked; 2 the arguments were refused; 3 not signed in
(eris-login-required), no permission (bus-lease-revoke-forbidden), no such lease
(bus-lease-not-found), or the hub did not answer (bus-hub-unreachable).
See docs/BUS.md.
`;

const RevokeArgs = Schema.Struct({
  id: Schema.String.check(Schema.isPattern(/^[0-9A-HJKMNP-TV-Z]{26}$/, { expected: "a lease id (26 uppercase Crockford characters)" })),
});

/** The gateway's answer: the lease ended and how many sockets closed. */
const RevokeReply = Schema.Struct({ lease_id: Schema.String, closed: Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0)) });

const TIMEOUT_MS = 10_000;
const REPLY_MAX_BYTES = 4096;
const docs = (slug: string) => `docs/ERRORS.md#${slug}`;

/** The request URL that revokes `id` under a login URL. */
export function revokeUrl(url: string, id: string): string {
  return `${url.replace(/\/+$/, "")}${BUS_LEASES_PATH}/${encodeURIComponent(id)}`;
}

type HttpFailure = RateLimitedError | Exclude<Parameters<typeof ErisError.fromHttpError>[0], RateLimitedError>;

/** The refusal that names a failed revoke's fix. */
export function revokeRefusal(err: HttpFailure): ErisError {
  if (!RateLimitedError.is(err) && err.reason === "HttpStatusError") {
    if (err.status === 401) return loginRequired("the gateway refused the eris login token (401)");
    if (err.status === 402 || err.status === 403) {
      return ErisError.precondition("bus-lease-revoke-forbidden", {
        what: `the gateway refused the revoke (HTTP ${err.status}): this login has no bus write scope or entitlement, or it is a service token (a revoke is a member's action)`,
        fix: "Sign in as a member of an org entitled to the bus ('eris login').",
        docs: docs("bus-lease-revoke-forbidden"),
      });
    }
    if (err.status === 404) {
      return ErisError.precondition("bus-lease-not-found", {
        what: "the gateway answered the revoke with HTTP 404: no lease with that id is yours to revoke (it does not exist, has ended, or another member minted it and you are not an admin)",
        fix: "Check the id against the one 'eris bus lease' printed when it minted the lease; an org admin may revoke any lease.",
        docs: docs("bus-lease-not-found"),
      });
    }
  }
  const what = RateLimitedError.is(err)
    ? `the gateway rate-limited the revoke (429): ${rateLimitedText({ retryAfterMs: err.retryAfterMs ?? (err.retryAfterSeconds === null ? null : err.retryAfterSeconds * 1000) })}`
    : `the revoke did not complete (${err.reason}${err.status === undefined ? "" : `, HTTP ${err.status}`})`;
  return ErisError.precondition("bus-hub-unreachable", {
    what,
    fix: "Re-run in a moment. If it persists, check the gateway ('eris whoami' shows the login URL).",
    docs: docs("bus-hub-unreachable"),
  });
}

/**
 * End one lease.
 *
 * @pragma:calls
 *   calls: srn:entrypoint:olympus-gateway/bus
 *   gated_by: srn:contract:olympus/object/token
 */
export async function runBusLeaseRevoke(args: string[], ctx: VerbContext): Promise<number> {
  const a = readVerbArgs("bus lease revoke", args, ctx, { help: HELP });
  if (a === null) return 0;
  const [id] = a.pos;
  const verb = HeraCli.verb({
    name: "eris bus lease revoke",
    slug: "bus-usage",
    args: RevokeArgs,
    handler: (args, hctx) =>
      fn("BusCli.leaseRevoke")(function* () {
        const login = yield* loginCredential(ctx.env, ctx.env.HOME ?? homedir());
        const res = yield* HeraHttp.delete(revokeUrl(login.url, args.id), {
          headers: { authorization: `Bearer ${login.token}` },
          redirect: "error",
          schema: RevokeReply,
          maxBytes: REPLY_MAX_BYTES,
          timeoutMs: TIMEOUT_MS,
        }).pipe(Effect.mapError(revokeRefusal));
        const { lease_id, closed } = res.data;
        hctx.stdout(hctx.isJson ? `${JSON.stringify({ lease_id, closed })}\n` : `${lease_id}\t${closed}\n`);
      })(),
  });
  return verb.run(id !== undefined ? { id } : {}, heraCtx(ctx));
}
