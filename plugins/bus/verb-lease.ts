/**
 * verb-lease.ts — `eris bus lease --subscribe <patterns> [--publish <patterns>] [--caller <session>]
 * [--ttl <seconds>]`: mint one `obl_` sandbox lease for your org's bus
 * (`POST /v1/bus/leases`), scoped to the subjects it may subscribe to and publish on. It
 * authenticates with the `eris login` bearer and needs no daemon, session or `bus.sock`.
 *
 * stdout is the lease alone (the only time its plaintext exists: the hub stores a hash), or with
 * `--output json` one object with `lease_id`, `lease` and `expires_at`; the lease id and expiry go to
 * stderr as an INFO line. The patterns are sent exactly as typed once they decode under the vendored
 * `bus-channel@1` grammar: the gateway and the hub, not this client, hold a lease to its issuer's grant.
 */

import { homedir } from "node:os";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { info, sanitizeDisplay } from "../../src/cli/gateway";
import { ErisError, HeraCli, HeraHttp, RateLimitedError, fn } from "@sibylline-labs/hera/cli";
import {
  BUS_LEASE_TTL_MAX_SECONDS,
  BUS_LEASE_TTL_MIN_SECONDS,
  BusLeaseMinted,
  type BusLeaseMintInput,
  BusSessionId,
  decodeBusLeaseMintInput,
} from "eris/bus-contract";
import { BUS_LEASES_PATH } from "eris/bus-contract";
import { loginRequired } from "../../src/cli/gateway";
import { rateLimitedText } from "../../src/cli/gateway";
import { loginCredential } from "../../src/cli/gateway";
import { flagNamesOf, groupArgs, readVerbArgs, usageLine } from "./verbs";
import type { VerbContext } from "../../src/cli/gateway";
import { heraCtx } from "../../src/cli/gateway";

const HELP = `Usage: ${usageLine("bus lease")}

Mint a sandbox lease for your org's bus: a short-lived credential (obl_...) that
lets a cloud sandbox connect straight to the gateway, with no daemon and no
'eris login'. A lease can only subscribe to and publish on the subjects you list,
and it ends when it expires, when you or an admin revoke it, or when you leave
the org. It is shown once: the hub keeps only a hash.

Flags:
  --subscribe <patterns>  Required. Comma-separated subjects the sandbox may
                          subscribe to: session:<id>, agent:<name>, issue:<KEY>,
                          repo:<owner/name>, lane:<slug>, or a prefix of one
                          ending in its only * (at most 32)
  --publish <patterns>    Comma-separated subjects it may publish on (default:
                          none)
  --caller <session>      The session allowed to wake the sandbox's sessions
  --ttl <seconds>         Lifetime, ${BUS_LEASE_TTL_MIN_SECONDS} to ${BUS_LEASE_TTL_MAX_SECONDS} (the hub's default when absent)
  --output json           One object with lease_id, lease and expires_at

Prints the lease on stdout and its id and expiry on stderr. Give it to the
sandbox as ERIS_BUS_LEASE, with ERIS_BUS_URL set to this gateway's URL.

Subcommand: 'eris bus lease revoke <lease id>' ends a lease before it expires.

Exit status: 0 minted; 2 the arguments were refused; 3 not signed in
(eris-login-required), no permission (bus-lease-forbidden), channels not enabled
for the org (bus-lease-unavailable), or the hub did not answer (bus-hub-unreachable).
See docs/BUS.md.
`;

const LeaseArgs = Schema.Struct({
  subscribe: Schema.String.check(Schema.isPattern(/\S/, { expected: "--subscribe as a comma-separated list of subjects" })),
  publish: Schema.optionalKey(Schema.String),
  caller: Schema.optionalKey(BusSessionId),
  ttl: Schema.optionalKey(Schema.String.check(Schema.isPattern(/^[1-9][0-9]{1,5}$/, { expected: "--ttl as a whole number of seconds" }))),
});

const TIMEOUT_MS = 10_000;
const REPLY_MAX_BYTES = 4096;
const docs = (slug: string) => `docs/ERRORS.md#${slug}`;

const split = (raw: string | undefined): string[] => (raw === undefined || raw.trim() === "" ? [] : raw.split(",").map((p) => p.trim()));

type HttpFailure = RateLimitedError | Exclude<Parameters<typeof ErisError.fromHttpError>[0], RateLimitedError>;

/** The refusal that names a failed mint's fix. */
export function leaseRefusal(err: HttpFailure): ErisError {
  if (!RateLimitedError.is(err) && err.reason === "HttpStatusError") {
    if (err.status === 401) return loginRequired("the gateway refused the eris login token (401)");
    if (err.status === 402 || err.status === 403) {
      return ErisError.precondition("bus-lease-forbidden", {
        what: `the gateway refused the lease mint (HTTP ${err.status}): this login has no bus write scope or entitlement, or it is a service token (a lease is minted by a member)`,
        fix: "Sign in as a member of an org entitled to the bus ('eris login'), or ask the org admin to grant it.",
        docs: docs("bus-lease-forbidden"),
      });
    }
    if (err.status === 404) {
      return ErisError.precondition("bus-lease-unavailable", {
        what: "the gateway answered the lease mint with HTTP 404: fleet channels are not enabled for this org, or the gateway has no bus bound",
        fix: "Ask the org admin to enable bus channels for the org; nothing was minted.",
        docs: docs("bus-lease-unavailable"),
      });
    }
  }
  const what = RateLimitedError.is(err)
    ? `the gateway rate-limited the lease mint (429): ${rateLimitedText({ retryAfterMs: err.retryAfterMs ?? (err.retryAfterSeconds === null ? null : err.retryAfterSeconds * 1000) })}`
    : `the lease mint did not complete (${err.reason}${err.status === undefined ? "" : `, HTTP ${err.status}`})`;
  return ErisError.precondition("bus-hub-unreachable", {
    what,
    fix: "Re-run in a moment. If it persists, check the gateway ('eris whoami' shows the login URL).",
    docs: docs("bus-hub-unreachable"),
  });
}

/**
 * Mint one lease on the `eris login` bearer (`POST /v1/bus/leases`): the minted lease, its id and
 * expiry, and the gateway origin it was minted against (the only origin it may be
 * sent to).
 *
 * @pragma:calls
 *   calls: srn:entrypoint:olympus-gateway/bus
 *   gated_by: srn:contract:olympus/object/token
 */
export const mintLease = fn("BusCli.mintLease")(function* (env: Readonly<Record<string, string | undefined>>, home: string, input: BusLeaseMintInput) {
  const login = yield* loginCredential(env, home);
  const url = login.url.replace(/\/+$/, "");
  const res = yield* HeraHttp.post(`${url}${BUS_LEASES_PATH}`, {
    headers: { authorization: `Bearer ${login.token}` },
    redirect: "error",
    body: input,
    schema: BusLeaseMinted,
    maxBytes: REPLY_MAX_BYTES,
    timeoutMs: TIMEOUT_MS,
  }).pipe(Effect.mapError(leaseRefusal));
  return { ...res.data, url };
});

export async function runBusLease(args: string[], ctx: VerbContext): Promise<number> {
  // A first word that is neither a flag of this verb nor `--help` names a subcommand; the only one is `revoke`.
  const g = groupArgs("bus lease", args);
  if (g.kind === "sub") return (await import("./verb-lease-revoke")).runBusLeaseRevoke(g.rest, ctx);
  if (g.kind === "unknown" && !flagNamesOf("bus lease").has(g.sub.split("=")[0]!)) {
    return HeraCli.verb({
      name: "eris bus lease",
      slug: "bus-usage",
      handler: () =>
        fn("BusCli.leaseUnknown")(function* () {
          return yield* ErisError.usage("bus-usage", {
            what: `Unknown bus lease command: ${sanitizeDisplay(g.sub)}`,
            fix: "Run eris bus lease --help: a lease is minted with --subscribe, or ended with 'revoke <lease id>'.",
            docs: docs("bus-usage"),
          });
        })(),
    }).run(undefined, heraCtx(ctx));
  }
  const a = readVerbArgs("bus lease", args, ctx, { help: HELP });
  if (a === null) return 0;
  const typed = {
    ...(a.flags["--subscribe"] !== undefined ? { subscribe: a.flags["--subscribe"] } : {}),
    ...(a.flags["--publish"] !== undefined ? { publish: a.flags["--publish"] } : {}),
    ...(a.flags["--caller"] !== undefined ? { caller: a.flags["--caller"] } : {}),
    ...(a.flags["--ttl"] !== undefined ? { ttl: a.flags["--ttl"] } : {}),
  };
  const verb = HeraCli.verb({
    name: "eris bus lease",
    slug: "bus-usage",
    args: LeaseArgs,
    handler: (args, hctx) =>
      fn("BusCli.lease")(function* () {
        const input = decodeBusLeaseMintInput({
          can_subscribe: split(args.subscribe),
          can_publish: split(args.publish),
          ...(args.caller === undefined ? {} : { caller_session: args.caller }),
          ...(args.ttl === undefined ? {} : { ttl_seconds: Number(args.ttl) }),
        });
        if (Result.isFailure(input)) {
          return yield* ErisError.usage("bus-usage", {
            what: `the lease request is not valid: ${BUS_LEASE_TTL_MIN_SECONDS} to ${BUS_LEASE_TTL_MAX_SECONDS} s, 1 to 32 distinct --subscribe subjects, at most 32 --publish subjects, each a channel subject or a prefix ending in its only *`,
            fix: "Fix the flags; see 'eris bus lease --help'.",
            docs: docs("bus-usage"),
          });
        }
        const { lease_id, lease, expires_at } = yield* mintLease(ctx.env, ctx.env.HOME ?? homedir(), input.success);
        info(`lease ${lease_id} expires ${expires_at}`, ctx.stderr);
        hctx.stdout(hctx.isJson ? `${JSON.stringify({ lease_id, lease, expires_at })}\n` : `${lease}\n`);
      })(),
  });
  return verb.run(typed, heraCtx(ctx));
}
