/**
 * git.ts — the git reads the gate verbs make, through the SDK's `runCommand` (argv only, a deadline
 * on every call): where a checkout's top is, what a ref names, what changed since a base, which
 * worktree has a branch, a remote's `owner/name`, and the clone-root map (`~/.eris/clones.json`) that
 * says where a repo slug is checked out.
 *
 * Every call is directory-scoped with `-C`. Outcomes are values: a failed git read is null or an
 * empty list, and the verb decides what that means.
 */
import { remoteSlug } from "../../src/cli/gateway";
import { type RunResult } from "../../src/cli/plugin";
export { remoteSlug };
export type Env = Record<string, string | undefined>;
/** How git is run: a command line and its environment. Tests read git for real; `memoReads` shares identical reads. */
export interface Git {
    readonly env: Env;
    run(argv: readonly string[], opts?: {
        readonly env?: Env;
        readonly timeoutMs?: number;
    }): Promise<RunResult>;
}
/**
 * Git, and `gh`, through the SDK's subprocess adapter. A child runs without any eris bearer or capability
 * (`GH_TOKEN` stays); `env` is the verb's own, for what reads it in this process.
 */
export declare function liveGit(env: Env): Git;
/**
 * `g` with each distinct git invocation run once: a later identical call (same argv, `g`'s own env)
 * shares the first one's result. For a verb that only reads git while it runs (`gate check`, whose
 * artifact checks probe the same repo once per receipt); never for one that writes.
 */
export declare function memoReads(g: Git): Git;
export declare const ok: (r: RunResult) => boolean;
/** `git -C <dir> …`, or plain `git …` for an empty dir. */
export declare function run(g: Git, dir: string, args: readonly string[]): Promise<RunResult>;
/** The enclosing checkout's physical toplevel, or null. */
export declare function repoRoot(g: Git, dir?: string): Promise<string | null>;
/** The full sha of `rev`, or null when it does not resolve. */
export declare function revParse(g: Git, rev: string, dir?: string): Promise<string | null>;
/** The best common ancestor of `a` and `b`, or null when they share none. */
export declare function mergeBase(g: Git, dir: string, a: string, b: string): Promise<string | null>;
/** Whether `ancestor` is `descendant` or in its history; no when either does not resolve. */
export declare function isAncestor(g: Git, dir: string, ancestor: string, descendant: string): Promise<boolean>;
/** Every path the working tree changes against `rev` (deletes, both sides of a rename, and submodule gitlink updates), or null when git failed. */
export declare function changedPaths(g: Git, dir: string, rev: string): Promise<string[] | null>;
/** Untracked, non-ignored paths relative to `dir` (the toplevel), or null when git failed. */
export declare function untrackedFiles(g: Git, dir: string): Promise<string[] | null>;
/** Every path git knows under `dir` (tracked, or untracked and not ignored), or null when git failed. */
export declare function knownFiles(g: Git, dir: string): Promise<string[] | null>;
/** The worktree with `branch` checked out, or null. */
export declare function worktreeForBranch(g: Git, repo: string, branch: string): Promise<{
    readonly path: string;
} | null>;
/** The `origin` remote's `owner/repo`, or null when the checkout has no hosted origin. */
export declare function originSlug(g: Git, cwd: string): Promise<string | null>;
/** The last path component of a slug or remote URL, minus `.git`, lowercased. */
export declare function repoName(raw: string): string;
/** The recorded checkout of `slug` (its exact key, else the one entry with the same repo name), or null. */
export declare function cloneRoot(env: Env, slug: string): string | null;
/** The directory gate notes are committed under: a commit that changes only these stays bound to its head. */
export declare const NOTE_PREFIX = "thoughts/";
export type CommitBound = {
    readonly bound: true;
} | {
    readonly bound: false;
    readonly why: string;
};
/** Whether commit `c` is `head`, or an ancestor of `head` with only `NOTE_PREFIX` paths changed since. Both must be full 40-hex SHAs. */
export declare function commitBoundToHead(g: Git, top: string, c: string, head: string): Promise<CommitBound>;
/** The base a branch lands on, and which of its changed paths void a receipt recorded before a base merge (default: any). */
export interface NetBinding {
    /** The tip of the branch the change lands on, verified by the caller; null keeps the strict binding. */
    readonly base: string | null;
    readonly voids?: ((path: string) => boolean) | undefined;
    /** Whether what the receipt was judged against is the same at both merge-bases; false voids it. Omitted: not compared. */
    readonly sameBar?: ((forkThen: string, forkNow: string) => Promise<boolean>) | undefined;
}
/**
 * `commitBoundToHead`, decided across merges of `base` by the branch's own change: when only such merges
 * and gate-note commits follow `c` on `head`'s first-parent chain, `c` is bound exactly when the branch's
 * net change against its merge-base has the same blobs at both. A base commit in a file the branch
 * changes, a conflict resolution, an edit hidden in the merge and a merge that drops the base's side each
 * move an entry. Any other history keeps the strict answer.
 *
 * A merged commit and both merge-bases must be on `base`'s first-parent chain. One of the branch's own
 * commits that landed through its own merge is not, and as a merge-base it would hide the part of the
 * reviewed change that landed, reverted since or not.
 */
export declare function netBoundToHead(g: Git, top: string, c: string, head: string, at: NetBinding): Promise<CommitBound>;
/** Single-word POSIX/ANSI-C shell escaping so printed commands copy cleanly even when paths hold spaces or control chars. */
export declare function shellQuote(s: string): string;
