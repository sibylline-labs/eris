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
import type { VerbContext } from "../../src/cli/gateway";
export declare function runBus(args: string[], ctx: VerbContext): Promise<number>;
