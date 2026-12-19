/**
 * verb-bind.ts — `eris bus bind --channel-session <id> [--runtime <r>] [--cwd <dir>] [--agent <a>] [--repo
 * <owner/name>] [--issue <KEY>] [--lane <slug>] [--caller-session <id>] [--session <pid>]
 * [--session-key <key>]`: bind a runtime session to the org's bus
 * channel through this machine's daemon. The daemon attaches it on the hub socket now and on every
 * reconnect until 24 h after its last bind, stores the frames addressed to it, and, for a Claude Code
 * session, wakes it with `claude --bg --resume` while it is parked. The `eris-bus`
 * plugin's hook runs it on every prompt; a repeat refreshes the binding.
 *
 * Invariants:
 *  - stdout is the session id, one line; every diagnostic goes to stderr.
 *  - A `claude-code` session id is a full lowercase UUID, refused (exit 2) before any socket opens:
 *    a short id opens a picker in a forked copy when resumed.
 *  - `--session` / `--session-key` name the attached local session that frames are pushed to; without
 *    them nothing is pushed (the hooks drain with `eris bus pending`).
 */
import type { VerbContext } from "../../src/cli/gateway";
export declare function runBusBind(args: string[], ctx: VerbContext): Promise<number>;
