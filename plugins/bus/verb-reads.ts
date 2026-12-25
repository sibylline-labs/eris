/**
 * verb-reads.ts — the hub reads over HTTP: `eris bus machines` (`GET /v1/bus/machines`) lists the
 * org's bus machines, and `eris bus recent [--limit <n>]` (`GET /v1/bus/recent`) lists the newest
 * events' headers. Both authenticate with the `eris login` bearer and need no daemon, session or
 * `bus.sock`; nothing is acked or moved.
 *
 * The server decides whose rows are shown: an org admin sees every member's machines and a member
 * their own, and a pull request event is withheld from a member who cannot read its repo.
 *
 * stdout is one tab-separated line per row, or with `--output json` one object; diagnostics go to
 * stderr. Text the hub sent is printed through `sanitizeDisplay`.
 */

import { homedir } from "node:os";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { ErisError, HeraCli, HeraHttp, RateLimitedError, fn } from "@sibylline-labs/hera/cli";
import { BUS_MACHINES_PATH } from "eris/bus-contract";
import { heraCtx, info, loginCredential, loginRequired, rateLimitedText, sanitizeDisplay } from "../../src/cli/gateway";
import type { VerbContext } from "../../src/cli/gateway";
import { readVerbArgs, usageLine } from "./verbs";

const BUS_RECENT_PATH = "/v1/bus/recent";
const RECENT_LIMIT_MAX = 50;
const RECENT_LIMIT_DEFAULT = 20;

const EXITS = `Exit status: 0 listed (an empty list is exit 0); 2 the arguments were refused;
3 not signed in (eris-login-required), no permission (bus-read-forbidden), or
the hub did not answer (bus-hub-unreachable).
See docs/BUS.md.
`;

const MACHINES_HELP = `Usage: ${usageLine("bus machines")}

List the machines subscribed to your org's bus hub, connected ones first: every
member's for an org admin, your own otherwise. It asks the hub with your
'eris login': no daemon or session is needed.

Prints one tab-separated line per machine,

  machine connected|offline lag last_seen_at member

where lag is how many events the machine has not acked and member is the id
'eris bus unsubscribe <machine> --member <id>' takes. --output json prints one
object: head (the newest event's seq) and machines, each with member_id,
machine_id, cursor, lag, connected, connected_at and last_seen_at.

${EXITS}`;

const RECENT_HELP = `Usage: ${usageLine("bus recent")}

List the newest events on your org's bus, newest first: a header per event, not
its envelope. It asks the hub with your 'eris login': no daemon or session is
needed, and nothing is acked. An event on a pull request whose repo you cannot
read on GitHub is left out. To filter events or read whole envelopes, use
'eris bus pull'.

  --limit <n>      The newest n events, 1 to ${RECENT_LIMIT_MAX} (default ${RECENT_LIMIT_DEFAULT})

Prints one tab-separated line per event: seq appended_at type subject.
--output json prints one object: entries, each with seq, type, subject and
appended_at.

${EXITS}`;

const Count = Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0));

const MachinesReply = Schema.Struct({
  head: Count,
  machines: Schema.Array(
    Schema.Struct({
      member_id: Schema.String,
      machine_id: Schema.String,
      cursor: Count,
      lag: Count,
      connected: Schema.Boolean,
      connected_at: Schema.String,
      last_seen_at: Schema.String,
    }),
  ),
});

/** `type` is a plain string, so an event type newer than this eris still lists. */
const RecentReply = Schema.Struct({
  entries: Schema.Array(Schema.Struct({ seq: Count, type: Schema.String, subject: Schema.String, appended_at: Schema.String })),
});

const RecentArgs = Schema.Struct({
  limit: Schema.optionalKey(Schema.String.check(Schema.isPattern(/^(?:[1-9]|[1-4][0-9]|50)$/, { expected: `--limit as an integer from 1 to ${RECENT_LIMIT_MAX}` }))),
});

const TIMEOUT_MS = 10_000;
/** An org's whole machine list; 50 event headers are far smaller. */
const REPLY_MAX_BYTES = 1024 * 1024;
const docs = (slug: string) => `docs/ERRORS.md#${slug}`;

type HttpFailure = RateLimitedError | Exclude<Parameters<typeof ErisError.fromHttpError>[0], RateLimitedError>;

/** The refusal that names a failed read's fix. */
function readRefusal(err: HttpFailure): ErisError {
  if (!RateLimitedError.is(err) && err.reason === "HttpStatusError") {
    if (err.status === 401) return loginRequired("the gateway refused the eris login token (401)");
    if (err.status === 402 || err.status === 403) {
      return ErisError.precondition("bus-read-forbidden", {
        what: `the gateway refused the bus read (HTTP ${err.status}): this login has no bus read scope or entitlement, or it is a service token (the bus serves members)`,
        fix: "Sign in as a member of an org entitled to the bus ('eris login'), or ask the org admin to grant it.",
        docs: docs("bus-read-forbidden"),
      });
    }
  }
  const what = RateLimitedError.is(err)
    ? `the gateway rate-limited the bus read (429): ${rateLimitedText({ retryAfterMs: err.retryAfterMs ?? (err.retryAfterSeconds === null ? null : err.retryAfterSeconds * 1000) })}`
    : `the bus read did not complete (${err.reason}${err.status === undefined ? "" : `, HTTP ${err.status}`})`;
  return ErisError.precondition("bus-hub-unreachable", {
    what,
    fix: "Re-run in a moment. If it persists, check the gateway ('eris whoami' shows the login URL).",
    docs: docs("bus-hub-unreachable"),
  });
}

/**
 * One GET as the signed-in member.
 *
 * @pragma:calls
 *   calls: srn:entrypoint:olympus-gateway/bus
 *   gated_by: srn:contract:olympus/object/token
 */
const readHub = <S extends typeof MachinesReply | typeof RecentReply>(ctx: VerbContext, pathAndQuery: string, schema: S) =>
  fn("BusCli.read")(function* () {
    const login = yield* loginCredential(ctx.env, ctx.env.HOME ?? homedir());
    const res = yield* HeraHttp.get(`${login.url.replace(/\/+$/, "")}${pathAndQuery}`, {
      headers: { authorization: `Bearer ${login.token}` },
      redirect: "error",
      schema,
      maxBytes: REPLY_MAX_BYTES,
      timeoutMs: TIMEOUT_MS,
    }).pipe(Effect.mapError(readRefusal));
    return res.data;
  })();

const row = (cells: readonly (string | number)[]): string => `${cells.map((c) => sanitizeDisplay(String(c))).join("\t")}\n`;

/** List the org's bus machines. */
export async function runBusMachines(args: string[], ctx: VerbContext): Promise<number> {
  if (readVerbArgs("bus machines", args, ctx, { help: MACHINES_HELP }) === null) return 0;
  const verb = HeraCli.verb({
    name: "eris bus machines",
    slug: "bus-usage",
    handler: (_args, hctx) =>
      fn("BusCli.machines")(function* () {
        const reply = yield* readHub(ctx, BUS_MACHINES_PATH, MachinesReply);
        if (hctx.isJson) return hctx.stdout(`${JSON.stringify(reply)}\n`);
        if (reply.machines.length === 0) return info("no machines are subscribed", ctx.stderr);
        hctx.stdout(reply.machines.map((m) => row([m.machine_id, m.connected ? "connected" : "offline", m.lag, m.last_seen_at, m.member_id])).join(""));
      })(),
  });
  return verb.run(undefined, heraCtx(ctx));
}

/** List the newest events' headers. */
export async function runBusRecent(args: string[], ctx: VerbContext): Promise<number> {
  const a = readVerbArgs("bus recent", args, ctx, { help: RECENT_HELP });
  if (a === null) return 0;
  const limit = a.flags["--limit"];
  const verb = HeraCli.verb({
    name: "eris bus recent",
    slug: "bus-usage",
    args: RecentArgs,
    handler: (args, hctx) =>
      fn("BusCli.recent")(function* () {
        const reply = yield* readHub(ctx, `${BUS_RECENT_PATH}?limit=${args.limit ?? RECENT_LIMIT_DEFAULT}`, RecentReply);
        if (hctx.isJson) return hctx.stdout(`${JSON.stringify(reply)}\n`);
        if (reply.entries.length === 0) return info("no recent events", ctx.stderr);
        hctx.stdout(reply.entries.map((e) => row([e.seq, e.appended_at, e.type, e.subject])).join(""));
      })(),
  });
  return verb.run(limit === undefined ? {} : { limit }, heraCtx(ctx));
}
