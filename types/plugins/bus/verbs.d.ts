/** verbs.ts — the argv helpers over this plugin's own rows. */
import { type SubIn } from "../../src/cli/gateway";
import plugin from "./index";
export declare const readVerbArgs: <P extends "bus" | "bus run" | "bus status" | "bus subscribe" | "bus unwatch" | "bus pending" | "bus bind" | "bus register" | "bus pause" | "bus resume" | "bus pull" | "bus machines" | "bus recent" | "bus unsubscribe" | "bus lease" | "bus lease revoke" | "bus send" | "bus duck" | "bus notice" | "bus roster" | "bus channel" | "bus ack">(path: P, argv: readonly string[], io: import("../../src/sdk").ArgSinks, opts?: import("../../src/sdk").ReadOptions) => import("../../src/sdk").RowArgs<{
    readonly bus: {
        readonly impl: "ts";
        readonly summary: "The machine's event bus: run the hub client, subscribe or unwatch a session's subjects, ack an event, list a session's pending events, bind or register a session on the channel, pause or resume a session that moves between machines, list the hub's machines and recent events, mint a sandbox lease, send a channel message, list the live channel sessions, show the daemon, serve a Claude Code channel";
    };
    readonly "bus run": {
        readonly summary: "Run the machine's bus daemon (one per bus directory; exit 0 when one already runs)";
        readonly flags: readonly [{
            readonly name: "--detach";
            readonly takesValue: false;
            readonly summary: string;
        }, {
            readonly name: "--replace";
            readonly takesValue: false;
            readonly summary: string;
        }, {
            readonly name: "--new-machine-id";
            readonly takesValue: false;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--max-sessions";
            readonly takesValue: true;
            readonly summary: string;
        }];
        readonly usage: "[--detach] [--replace] [--new-machine-id] [--max-sessions <n>]";
    };
    readonly "bus status": {
        readonly summary: "Show the running bus daemon: pid, version, uptime, hub connection, sessions and patterns";
        readonly json: true;
        readonly flags: readonly [];
        readonly usage: "";
    };
    readonly "bus subscribe": {
        readonly summary: "Subscribe the calling session to subjects or globs (gh:, linear:issue:*, linear:document:*, logfire:alert:*, logfire:project:<slug>, executor:app:<slug>, executor:event:<app>.<event>, executor:*, demeter:run:<ulid>, demeter:template:<ulid>, demeter:*, gates:policy:<slug>, ci:run:<id>), with negative (!) subjects and filters (--where, --exclude, --preset tpm|tpm-intake); prints <pid><TAB><term> per term";
        readonly flags: readonly [{
            readonly valueName?: string | undefined;
            readonly name: "--session";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--session-key";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly name: "--from-now";
            readonly takesValue: false;
            readonly summary: string;
        }, {
            readonly name: "--backlog";
            readonly takesValue: false;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--where";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--exclude";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--type";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--exclude-type";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--preset";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly summary: string;
        }];
        readonly pos: readonly ["pattern?", "more..."];
        readonly usage: "<subject|glob|!subject>... [--preset tpm|tpm-intake] [--where <clause>]... [--exclude <clause>]... [--type <t,...>]... [--exclude-type <t,...>]... [--from-now | --backlog] [--session <pid>] [--session-key <key>]";
    };
    readonly "bus unwatch": {
        readonly summary: "Remove subscribed patterns (or all with --all) from a session; prints <pid><TAB><pattern> per removed pattern";
        readonly flags: readonly [{
            readonly valueName?: string | undefined;
            readonly name: "--session";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--session-key";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly name: "--all";
            readonly takesValue: false;
            readonly summary: string;
        }];
        readonly pos: readonly ["pattern?", "more..."];
        readonly usage: "<subject|glob>... | --all [--session <pid>] [--session-key <key>]";
    };
    readonly "bus pending": {
        readonly summary: "Print the calling session's unhandled subscribed events and, with --channel-session, its channel messages (a hook's delivery path)";
        readonly flags: readonly [{
            readonly valueName?: string | undefined;
            readonly name: "--session";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--session-key";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--channel-session";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly name: "--new";
            readonly takesValue: false;
            readonly summary: string;
        }, {
            readonly name: "--wakes";
            readonly takesValue: false;
            readonly summary: string;
        }, {
            readonly name: "--wait";
            readonly takesValue: false;
            readonly summary: string;
        }];
        readonly usage: "[--session <pid>] [--session-key <key>] [--channel-session <id> [--new | --wakes | --wait]]";
    };
    readonly "bus bind": {
        readonly summary: "Bind a runtime session to the org's channel through the daemon (attached on the hub until 24 h after its last bind; a parked Claude Code session is woken); prints the session id";
        readonly flags: readonly [{
            readonly valueName?: string | undefined;
            readonly name: "--channel-session";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--runtime";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--cwd";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--agent";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--repo";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--issue";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--lane";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--caller-session";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--session";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--session-key";
            readonly takesValue: true;
            readonly summary: string;
        }];
        readonly usage: "--channel-session <id> [--runtime claude-code|opencode|sdk] [--cwd <dir>] [--agent <a>] [--repo <owner/name>] [--issue <KEY>] [--lane <slug>] [--caller-session <id>] [--session <pid>] [--session-key <key>]";
    };
    readonly "bus register": {
        readonly summary: "Register this runtime session (ERIS_SESSION_ID, OPENCODE_SESSION_ID or CLAUDE_CODE_SESSION_ID) on the org's channel as an agent, kept across its plain rebinds; prints the session id";
        readonly flags: readonly [{
            readonly valueName?: string | undefined;
            readonly name: "--agent";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--lane";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--channel-session";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--runtime";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--cwd";
            readonly takesValue: true;
            readonly summary: string;
        }];
        readonly usage: "--agent <name> [--lane <slug>] [--channel-session <id>] [--runtime claude-code|opencode|sdk] [--cwd <dir>]";
    };
    readonly "bus pause": {
        readonly summary: "Stop delivering to a bound session so another machine can take it (it stays on the roster until then); prints <session><TAB><state>";
        readonly json: true;
        readonly flags: readonly [{
            readonly valueName?: string | undefined;
            readonly name: "--channel-session";
            readonly takesValue: true;
            readonly summary: string;
        }];
        readonly usage: "--channel-session <id>";
    };
    readonly "bus resume": {
        readonly summary: "Deliver to a paused session again, or take back one another machine holds; prints <session><TAB><state>";
        readonly json: true;
        readonly flags: readonly [{
            readonly valueName?: string | undefined;
            readonly name: "--channel-session";
            readonly takesValue: true;
            readonly summary: string;
        }];
        readonly usage: "--channel-session <id>";
    };
    readonly "bus pull": {
        readonly summary: "Print recent bus events from the hub and exit (read-only: no daemon, session or ack)";
        readonly json: true;
        readonly flags: readonly [{
            readonly valueName?: string | undefined;
            readonly name: "--since";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--limit";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--type";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--action";
            readonly takesValue: true;
            readonly summary: string;
        }];
        readonly pos: readonly ["pattern?"];
        readonly usage: "[<subject|glob>] [--since <seq|duration>] [--limit <n>] [--type <t>] [--action <a>]";
    };
    readonly "bus machines": {
        readonly summary: "List the machines subscribed to the org's bus hub (an org admin sees every member's); prints <machine><TAB><connected|offline><TAB><lag><TAB><last seen><TAB><member>";
        readonly json: true;
        readonly flags: readonly [];
        readonly usage: "";
    };
    readonly "bus recent": {
        readonly summary: "List the newest events on the org's bus, newest first; prints <seq><TAB><stored at><TAB><type><TAB><subject>";
        readonly json: true;
        readonly flags: readonly [{
            readonly valueName?: string | undefined;
            readonly name: "--limit";
            readonly takesValue: true;
            readonly summary: string;
        }];
        readonly usage: "[--limit <n>]";
    };
    readonly "bus unsubscribe": {
        readonly summary: "Remove a machine's subscriber row from the hub and close its sockets; prints <machine><TAB>removed|not_found<TAB><closed>";
        readonly json: true;
        readonly flags: readonly [{
            readonly valueName?: string | undefined;
            readonly name: "--member";
            readonly takesValue: true;
            readonly summary: string;
        }];
        readonly pos: readonly ["machine?"];
        readonly usage: "<machine> [--member <id>]";
    };
    readonly "bus lease": {
        readonly summary: "Mint a scoped obl_ sandbox lease for the org's bus (printed once); a sandbox connects straight to the gateway with it";
        readonly json: true;
        readonly flags: readonly [{
            readonly valueName?: string | undefined;
            readonly name: "--subscribe";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--publish";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--caller";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--ttl";
            readonly takesValue: true;
            readonly summary: string;
        }];
        readonly usage: "--subscribe <patterns> [--publish <patterns>] [--caller <session>] [--ttl <seconds>]";
    };
    readonly "bus lease revoke": {
        readonly summary: "End a sandbox lease before it expires (its issuer or an org admin); prints <lease id><TAB><sockets closed>";
        readonly json: true;
        readonly pos: readonly ["lease-id?"];
        readonly usage: "<lease id>";
    };
    readonly "bus send": {
        readonly summary: "Publish one channel message as the operator to a session, agent, issue, repo or lane; prints <c_seq><TAB><delivered>";
        readonly json: true;
        readonly flags: readonly [{
            readonly valueName?: string | undefined;
            readonly name: "--to";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--kind";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--delivery";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--reply-to";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--id";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--active-within";
            readonly takesValue: true;
            readonly summary: string;
        }];
        readonly pos: readonly ["body?"];
        readonly usage: "--to <subject> [--kind <kind>] [--delivery <delivery>] [--reply-to <token>] [--id <publish id>] [--active-within <dur>] [<body>]";
    };
    readonly "bus duck": {
        readonly summary: "Announce a shared failure to a repo's live sessions as passive context (a duck.context message on repo:<owner/name>, current for 4 h); prints <c_seq><TAB><delivered>";
        readonly json: true;
        readonly flags: readonly [{
            readonly valueName?: string | undefined;
            readonly name: "--repo";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--title";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--id";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--active-within";
            readonly takesValue: true;
            readonly summary: string;
        }];
        readonly pos: readonly ["text?"];
        readonly usage: "--repo <owner/name> --title <title> [--id <publish id>] [--active-within <dur>] [<text>]";
    };
    readonly "bus notice": {
        readonly summary: "Emit one content-free host.notice event (host:notice:<topic>/<host> + host:machine:<host>) onto the org's bus; prints <delivery_id>";
        readonly json: true;
        readonly flags: readonly [{
            readonly valueName?: string | undefined;
            readonly name: "--action";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--tag";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--source";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--id";
            readonly takesValue: true;
            readonly summary: string;
        }];
        readonly pos: readonly ["target?"];
        readonly usage: "<topic>/<host> [--action emitted|cleared] [--tag <slug>] [--source <slug>] [--id <delivery-id>]";
    };
    readonly "bus roster": {
        readonly summary: "Print the org's live channel sessions as the hub last pushed them to the bus daemon (never starts one); --active-within keeps those active within a window";
        readonly json: true;
        readonly flags: readonly [{
            readonly valueName?: string | undefined;
            readonly name: "--active-within";
            readonly takesValue: true;
            readonly summary: string;
        }];
        readonly usage: "[--active-within <dur>]";
    };
    readonly "bus channel": {
        readonly summary: "Serve this Claude Code session's bus events as a channel (an MCP stdio server the eris-bus plugin runs)";
        readonly flags: readonly [{
            readonly valueName?: string | undefined;
            readonly name: "--session";
            readonly takesValue: true;
            readonly summary: string;
        }];
        readonly usage: "[--session <pid>]";
    };
    readonly "bus ack": {
        readonly summary: "Mark events (<id>) or channel messages (c<seq>) handled for the calling session only (several in one batch); prints each id";
        readonly flags: readonly [{
            readonly valueName?: string | undefined;
            readonly name: "--session";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--session-key";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--channel-session";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly name: "--all";
            readonly takesValue: false;
            readonly summary: string;
        }];
        readonly pos: readonly ["id?", "more..."];
        readonly usage: "<id|c<seq>>... | --all [--session <pid>] [--session-key <key>] [--channel-session <id>]";
    };
}[P]> | null, usageLine: (path: "bus" | "bus run" | "bus status" | "bus subscribe" | "bus unwatch" | "bus pending" | "bus bind" | "bus register" | "bus pause" | "bus resume" | "bus pull" | "bus machines" | "bus recent" | "bus unsubscribe" | "bus lease" | "bus lease revoke" | "bus send" | "bus duck" | "bus notice" | "bus roster" | "bus channel" | "bus ack") => string, groupArgs: <G extends "bus" | "bus run" | "bus status" | "bus subscribe" | "bus unwatch" | "bus pending" | "bus bind" | "bus register" | "bus pause" | "bus resume" | "bus pull" | "bus machines" | "bus recent" | "bus unsubscribe" | "bus lease" | "bus lease revoke" | "bus send" | "bus duck" | "bus notice" | "bus roster" | "bus channel" | "bus ack">(group: G, argv: readonly string[]) => import("../../src/cli/gateway").BoundGroupArgs<{
    readonly bus: {
        readonly impl: "ts";
        readonly summary: "The machine's event bus: run the hub client, subscribe or unwatch a session's subjects, ack an event, list a session's pending events, bind or register a session on the channel, pause or resume a session that moves between machines, list the hub's machines and recent events, mint a sandbox lease, send a channel message, list the live channel sessions, show the daemon, serve a Claude Code channel";
    };
    readonly "bus run": {
        readonly summary: "Run the machine's bus daemon (one per bus directory; exit 0 when one already runs)";
        readonly flags: readonly [{
            readonly name: "--detach";
            readonly takesValue: false;
            readonly summary: string;
        }, {
            readonly name: "--replace";
            readonly takesValue: false;
            readonly summary: string;
        }, {
            readonly name: "--new-machine-id";
            readonly takesValue: false;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--max-sessions";
            readonly takesValue: true;
            readonly summary: string;
        }];
        readonly usage: "[--detach] [--replace] [--new-machine-id] [--max-sessions <n>]";
    };
    readonly "bus status": {
        readonly summary: "Show the running bus daemon: pid, version, uptime, hub connection, sessions and patterns";
        readonly json: true;
        readonly flags: readonly [];
        readonly usage: "";
    };
    readonly "bus subscribe": {
        readonly summary: "Subscribe the calling session to subjects or globs (gh:, linear:issue:*, linear:document:*, logfire:alert:*, logfire:project:<slug>, executor:app:<slug>, executor:event:<app>.<event>, executor:*, demeter:run:<ulid>, demeter:template:<ulid>, demeter:*, gates:policy:<slug>, ci:run:<id>), with negative (!) subjects and filters (--where, --exclude, --preset tpm|tpm-intake); prints <pid><TAB><term> per term";
        readonly flags: readonly [{
            readonly valueName?: string | undefined;
            readonly name: "--session";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--session-key";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly name: "--from-now";
            readonly takesValue: false;
            readonly summary: string;
        }, {
            readonly name: "--backlog";
            readonly takesValue: false;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--where";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--exclude";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--type";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--exclude-type";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--preset";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly summary: string;
        }];
        readonly pos: readonly ["pattern?", "more..."];
        readonly usage: "<subject|glob|!subject>... [--preset tpm|tpm-intake] [--where <clause>]... [--exclude <clause>]... [--type <t,...>]... [--exclude-type <t,...>]... [--from-now | --backlog] [--session <pid>] [--session-key <key>]";
    };
    readonly "bus unwatch": {
        readonly summary: "Remove subscribed patterns (or all with --all) from a session; prints <pid><TAB><pattern> per removed pattern";
        readonly flags: readonly [{
            readonly valueName?: string | undefined;
            readonly name: "--session";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--session-key";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly name: "--all";
            readonly takesValue: false;
            readonly summary: string;
        }];
        readonly pos: readonly ["pattern?", "more..."];
        readonly usage: "<subject|glob>... | --all [--session <pid>] [--session-key <key>]";
    };
    readonly "bus pending": {
        readonly summary: "Print the calling session's unhandled subscribed events and, with --channel-session, its channel messages (a hook's delivery path)";
        readonly flags: readonly [{
            readonly valueName?: string | undefined;
            readonly name: "--session";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--session-key";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--channel-session";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly name: "--new";
            readonly takesValue: false;
            readonly summary: string;
        }, {
            readonly name: "--wakes";
            readonly takesValue: false;
            readonly summary: string;
        }, {
            readonly name: "--wait";
            readonly takesValue: false;
            readonly summary: string;
        }];
        readonly usage: "[--session <pid>] [--session-key <key>] [--channel-session <id> [--new | --wakes | --wait]]";
    };
    readonly "bus bind": {
        readonly summary: "Bind a runtime session to the org's channel through the daemon (attached on the hub until 24 h after its last bind; a parked Claude Code session is woken); prints the session id";
        readonly flags: readonly [{
            readonly valueName?: string | undefined;
            readonly name: "--channel-session";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--runtime";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--cwd";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--agent";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--repo";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--issue";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--lane";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--caller-session";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--session";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--session-key";
            readonly takesValue: true;
            readonly summary: string;
        }];
        readonly usage: "--channel-session <id> [--runtime claude-code|opencode|sdk] [--cwd <dir>] [--agent <a>] [--repo <owner/name>] [--issue <KEY>] [--lane <slug>] [--caller-session <id>] [--session <pid>] [--session-key <key>]";
    };
    readonly "bus register": {
        readonly summary: "Register this runtime session (ERIS_SESSION_ID, OPENCODE_SESSION_ID or CLAUDE_CODE_SESSION_ID) on the org's channel as an agent, kept across its plain rebinds; prints the session id";
        readonly flags: readonly [{
            readonly valueName?: string | undefined;
            readonly name: "--agent";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--lane";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--channel-session";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--runtime";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--cwd";
            readonly takesValue: true;
            readonly summary: string;
        }];
        readonly usage: "--agent <name> [--lane <slug>] [--channel-session <id>] [--runtime claude-code|opencode|sdk] [--cwd <dir>]";
    };
    readonly "bus pause": {
        readonly summary: "Stop delivering to a bound session so another machine can take it (it stays on the roster until then); prints <session><TAB><state>";
        readonly json: true;
        readonly flags: readonly [{
            readonly valueName?: string | undefined;
            readonly name: "--channel-session";
            readonly takesValue: true;
            readonly summary: string;
        }];
        readonly usage: "--channel-session <id>";
    };
    readonly "bus resume": {
        readonly summary: "Deliver to a paused session again, or take back one another machine holds; prints <session><TAB><state>";
        readonly json: true;
        readonly flags: readonly [{
            readonly valueName?: string | undefined;
            readonly name: "--channel-session";
            readonly takesValue: true;
            readonly summary: string;
        }];
        readonly usage: "--channel-session <id>";
    };
    readonly "bus pull": {
        readonly summary: "Print recent bus events from the hub and exit (read-only: no daemon, session or ack)";
        readonly json: true;
        readonly flags: readonly [{
            readonly valueName?: string | undefined;
            readonly name: "--since";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--limit";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--type";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--action";
            readonly takesValue: true;
            readonly summary: string;
        }];
        readonly pos: readonly ["pattern?"];
        readonly usage: "[<subject|glob>] [--since <seq|duration>] [--limit <n>] [--type <t>] [--action <a>]";
    };
    readonly "bus machines": {
        readonly summary: "List the machines subscribed to the org's bus hub (an org admin sees every member's); prints <machine><TAB><connected|offline><TAB><lag><TAB><last seen><TAB><member>";
        readonly json: true;
        readonly flags: readonly [];
        readonly usage: "";
    };
    readonly "bus recent": {
        readonly summary: "List the newest events on the org's bus, newest first; prints <seq><TAB><stored at><TAB><type><TAB><subject>";
        readonly json: true;
        readonly flags: readonly [{
            readonly valueName?: string | undefined;
            readonly name: "--limit";
            readonly takesValue: true;
            readonly summary: string;
        }];
        readonly usage: "[--limit <n>]";
    };
    readonly "bus unsubscribe": {
        readonly summary: "Remove a machine's subscriber row from the hub and close its sockets; prints <machine><TAB>removed|not_found<TAB><closed>";
        readonly json: true;
        readonly flags: readonly [{
            readonly valueName?: string | undefined;
            readonly name: "--member";
            readonly takesValue: true;
            readonly summary: string;
        }];
        readonly pos: readonly ["machine?"];
        readonly usage: "<machine> [--member <id>]";
    };
    readonly "bus lease": {
        readonly summary: "Mint a scoped obl_ sandbox lease for the org's bus (printed once); a sandbox connects straight to the gateway with it";
        readonly json: true;
        readonly flags: readonly [{
            readonly valueName?: string | undefined;
            readonly name: "--subscribe";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--publish";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--caller";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--ttl";
            readonly takesValue: true;
            readonly summary: string;
        }];
        readonly usage: "--subscribe <patterns> [--publish <patterns>] [--caller <session>] [--ttl <seconds>]";
    };
    readonly "bus lease revoke": {
        readonly summary: "End a sandbox lease before it expires (its issuer or an org admin); prints <lease id><TAB><sockets closed>";
        readonly json: true;
        readonly pos: readonly ["lease-id?"];
        readonly usage: "<lease id>";
    };
    readonly "bus send": {
        readonly summary: "Publish one channel message as the operator to a session, agent, issue, repo or lane; prints <c_seq><TAB><delivered>";
        readonly json: true;
        readonly flags: readonly [{
            readonly valueName?: string | undefined;
            readonly name: "--to";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--kind";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--delivery";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--reply-to";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--id";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--active-within";
            readonly takesValue: true;
            readonly summary: string;
        }];
        readonly pos: readonly ["body?"];
        readonly usage: "--to <subject> [--kind <kind>] [--delivery <delivery>] [--reply-to <token>] [--id <publish id>] [--active-within <dur>] [<body>]";
    };
    readonly "bus duck": {
        readonly summary: "Announce a shared failure to a repo's live sessions as passive context (a duck.context message on repo:<owner/name>, current for 4 h); prints <c_seq><TAB><delivered>";
        readonly json: true;
        readonly flags: readonly [{
            readonly valueName?: string | undefined;
            readonly name: "--repo";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--title";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--id";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--active-within";
            readonly takesValue: true;
            readonly summary: string;
        }];
        readonly pos: readonly ["text?"];
        readonly usage: "--repo <owner/name> --title <title> [--id <publish id>] [--active-within <dur>] [<text>]";
    };
    readonly "bus notice": {
        readonly summary: "Emit one content-free host.notice event (host:notice:<topic>/<host> + host:machine:<host>) onto the org's bus; prints <delivery_id>";
        readonly json: true;
        readonly flags: readonly [{
            readonly valueName?: string | undefined;
            readonly name: "--action";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--tag";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--source";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--id";
            readonly takesValue: true;
            readonly summary: string;
        }];
        readonly pos: readonly ["target?"];
        readonly usage: "<topic>/<host> [--action emitted|cleared] [--tag <slug>] [--source <slug>] [--id <delivery-id>]";
    };
    readonly "bus roster": {
        readonly summary: "Print the org's live channel sessions as the hub last pushed them to the bus daemon (never starts one); --active-within keeps those active within a window";
        readonly json: true;
        readonly flags: readonly [{
            readonly valueName?: string | undefined;
            readonly name: "--active-within";
            readonly takesValue: true;
            readonly summary: string;
        }];
        readonly usage: "[--active-within <dur>]";
    };
    readonly "bus channel": {
        readonly summary: "Serve this Claude Code session's bus events as a channel (an MCP stdio server the eris-bus plugin runs)";
        readonly flags: readonly [{
            readonly valueName?: string | undefined;
            readonly name: "--session";
            readonly takesValue: true;
            readonly summary: string;
        }];
        readonly usage: "[--session <pid>]";
    };
    readonly "bus ack": {
        readonly summary: "Mark events (<id>) or channel messages (c<seq>) handled for the calling session only (several in one batch); prints each id";
        readonly flags: readonly [{
            readonly valueName?: string | undefined;
            readonly name: "--session";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--session-key";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--channel-session";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly name: "--all";
            readonly takesValue: false;
            readonly summary: string;
        }];
        readonly pos: readonly ["id?", "more..."];
        readonly usage: "<id|c<seq>>... | --all [--session <pid>] [--session-key <key>] [--channel-session <id>]";
    };
}, G>;
/** A command path this plugin's rows declare. */
export type VerbPath = keyof typeof plugin.rows & string;
export type SubOf<G extends VerbPath> = SubIn<typeof plugin.rows, G>;
/** The flag names (and aliases) `path`'s row declares. */
export declare function flagNamesOf(path: VerbPath): ReadonlySet<string>;
