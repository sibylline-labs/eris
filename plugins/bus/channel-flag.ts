/**
 * channel-flag.ts — whether a Claude Code process was started with a channel flag. Claude Code
 * delivers a channel's notifications only when the session registered it (`--channels`, or
 * `--dangerously-load-development-channels`, or managed settings that allow it); otherwise the
 * channel server still starts and attaches, and the notifications are dropped silently. The
 * daemon cannot see the drop, so the one thing a verb can observe is the process's own command line.
 *
 * A session whose command line carries a wake hook (`eris bus pending --wait`, as `eris loop` launches
 * it) gets a turn when an event arrives though its channel is dropped, so it counts as reachable.
 *
 * `ps` is the same reader `busRunState` uses; a missing `ps`, a dead PID or a command that is not
 * Claude Code answers "unknown" and no warning follows.
 */

/** The channel flags Claude Code takes; either one registers a channel for the session. */
const CHANNEL_FLAG_RE = /(?:^|\s)--(?:dangerously-load-development-)?channels(?:[=\s]|$)/;

/** A command line whose program (first word, or the script after `node`/`bun`) is Claude Code. */
const CLAUDE_COMMAND_RE = /^(?:\S*\/)?(?:node |bun )?(?:\S*\/)?claude(?:-code)?(?:\s|$)/;

/** A `--settings` hook that waits on the bus and wakes the session. */
const WAKE_HOOK_RE = /"command":"[^\n]*?eris bus pending [^\n]*?--wait\b[^\n]*?"asyncRewake":true/;

/** Whether `command` is Claude Code started with neither a channel flag nor a wake hook; false for anything else. */
export function startedWithoutChannelFlag(command: string): boolean {
  const trimmed = command.trim();
  return CLAUDE_COMMAND_RE.test(trimmed) && !CHANNEL_FLAG_RE.test(trimmed) && !WAKE_HOOK_RE.test(trimmed);
}

/** What `ps` says `pid` runs, or null when `ps` is missing, fails, times out or prints nothing. */
export function commandOf(pid: number): string | null {
  try {
    const ps = Bun.spawnSync(["ps", "-ww", "-o", "command=", "-p", String(pid)], { env: process.env, stdout: "pipe", stderr: "ignore", timeout: 2000 });
    const command = ps.stdout?.toString().trim() ?? "";
    return ps.exitCode === 0 && command !== "" ? command : null;
  } catch {
    return null;
  }
}

/** True when `pid` is a Claude Code process started with neither a channel flag nor a wake hook. */
export function pidStartedWithoutChannelFlag(pid: number): boolean {
  const command = commandOf(pid);
  return command !== null && startedWithoutChannelFlag(command);
}
