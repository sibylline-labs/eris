/**
 * verb-pending.ts — `eris bus pending [--session <pid>] [--session-key <key>] [--channel-session <id>
 * [--new | --wakes | --wait]]`: print the calling session's unhandled
 * subscribed events (unhandled by that session: an ack is per session) and, with `--channel-session`,
 * the channel messages the daemon stored for that bound session, for a hook to hand to a session whose
 * channel Claude Code drops (`claude --bg`). stdout is empty when none are pending; each event is the
 * channel's own text (`renderChannelEvent`) under an `event <id>` line, each channel message
 * `renderChannelFrame`.
 *
 * Invariants:
 *  - Without `--new`, nothing is marked: a listing reads only. `--new` lists only the events and channel
 *    messages no hook has shown to that session and marks those listed shown, so a `PostToolUse` hook
 *    shows each once. Its events are the session's subscribed, unhandled ones under the same patterns
 *    and filters as a plain listing; a daemon that predates the shown mark refuses the request
 *    (`bus-protocol`) and `--new` then lists channel messages only, as it always did.
 *  - `--wait` is `--new` held open until it has something to list (pending-wait.ts).
 *  - `--wakes` lists channel messages only; with `--channel-session` and no flag, or with `--new`, a
 *    missing local session skips the envelope list instead of failing it (a hook may run before the
 *    channel server attaches).
 */

import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { ErisError, HeraCli, fn } from "@sibylline-labs/hera/cli";
import { BusSessionId } from "eris/bus-contract";
import type { ChannelPendingFilter } from "./local-wire";
import { readVerbArgs, usageLine } from "./verbs";
import type { VerbContext } from "../../src/cli/gateway";
import { SESSION_FLAGS_HELP, SessionArg, SessionKeyArg, busSession, busTargetFor, sessionFlags, sessionTarget, warnHub } from "./verb-common";
import type { BusSend } from "./verb-common";
import { waitForFresh } from "./pending-wait";
import { renderChannelEvent, renderChannelFrame } from "./verb-channel";
import { heraCtx } from "../../src/cli/gateway";

const HELP = `Usage: ${usageLine("bus pending")}

Print the unhandled events that match this session's subscriptions, oldest
first, at most 8 (the newest; a trailing line counts the older ones). Each is
the text the channel would have shown: read the details yourself, then ack it
with 'eris bus ack <id>'. Prints nothing when none are pending.

With --channel-session, also print the channel messages the daemon stored for
that bound session ('eris bus bind'), at most 8, each with its body quoted;
ack one with 'eris bus ack c<seq>'.

Flags:
${SESSION_FLAGS_HELP}
  --channel-session <id>  A session bound with 'eris bus bind'
  --new          Only events and channel messages no earlier --new listing
                 showed this session, and mark these shown (a hook that runs
                 after every tool call)
  --wakes        Only unhandled channel messages that wake (queue, steer)
  --wait         Like --new, but hold until there is something to list. Prints
                 nothing when there is nothing to wait for: the session has no
                 subscription or has ended, or a newer --wait took over

Reads only, except that --new and --wait mark what they list as shown.

Exit status: 0 listed (or nothing pending); 2 the arguments were refused; 3 no
daemon running (bus-not-running), no session (bus-no-session) or no binding
(bus-channel-unbound).
See docs/BUS.md.
`;

const PendingArgs = Schema.Struct({
  session: SessionArg,
  sessionKey: SessionKeyArg,
  channelSession: Schema.optionalKey(BusSessionId),
  filter: Schema.Literals(["all", "new", "wakes"]),
  wait: Schema.Boolean,
});

/** One listing: the blocks to print, oldest first. */
const listing = (args: typeof PendingArgs.Type, target: ReturnType<typeof sessionTarget>, send: BusSend, ctx: VerbContext): Effect.Effect<readonly string[], ErisError> =>
  fn("BusCli.pendingList")(function* () {
    const blocks: string[] = [];
    if (args.filter === "all" || args.filter === "new") {
      const fresh = args.filter === "new";
      const request = { op: "pending" as const, ...target, ...(fresh ? { shown_to: args.channelSession } : {}) };
      const envelopes =
        args.channelSession === undefined
          ? yield* send(request, "pending")
          : yield* Effect.catch(send(request, "pending"), (err: ErisError) =>
              err.slug === "bus-no-session" || (fresh && err.slug === "bus-protocol") ? Effect.succeed(null) : Effect.fail(err),
            );
      if (envelopes !== null) {
        warnHub(envelopes, ctx.stderr);
        for (const event of envelopes.events) blocks.push(`event ${event.id}\n${renderChannelEvent({ op: "event", ...event }).content}\n`);
        if (envelopes.more > 0) blocks.push(`${envelopes.more} older unhandled event(s) not shown: ack these, then run eris bus pending again\n`);
      }
    }
    if (args.channelSession !== undefined) {
      const filter: ChannelPendingFilter = args.filter;
      const reply = yield* send({ op: "channel_pending", session: args.channelSession, filter }, "channel_pending");
      for (const frame of reply.frames) blocks.push(`${renderChannelFrame(frame)}\n`);
      if (reply.more > 0) blocks.push(`${reply.more} older channel message(s) not shown: ack these, then run eris bus pending again\n`);
    }
    return blocks;
  })();

export async function runBusPending(args: string[], ctx: VerbContext): Promise<number> {
  const a = readVerbArgs("bus pending", args, ctx, { help: HELP });
  if (a === null) return 0;
  const isNew = a.flags["--new"] === true;
  const wakes = a.flags["--wakes"] === true;
  const wait = a.flags["--wait"] === true;
  const channelSession = a.flags["--channel-session"];
  const verb = HeraCli.verb({
    name: "eris bus pending",
    slug: "bus-usage",
    args: PendingArgs,
    handler: (args, hctx) =>
      fn("BusCli.pending")(function* () {
        if ([isNew, wakes, wait].filter(Boolean).length > 1) {
          return yield* ErisError.usage("bus-usage", { what: "--new, --wakes and --wait are exclusive", fix: "Pass one of them.", docs: "docs/ERRORS.md#bus-usage" });
        }
        if (args.filter !== "all" && args.channelSession === undefined) {
          return yield* ErisError.usage("bus-usage", { what: `--${args.wait ? "wait" : args.filter} needs --channel-session`, fix: "Name the bound session: --channel-session <id>.", docs: "docs/ERRORS.md#bus-usage" });
        }
        const send = yield* busSession(ctx);
        const target = sessionTarget(args);
        const list = listing(args, target, send, ctx);
        const blocks =
          args.wait && args.channelSession !== undefined
            ? yield* waitForFresh({ send, dir: (yield* busTargetFor(ctx)).paths.dir, channelSession: args.channelSession, ancestry: target.ancestry, sessionKey: target.session_key, cwd: process.cwd(), list })
            : yield* list;
        if (blocks.length > 0) hctx.stdout(blocks.join("\n"));
      })(),
  });
  const filter = isNew || wait ? "new" : wakes ? "wakes" : "all";
  return verb.run({ ...sessionFlags({ "--session": a.flags["--session"], "--session-key": a.flags["--session-key"] }, ctx.env), ...(typeof channelSession === "string" ? { channelSession } : {}), filter, wait }, heraCtx(ctx));
}
