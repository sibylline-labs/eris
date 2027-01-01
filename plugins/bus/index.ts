/**
 * `eris bus`: the machine's event bus client (bus.ts, docs/BUS.md).
 * `run` is the one daemon per bus directory: it holds the hub WebSocket and serves
 * bus.sock; `subscribe`, `ack` and `pending` are one-shot clients of that socket, which
 * start a daemon when none answers; `status` names the running one; `pull` reads the hub directly and needs no daemon. `channel` is the
 * Claude Code channel server the `eris-bus` Claude Code plugin runs over stdio.
 */

import { definePlugin } from "../../src/cli/plugin";

const b = <const N extends `--${string}`>(name: N, summary: string) => ({ name, takesValue: false, summary }) as const;
const r = <const N extends `--${string}`>(name: N, summary: string, valueName?: string) =>
  ({ name, takesValue: true, repeatable: true, summary, ...(valueName ? { valueName } : {}) }) as const;
const v = <const N extends `--${string}`>(name: N, summary: string, valueName?: string) =>
  ({ name, takesValue: true, summary, ...(valueName ? { valueName } : {}) }) as const;

const SESSION = v("--session", "The attached session's PID, when it is not this process's ancestor", "pid");
const SESSION_KEY = v("--session-key", "Match only the session attached under this key", "key");
const CHANNEL_SESSION = v("--channel-session", "The bound channel session id", "id");
const ACTIVE_WITHIN = v("--active-within", "Keep only sessions active within this window (<n>s, <n>m or <n>h)", "dur");
const PUBLISH_ID = v("--id", "The hub's dedupe key; a retry with the same id delivers nobody again", "publish id");
const RUNTIME = v("--runtime", "The session's runtime: claude-code, opencode or sdk", "claude-code|opencode|sdk");
const CWD = v("--cwd", "The directory a resume of the session runs in; the current directory by default", "dir");
const LANE = v("--lane", "The lane the session works on", "slug");

export default definePlugin({
  name: "bus",
  rows: {
    bus: { impl: "ts", summary: "The machine's event bus: run the hub client, subscribe or unwatch a session's subjects, ack an event, list a session's pending events, bind or register a session on the channel, pause or resume a session that moves between machines, list the hub's machines and recent events, mint a sandbox lease, send a channel message, list the live channel sessions, show the daemon, serve a Claude Code channel" },
    "bus run": {
      summary: "Run the machine's bus daemon (one per bus directory; exit 0 when one already runs)",
      flags: [b("--detach", "Start the daemon in the background, owned by no terminal"), b("--replace", "Take over from the running daemon"), b("--new-machine-id", "Take over with a new machine id, for a machine copied from another"), v("--max-sessions", "Take over holding at most this many sessions (1 to 256, default 64), and remember it", "n")],
      usage: "[--detach] [--replace] [--new-machine-id] [--max-sessions <n>]",
    },
    "bus status": {
      summary: "Show the running bus daemon: pid, version, uptime, hub connection, sessions and patterns",
      json: true,
      flags: [],
      usage: "",
    },
    "bus subscribe": {
      summary: "Subscribe the calling session to subjects or globs (gh:, linear:issue:*, linear:document:*, logfire:alert:*, logfire:project:<slug>, executor:app:<slug>, executor:event:<app>.<event>, executor:*, demeter:run:<ulid>, demeter:template:<ulid>, demeter:*, gates:policy:<slug>, ci:run:<id>), with negative (!) subjects and filters (--where, --exclude, --preset tpm|tpm-intake); prints <pid><TAB><term> per term",
      // `rd`: workbench's `--exclude` completes a domain, and the completion script keeps one set of value flags.
      flags: [
        SESSION,
        SESSION_KEY,
        b("--from-now", "Skip the stored backlog: mark every matching stored event handled (a glob does this by default)"),
        b("--backlog", "Replay a glob's stored backlog (the newest 100 matches) instead of starting from now"),
        r("--where", "Deliver only when the clause holds (field=v,... joined by &)", "clause"),
        r("--exclude", "Never deliver when the clause holds (field=v,... joined by &; |unless:<clause> exempts)", "clause"),
        r("--type", "Deliver only these event types", "t,..."),
        r("--exclude-type", "Never deliver these event types", "t,..."),
        r("--preset", "Expand a named filter preset (tpm, tpm-intake)", "name"),
      ],
      pos: ["pattern?", "more..."],
      usage: "<subject|glob|!subject>... [--preset tpm|tpm-intake] [--where <clause>]... [--exclude <clause>]... [--type <t,...>]... [--exclude-type <t,...>]... [--from-now | --backlog] [--session <pid>] [--session-key <key>]",
    },
    "bus unwatch": {
      summary: "Remove subscribed patterns (or all with --all) from a session; prints <pid><TAB><pattern> per removed pattern",
      flags: [SESSION, SESSION_KEY, b("--all", "Remove every subscribed pattern of the session")],
      pos: ["pattern?", "more..."],
      usage: "<subject|glob>... | --all [--session <pid>] [--session-key <key>]",
    },
    "bus pending": {
      summary: "Print the calling session's unhandled subscribed events and, with --channel-session, its channel messages (a hook's delivery path)",
      flags: [SESSION, SESSION_KEY, CHANNEL_SESSION, b("--new", "List only channel messages no earlier --new listing showed"), b("--wakes", "List only unhandled queue and steer channel messages"), b("--wait", "Hold until something new arrives, then list it like --new (a hook that wakes an idle session)")],
      usage: "[--session <pid>] [--session-key <key>] [--channel-session <id> [--new | --wakes | --wait]]",
    },
    "bus bind": {
      summary: "Bind a runtime session to the org's channel through the daemon (attached on the hub until 24 h after its last bind; a parked Claude Code session is woken); prints the session id",
      flags: [
        CHANNEL_SESSION,
        RUNTIME,
        CWD,
        v("--agent", "The agent name the session joins as", "a"),
        v("--repo", "The repo the session works in", "owner/name"),
        v("--issue", "The issue the session works on", "KEY"),
        LANE,
        v("--caller-session", "The one session, besides the operator, the hub lets wake this one", "id"),
        SESSION,
        SESSION_KEY,
      ],
      usage: "--channel-session <id> [--runtime claude-code|opencode|sdk] [--cwd <dir>] [--agent <a>] [--repo <owner/name>] [--issue <KEY>] [--lane <slug>] [--caller-session <id>] [--session <pid>] [--session-key <key>]",
    },
    "bus register": {
      summary: "Register this runtime session (ERIS_SESSION_ID, OPENCODE_SESSION_ID or CLAUDE_CODE_SESSION_ID) on the org's channel as an agent, kept across its plain rebinds; prints the session id",
      flags: [v("--agent", "The agent name to register this session as", "name"), LANE, CHANNEL_SESSION, RUNTIME, CWD],
      usage: "--agent <name> [--lane <slug>] [--channel-session <id>] [--runtime claude-code|opencode|sdk] [--cwd <dir>]",
    },
    "bus pause": {
      summary: "Stop delivering to a bound session so another machine can take it (it stays on the roster until then); prints <session><TAB><state>",
      json: true,
      flags: [CHANNEL_SESSION],
      usage: "--channel-session <id>",
    },
    "bus resume": {
      summary: "Deliver to a paused session again, or take back one another machine holds; prints <session><TAB><state>",
      json: true,
      flags: [CHANNEL_SESSION],
      usage: "--channel-session <id>",
    },
    "bus pull": {
      summary: "Print recent bus events from the hub and exit (read-only: no daemon, session or ack)",
      json: true,
      flags: [
        v("--since", "Start above this seq, or this far back from now", "seq|duration"),
        v("--limit", "Print the newest n matching events (1 to 200, default 20)", "n"),
        v("--type", "Only this event type (linear.issue)", "t"),
        v("--action", "Only this event action (update)", "a"),
      ],
      pos: ["pattern?"],
      usage: "[<subject|glob>] [--since <seq|duration>] [--limit <n>] [--type <t>] [--action <a>]",
    },
    "bus machines": {
      summary: "List the machines subscribed to the org's bus hub (an org admin sees every member's); prints <machine><TAB><connected|offline><TAB><lag><TAB><last seen><TAB><member>",
      json: true,
      flags: [],
      usage: "",
    },
    "bus recent": {
      summary: "List the newest events on the org's bus, newest first; prints <seq><TAB><stored at><TAB><type><TAB><subject>",
      json: true,
      flags: [v("--limit", "List the newest n events (1 to 50, default 20)", "n")],
      usage: "[--limit <n>]",
    },
    "bus unsubscribe": {
      summary: "Remove a machine's subscriber row from the hub and close its sockets; prints <machine><TAB>removed|not_found<TAB><closed>",
      json: true,
      flags: [v("--member", "The member whose machine it is (a 26-character ULID)", "ULID")],
      pos: ["machine?"],
      usage: "<machine> [--member <id>]",
    },
    "bus lease": {
      summary: "Mint a scoped obl_ sandbox lease for the org's bus (printed once); a sandbox connects straight to the gateway with it",
      json: true,
      flags: [
        v("--subscribe", "Comma-separated channel subjects the sandbox may subscribe to (required)", "patterns"),
        v("--publish", "Comma-separated channel subjects the sandbox may publish to; none by default", "patterns"),
        v("--caller", "The session allowed to wake the sandbox's sessions", "session"),
        v("--ttl", "Lease lifetime, 60 to 86400 seconds; the hub's default when absent", "seconds"),
      ],
      usage: "--subscribe <patterns> [--publish <patterns>] [--caller <session>] [--ttl <seconds>]",
    },
    "bus lease revoke": {
      summary: "End a sandbox lease before it expires (its issuer or an org admin); prints <lease id><TAB><sockets closed>",
      json: true,
      pos: ["lease-id?"],
      usage: "<lease id>",
    },
    "bus send": {
      summary: "Publish one channel message as the operator to a session, agent, issue, repo or lane; prints <c_seq><TAB><delivered>",
      json: true,
      flags: [
        v("--to", "The recipient: session:<id>, agent:<name>, issue:<KEY>, repo:<owner/name> or lane:<slug>", "subject"),
        v("--kind", "agent.nudge (default), agent.steer, agent.handback or duck.context", "kind"),
        v("--delivery", "queue (default), steer or context", "delivery"),
        v("--reply-to", "The token the recipient replies under", "token"),
        PUBLISH_ID,
        v("--active-within", "Deliver only to sessions active within this window (<n>s, <n>m or <n>h, at most 168h)", "dur"),
      ],
      pos: ["body?"],
      usage: "--to <subject> [--kind <kind>] [--delivery <delivery>] [--reply-to <token>] [--id <publish id>] [--active-within <dur>] [<body>]",
    },
    "bus duck": {
      summary: "Announce a shared failure to a repo's live sessions as passive context (a duck.context message on repo:<owner/name>, current for 4 h); prints <c_seq><TAB><delivered>",
      json: true,
      flags: [
        v("--repo", "The repo whose live sessions are told, lowercase (required)", "owner/name"),
        v("--title", "One line naming the failure (required)", "title"),
        PUBLISH_ID,
        v("--active-within", "Deliver only to sessions active within this window (<n>s, <n>m or <n>h, at most 168h)", "dur"),
      ],
      pos: ["text?"],
      usage: "--repo <owner/name> --title <title> [--id <publish id>] [--active-within <dur>] [<text>]",
    },
    "bus notice": {
      summary: "Emit one content-free host.notice event (host:notice:<topic>/<host> + host:machine:<host>) onto the org's bus; prints <delivery_id>",
      json: true,
      flags: [
        v("--action", "emitted (default) or cleared", "emitted|cleared"),
        v("--tag", "Bounded signal slug (e.g. gcloud-auth, horsemen-updated)", "slug"),
        v("--source", "Bounded emitter slug (e.g. ares, horsemen, operator)", "slug"),
        v("--id", "Caller dedupe id (default: a new UUID)", "delivery-id"),
      ],
      pos: ["target?"],
      usage: "<topic>/<host> [--action emitted|cleared] [--tag <slug>] [--source <slug>] [--id <delivery-id>]",
    },
    "bus roster": {
      summary: "Print the org's live channel sessions as the hub last pushed them to the bus daemon (never starts one); --active-within keeps those active within a window",
      json: true,
      flags: [ACTIVE_WITHIN],
      usage: "[--active-within <dur>]",
    },
    "bus channel": {
      summary: "Serve this Claude Code session's bus events as a channel (an MCP stdio server the eris-bus plugin runs)",
      flags: [v("--session", "The Claude Code process PID; its parent process by default", "pid")],
      usage: "[--session <pid>]",
    },
    "bus ack": {
      summary: "Mark events (<id>) or channel messages (c<seq>) handled for the calling session only (several in one batch); prints each id",
      flags: [SESSION, SESSION_KEY, CHANNEL_SESSION, b("--all", "Mark every event pending would list handled")],
      pos: ["id?", "more..."],
      usage: "<id|c<seq>>... | --all [--session <pid>] [--session-key <key>] [--channel-session <id>]",
    },
  },
  handlers: {
    bus: async () => (await import("./bus")).runBus,
  },
});
