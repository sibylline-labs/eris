/**
 * reap.ts — `eris loop reap [--dry-run] [--worktrees-only] [--repo <abs>]...`: stop finished loop
 * sessions (legacy Claude jobs and Rex-hosted windows), release their claims and orphaned reservations,
 * then remove finished worktrees (reap-worktrees.ts). The last stdout line is the `reap:` summary.
 *
 * Invariants:
 *  - only a background loop session (`eris-loop-<slug>-<issue>`, or a build's legacy prefix) in
 *    `done` or `blocked` is stopped; for Rex sessions, only an exited/closed block or a live block
 *    reporting `done`/`idle` with no claim bound to it is closed and dropped; a working one is kept
 *    and its cwd protects its worktree, and a session that is not a loop's is never touched;
 *  - a tpm loop is done or idle whenever it waits for its next wake, so one that is still there is never
 *    stopped, its claim is never released and its cwd protects its worktree; only one that is gone (an
 *    exited or closed Rex block, a job no longer listed) is tidied like any other loop. The claim step
 *    knows it by the ledger's `loop`, which a renamed session keeps;
 *  - `--worktrees-only` stops, closes, drops, releases and prunes nothing but worktrees, and every loop
 *    session it leaves running, finished or not, protects its cwd;
 *  - a Claude loop in a live Rex block is also an interactive `claude agents` row: the Rex block decides;
 *  - a legacy session-bound claim is released only when `claude agents` was read and its session is
 *    done, blocked or absent; a Rex-hosted Claude claim (`record.rex` / `multiplexer: "rex"`) is
 *    released only when its Rex block is `exited` or `closed` (never on `live` or `unknown`);
 *    an unbound reservation is released once its ledger `claimed_at` is `ORPHAN_RESERVATION_MS` old;
 *  - every ledger directory is walked (the primary, then a build's legacy ones) and each file is its
 *    own record, so a stale legacy record beside a fresh primary one is reaped on its own merits;
 *  - a registered Linear Workbench session's checkout (its record's directory and the one the worker's
 *    `sessions checkout` names), a live interactive Claude session's cwd, an unarchived OpenCode
 *    session's directory (busy, suspended, or updated within `OPENCODE_SESSION_IDLE_MS`), and every
 *    still-held claim in the ledger (matching a worktree's relative path, branch or `<gitdir>/eris/<KEY>`)
 *    each protect their worktree like a working loop's, and expired Workbench records are pruned (workbench.ts);
 *  - a `--repo` that is not an absolute directory refuses (`loop-usage`) before any child runs;
 *  - `--dry-run` runs no stop, close, release, remove or prune: it prints and counts what it would do.
 */
import { type Run } from "./deps";
/** A reservation older than this whose launch never bound a session is orphaned. */
export declare const ORPHAN_RESERVATION_MS: number;
/** What a finished loop's program reports in Rex. */
export declare const REAPED_REX_PROGRAMS: ReadonlySet<string>;
/** What a reap may do: `dryRun` changes nothing, `worktreesOnly` leaves every session and claim alone. */
export interface ReapMode {
    readonly dryRun: boolean;
    readonly worktreesOnly: boolean;
}
/** When the ledger says the claim was taken: its `claimed_at`, else the file's mtime. */
export declare function claimedAt(dir: string, issue: string, raw: string): number | null;
/** Each ledger file, directory by directory (primary first), each its own record. */
export declare function ledgerFiles(run: Run): ReadonlyArray<{
    readonly dir: string;
    readonly issue: string;
}>;
/** Reap sessions, claims and worktrees; the stdout lines, the `reap:` summary last. */
export declare function reapLoops(run: Run, opts: ReapMode & {
    readonly repos: ReadonlyArray<string>;
}): Promise<ReadonlyArray<string>>;
