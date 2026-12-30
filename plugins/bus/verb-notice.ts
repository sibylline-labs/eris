/**
 * verb-notice.ts — `eris bus notice <topic>/<host> [--action emitted|cleared] [--tag <slug>]
 * [--source <slug>] [--id <delivery-id>] [--output json]`: emit one content-free `host.notice`
 * `bus-envelope@1` event onto the org's bus over `POST /v1/bus/host-notices` (with the `eris login`
 * bearer). Needs no daemon, session or `bus.sock`.
 *
 * Invariants:
 *  - The target `<topic>/<host>`, `--action`, `--tag`, `--source`, and `--id` are validated and
 *    strictly decoded under `decodeBusEnvelope` before reading the login or sending anything.
 *  - Emits both `host:notice:<topic>/<host>` and `host:machine:<host>` so fleet-wide (`host:notice:*`,
 *    default-included by `--preset tpm`), topic-wide (`host:notice:change/*`), exact
 *    (`host:notice:change/<host>`), and host-wide (`host:machine:<host>`) subscriptions all match.
 *  - Only the gateway's 202 answer proves the enqueue: any other answer, or none, exits non-zero.
 */

import { homedir } from "node:os";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { ErisError, HeraCli, HeraHttp, RateLimitedError, fn } from "@sibylline-labs/hera/cli";
import {
  BUS_ENVELOPE_SCHEMA,
  BUS_HOST_NOTICES_PATH,
  BUS_HOST_NOTICES_URL,
  decodeBusEnvelope,
  formatSubject,
  parseSubject,
} from "eris/bus-contract";
import { heraCtx, loginCredential, loginRequired, rateLimitedText, type VerbContext } from "../../src/cli/gateway";
import { readVerbArgs, usageLine } from "./verbs";

const HELP = `Usage: ${usageLine("bus notice")}

Emit one content-free host.notice event onto your org's event bus (for example
after re-authenticating gcloud on a host, updating a host notice, or broadcasting
a cockpit state change). Needs no running bus daemon.

Target:
  <topic>/<host>          Lowercase topic slug and host slug (e.g. change/mini,
                          horsemen/org). Publishes subjects host:notice:<topic>/<host>
                          and host:machine:<host>.

Flags:
  --action <action>       emitted (default) or cleared
  --tag <slug>            Bounded signal slug (e.g. gcloud-auth, horsemen-updated)
  --source <slug>         Bounded emitter slug (e.g. ares, horsemen, operator)
  --id <delivery-id>      Caller dedupe id (default: a new UUID); a retry with the
                          same id is stored once
  --output json           One object with delivery_id, action, subjects and facts

Prints <delivery_id> (the gateway's stored dedupe key).

Exit status: 0 enqueued; 1 rate-limited or the gateway did not answer
(bus-hub-unreachable); 2 invalid target or flags (bus-usage); 3 not signed in
(eris-login-required) or missing bus:write grant (bus-send-forbidden).
See docs/BUS.md.
`;

const NoticeArgs = Schema.Struct({
  target: Schema.String,
  action: Schema.optionalKey(Schema.String),
  tag: Schema.optionalKey(Schema.String),
  source: Schema.optionalKey(Schema.String),
  id: Schema.optionalKey(Schema.String),
});

const HostNoticeResult = Schema.Struct({
  delivery_id: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/, { expected: "a delivery id" })),
});

const TIMEOUT_MS = 10_000;
const REPLY_MAX_BYTES = 4096;
const docs = (slug: string) => `docs/ERRORS.md#${slug}`;

const invalid = (what: string): ErisError =>
  ErisError.usage("bus-usage", { what, fix: "Fix the target or flags; see 'eris bus notice --help'.", docs: docs("bus-usage") });

type HttpFailure = RateLimitedError | Exclude<Parameters<typeof ErisError.fromHttpError>[0], RateLimitedError>;

function noticeRefusal(err: HttpFailure): ErisError {
  if (RateLimitedError.is(err)) {
    const retryAfterMs = err.retryAfterMs ?? (err.retryAfterSeconds === null ? null : err.retryAfterSeconds * 1000);
    return ErisError.operational("bus-send-rate-limited", {
      what: `the gateway rate-limited the host notice (429): ${rateLimitedText({ retryAfterMs })}`,
      fix: "Wait that long, then retry with the same --id (it is stored once).",
      docs: docs("bus-send-rate-limited"),
    });
  }
  if (err.reason === "HttpStatusError") {
    if (err.status === 400 || err.status === 413) {
      return invalid(`the gateway refused the host notice (HTTP ${err.status}): it is not a valid host.notice bus-envelope@1`);
    }
    if (err.status === 401) return loginRequired("the gateway refused the eris login token (401)");
    if (err.status === 402 || err.status === 403) {
      return ErisError.precondition("bus-send-forbidden", {
        what: `the gateway refused the host notice (HTTP ${err.status}): this login lacks bus:write or the org is not entitled to the bus`,
        fix: "Ask the org admin for the bus write grant; nothing was emitted.",
        docs: docs("bus-send-forbidden"),
      });
    }
  }
  return ErisError.operational("bus-hub-unreachable", {
    what: `the host notice did not complete (${err.reason}${err.status === undefined ? "" : `, HTTP ${err.status}`}); it may or may not have been taken`,
    fix: "Retry with the same --id in a moment: the hub stores one id once.",
    docs: docs("bus-hub-unreachable"),
  });
}

/**
 * Emit one `host.notice` envelope to the gateway.
 *
 * @pragma:calls
 *   calls: srn:entrypoint:olympus-gateway/bus
 *   gated_by: srn:contract:olympus/object/token
 */
const emitHostNotice = fn("BusCli.notice")(function* (
  ctx: Pick<VerbContext, "env">,
  input: {
    readonly target: string;
    readonly action?: string | undefined;
    readonly tag?: string | undefined;
    readonly source?: string | undefined;
    readonly id?: string | undefined;
  },
) {
  const parsed = parseSubject(`host:notice:${input.target}`);
  if (parsed === null || parsed.kind !== "host:notice") {
    return yield* invalid(
      `'${input.target}' is not a valid <topic>/<host> target (lowercase letters, digits, '.', '_', '-' separated by '/')`,
    );
  }
  const action = input.action ?? "emitted";
  if (action !== "emitted" && action !== "cleared") {
    return yield* invalid(`--action must be 'emitted' or 'cleared', got '${action}'`);
  }
  const subjects = [formatSubject(parsed), formatSubject({ kind: "host:machine", host: parsed.host })];
  const facts = {
    ...(input.source === undefined ? {} : { source: input.source }),
    ...(input.tag === undefined ? {} : { tag: input.tag }),
  };
  const deliveryId = input.id ?? crypto.randomUUID();
  if (deliveryId.length > 90) {
    return yield* invalid("--id must be at most 90 characters (the gateway prefixes host:<actor>:)");
  }
  const envelope = decodeBusEnvelope({
    envelope: BUS_ENVELOPE_SCHEMA,
    type: "host.notice",
    action,
    subjects,
    actor: "operator",
    actor_trust: "operator",
    url: BUS_HOST_NOTICES_URL,
    occurred_at: new Date().toISOString(),
    delivery_id: deliveryId,
    facts,
  });
  if (Result.isFailure(envelope)) {
    return yield* invalid(
      "the notice fields did not match bus-envelope@1 (--tag / --source must be lowercase slugs with no whitespace, and --id at most 90 characters)",
    );
  }
  const login = yield* loginCredential(ctx.env, ctx.env.HOME ?? homedir());
  const res = yield* HeraHttp.post(`${login.url.replace(/\/+$/, "")}${BUS_HOST_NOTICES_PATH}`, {
    headers: { authorization: `Bearer ${login.token}` },
    redirect: "error",
    body: envelope.success,
    schema: HostNoticeResult,
    maxBytes: REPLY_MAX_BYTES,
    timeoutMs: TIMEOUT_MS,
  }).pipe(Effect.mapError(noticeRefusal));
  return { delivery_id: res.data.delivery_id, action, subjects, facts };
});

export async function runBusNotice(args: string[], ctx: VerbContext): Promise<number> {
  const a = readVerbArgs("bus notice", args, ctx, { help: HELP });
  if (a === null) return 0;
  const [target] = a.pos;
  const typed = {
    ...(target !== undefined ? { target } : {}),
    ...(a.flags["--action"] !== undefined ? { action: a.flags["--action"] } : {}),
    ...(a.flags["--tag"] !== undefined ? { tag: a.flags["--tag"] } : {}),
    ...(a.flags["--source"] !== undefined ? { source: a.flags["--source"] } : {}),
    ...(a.flags["--id"] !== undefined ? { id: a.flags["--id"] } : {}),
  };
  const verb = HeraCli.verb({
    name: "eris bus notice",
    slug: "bus-usage",
    args: NoticeArgs,
    handler: (parsedArgs, hctx) =>
      fn("BusCli.noticeVerb")(function* () {
        const out = yield* emitHostNotice(ctx, parsedArgs);
        hctx.stdout(hctx.isJson ? `${JSON.stringify(out)}\n` : `${out.delivery_id}\n`);
      })(),
  });
  return verb.run(typed, heraCtx(ctx));
}
