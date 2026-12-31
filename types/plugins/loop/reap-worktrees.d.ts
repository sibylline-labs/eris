/**
 * reap-worktrees.ts — the worktree half of `eris loop reap`.
 *
 * Invariants:
 *  - a worktree is removed only when it is a directory, no process has its cwd inside it, no working
 *    loop runs in it, no active claim matches its relative path, branch or `<gitdir>/eris/<ISSUE>`,
 *    `git status --porcelain` is clean, no pull request on its branch is open, and its branch has a
 *    closed or merged pull request or its HEAD is an ancestor of `origin/main` or `main` with worktree
 *    gitdir activity at least `FRESH_WORKTREE_GRACE_MS` old (failing closed when gitdir metadata cannot
 *    be read);
 *  - removal is `git worktree remove <path>` under a ten-minute deadline (a large tree outlives the
 *    default child deadline, and a kill mid-removal leaves the tree half-deleted), so git itself refuses
 *    a dirty or locked tree;
 *  - a tree whose only status entries are unstaged deletions (` D`) is a removal an earlier deadline cut
 *    short: every deleted file is still in `HEAD`, so nothing is lost, and removal resumes with a single
 *    `--force` (which still refuses a locked tree) once the tree passes the same merged checks;
 *  - a tree whose only other status entries are untracked regular files directly under `.claude/`,
 *    `thoughts/` or `data/scratch/` (loop exhaust) is removable once that exhaust is copied to
 *    `<git-common-dir>/eris/reap-archive/<date>/<worktree>-<n>/` and the copies verified; a failed
 *    archive keeps the tree and counts `failed`, and removal stays without `--force` unless the tree
 *    also resumes an interrupted removal;
 *  - a worktree path that is gone is counted `pruned_missing` and pruned (`git worktree prune`), never removed;
 *  - per-worktree inspection runs through the SDK's bounded `runPool`; removals and prunes run one at a
 *    time, in listing order.
 */
import { type AgentRow } from "./claude";
import { type Run } from "./deps";
export interface WorktreeReapSummary {
    removed: number;
    failed: number;
    pruned_missing: number;
    kept_dirty: number;
    kept_open_pr: number;
    kept_busy: number;
    kept_working_loop: number;
    kept_unmerged: number;
}
/** `path` resolved, or `path` itself when it cannot be. */
export declare const realpathOr: (path: string) => string;
/** The primary checkout `path` belongs to: itself when it holds a `.git` dir, its main repo when its `.git` file points into `<root>/.git/worktrees/`. */
export declare function primaryRepoRoot(path: string): string | null;
/**
 * The primary repos to reap: the (already checked) `--repo` dirs when given, else the clones eris
 * recorded (`~/.eris/clones.json`) and the repos of every job's, agent's and Rex session's cwd.
 * Sorted, deduplicated by real path.
 */
export declare function discoverRepoRoots(run: Run, explicit: ReadonlyArray<string>, rows: ReadonlyArray<AgentRow>, extraCwds?: ReadonlyArray<string>): ReadonlyArray<string>;
/**
 * The cwd of every process `lsof -d cwd -Fn` lists; empty when lsof is absent or says nothing.
 * `lsof` reports resolved vnode paths, so none is re-resolved: `realpathSync` on a macOS
 * TCC-protected container cwd blocks indefinitely.
 */
export declare function busyProcessCwds(run: Run): Promise<ReadonlyArray<string>>;
/** How long an idle unarchived OpenCode session keeps its worktree protected from reap (matches Workbench). */
export declare const OPENCODE_SESSION_IDLE_MS: number;
/**
 * Directories of unarchived OpenCode sessions that are busy, suspended, or updated within
 * `OPENCODE_SESSION_IDLE_MS`, read from `~/.local/share/opencode/opencode.db` (`session_v2`).
 * Best effort: a missing, unreadable or incompatible database returns an empty list.
 */
export declare function openCodeSessionCwds(run: Run): ReadonlyArray<string>;
/** `owner/repo` from a GitHub remote URL, or null. */
export declare function githubSlug(url: string): string | null;
/** `git worktree list --porcelain` as one record per worktree. */
export declare function parseWorktreesPorcelain(text: string): ReadonlyArray<Readonly<Record<string, string>>>;
/** How long a no-PR `on-main` worktree stays protected after creation or `<gitdir>/eris/` writes. */
export declare const FRESH_WORKTREE_GRACE_MS: number;
/** `git worktree remove` outlives `CHILD_TIMEOUT_MS` on a large tree; killing it mid-way is what leaves a tree half-deleted. */
export declare const REMOVE_TIMEOUT_MS = 600000;
/** Every `git status --porcelain` line is an unstaged deletion: the footprint of a `git worktree remove` that was cut short. */
export declare const isInterruptedRemoval: (porcelain: string) => boolean;
/** Split `git status --porcelain --untracked-files=all` into resume deletions and loop exhaust, or null when any other entry is present. */
export declare const classifyStatus: (porcelain: string) => {
    readonly resume: boolean;
    readonly exhaust: ReadonlyArray<string>;
} | null;
/** Remove (or, dry-run, list) every finished worktree under `roots`; each action is a line on `out`. */
export declare function reapWorktrees(run: Run, input: {
    readonly roots: ReadonlyArray<string>;
    readonly busy: ReadonlyArray<string>;
    readonly working: ReadonlyArray<string>;
    readonly claimedIssues?: ReadonlySet<string>;
    readonly dryRun: boolean;
    readonly out: string[];
}): Promise<WorktreeReapSummary>;
