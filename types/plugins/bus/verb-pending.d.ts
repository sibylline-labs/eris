/**
 * verb-pending.ts — `eris bus pending [--session <pid>] [--session-key <key>] [--channel-session <id>
 * [--new | --wakes]]`: print the calling session's unhandled
 * subscribed events (unhandled by that session: an ack is per session) and, with `--channel-session`,
 * the channel messages the daemon stored for that bound session, for a hook to hand to a session whose
 * channel Claude Code drops (`claude --bg`). stdout is empty when none are pending; each event is the
 * channel's own text (`renderChannelEvent`) under an `event <id>` line, each channel message
 * `renderChannelFrame`.
 *
 * Invariants:
 *  - Without `--new`, nothing is marked: a listing reads only. `--new` lists only the channel messages
 *    no hook has shown and marks those listed shown, so a `PostToolUse` hook shows a message once.
 *  - `--new` and `--wakes` list channel messages only; with `--channel-session` and neither, a missing
 *    local session skips the envelope list instead of failing it (a hook may run before the channel
 *    server attaches).
 */
import type { VerbContext } from "../../src/cli/gateway";
export declare function runBusPending(args: string[], ctx: VerbContext): Promise<number>;
