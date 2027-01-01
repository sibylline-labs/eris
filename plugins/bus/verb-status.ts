/**
 * verb-status.ts — `eris bus status`: what the running bus daemon is, so a stray or stale one
 * is visible. It asks the daemon over bus.sock and never starts one.
 *
 *   text: one `key  value` line per fact, then one line per session (`<pid>[ (<key>)]  <patterns>`)
 *   json: one object, the daemon's status reply plus `dir`
 */

import * as Effect from "effect/Effect";
import { ErisError, HeraCli, fn } from "@sibylline-labs/hera/cli";
import { HUB_CONTESTED_FIX, HUB_CONTESTED_SLUG, HUB_REFUSED_FIX, HUB_REFUSED_SLUG, HUB_UNSUBSCRIBED_FIX } from "./hub";
import { formatUptime, lockHolder, probeDaemon } from "./singleton";
import { readVerbArgs, usageLine } from "./verbs";
import type { VerbContext } from "../../src/cli/gateway";
import { STORE_FAULT_SLUG, busTargetFor, storeFaultFix } from "./verb-common";
import { heraCtx } from "../../src/cli/gateway";

const HELP = `Usage: ${usageLine("bus status")}

Show the bus daemon running for this directory's org (its bus directory: $ERIS_BUS_DIR, else ~/.eris,
for the default org; orgs/<org id> under it for another org): its pid, eris version and build, the file it runs from, when it
started, whether its hub connection is up (connected, connecting, refused
by the gateway with its HTTP status and problem code, unsubscribed after the
hub removed this machine, or handing_over to a replacing daemon), why no events
arrive when its store refuses them or another machine uses this machine's id
(since when, and the fix), how many sessions it holds of the most it may, and each attached session with its
patterns (a session whose oldest unhandled event is over 10 minutes old is marked 'idle with N pending': it is not taking its events, which a session started without the channel flag receives only on its next prompt or tool call), then the channel sessions (with push reachability and unshown wake count) and any that are paused or away. It never starts a daemon.

Exit status: 0 a daemon answered; 3 none is running (bus-not-running), one
holds the lock but does not answer (bus-unresponsive), or one too old to
report its status is running (bus-protocol).
See docs/BUS.md.
`;

/** How long an event may wait unhandled before `status` marks its session. */
export const STUCK_PENDING_MS = 10 * 60_000;

/** The tab-led mark for a session holding events it has not taken for over `STUCK_PENDING_MS`, or "". */
export function stuckNote(pending: number | undefined, oldestAt: string | undefined, now: number): string {
  if (pending === undefined || pending === 0 || oldestAt === undefined) return "";
  const age = now - Date.parse(oldestAt);
  if (!Number.isFinite(age) || age < STUCK_PENDING_MS) return "";
  return `\tidle with ${pending} pending, oldest ${formatUptime(oldestAt, new Date(now))} old`;
}

export async function runBusStatus(args: string[], ctx: VerbContext): Promise<number> {
  const a = readVerbArgs("bus status", args, ctx, { help: HELP });
  if (a === null) return 0;
  const verb = HeraCli.verb({
    name: "eris bus status",
    slug: "bus-usage",
    handler: (_args, hctx) =>
      fn("BusCli.status")(function* () {
        const { paths } = yield* busTargetFor(ctx);
        const probe = yield* probeDaemon(paths.socket);
        switch (probe.kind) {
          case "none": {
            const holder = lockHolder(paths);
            if (holder !== null) {
              return yield* ErisError.precondition("bus-unresponsive", {
                what: `eris bus run (pid ${holder}) holds ${paths.lock} but nothing listens on ${paths.socket}`,
                fix: "Wait a moment if it is starting; otherwise replace it: eris bus run --replace --detach",
                docs: "docs/ERRORS.md#bus-unresponsive",
              });
            }
            return yield* ErisError.precondition("bus-not-running", {
              what: `nothing answered on ${paths.socket} (no daemon listens there)`,
              fix: "Start the daemon: eris bus run --detach",
              docs: "docs/ERRORS.md#bus-not-running",
            });
          }
          case "silent":
            return yield* ErisError.precondition("bus-unresponsive", {
              what: `a connection to ${paths.socket} got no answer within 2 s`,
              fix: "Replace it: eris bus run --replace --detach",
              docs: "docs/ERRORS.md#bus-unresponsive",
            });
          case "legacy":
            return yield* ErisError.precondition("bus-protocol", {
              what: "the running eris bus run predates eris bus status: the running eris bus run and this eris disagree on the bus.sock protocol",
              fix: "Replace the running daemon with this eris: eris bus run --replace --detach",
              docs: "docs/ERRORS.md#bus-protocol",
            });
          case "running": {
            const { op: _op, ...status } = probe.status;
            if (hctx.isJson) {
              hctx.stdout(`${JSON.stringify({ ...status, dir: paths.dir })}\n`);
              return;
            }
            const lines = [
              ["pid", String(status.pid)],
              ["version", status.version],
              ["build", status.build ?? "(checkout)"],
              ["exe", status.exe],
              ["dir", paths.dir],
              ["started", `${status.started_at} (up ${formatUptime(status.started_at, new Date())})`],
              ["hub", status.hub],
              ["sessions", `${status.sessions.length}${status.max_sessions === undefined ? "" : ` of ${status.max_sessions}`}`],
            ];
            const refusal = status.hub_refusal;
            if (refusal !== undefined) {
              const answer = `${refusal.status}${refusal.code === undefined ? "" : ` ${refusal.code}`}`;
              lines.push(
                ["refused", `${answer} (since ${refusal.at}); the daemon does not retry`],
                ["fix", HUB_REFUSED_FIX],
                ["docs", `docs/ERRORS.md#${HUB_REFUSED_SLUG}`],
              );
            }
            const fault = status.store_fault;
            if (fault !== undefined) {
              lines.push(
                ["store", `refuses events: ${fault.code} (since ${fault.since}); none arrive until it takes one`],
                ["fix", storeFaultFix(fault.code, paths.db)],
                ["docs", `docs/ERRORS.md#${STORE_FAULT_SLUG}`],
              );
            }
            if (status.hub_contested !== undefined) {
              lines.push(
                ["machine", `another machine connects with this machine's id (since ${status.hub_contested.since}); each replaces the other`],
                ["fix", HUB_CONTESTED_FIX],
                ["docs", `docs/ERRORS.md#${HUB_CONTESTED_SLUG}`],
              );
            }
            if (status.hub === "unsubscribed") lines.push(["fix", `the hub removed this machine and the daemon does not reconnect: ${HUB_UNSUBSCRIBED_FIX}`]);
            const out = lines.map(([k, v]) => `${k!.padEnd(9)}${v}\n`).join("");
            const sessions = status.sessions
              .map((s) => {
                const stuck = stuckNote(s.pending, s.oldest_pending_at, Date.now());
                return `  ${s.pid}${s.session_key === undefined ? "" : ` (${s.session_key})`}\t${s.patterns.length === 0 ? "(no patterns)" : s.patterns.join(" ")}${stuck}\n`;
              })
              .join("");
            const bound = status.channel_sessions ?? [];
            const channelLine = (c: (typeof bound)[number]): string => {
              const details: string[] = [];
              if (c.pid !== undefined && c.pid !== null) details.push(`pid=${c.pid}`);
              if (c.push_live !== undefined) details.push(c.push_live ? "push=live" : "push=off");
              if (c.unshown_wakes !== undefined && c.unshown_wakes > 0) details.push(`unshown_wakes=${c.unshown_wakes}`);
              return `  ${c.session}\t${c.runtime}${details.length === 0 ? "" : `\t${details.join(" ")}`}\n`;
            };
            const channels = bound.length === 0 ? "" : `channels ${bound.length}\n${bound.map(channelLine).join("")}`;
            const moved = status.handoffs ?? [];
            const handoffs = moved.length === 0 ? "" : `handoffs ${moved.length}\n${moved.map((h) => `  ${h.session}\t${h.state}\n`).join("")}`;
            hctx.stdout(out + sessions + channels + handoffs);
            return;
          }
        }
      })(),
  });
  return verb.run(undefined, heraCtx(ctx));
}
