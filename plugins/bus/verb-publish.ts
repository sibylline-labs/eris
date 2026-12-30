/**
 * verb-publish.ts — the one publish path `eris bus send` and `eris bus duck` share:
 * screen a `bus-channel@1` message, read the `eris login`, publish over the running daemon's hub
 * socket or `POST /v1/bus/publish`, and print the hub's answer.
 *
 * Invariants:
 *  - The message is screened (`screenPublish`: decoded under the vendored contract, then refused on
 *    any `BUS_SECRET_PREFIXES` token in the body) before the login is read or anything is sent: a
 *    credential never leaves the machine, and the refusal names the prefix, never the body.
 *  - Only the hub's `published` or 200 answer proves the write: any other answer, or none, exits non-zero.
 *  - The daemon is never started for a publish. Whenever it does not confirm (not running, older,
 *    offline, another login, an older hub, any refusal), the same id goes over HTTP, so every refusal
 *    a caller sees is the gateway's.
 *  - The publish id is the hub's dedupe key: a retry with the same id is answered `c_seq` 0 and
 *    delivered to nobody again.
 *  - An activity window (`--active-within`) rides the request as `active_within_seconds`,
 *    never the message: the hub drops each recipient not active within it.
 */

import { homedir } from "node:os";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { readEnv, warn } from "../../src/cli/gateway";
import { ErisError, HeraHttp, RateLimitedError, fn } from "@sibylline-labs/hera/cli";
import { HeraSchema } from "@sibylline-labs/hera/core";
import { BUS_CHANNEL_BODY_MAX_BYTES, BUS_CHANNEL_SCHEMA } from "eris/bus-contract";
import { BUS_ACTIVE_WITHIN_MAX_SECONDS, BUS_PUBLISH_PATH, BusPublishId } from "eris/bus-contract";
import { BUS_DIRECT_ENV, screenPublish } from "./direct";
import { requestBus } from "./client";
import { LOCAL_LINE_MAX, encodeLocal, loginDigest } from "./local-wire";
import type { LocalRequest } from "./local-wire";
import { busTarget } from "./singleton";
import { loginRequired } from "../../src/cli/gateway";
import { rateLimitedText } from "../../src/cli/gateway";
import { loginCredential } from "../../src/cli/gateway";
import { parseDuration } from "../../src/cli/gateway";
import type { VerbContext } from "../../src/cli/gateway";

const NonNegativeInt = Schema.Number.check(Schema.isInt(), Schema.isBetween({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER }));
const BusChannelPublishResult = Schema.Struct({ c_seq: NonNegativeInt, delivered: NonNegativeInt });

const TIMEOUT_MS = 10_000;
/** Past the daemon's `PUBLISH_ANSWER_MS`, so its `unsent` arrives first. */
const DAEMON_DEADLINE_MS = 6_000;
const REPLY_MAX_BYTES = 4096;
const docs = (slug: string) => `docs/ERRORS.md#${slug}`;
const decodePublishId = HeraSchema.decodeResult(BusPublishId);

/** An activity window in whole seconds: `<n>s`, `<n>m` or `<n>h` (eris's `parseTimeout`) up to the hub's seven days; null otherwise. */
export function activeWithinSeconds(raw: string): number | null {
  const ms = parseDuration(raw);
  return ms === null || ms > BUS_ACTIVE_WITHIN_MAX_SECONDS * 1000 ? null : ms / 1000;
}

/** The `--active-within <dur>` flag as a verb's args schema reads it. */
export const ActiveWithinArg = Schema.String.check(
  Schema.makeFilter((raw: string) => activeWithinSeconds(raw) !== null, { expected: "--active-within as <n>s, <n>m or <n>h, at most 168h" }),
);

export const invalid = (what: string): ErisError =>
  ErisError.usage("bus-send-invalid", { what, fix: "Fix the flags or the body; see 'eris bus send --help'.", docs: docs("bus-send-invalid") });

type HttpFailure = RateLimitedError | Exclude<Parameters<typeof ErisError.fromHttpError>[0], RateLimitedError>;

/** The refusal that names a failed publish's fix. */
export function sendRefusal(err: HttpFailure): ErisError {
  if (RateLimitedError.is(err)) {
    const retryAfterMs = err.retryAfterMs ?? (err.retryAfterSeconds === null ? null : err.retryAfterSeconds * 1000);
    return ErisError.operational("bus-send-rate-limited", {
      what: `the gateway rate-limited the publish (429): ${rateLimitedText({ retryAfterMs })}`,
      fix: "Wait that long, then send again with the same --id (it is delivered once).",
      docs: docs("bus-send-rate-limited"),
    });
  }
  if (err.reason === "HttpStatusError") {
    if (err.status === 400 || err.status === 413) {
      return invalid(`the hub refused the message (HTTP ${err.status}): ${err.status === 413 ? "the body is over the org's message size limit" : "it is not a valid bus-channel@1 message, or it carries a credential"}`);
    }
    if (err.status === 401) return loginRequired("the gateway refused the eris login token (401)");
    if (err.status === 402 || err.status === 403) {
      return ErisError.precondition("bus-send-forbidden", {
        what: `the gateway refused the publish (HTTP ${err.status}): this login may not publish to that subject, wake its session or invite its reply, or it is not a member of an org entitled to the bus`,
        fix: "Send to a subject your login may reach, or ask the org admin for the bus write grant; nothing was published.",
        docs: docs("bus-send-forbidden"),
      });
    }
    if (err.status === 404) {
      return ErisError.precondition("bus-channels-disabled", {
        what: "the gateway answered the publish with HTTP 404: fleet channels are not enabled for this org, or the gateway has no bus bound",
        fix: "Ask the org admin to enable bus channels for the org; nothing was published.",
        docs: docs("bus-channels-disabled"),
      });
    }
  }
  return ErisError.operational("bus-hub-unreachable", {
    what: `the publish did not complete (${err.reason}${err.status === undefined ? "" : `, HTTP ${err.status}`}); it may or may not have been taken`,
    fix: "Send again with the same --id in a moment: the hub delivers one id once. If it persists, check the gateway ('eris whoami' shows the login URL).",
    docs: docs("bus-hub-unreachable"),
  });
}

/** The message a verb asks to publish; the publish screens it before anything is sent. */
export interface ChannelPublish {
  readonly to: string;
  readonly kind: string;
  readonly delivery: string;
  readonly body: string;
  readonly replyTo?: string | undefined;
  readonly id?: string | undefined;
  /** Deliver only to sessions active within this many seconds. */
  readonly activeWithinSeconds?: number | undefined;
}

/** The slice of the verb context a publish reads: the env for the login, stderr for the warning. */
export type PublishCtx = Pick<VerbContext, "env" | "stderr">;

/** The slice of the verb context a publish prints through. */
export interface PublishOut {
  readonly isJson: boolean;
  readonly stdout: (text: string) => void;
}

/** The daemon's confirmation of `request`, or null when HTTP must publish it. */
const overDaemon = fn("BusCli.publishOverDaemon")(function* (ctx: PublishCtx, request: Extract<LocalRequest, { readonly op: "channel_publish" }>) {
  // Direct mode runs no daemon; a line over the socket's cap (a heavily escaped body) would be dropped.
  if (readEnv(ctx.env, BUS_DIRECT_ENV) === "1" || Buffer.byteLength(encodeLocal(request)) > LOCAL_LINE_MAX) return null;
  const target = yield* Effect.orElseSucceed(busTarget(ctx.env, ctx.env.HOME ?? homedir()), () => null);
  if (target === null) return null;
  const answer = yield* Effect.promise(() => requestBus(target.paths.socket, request, DAEMON_DEADLINE_MS));
  if (Result.isFailure(answer)) return null;
  const reply = answer.success;
  return reply.op === "channel_published" && reply.id === request.id ? { c_seq: reply.c_seq, delivered: reply.delivered } : null;
});

/**
 * Publish one channel message.
 *
 * @pragma:calls
 *   calls: srn:entrypoint:olympus-gateway/bus
 *   gated_by: srn:contract:olympus/object/token
 */
export const publishChannel = fn("BusCli.publish")(function* (ctx: PublishCtx, out: PublishOut, msg: ChannelPublish) {
  const screened = screenPublish({
    channel: BUS_CHANNEL_SCHEMA,
    kind: msg.kind,
    to: msg.to,
    delivery: msg.delivery,
    body: msg.body,
    reply_to: msg.replyTo ?? null,
  });
  if (Result.isFailure(screened)) {
    const refusal = screened.failure;
    if (refusal.reason === "secret_in_payload") {
      return yield* ErisError.usage("bus-send-secret", {
        what: `the body holds a credential (a ${refusal.prefix} token); nothing was sent`,
        fix: "Remove the credential from the body: the bus carries no secrets. Rotate it if it was shared anywhere else.",
        docs: docs("bus-send-secret"),
      });
    }
    return yield* invalid(
      `the message is not a valid bus-channel@1 message: --to must be a channel subject, --kind and --delivery one of the listed values (duck.context only as context), --reply-to a token, and the body 1 to ${BUS_CHANNEL_BODY_MAX_BYTES} UTF-8 bytes with no control characters`,
    );
  }
  const id = msg.id ?? crypto.randomUUID();
  if (Result.isFailure(decodePublishId(id))) return yield* invalid("--id must be 1 to 64 of A-Z a-z 0-9 . _ : - and start with a letter or digit");
  const login = yield* loginCredential(ctx.env, ctx.env.HOME ?? homedir());
  const window = msg.activeWithinSeconds === undefined ? {} : { active_within_seconds: msg.activeWithinSeconds };
  const confirmed = yield* overDaemon(ctx, { op: "channel_publish", login: loginDigest(login.url, login.token), id, message: screened.success, ...window });
  const { c_seq, delivered } =
    confirmed ??
    (yield* HeraHttp.post(`${login.url.replace(/\/+$/, "")}${BUS_PUBLISH_PATH}`, {
      headers: { authorization: `Bearer ${login.token}` },
      redirect: "error",
      body: { id, message: screened.success, ...window },
      schema: BusChannelPublishResult,
      maxBytes: REPLY_MAX_BYTES,
      timeoutMs: TIMEOUT_MS,
    }).pipe(Effect.mapError(sendRefusal))).data;
  if (delivered === 0) {
    warn(c_seq === 0 ? `publish ${id} was already taken (a repeat id): delivered to no session again` : `publish ${id} reached no live session for ${msg.to}`, ctx.stderr);
  }
  out.stdout(out.isJson ? `${JSON.stringify({ id, c_seq, delivered })}\n` : `${c_seq}\t${delivered}\n`);
  return { c_seq, delivered };
});
