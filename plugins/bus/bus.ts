/**
 * bus.ts — `eris bus <command>`: the machine's event bus client.
 *
 *   eris bus run [--detach] [--replace]            the one daemon per bus directory; serve bus.sock
 *   eris bus status                               stdout: the running daemon (text or JSON)
 *   eris bus subscribe <subject|glob>... [--from-now] [--session] [--session-key]  stdout: <pid>\t<pattern> per pattern
 *   eris bus unwatch <subject|glob>... | --all [--session] [--session-key]  stdout: <pid>\t<pattern> (or <pid>\t--all\t<count>)
 *   eris bus ack <id|c<seq>>... [--session] [--session-key] [--channel-session]  stdout: each id (handled for that session only)
 *   eris bus pending [--session] [--session-key] [--channel-session [--new|--wakes|--wait]]  stdout: this session's unhandled events and channel messages
 *   eris bus bind --channel-session <id> [--runtime] [--cwd] [--agent] [--repo] [--issue] [--lane] [--caller-session]  stdout: the session id
 *   eris bus register --agent <name> [--lane] [--channel-session] [--runtime] [--cwd]  stdout: the session id (from the env)
 *   eris bus pause|resume --channel-session <id>  stdout: <session>\t<state> (text or JSON)
 *   eris bus pull [<subject|glob>] [--since] [--limit] [--type] [--action]  stdout: recent hub events, read-only
 *   eris bus machines                             stdout: the hub's machines, one TSV line each
 *   eris bus recent [--limit]                     stdout: the newest events' headers, one TSV line each
 *   eris bus unsubscribe <machine> [--member <id>]  stdout: <machine>\tremoved|not_found\t<closed>
 *   eris bus lease --subscribe <patterns> [--publish <patterns>] [--caller <s>] [--ttl <n>]  stdout: the lease
 *   eris bus send --to <subject> [--kind] [--delivery] [--reply-to] [--id] [--active-within] [<body>]  stdout: <c_seq>\t<delivered>
 *   eris bus duck --repo <owner/name> --title <title> [--active-within] [<text>]  stdout: <c_seq>\t<delivered> (a passive duck.context frame)
 *   eris bus roster [--active-within]             stdout: the hub's live channel sessions, one TSV line each
 *   eris bus channel [--session]                   stdout: the MCP stream (Claude Code runs it)
 *
 * One file per sub under ./bus/, loaded on dispatch; ./bus/common.ts is what they share (the bus
 * directory, the ensure step, one socket request).
 */

import { sanitizeDisplay } from "../../src/cli/gateway";
import { ErisError, HeraCli, fn } from "@sibylline-labs/hera/cli";
import { groupArgs } from "./verbs";
import type { VerbContext } from "../../src/cli/gateway";
import { heraCtx } from "../../src/cli/gateway";

const USAGE = `Usage: eris bus <command>

The machine's event bus. One daemon per bus directory, one directory per org
($ERIS_BUS_DIR, else ~/.eris, for the default org; orgs/<org id> under it for
another signed-in org), 'eris bus run', holds one WebSocket to the gateway's bus, stores each
event in bus.sqlite, and serves bus.sock, where sessions attach and these
commands register and ack. subscribe, ack, pending and channel start the daemon
when none answers, owned by no terminal or session. Signed in with 'eris login'.

Commands:
  run [--detach] [--replace]
                          Run the daemon (exit 0 when one already runs);
                          --detach starts it in the background, --replace
                          takes over from the running one without a gap
  status                  Show the running daemon: pid, version, uptime, hub
                          connection, sessions and their patterns
  subscribe <subject|glob>... [--from-now | --backlog] [--session <pid>] [--session-key <key>]
                          Subscribe a session to subjects (linear:issue:ABC-1)
                          or globs ending in * (linear:issue:*); print
                          <pid><TAB><pattern> per pattern;
                          --from-now skips the stored backlog (a glob does by
                          default; --backlog replays it); warns when the Claude
                          Code session has no channel flag
  unwatch <subject|glob>... | --all [--session <pid>] [--session-key <key>]
                          Remove subscribed patterns (or all with --all) from a
                          session; print <pid><TAB><pattern> per removed pattern
                          (or <pid><TAB>--all<TAB><count>)
  ack <id|c<seq>>... [--session <pid>] [--session-key <key>] [--channel-session <id>]
                          Mark events handled for this session: each is never
                          pushed to it again, and stays pending for every
                          other session; c<seq> marks a channel message of the
                          bound session; print each id
  pending [--session <pid>] [--session-key <key>] [--channel-session <id> [--new | --wakes | --wait]]
                          Print this session's unhandled subscribed events and,
                          with --channel-session, its channel messages (a
                          hook's delivery path); reads only, but --new marks
                          what it lists as shown
  pull [<subject|glob>] [--since <seq|duration>] [--limit <n>] [--type <t>] [--action <a>]
                          Print the newest events the hub holds for your org and
                          exit; needs no daemon or session, acks nothing, moves
                          no cursor
  machines                List the machines subscribed to the hub (an org admin
                          sees every member's, a member their own); print
                          <machine><TAB>connected or offline<TAB><lag><TAB>
                          <last seen><TAB><member>
  recent [--limit <n>]    List the newest events' headers, newest first; print
                          <seq><TAB><stored at><TAB><type><TAB><subject>
  unsubscribe <machine> [--member <id>]
                          Remove a machine's subscriber row from the hub and
                          close its sockets; print <machine><TAB>removed or
                          not_found<TAB><sockets closed>. --member names
                          another member's machine (an admin's)
  lease --subscribe <patterns> [--publish <patterns>] [--caller <session>] [--ttl <seconds>]
                          Mint an obl_ sandbox lease scoped to those subjects
                          and print it once; a sandbox connects straight to the
                          gateway with it (ERIS_BUS_LEASE, ERIS_BUS_URL)
  lease revoke <lease id>
                          End a sandbox lease before it expires (its issuer or an
                          org admin); print <lease id><TAB><sockets closed>
  send --to <subject> [--kind <kind>] [--delivery <delivery>] [--reply-to <token>] [--id <id>] [--active-within <dur>] [<body>]
                          Publish one message on the org's channel as yourself
                          (body from the argument or stdin; a credential in it
                          is refused before sending); --active-within reaches
                          only sessions active within it; print
                          <c_seq><TAB><delivered>
  duck --repo <owner/name> --title <title> [--id <id>] [--active-within <dur>] [<text>]
                          Announce a shared failure to a repo's live sessions as
                          passive context (never wakes them; current for 4 h);
                          print <c_seq><TAB><delivered>
  notice <topic>/<host> [--action emitted|cleared] [--tag <slug>] [--source <slug>] [--id <id>]
                          Emit one content-free host.notice event onto the org's
                          bus (host:notice:<topic>/<host> + host:machine:<host>);
                          print <delivery_id>
  roster [--active-within <dur>]
                          Print the org's live channel sessions, as the hub last
                          pushed them to the daemon: one tab-separated line per
                          session; never starts a daemon
  bind --channel-session <id> [--runtime <r>] [--cwd <dir>] [--caller-session <id>] ...
                          Bind a runtime session to the org's channel through
                          the daemon: attached on the hub until 24 h after its
                          last bind; a parked Claude Code session is woken with
                          claude --bg --resume on a queue or steer message
  register --agent <name> [--lane <slug>] [--channel-session <id>] [--runtime <r>]
                          Register this runtime session (from its env) on the
                          channel as agent:<name>; its later plain binds keep it
  pause --channel-session <id>
                          Stop delivering to a bound session so another machine
                          can take it; print <session><TAB><state>
  resume --channel-session <id>
                          Deliver to it again, or take it back from the machine
                          that holds it; print <session><TAB><state>
  channel [--session <pid>]
                          Serve this Claude Code session's events as a channel
                          over stdio; Claude Code runs it (the eris-bus plugin)

A session is a connection on bus.sock that attached under a PID and, for a host
that runs several sessions in one process (opencode serve), a session key.
subscribe, ack and pending bind to the first PID in their own process ancestry
(or --session's) that has a session under exactly their --session-key, or a
keyless session without one.

Exit status: 0 done; 1 roster has no live roster to show, or send was
rate-limited or got no answer; 2 the arguments or the message were refused;
3 not signed in, a daemon that could not be started or does not answer, no
session, a refused pattern or id, no permission, or a limit reached.
See docs/BUS.md.
`;

export async function runBus(args: string[], ctx: VerbContext): Promise<number> {
  const g = groupArgs("bus", args);
  switch (g.kind) {
    case "sub":
      switch (g.sub) {
        case "run":
          return (await import("./verb-run")).runBusRun(g.rest, ctx);
        case "status":
          return (await import("./verb-status")).runBusStatus(g.rest, ctx);
        case "subscribe":
          return (await import("./verb-subscribe")).runBusSubscribe(g.rest, ctx);
        case "unwatch":
          return (await import("./verb-unwatch")).runBusUnwatch(g.rest, ctx);
        case "ack":
          return (await import("./verb-ack")).runBusAck(g.rest, ctx);
        case "pending":
          return (await import("./verb-pending")).runBusPending(g.rest, ctx);
        case "bind":
          return (await import("./verb-bind")).runBusBind(g.rest, ctx);
        case "register":
          return (await import("./verb-register")).runBusRegister(g.rest, ctx);
        case "pause":
          return (await import("./verb-handoff")).runBusPause(g.rest, ctx);
        case "resume":
          return (await import("./verb-handoff")).runBusResume(g.rest, ctx);
        case "pull":
          return (await import("./verb-pull")).runBusPull(g.rest, ctx);
        case "machines":
          return (await import("./verb-reads")).runBusMachines(g.rest, ctx);
        case "recent":
          return (await import("./verb-reads")).runBusRecent(g.rest, ctx);
        case "unsubscribe":
          return (await import("./verb-unsubscribe")).runBusUnsubscribe(g.rest, ctx);
        case "lease":
          return (await import("./verb-lease")).runBusLease(g.rest, ctx);
        case "send":
          return (await import("./verb-send")).runBusSend(g.rest, ctx);
        case "roster":
          return (await import("./verb-roster")).runBusRoster(g.rest, ctx);
        case "duck":
          return (await import("./verb-duck")).runBusDuck(g.rest, ctx);
        case "notice":
          return (await import("./verb-notice")).runBusNotice(g.rest, ctx);
        case "channel":
          return (await import("./verb-channel")).runBusChannel(g.rest, ctx);
      }
      break;
    case "bare":
    case "help":
      ctx.stdout.write(USAGE);
      return 0;
    case "unknown": {
      const sub = sanitizeDisplay(g.sub);
      const verb = HeraCli.verb({
        name: "eris bus",
        slug: "bus-usage",
        handler: () =>
          fn("BusCli.unknown")(function* () {
            return yield* ErisError.usage("bus-usage", {
              what: `Unknown bus command: ${sub}`,
              fix: "Run eris bus --help for the commands.",
              docs: "docs/ERRORS.md#bus-usage",
            });
          })(),
      });
      return verb.run(undefined, heraCtx(ctx));
    }
  }
}
