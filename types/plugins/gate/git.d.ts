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
/** The lowercased 12-hex HEAD SHA when HEAD in `dir`'s checkout is a merge commit (2+ parents), else null. */
export declare function mergeCommitHead(g: Git, dir: string): Promise<string | null>;
/** The full sha of `rev`, or null when it does not resolve. */
export declare function revParse(g: Git, rev: string, dir?: string): Promise<string | null>;
/** Where two commits left each other, or why no one commit says: `why` completes "<base> ...", and `bases` holds every merge-base there is. */
export type Fork = {
    readonly sha: string;
} | {
    readonly sha?: undefined;
    readonly bases: ReadonlyArray<string>;
    readonly why: string;
    readonly fix?: string;
};
/**
 * The one merge-base of `a` and `b`. Two branches that have merged each other can have several, and each
 * shows another change: judged from one of them, a merge that throws the base's work away reads as no
 * change at all. git lists them in date order, so none is picked.
 */
export declare function forkOf(g: Git, dir: string, a: string, b: string): Promise<Fork>;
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
/** `sameCode`: unbound by something other than the change's code, which is the same outside `NOTE_PREFIX`. */
export type CommitBound = {
    readonly bound: true;
} | {
    readonly bound: false;
    readonly why: string;
    readonly sameCode?: true;
};
export declare const FULL_SHA: RegExp;
/**
 * Whether commit `c` is `head`, or an ancestor of `head` with only `NOTE_PREFIX` paths changed since and
 * no merge between them. Both must be full 40-hex SHAs. An equal tree across a merge can mean the other
 * side's work was thrown away (`-s ours`, a merge then reverted, a side commit that dropped it first), and
 * nothing here knows which side is the base; `gateBoundToHead` (landing.ts) does.
 */
export declare function commitBoundToHead(g: Git, top: string, c: string, head: string): Promise<CommitBound>;
/** What changed from commit `from` to `to`, as `path -> "<modes> <blobs> <status>"`, gate notes left out; null when git failed. A path is its raw bytes as latin1, so two names that are not UTF-8 stay two. */
export declare function netEntries(g: Git, top: string, from: string, to: string): Promise<Map<string, string> | null>;
/** Every path some first-parent step from `from` to `to` changed, an edit later undone included, as `netEntries` spells paths; null when git failed. */
export declare function steppedPaths(g: Git, top: string, from: string, to: string): Promise<string[] | null>;
/** The one merge-base of `a` and `b`, or null when git fails or they have none or several. */
export declare function soleMergeBase(g: Git, top: string, a: string, b: string): Promise<string | null>;
/** `from`'s first-parent commits back to `stop`, each with its parents, newest first; null when git fails or `stop` is not on that chain. */
export declare function firstParentsTo(g: Git, top: string, from: string, stop: string): Promise<string[][] | null>;
/** Whether `merge`'s tree is git's clean merge of `first` and `second` (`merge-tree --write-tree`); any conflict or error is no. */
export declare function isCleanMerge(g: Git, top: string, merge: string, first: string, second: string): Promise<boolean>;
/** Single-word POSIX/ANSI-C shell escaping so printed commands copy cleanly even when paths hold spaces or control chars. */
export declare function shellQuote(s: string): string;
