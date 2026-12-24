/**
 * channel-flag.ts — whether a Claude Code process was started with a channel flag. Claude Code
 * delivers a channel's notifications only when the session registered it (`--channels`, or
 * `--dangerously-load-development-channels`, or managed settings that allow it); otherwise the
 * channel server still starts and attaches, and the notifications are dropped silently. The
 * daemon cannot see the drop, so the one thing a verb can observe is the process's own command line.
 *
 * `ps` is the same reader `busRunState` uses; a missing `ps`, a dead PID or a command that is not
 * Claude Code answers "unknown" and no warning follows.
 */
/** Whether `command` is Claude Code started with no channel flag; false for anything else. */
export declare function startedWithoutChannelFlag(command: string): boolean;
/** What `ps` says `pid` runs, or null when `ps` is missing, fails, times out or prints nothing. */
export declare function commandOf(pid: number): string | null;
/** True when `pid` is a Claude Code process started with no channel flag. */
export declare function pidStartedWithoutChannelFlag(pid: number): boolean;
