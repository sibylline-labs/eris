/**
 * verb-roster.ts — `eris bus roster [--active-within <dur>]`: the org's live
 * channel sessions, as the hub last pushed them to this directory's bus daemon. It asks the daemon
 * over bus.sock and never starts one: a fresh daemon holds no roster until the hub sends one, so
 * starting one could only print a wrong "empty".
 *
 *   text: one tab-separated line per session:
 *         session runtime state agent issue repo lane caller_session attached_at last_active_at
 *         (`-` for absent; last_active_at is last so positional readers keep their columns)
 *   json: one object `{ received_at, sessions }`
 *
 * `--active-within` keeps only the sessions whose `last_active_at` is inside the window;
 * a session with none (an older hub, or no recorded activity) is left out.
 *
 * No answer is never an empty roster: no daemon, a daemon whose hub link is not
 * connected, or no roster since the last connect each exit 1 with `bus-roster-unavailable`.
 */

import * as Schema from "effect/Schema";
import { ErisError, HeraCli, fn } from "@sibylline-labs/hera/cli";
import { requestRoster } from "./singleton";
import type { LocalRosterEntry } from "./local-wire";
import { readVerbArgs, usageLine } from "./verbs";
import type { VerbContext } from "../../src/cli/gateway";
import { busTargetFor } from "./verb-common";
import { ActiveWithinArg, activeWithinSeconds } from "./verb-publish";
import { heraCtx } from "../../src/cli/gateway";

const HELP = `Usage: ${usageLine("bus roster")}

Show the org's live channel sessions, as the hub last pushed them to this
directory's bus daemon: one tab-separated line per session,

  session runtime state agent issue repo lane caller_session attached_at last_active_at

with - for a field the session did not attach with. It never starts a daemon.

  --active-within <dur>   Only sessions whose last_active_at (a bind, a turn
                          or an ack) is within <n>s, <n>m or <n>h (at most
                          168h); a session with none is left out
  --output json           One object: received_at (when the daemon got the
                          roster) and sessions

Exit status: 0 printed; 2 --active-within was refused; 1 no roster to show (bus-roster-unavailable): no daemon
answers, its hub connection is not up, or the hub has sent no roster since the
daemon last connected.
See docs/BUS.md.
`;

const SLUG = "bus-roster-unavailable";

const unavailable = (what: string, fix: string): ErisError => ErisError.operational(SLUG, { what, fix, docs: `docs/ERRORS.md#${SLUG}` });

const line = (s: LocalRosterEntry): string =>
  [s.session, s.runtime, s.state, s.agent, s.issue, s.repo, s.lane, s.caller_session, s.attached_at, s.last_active_at].map((v) => v ?? "-").join("\t");

const RosterArgs = Schema.Struct({ activeWithin: Schema.optionalKey(ActiveWithinArg) });

/** The sessions active at or after `sinceMs`; a session with no `last_active_at` is not active. */
const activeSince = (sessions: readonly LocalRosterEntry[], sinceMs: number): LocalRosterEntry[] =>
  sessions.filter((s) => s.last_active_at !== undefined && Date.parse(s.last_active_at) >= sinceMs);

export async function runBusRoster(args: string[], ctx: VerbContext): Promise<number> {
  const a = readVerbArgs("bus roster", args, ctx, { help: HELP });
  if (a === null) return 0;
  const verb = HeraCli.verb({
    name: "eris bus roster",
    slug: "bus-usage",
    args: RosterArgs,
    handler: (args, hctx) =>
      fn("BusCli.roster")(function* () {
        const { paths } = yield* busTargetFor(ctx);
        const probe = yield* requestRoster(paths.socket);
        switch (probe.kind) {
          case "none":
            return yield* unavailable(`no bus daemon answered on ${paths.socket}`, "Start the daemon (eris bus run --detach), wait for it to connect, then run this again.");
          case "silent":
            return yield* unavailable(`a connection to ${paths.socket} got no answer within 2 s`, "Replace it: eris bus run --replace --detach");
          case "legacy":
            return yield* unavailable(
              "the running eris bus run predates eris bus roster: it does not keep the hub's roster",
              "Replace the running daemon with this eris: eris bus run --replace --detach",
            );
          case "answered": {
            const { hub, received_at, sessions } = probe.roster;
            if (hub !== "connected") {
              return yield* unavailable(`the bus daemon's hub connection is ${hub}, so it holds no live roster`, "Check it with eris bus status; run this again once the hub is connected.");
            }
            if (received_at === null || sessions === null) {
              return yield* unavailable("the hub has sent no roster since the bus daemon last connected", "Run this again in a moment: the hub sends the roster on connect and on every attach or detach.");
            }
            const seconds = args.activeWithin === undefined ? null : activeWithinSeconds(args.activeWithin);
            const shown = seconds === null ? sessions : activeSince(sessions, Date.now() - seconds * 1000);
            hctx.stdout(hctx.isJson ? `${JSON.stringify({ received_at, sessions: shown })}\n` : shown.map((s) => `${line(s)}\n`).join(""));
            return;
          }
        }
      })(),
  });
  return verb.run(a.flags["--active-within"] === undefined ? {} : { activeWithin: a.flags["--active-within"] }, heraCtx(ctx));
}
