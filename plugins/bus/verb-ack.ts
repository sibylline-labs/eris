/**
 * verb-ack.ts — `eris bus ack <id>... | --all [--session <pid>] [--session-key <key>]`:
 * mark each event handled for the first session in this process's ancestry (or
 * `--session`'s) under exactly `--session-key` (or the keyless one). The mark is that session's
 * alone: the event is never pushed to it again and stays pending for every other session. stdout is
 * one id per line; an event already handled is still exit 0, with an info line. Several ids go to the
 * daemon `ACK_MANY_MAX` at a time; an id the store does not hold is named in one `bus-unknown-event`
 * after every known id was marked. A `c<seq>` id is a channel message of the bound session
 * `--channel-session` names, else `CLAUDE_CODE_SESSION_ID` (the Claude Code session a Bash call runs
 * in); its mark is the daemon's, and the hub's channel cursor follows it (advisory).
 */

import * as Schema from "effect/Schema";
import { ErisError, HeraCli, fn } from "@sibylline-labs/hera/cli";
import { BusSessionId } from "eris/bus-contract";
import { info } from "../../src/cli/gateway";
import { ACK_MANY_MAX } from "./local-wire";
import { readVerbArgs, usageLine } from "./verbs";
import type { VerbContext } from "../../src/cli/gateway";
import { PositiveIntArg, SESSION_FLAGS_HELP, SessionArg, SessionKeyArg, busSession, sessionFlags, sessionTarget, unknownEventRefusal } from "./verb-common";
import { heraCtx } from "../../src/cli/gateway";

const HELP = `Usage: ${usageLine("bus ack")}

Mark events handled for this session: each is never pushed to this session
again, and stays pending for every other session. An id is the event line's id
(the hub's seq). Several ids are sent to the daemon in batches of ${ACK_MANY_MAX}. An
event this session already handled is not an error. Prints each id on its own
line. An id the store does not hold is named in the exit-3 refusal, after every
known id was marked.

--all marks every pending event of this session handled at once (what
'eris bus pending' would list, however many), and prints the count.

Run inside the subscribed session, no --session or --session-key is needed: the
session is found from this process's ancestry (or $ERIS_BUS_SESSION_KEY /
$OPENCODE_SESSION_ID), and when it is not attached right now (a parked session,
a daemon restart) the ack still lands on the rows the store keeps for it.

A c<seq> id (c12) is a channel message, as 'eris bus pending --channel-session'
prints it: it is marked handled for the bound session --channel-session names,
else $CLAUDE_CODE_SESSION_ID (the Claude Code session this runs in).

Flags:
  --all          Ack every pending event of this session (no ids)
${SESSION_FLAGS_HELP}
  --channel-session <id>  The bound session a c<seq> id belongs to

Exit status: 0 handled (or already handled); 2 the arguments were refused; 3 no
daemon running (bus-not-running), no session (bus-no-session) or no such event
(bus-unknown-event), or no binding for a c<seq> id's session (bus-channel-unbound).
See docs/BUS.md.
`;

const AckArgs = Schema.Struct({
  ids: Schema.Array(Schema.String.check(Schema.isPattern(/^c?[1-9][0-9]{0,14}$/, { expected: "<id> as a positive integer, or c<seq> for a channel message" }))),
  all: Schema.optionalKey(Schema.Boolean),
  session: SessionArg,
  sessionKey: SessionKeyArg,
  channelSession: Schema.optionalKey(BusSessionId),
});

export async function runBusAck(args: string[], ctx: VerbContext): Promise<number> {
  const a = readVerbArgs("bus ack", args, ctx, { help: HELP });
  if (a === null) return 0;
  const ids = [...new Set(a.pos)];
  const verb = HeraCli.verb({
    name: "eris bus ack",
    slug: "bus-usage",
    args: AckArgs,
    handler: (args, hctx) =>
      fn("BusCli.ack")(function* () {
        if ((args.all === true) === (args.ids.length > 0)) {
          return yield* ErisError.usage("bus-usage", {
            what: "pass one or more <id|c<seq>>, or --all, not both",
            fix: `Run '${usageLine("bus ack")}'.`,
            docs: "docs/ERRORS.md#bus-usage",
          });
        }
        const send = yield* busSession(ctx);
        if (args.all === true) {
          const reply = yield* send({ op: "ack_all", ...sessionTarget(args) }, "acked_many");
          hctx.stdout(`${reply.handled}\n`);
          return;
        }
        const channel = args.ids.filter((id) => id.startsWith("c")).map((id) => Number(id.slice(1)));
        if (channel.length > 0) {
          const session = args.channelSession;
          if (session === undefined) {
            return yield* ErisError.usage("bus-usage", {
              what: "a c<seq> id needs its channel session, and neither --channel-session nor CLAUDE_CODE_SESSION_ID names one",
              fix: "Pass --channel-session <id> (the session 'eris bus bind' bound).",
              docs: "docs/ERRORS.md#bus-usage",
            });
          }
          const unknownChannel: number[] = [];
          for (let at = 0; at < channel.length; at += ACK_MANY_MAX) {
            const batch = channel.slice(at, at + ACK_MANY_MAX);
            const reply = yield* send({ op: "channel_ack", session, c_seqs: batch }, "channel_acked");
            const missing = new Set(reply.unknown);
            for (const c of batch) if (!missing.has(c)) hctx.stdout(`c${c}\n`);
            if (reply.already > 0) info(`${reply.already} channel message(s) were already handled`, ctx.stderr);
            unknownChannel.push(...reply.unknown);
          }
          if (unknownChannel.length > 0) {
            return yield* ErisError.precondition("bus-unknown-event", {
              what: `the bus store holds no channel message ${unknownChannel.map((c) => `c${c}`).join(", ")} for session ${session}`,
              fix: "Ack a c<seq> that 'eris bus pending --channel-session <id>' listed for this session.",
              docs: "docs/ERRORS.md#bus-unknown-event",
            });
          }
        }
        const ids = args.ids.filter((id) => !id.startsWith("c"));
        if (ids.length === 0) return;
        const target = sessionTarget(args);
        if (ids.length === 1) {
          const reply = yield* send({ op: "ack", ...target, id: Number(ids[0]) }, "acked");
          hctx.stdout(`${reply.id}\n`);
          if (reply.state === "already") info(`event ${reply.id} was already handled`, ctx.stderr);
          return;
        }
        const unknown: number[] = [];
        let already = 0;
        for (let at = 0; at < ids.length; at += ACK_MANY_MAX) {
          const batch = ids.slice(at, at + ACK_MANY_MAX).map(Number);
          const reply = yield* send({ op: "ack_many", ...target, ids: batch }, "acked_many");
          const missing = new Set(reply.unknown);
          for (const id of batch) if (!missing.has(id)) hctx.stdout(`${id}\n`);
          already += reply.already;
          unknown.push(...reply.unknown);
        }
        if (already > 0) info(`${already} of ${ids.length} events were already handled`, ctx.stderr);
        if (unknown.length > 0) return yield* unknownEventRefusal(unknown);
      })(),
  });
  const channelSession = a.flags["--channel-session"] ?? (ctx.env.CLAUDE_CODE_SESSION_ID?.trim() || undefined);
  return verb.run(
    {
      ids,
      ...sessionFlags({ "--session": a.flags["--session"], "--session-key": a.flags["--session-key"] }, ctx.env),
      ...(a.flags["--all"] === true ? { all: true } : {}),
      ...(channelSession === undefined ? {} : { channelSession }),
    },
    heraCtx(ctx),
  );
}
