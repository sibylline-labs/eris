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
import type { VerbContext } from "../../src/cli/gateway";
export declare function runBusAck(args: string[], ctx: VerbContext): Promise<number>;
