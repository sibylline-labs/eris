/**
 * The calling process's PID chain: `eris bus subscribe` and `eris bus ack` bind to the
 * first PID in it that has a session attached on `bus.sock`, so a verb run from a Claude Code tool
 * call reaches the harness's session without being told its PID.
 *
 * The walk is pure over one `ps -Ao pid=,ppid=` snapshot (Hera `psSnapshot`, `Map<ppid, pid[]>`).
 * It stops at PID 1, at a PID the snapshot has no parent for, at a repeat (a PID reused between
 * the rows `ps` printed), or at `ANCESTRY_MAX` entries, the local protocol's ancestry bound.
 */
/** The most PIDs one chain carries, the local protocol's `ancestry` bound included. */
export declare const ANCESTRY_MAX = 64;
/** `pid`, its parent, and so on up to PID 1. A snapshot failure yields `[pid]`. */
export declare function ancestry(pid: number, byParent: ReadonlyMap<number, readonly number[]>): number[];
/** This process's chain, read from the live process table. */
export declare function ownAncestry(): number[];
