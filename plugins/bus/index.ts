/**
 * `eris bus`: the machine's event bus client (bus.ts, docs/BUS.md).
 * `run` is the one daemon per bus directory: it holds the hub WebSocket and serves
 * bus.sock; `subscribe`, `ack` and `pending` are one-shot clients of that socket, which
 * start a daemon when none answers; `status` names the running one; `pull` reads the hub directly and needs no daemon. `channel` is the
 * Claude Code channel server the `eris-bus` Claude Code plugin runs over stdio.
 */

import { definePlugin } from "../../src/cli/plugin";

const b = <const N extends `--${string}`>(name: N) => ({ name, takesValue: false }) as const;
const r = <const N extends `--${string}`>(name: N) => ({ name, takesValue: true, repeatable: true }) as const;
const v = <const N extends `--${string}`>(name: N) => ({ name, takesValue: true }) as const;

export default definePlugin({
  name: "bus",
  rows: {
    bus: { impl: "ts", summary: "The machine's event bus: run the hub client, subscribe or unwatch a session's subjects, ack an event, list a session's pending events, bind or register a session on the channel, pause or resume a session that moves between machines, print recent hub events, mint a sandbox lease, send a channel message, list the live channel sessions, show the daemon, serve a Claude Code channel" },
    "bus run": {
      summary: "Run the machine's bus daemon (one per bus directory; exit 0 when one already runs)",
      flags: [b("--detach"), b("--replace")],
      usage: "[--detach] [--replace]",
    },
    "bus status": {
      summary: "Show the running bus daemon: pid, version, uptime, hub connection, sessions and patterns",
      json: true,
      flags: [],
      usage: "",
    },
    "bus subscribe": {
      summary: "Subscribe the calling session to subjects or globs (gh:, linear:issue:*, linear:document:*, logfire:alert:*, logfire:project:<slug>, executor:app:<slug>, executor:event:<app>.<event>, executor:*), with negative (!) subjects and filters (--where, --exclude, --preset tpm); prints <pid><TAB><term> per term",
      // `rd`: workbench's `--exclude` completes a domain, and the completion script keeps one set of value flags.
      flags: [v("--session"), v("--session-key"), b("--from-now"), r("--where"), r("--exclude"), r("--type"), r("--exclude-type"), r("--preset")],
      pos: ["pattern?", "more..."],
      usage: "<subject|glob|!subject>... [--preset tpm] [--where <field=v,...>]... [--exclude <field=v,...>]... [--type <t,...>]... [--exclude-type <t,...>]... [--from-now] [--session <pid>] [--session-key <key>]",
    },
    "bus unwatch": {
      summary: "Remove subscribed patterns (or all with --all) from a session; prints <pid><TAB><pattern> per removed pattern",
      flags: [v("--session"), v("--session-key"), b("--all")],
      pos: ["pattern?", "more..."],
      usage: "<subject|glob>... | --all [--session <pid>] [--session-key <key>]",
    },
    "bus pending": {
      summary: "Print the calling session's unhandled subscribed events and, with --channel-session, its channel messages (a hook's delivery path)",
      flags: [v("--session"), v("--session-key"), v("--channel-session"), b("--new"), b("--wakes")],
      usage: "[--session <pid>] [--session-key <key>] [--channel-session <id> [--new | --wakes]]",
    },
    "bus bind": {
      summary: "Bind a runtime session to the org's channel through the daemon (attached on the hub until 24 h after its last bind; a parked Claude Code session is woken); prints the session id",
      flags: [v("--channel-session"), v("--runtime"), v("--cwd"), v("--agent"), v("--repo"), v("--issue"), v("--lane"), v("--caller-session"), v("--session"), v("--session-key")],
      usage: "--channel-session <id> [--runtime claude-code|opencode|sdk] [--cwd <dir>] [--agent <a>] [--repo <owner/name>] [--issue <KEY>] [--lane <slug>] [--caller-session <id>] [--session <pid>] [--session-key <key>]",
    },
    "bus register": {
      summary: "Register this runtime session (ERIS_SESSION_ID, OPENCODE_SESSION_ID or CLAUDE_CODE_SESSION_ID) on the org's channel as an agent, kept across its plain rebinds; prints the session id",
      flags: [v("--agent"), v("--lane"), v("--channel-session"), v("--runtime"), v("--cwd")],
      usage: "--agent <name> [--lane <slug>] [--channel-session <id>] [--runtime claude-code|opencode|sdk] [--cwd <dir>]",
    },
    "bus pause": {
      summary: "Stop delivering to a bound session so another machine can take it (it stays on the roster until then); prints <session><TAB><state>",
      json: true,
      flags: [v("--channel-session")],
      usage: "--channel-session <id>",
    },
    "bus resume": {
      summary: "Deliver to a paused session again, or take back one another machine holds; prints <session><TAB><state>",
      json: true,
      flags: [v("--channel-session")],
      usage: "--channel-session <id>",
    },
    "bus pull": {
      summary: "Print recent bus events from the hub and exit (read-only: no daemon, session or ack)",
      json: true,
      flags: [v("--since"), v("--limit"), v("--type"), v("--action")],
      pos: ["pattern?"],
      usage: "[<subject|glob>] [--since <seq|duration>] [--limit <n>] [--type <t>] [--action <a>]",
    },
    "bus unsubscribe": {
      summary: "Remove a machine's subscriber row from the hub and close its sockets; prints <machine><TAB>removed|not_found<TAB><closed>",
      json: true,
      flags: [v("--member")],
      pos: ["machine?"],
      usage: "<machine> [--member <id>]",
    },
    "bus lease": {
      summary: "Mint a scoped obl_ sandbox lease for the org's bus (printed once); a sandbox connects straight to the gateway with it",
      json: true,
      flags: [v("--subscribe"), v("--publish"), v("--caller"), v("--ttl")],
      usage: "--subscribe <patterns> [--publish <patterns>] [--caller <session>] [--ttl <seconds>]",
    },
    "bus send": {
      summary: "Publish one channel message as the operator to a session, agent, issue, repo or lane; prints <c_seq><TAB><delivered>",
      json: true,
      flags: [v("--to"), v("--kind"), v("--delivery"), v("--reply-to"), v("--id"), v("--active-within")],
      pos: ["body?"],
      usage: "--to <subject> [--kind <kind>] [--delivery <delivery>] [--reply-to <token>] [--id <publish id>] [--active-within <dur>] [<body>]",
    },
    "bus duck": {
      summary: "Announce a shared failure to a repo's live sessions as passive context (a duck.context message on repo:<owner/name>, current for 4 h); prints <c_seq><TAB><delivered>",
      json: true,
      flags: [v("--repo"), v("--title"), v("--id"), v("--active-within")],
      pos: ["text?"],
      usage: "--repo <owner/name> --title <title> [--id <publish id>] [--active-within <dur>] [<text>]",
    },
    "bus roster": {
      summary: "Print the org's live channel sessions as the hub last pushed them to the bus daemon (never starts one); --active-within keeps those active within a window",
      json: true,
      flags: [v("--active-within")],
      usage: "[--active-within <dur>]",
    },
    "bus channel": {
      summary: "Serve this Claude Code session's bus events as a channel (an MCP stdio server the eris-bus plugin runs)",
      flags: [v("--session")],
      usage: "[--session <pid>]",
    },
    "bus ack": {
      summary: "Mark events (<id>) or channel messages (c<seq>) handled for the calling session only (several in one batch); prints each id",
      flags: [v("--session"), v("--session-key"), v("--channel-session"), b("--all")],
      pos: ["id?", "more..."],
      usage: "<id|c<seq>>... | --all [--session <pid>] [--session-key <key>] [--channel-session <id>]",
    },
  },
  handlers: {
    bus: async () => (await import("./bus")).runBus,
  },
});
