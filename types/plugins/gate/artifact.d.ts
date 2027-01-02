/**
 * artifact.ts — where a receipt's artifact lives, independent of the directory a verb runs in.
 *
 * record: a file inside a checkout whose `origin` is a hosted remote becomes `{git, repo: <owner/name>,
 * ref: <branch, or HEAD's sha when detached>, commit, path: <repo-relative>}`, after checking its bytes
 * are committed at HEAD and HEAD is pushed; anything else is `{file, path: <absolute>}`.
 *
 * check reads the bytes back the same way from any cwd. `ref` only locates them; drift is judged on
 * the bytes:
 *   1. candidate checkouts of `repo`: the cwd's checkout, the clone-root map's clone
 *      (`~/.eris/clones.json`), and the harness clone (`ERIS_HARNESS_CLONE`, else `~/.eris/harness`),
 *      each verified to have origin slug `repo`, ranked so a checkout holding `commit` (or a newer tip
 *      on `ref`, or dirty edits on `ref`) leads a stale checkout on another branch;
 *   2. at `ref` across ranked checkouts: a worktree with `ref` checked out gives its working file
 *      (unless clean and strictly behind `origin/<ref>`, where `origin/<ref>` answers); otherwise
 *      `git show` of `ref` (`origin/<ref>` before a stale local branch that is its strict ancestor);
 *   3. only when `ref` holds no file at `path` in any checkout: the checkout's working file and each
 *      of the issue's branches (a local or `origin/` branch whose name has the issue key after `/` or
 *      at its start and before `-` or its end). Every copy found must carry the recorded sha256: one
 *      that differs is returned, so it reads `drift` whatever the branch names.
 * Nothing found is `unresolved`, never a guess.
 */
import { type GateArtifact, type GateReceipt } from "../../packages/gates-contract/src/index";
import { type CommitBound, type Git } from "./git";
/** record's view of `path`: a `git` locator for a committed, pushed file in a hosted checkout, else an absolute `file`. */
export declare function locateArtifact(g: Git, cwd: string, path: string, sha256: string): Promise<GateArtifact>;
/**
 * record's rebuild evidence for a `file` artifact named `final-gates.diff` with a `final-gates.base`
 * beside it: the `diff-rebuild:` line, or null when the base is absent, `origin` is not hosted, or
 * `git diff <base> HEAD` in the checkout does not match `sha256`.
 */
export declare function rebuildEvidence(g: Git, cwd: string, path: string, sha256: string): Promise<string | null>;
/**
 * `check`'s last resort for a `file` artifact with no live bytes and no stored copy: the diff a
 * `diff-rebuild:` evidence line names, re-derived in a local checkout of its repo. Null unless the
 * bytes hash to `sha256`.
 */
export declare function rebuildDiff(g: Git, cwd: string, evidence: ReadonlyArray<string>, sha256: string): Promise<Uint8Array | null>;
/** The gate a slice's last proof is recorded under. */
export declare const FINAL_GATES = "final-gates";
/** The branch checked out in `top`, and the `origin` branch it tracks; undefined where it has none. */
export declare function checkedOutBranch(g: Git, top: string): Promise<{
    readonly local?: string | undefined;
    readonly upstream?: string | undefined;
}>;
/** The names of the branches, local or on `origin`, whose tip is `head`; `where` narrows them. */
export declare function branchesAt(g: Git, top: string, head: string, where?: readonly string[]): Promise<ReadonlyArray<string>>;
/**
 * Whether the branch being checked goes by one of `branches`: it is the event's (`headBranch`), else the
 * checked-out one, else, for a detached or explicit head, any branch whose tip it is. `unknown` when nothing
 * says: no branch is at the head, or one of `branches` is what the checked-out one tracks and `origin` has
 * none of its own name, since a renamed checkout of that branch and a new branch cut from it look the same.
 */
export declare function isCheckedBranch(g: Git, top: string, head: string, headBranch: string | undefined, branches: ReadonlyArray<string>): Promise<"yes" | "no" | "unknown">;
/**
 * record's `recorded-at:` evidence: the repo, HEAD and checked-out branch of `dir`'s checkout (a committed
 * artifact's own, else where record runs); null outside a checkout with a hosted `origin`. `pushed` is the
 * pull request's name when that differs: the branch it tracks, or with none of its own name on `origin` the
 * only one there, and only when that is at HEAD. `unsure` lists the names it may go by when that cannot be
 * told, for record to warn: a tracked branch not at HEAD (this is its next push, or is stacked on it), or
 * several at HEAD.
 */
export declare function recordedAtEvidence(g: Git, dir: string, pinnedHead?: string): Promise<{
    readonly line: string;
    readonly branch: string | undefined;
    readonly pushed: string | undefined;
    readonly unsure: ReadonlyArray<string>;
} | null>;
/** Where a receipt says it was recorded; `branches` is every name its branch goes by, none when it names none. */
export interface RecordedAt {
    readonly repo: string;
    readonly commit: string;
    readonly branches: ReadonlyArray<string>;
}
/** The last `recorded-at:` evidence item on `r` (so one the caller passed is superseded by what `record` appended), or null when none is present. */
export declare function recordedAtOf(r: Pick<GateReceipt, "evidence">): RecordedAt | null;
/**
 * Every place a receipt names: the `recorded-at:` evidence record appended (the last, so one the caller
 * passed is not it), else its `git` artifact's commit and ref and its `diff-rebuild:` line.
 */
export declare function recordedCommits(r: GateReceipt): ReadonlyArray<RecordedAt>;
export type Resolved = {
    readonly kind: "bytes";
    readonly bytes: Uint8Array;
} | {
    readonly kind: "unresolved";
    readonly why: string;
};
/** Distinct local checkouts of `repo`, in priority order: the cwd's, the clone-root map's, then the harness clone. */
export declare function candidateRoots(g: Git, cwd: string, repo: string): Promise<ReadonlyArray<string>>;
/** check's read of an artifact's current bytes. A `file` path that is gone is null (drift's business). */
export declare function resolveArtifact(g: Git, cwd: string, a: GateArtifact, issue: string): Promise<Resolved | null>;
/** The primary checkout of `repo` (the first candidate), or null. */
export declare function targetRoot(g: Git, cwd: string, repo: string): Promise<string | null>;
export interface TargetHead {
    readonly headSha: string;
    readonly diffSha256?: string | undefined;
}
/**
 * Resolves `rev` (default HEAD) to a sha (and, when a merge-base with `base`, else the base recorded
 * for `pr`, else `origin/main` exists in the checkout, the sha256 of its diff to `rev`) for a review
 * report's `target.repo`, using the same repo lookup as `resolveArtifact`. When `reportHead` resolves
 * to a commit `bind` holds to `rev` (default `commitBoundToHead`), resolves to that recorded commit and
 * its diff. Returns null when no checkout of `repo` is present. When the commit, `base`, merge-base,
 * or diff cannot be verified in the checkout (including option-shaped `rev` or `base`), fails closed
 * with `diffSha256: ""`, which no report matches.
 */
export declare function resolveTargetHead(g: Git, cwd: string, repo: string, base?: string, rev?: string, reportHead?: string, pr?: number, bind?: (top: string, recorded: string, head: string) => Promise<CommitBound>): Promise<TargetHead | null>;
