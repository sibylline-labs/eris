/**
 * reap.ts — `eris loop reap [--dry-run] [--repo <abs>]...`: stop finished loop sessions (legacy
 * Claude jobs and Rex-hosted windows), release their claims and orphaned reservations, then remove
 * finished worktrees (reap-worktrees.ts). The last stdout line is the `reap:` summary.
 *
 * Invariants:
 *  - only a background loop session (`eris-loop-<slug>-<issue>`, or a build's legacy prefix) in
 *    `done` or `blocked` is stopped; for Rex sessions, only an exited/closed block or a live block
 *    reporting `done`/`idle` with no claim bound to it is closed and dropped; a working one is kept
 *    and its cwd protects its worktree, and a session that is not a loop's is never touched;
 *  - a legacy session-bound claim is released only when `claude agents` was read and its session is
 *    done, blocked or absent; a Rex-hosted Claude claim (`record.rex` / `multiplexer: "rex"`) is
 *    released only when its Rex block is `exited` or `closed` (never on `live` or `unknown`);
 *    an unbound reservation is released once its ledger `claimed_at` is `ORPHAN_RESERVATION_MS` old;
 *  - every ledger directory is walked (the primary, then a build's legacy ones) and each file is its
 *    own record, so a stale legacy record beside a fresh primary one is reaped on its own merits;
 *  - a registered Linear Workbench session's checkout (its record's directory and the one the worker's
 *    `sessions checkout` names), a live interactive Claude session's cwd, and an unarchived OpenCode
 *    session's directory (busy, suspended, or updated within `OPENCODE_SESSION_IDLE_MS`) each protect
 *    their worktree like a working loop's, and expired Workbench records are pruned (workbench.ts);
 *  - a `--repo` that is not an absolute directory refuses (`loop-usage`) before any child runs;
 *  - `--dry-run` runs no stop, close, release, remove or prune: it prints and counts what it would do.
 */
import { type Run } from "./deps";
/** A reservation older than this whose launch never bound a session is orphaned. */
export declare const ORPHAN_RESERVATION_MS: number;
/** Reap sessions, claims and worktrees; the stdout lines, the `reap:` summary last. */
export declare function reapLoops(run: Run, opts: {
    readonly dryRun: boolean;
    readonly repos: ReadonlyArray<string>;
}): Promise<ReadonlyArray<string>>;
