/**
 * verb-unsubscribe.ts — `eris bus unsubscribe <machine> [--member <id>]`: ask the hub to delete
 * a machine's subscriber row and close its sockets (`DELETE /v1/bus/machines/<machine>[?member=<id>]`).
 * It authenticates with the `eris login` bearer and needs no daemon, session or `bus.sock`.
 *
 * stdout is `<machine>\t<removed|not_found>\t<closed>`, or with `--output json` one object with the
 * same three fields; diagnostics go to stderr.
 */

import { homedir } from "node:os";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { ErisError, HeraCli, HeraHttp, RateLimitedError, fn } from "@sibylline-labs/hera/cli";
import { BusMachineId } from "eris/bus-contract";
import { loginRequired } from "../../src/cli/gateway";
import { rateLimitedText } from "../../src/cli/gateway";
import { loginCredential } from "../../src/cli/gateway";
import { readVerbArgs, usageLine } from "./verbs";
import type { VerbContext } from "../../src/cli/gateway";
import { heraCtx } from "../../src/cli/gateway";

const HELP = `Usage: ${usageLine("bus unsubscribe")}

Remove a machine's subscriber row from your org's bus hub and close its open
sockets. Use it to clear a stale machine ('eris bus status' and Dash list them).
It calls the hub with your 'eris login': no daemon or session is needed.

Operand and flags:
  <machine>        The machine id (a bus machine id: letters, digits, . _ : -,
                   at most 64 characters)
  --member <ULID>  The member whose machine it is (an admin removing another
                   member's machine), 26 uppercase Crockford characters; omit it
                   for your own

Prints <machine><TAB>removed or not_found<TAB><sockets closed>. Removing a machine
that has no row is not an error: it prints not_found. --output json prints one
object with machine, removed and closed.

Exit status: 0 done (removed or not_found); 2 the arguments were refused;
3 not signed in (eris-login-required), no permission (bus-unsubscribe-forbidden),
or the hub did not answer (bus-hub-unreachable).
See docs/BUS.md.
`;

const UnsubscribeArgs = Schema.Struct({
  machine: BusMachineId,
  member: Schema.optionalKey(Schema.String.check(Schema.isPattern(/^[0-9A-HJKMNP-TV-Z]{26}$/, { expected: "--member as a member ULID (26 uppercase Crockford characters)" }))),
});

/** The hub's answer: the row existed (`removed`) and how many sockets closed. */
const UnsubscribeReply = Schema.Struct({ removed: Schema.Boolean, closed: Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0)) });

const TIMEOUT_MS = 10_000;
const REPLY_MAX_BYTES = 4096;
const docs = (slug: string) => `docs/ERRORS.md#${slug}`;

/** The request path and query for `machine` (and `member`) under a login URL. */
export function unsubscribeUrl(url: string, machine: string, member?: string): string {
  const base = `${url.replace(/\/+$/, "")}/v1/bus/machines/${encodeURIComponent(machine)}`;
  return member === undefined ? base : `${base}?member=${encodeURIComponent(member)}`;
}

type HttpFailure = RateLimitedError | Exclude<Parameters<typeof ErisError.fromHttpError>[0], RateLimitedError>;

/** The refusal that names a failed unsubscribe's fix. */
export function unsubscribeRefusal(err: HttpFailure): ErisError {
  if (!RateLimitedError.is(err) && err.reason === "HttpStatusError") {
    if (err.status === 401) return loginRequired("the gateway refused the eris login token (401)");
    if (err.status === 402 || err.status === 403) {
      return ErisError.precondition("bus-unsubscribe-forbidden", {
        what: `the gateway refused the unsubscribe (HTTP ${err.status}): this login has no bus write scope or entitlement, it is a service token, or the machine belongs to another member`,
        fix: "Sign in as a member of an org entitled to the bus ('eris login'); removing another member's machine needs an org admin.",
        docs: docs("bus-unsubscribe-forbidden"),
      });
    }
  }
  const what = RateLimitedError.is(err) ? `the gateway rate-limited the unsubscribe (429): ${rateLimitedText({ retryAfterMs: err.retryAfterMs ?? (err.retryAfterSeconds === null ? null : err.retryAfterSeconds * 1000) })}` : `the unsubscribe did not complete (${err.reason}${err.status === undefined ? "" : `, HTTP ${err.status}`})`;
  return ErisError.precondition("bus-hub-unreachable", {
    what,
    fix: "Re-run in a moment. If it persists, check the gateway ('eris whoami' shows the login URL).",
    docs: docs("bus-hub-unreachable"),
  });
}

/**
 * Remove a machine's subscriber row.
 *
 * @pragma:calls
 *   calls: srn:entrypoint:olympus-gateway/bus
 *   gated_by: srn:contract:olympus/object/token
 */
export async function runBusUnsubscribe(args: string[], ctx: VerbContext): Promise<number> {
  const a = readVerbArgs("bus unsubscribe", args, ctx, { help: HELP });
  if (a === null) return 0;
  const [machine] = a.pos;
  const typed = {
    ...(machine !== undefined ? { machine } : {}),
    ...(a.flags["--member"] !== undefined ? { member: a.flags["--member"] } : {}),
  };
  const verb = HeraCli.verb({
    name: "eris bus unsubscribe",
    slug: "bus-usage",
    args: UnsubscribeArgs,
    handler: (args, hctx) =>
      fn("BusCli.unsubscribe")(function* () {
        const login = yield* loginCredential(ctx.env, ctx.env.HOME ?? homedir());
        const res = yield* HeraHttp.delete(unsubscribeUrl(login.url, args.machine, args.member), {
          headers: { authorization: `Bearer ${login.token}` },
          redirect: "error",
          schema: UnsubscribeReply,
          maxBytes: REPLY_MAX_BYTES,
          timeoutMs: TIMEOUT_MS,
        }).pipe(Effect.mapError(unsubscribeRefusal));
        const { removed, closed } = res.data;
        hctx.stdout(hctx.isJson ? `${JSON.stringify({ machine: args.machine, removed, closed })}\n` : `${args.machine}\t${removed ? "removed" : "not_found"}\t${closed}\n`);
      })(),
  });
  return verb.run(typed, heraCtx(ctx));
}
