/**
 * verb-handoff.ts — `eris bus pause` and `eris bus resume --channel-session <id>`: hold a bound
 * session while a tool moves it to another machine, and take it back (session-sync.ts has the states).
 * stdout is `<session>\t<state>`, or `{session, state}` with `--output json`.
 *
 * `pause` never starts a daemon: with none running nothing is delivered to the session. `resume` starts
 * one, because the session hears nothing until a daemon attaches it.
 */

import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { HeraCli, fn } from "@sibylline-labs/hera/cli";
import { BusSessionId } from "eris/bus-contract";
import { readVerbArgs, usageLine } from "./verbs";
import type { VerbContext } from "../../src/cli/gateway";
import { ask, askAt, busTargetFor } from "./verb-common";
import { heraCtx } from "../../src/cli/gateway";

const PAUSE_HELP = `Usage: ${usageLine("bus pause")}

Stop delivering events and channel messages to a bound session so another
machine can take it. The session stays on the roster as this machine's until the
new owner attaches; from then on this machine does nothing for it. What arrives
meanwhile is kept for the next owner. Its acks still count while it is paused.
A pause nobody follows up ends by itself after 15 minutes. It never starts a daemon.

Prints <session><TAB><state>: paused, or away when another machine already
holds the session.

Exit status: 0 paused (or already paused or away); 2 the arguments were refused;
3 no daemon is running (bus-not-running), the session is not bound
(bus-channel-unbound), or the daemon is older than this eris (bus-protocol).
See docs/BUS.md#pause-and-resume.
`;

const RESUME_HELP = `Usage: ${usageLine("bus resume")}

Deliver to a paused session again, or take back one another machine holds. A
session that was away gets what its other owner did not ack, then new events.
Run it only when the session is back on this machine: it ends the other
owner's hold.

Prints <session><TAB>local. A session that is not paused or away is unchanged.

Exit status: 0 resumed; 2 the arguments were refused; 3 not signed in, the
daemon could not be started or does not answer, or it is older than this eris
(bus-protocol).
See docs/BUS.md#pause-and-resume.
`;

const HandoffArgs = Schema.Struct({ channelSession: BusSessionId });

async function runHandoff(name: "pause" | "resume", args: string[], ctx: VerbContext): Promise<number> {
  const a = readVerbArgs(`bus ${name}`, args, ctx, { help: name === "pause" ? PAUSE_HELP : RESUME_HELP });
  if (a === null) return 0;
  const verb = HeraCli.verb({
    name: `eris bus ${name}`,
    slug: "bus-usage",
    args: HandoffArgs,
    handler: (args, hctx) =>
      fn(`BusCli.${name}`)(function* () {
        const reply = yield* name === "pause"
          ? Effect.flatMap(busTargetFor(ctx), ({ paths }) => askAt(paths.socket, { op: "session_pause", session: args.channelSession }, "session_state"))
          : ask(ctx, { op: "session_resume", session: args.channelSession }, "session_state");
        hctx.stdout(hctx.isJson ? `${JSON.stringify({ session: reply.session, state: reply.state })}\n` : `${reply.session}\t${reply.state}\n`);
      })(),
  });
  const channelSession = a.flags["--channel-session"];
  return verb.run(channelSession === undefined ? {} : { channelSession }, heraCtx(ctx));
}

export const runBusPause = (args: string[], ctx: VerbContext): Promise<number> => runHandoff("pause", args, ctx);
export const runBusResume = (args: string[], ctx: VerbContext): Promise<number> => runHandoff("resume", args, ctx);
