/**
 * verb-pending.ts — `eris bus pending [--session <pid>] [--session-key <key>] [--channel-session <id>
 * [--new | --wakes | --wait]]`: print the calling session's unhandled
 * subscribed events (unhandled by that session: an ack is per session) and, with `--channel-session`,
 * the channel messages the daemon stored for that bound session, for a hook to hand to a session whose
 * channel Claude Code drops (`claude --bg`). stdout is empty when none are pending; each event is the
 * channel's own text (`renderChannelEvent`) under an `event <id>` line, each channel message
 * `renderChannelFrame`.
 *
 * Invariants:
 *  - Without `--new`, nothing is marked: a listing reads only. `--new` lists only the events and channel
 *    messages no hook has shown to that session and marks those listed shown, so a `PostToolUse` hook
 *    shows each once. Its events are the session's subscribed, unhandled ones under the same patterns
 *    and filters as a plain listing; a daemon that predates the shown mark refuses the request
 *    (`bus-protocol`) and `--new` then lists channel messages only, as it always did.
 *  - `--wait` is `--new` held open until it has something to list (pending-wait.ts).
 *  - `--wakes` lists channel messages only; with `--channel-session` and no flag, or with `--new`, a
 *    missing local session skips the envelope list instead of failing it (a hook may run before the
 *    channel server attaches).
 */
import type { VerbContext } from "../../src/cli/gateway";
export declare function runBusPending(args: string[], ctx: VerbContext): Promise<number>;
