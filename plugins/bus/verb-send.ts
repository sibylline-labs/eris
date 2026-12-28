/**
 * verb-send.ts — `eris bus send --to <subject> [--kind <k>] [--delivery <d>] [--reply-to <token>]
 * [--id <publish id>] [--active-within <dur>] [<body>]`: publish one `bus-channel@1` message on the
 * org's channel as the operator, over the gateway's member route (`POST /v1/bus/publish`, with the
 * `eris login` bearer). It needs no daemon, session or `bus.sock`.
 *
 * Invariants:
 *  - The message is screened (`screenPublish`: decoded under the vendored contract, then refused on
 *    any `BUS_SECRET_PREFIXES` token in the body) before the login is read or anything is sent: a
 *    credential never leaves the machine, and the refusal names the prefix, never the body.
 *  - Only the hub's 200 answer proves the write: any other answer, or none, exits non-zero.
 *    A socket publish gets no answer on success, which is why this verb publishes over HTTP.
 *  - The publish id is the hub's dedupe key: a retry with the same `--id` is answered `c_seq` 0 and
 *    delivered to nobody again.
 *
 * stdout: `<c_seq>\t<delivered>`, or with `--output json` one object `{ id, c_seq, delivered }`. A
 * `delivered` of 0 (a repeat id, or no live session the subject names) warns on stderr and exits 0.
 */

import { readFileSync } from "node:fs";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { ErisError, HeraCli, fn } from "@sibylline-labs/hera/cli";
import { BUS_CHANNEL_BODY_MAX_BYTES } from "eris/bus-contract";
import { readVerbArgs, usageLine } from "./verbs";
import type { VerbContext } from "../../src/cli/gateway";
import { heraCtx } from "../../src/cli/gateway";
import { ActiveWithinArg, activeWithinSeconds, invalid, publishChannel } from "./verb-publish";
import { busTargetFor } from "./verb-common";
import { probeDaemon } from "./singleton";
import { warn } from "../../src/cli/gateway";

const HELP = `Usage: ${usageLine("bus send")}

Publish one message on your org's bus channel as yourself (the operator): to a
session, an agent, an issue, a repo or a lane. The body is the argument, or
stdin when there is none (at most ${BUS_CHANNEL_BODY_MAX_BYTES} UTF-8 bytes, no control characters
but tab and newline). A body holding a credential (ghp_, sk_, sib_, obl_, ...)
is refused before anything is sent.

Flags:
  --to <subject>          Required. session:<id>, agent:<name>, issue:<KEY>,
                          repo:<owner/name> or lane:<slug>
  --kind <kind>           agent.nudge (default), agent.steer, agent.handback or
                          duck.context
  --delivery <delivery>   queue (default), steer or context; duck.context is
                          always context
  --reply-to <token>      A token the recipient replies under
  --id <publish id>       The id the hub dedupes on (default: a new UUID); a
                          retry with the same id is delivered once
  --active-within <dur>   Deliver only to sessions active within <n>s, <n>m or
                          <n>h (at most 168h): a bind, a turn or an ack; a
                          session with no recorded activity is skipped
  --output json           One object with id, c_seq and delivered

Prints <c_seq><TAB><delivered>: where the message sits in the org's channel
stream, and how many live sessions took it. 0<TAB>0 (a repeat id, or no live
session for the subject) also warns on stderr. A <delivered> above 0 means the hub took
the message, not that a turn started: when this machine's daemon holds the --to session
with no live push connection, a warning on stderr says the message waits for the session's
next prompt or tool call.

Exit status: 0 the hub took the message; 1 rate-limited (bus-send-rate-limited)
or the gateway did not answer (bus-hub-unreachable); 2 the message was refused
(bus-send-invalid, bus-send-secret); 3 not signed in (eris-login-required), no
permission to wake the recipient (bus-send-forbidden), or channels not enabled
for the org (bus-channels-disabled).
See docs/BUS.md.
`;

const SendArgs = Schema.Struct({
  to: Schema.String,
  kind: Schema.optionalKey(Schema.String),
  delivery: Schema.optionalKey(Schema.String),
  replyTo: Schema.optionalKey(Schema.String),
  id: Schema.optionalKey(Schema.String),
  activeWithin: Schema.optionalKey(ActiveWithinArg),
  body: Schema.optionalKey(Schema.String),
});

/**
 * `delivered` counts the hub taking the message for a live session, not a turn starting. When this
 * machine's daemon (never started for this) holds a binding for `session` with no live push, say so:
 * the message waits until the session's next prompt or tool call.
 */
const warnDeaf = (ctx: VerbContext, session: string) =>
  fn("BusCli.sendWarnDeaf")(function* () {
    const target = yield* busTargetFor(ctx).pipe(Effect.option);
    if (target._tag === "None") return;
    const probe = yield* probeDaemon(target.value.paths.socket);
    if (probe.kind !== "running") return;
    const binding = (probe.status.channel_sessions ?? []).find((c) => c.session === session);
    if (binding !== undefined && binding.push_live === false) {
      warn(`session ${session} has no live push connection on this machine: 'delivered' means the hub took the message, and it waits for the session's next prompt or tool call (a session without the eris-bus channel is not woken while idle)`, ctx.stderr);
    }
  })();

export interface BusSendDeps {
  /** The body stdin would carry; tests inject it. */
  readonly stdin?: string;
}

export async function runBusSend(args: string[], ctx: VerbContext, deps: BusSendDeps = {}): Promise<number> {
  const a = readVerbArgs("bus send", args, ctx, { help: HELP });
  if (a === null) return 0;
  const [body] = a.pos;
  const typed = {
    ...(a.flags["--to"] !== undefined ? { to: a.flags["--to"] } : {}),
    ...(a.flags["--kind"] !== undefined ? { kind: a.flags["--kind"] } : {}),
    ...(a.flags["--delivery"] !== undefined ? { delivery: a.flags["--delivery"] } : {}),
    ...(a.flags["--reply-to"] !== undefined ? { replyTo: a.flags["--reply-to"] } : {}),
    ...(a.flags["--id"] !== undefined ? { id: a.flags["--id"] } : {}),
    ...(a.flags["--active-within"] !== undefined ? { activeWithin: a.flags["--active-within"] } : {}),
    ...(body !== undefined ? { body } : {}),
  };
  const verb = HeraCli.verb({
    name: "eris bus send",
    slug: "bus-send-invalid",
    args: SendArgs,
    handler: (args, hctx) =>
      fn("BusCli.send")(function* () {
        const text =
          args.body ?? (yield* Effect.try({ try: () => deps.stdin ?? readFileSync(0, "utf8"), catch: () => invalid("no body argument, and stdin could not be read") }));
        const kind = args.kind ?? "agent.nudge";
        const sent = yield* publishChannel(ctx, hctx, {
          to: args.to,
          kind,
          delivery: args.delivery ?? (kind === "duck.context" ? "context" : "queue"),
          body: text,
          replyTo: args.replyTo,
          id: args.id,
          activeWithinSeconds: args.activeWithin === undefined ? undefined : (activeWithinSeconds(args.activeWithin) ?? undefined),
        });
        if (sent.delivered > 0 && args.to.startsWith("session:")) yield* warnDeaf(ctx, args.to.slice("session:".length));
      })(),
  });
  return verb.run(typed, heraCtx(ctx));
}
