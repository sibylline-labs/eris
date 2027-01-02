/**
 * landing.ts — when a receipt recorded before a merge of the base still speaks for the head, and
 * whether a bound receipt was judged against the bar the head is held to.
 *
 * A receipt is a judgement of a change under a bar. Merging the base moves neither exactly when every
 * input of that judgement is the same at both commits, so `gateBoundToHead` proves each input and
 * refuses on the first it cannot prove:
 *
 *   history     the branch took only clean two-parent merges of commits on the target's own first-parent
 *               chain, and commits that change nothing outside `NOTE_PREFIX`;
 *   the change  the net entries (modes, blobs, paths) against the one merge-base are the same, and no
 *               step of the target since the earlier merge-base touched one of those paths;
 *   the bar     no such step touched the registry, a vocabulary, a review skill, the gate policy or the
 *               root manifest, so nothing the change edits was reclassified;
 *               The branch's own gate notes are held to the same: a class list may sit among them;
 *   doors       no registry links an external door. Which doors reached the change earlier cannot be
 *               read back, and any base file can be what makes one reach it.
 *
 * The target's steps run to its tip, not to what the branch merged: CI judges the merge into that tip.
 */
import { type GateReceipt, type GatesPolicyFile, type SurfacesFile } from "../../packages/gates-contract/src/index";
import { type CommitBound, type Git } from "./git";
/** The branch a verified pull request lands on: its tip's full sha, and the registry path the bar is read from. */
export interface Landing {
    readonly tip: string;
    readonly registry: string;
}
/** What a review report itself says it was judged by; neither need be in any registry. */
export interface JudgedBy {
    readonly vocabulary: string;
    readonly skill: string;
}
/** The gates whose receipt judges the branch's own change, and so can outlive a merge of the base. */
export declare const MERGE_CARRIED_GATES: ReadonlySet<string>;
/**
 * The registry committed at `rev`, decoded; null only when `rev`'s tree has no such path. Any other git
 * failure refuses (`gate-unlock-unresolved`): read as "no registry", it would pass a surface diff.
 */
export declare function registryAt(g: Git, top: string, rev: string, path: string): Promise<SurfacesFile | null>;
/** Each external door a registry links (`entrypoints:`), to the surface that links it. */
export declare function linkedDoors(registry: SurfacesFile | null): Map<string, string>;
/** Those of `changed` that are `gates.yaml` or a `class_taxonomy` declared in any of `policies`. */
export declare function gatesPolicyGovernancePaths(policies: ReadonlyArray<GatesPolicyFile | null>, changed: readonly string[]): string[];
/**
 * The changed paths that set the bar rather than cross it: the registry, a vocabulary a surface points
 * at, or a registered review skill's directory or a file under it, on either registry side. Spellings
 * are normalised (`./x` is `x`) to match git's changed paths.
 */
export declare function governancePaths(registry: string, sides: ReadonlyArray<SurfacesFile | null>, changed: readonly string[]): string[];
/** What each review report on `receipt` names; none for a receipt that carries no report. */
export declare const judgedBy: (receipt: Pick<GateReceipt, "evidence">) => JudgedBy[];
/** Those of `paths` that say what a change is judged by: `governancePaths`, the gate policy and vocabularies `WIDER_PATH` names, the root manifest, and what the report names. */
export declare function barPaths(registry: string, sides: ReadonlyArray<SurfacesFile | null>, paths: readonly string[], by?: readonly JudgedBy[]): string[];
/**
 * Whether `gate`'s receipt, recorded at `commit`, is bound to `head`: `commitBoundToHead`, or, for a gate
 * in `MERGE_CARRIED_GATES` on a verified pull request (`landing`), every input the file header lists held
 * across the merges of the base since. Any gate's receipt is unbound, merge or no merge, once
 * the branch has edited what it is judged by: what its report names (`by`), and with a `landing` the whole bar.
 */
export declare function gateBoundToHead(g: Git, top: string, gate: string, commit: string, head: string, landing: Landing | undefined, by?: readonly JudgedBy[]): Promise<CommitBound>;
/**
 * Why a review of one surface, recorded at `commit`, no longer answers for it at `head`, or null when it does.
 * The caller has shown that the surface's own files and doors are as they were; this holds the rest of what
 * `gateBoundToHead` holds, for a history in which other code did change:
 *
 *   history   a merge since is read past only into a verified target (`landing`), and only of its own commits.
 *             It need not be git's clean merge: like any other commit since, it may change code off the surface;
 *   the bar   neither the target, once merged, nor any commit of the branch touched what the review was judged by,
 *             even to put it back, nor did the target touch a file of the surface that the change edits.
 */
export declare function surfaceReviewGap(g: Git, top: string, commit: string, head: string, at: {
    readonly landing: Landing | undefined;
    readonly registry: string;
    readonly by: readonly JudgedBy[];
    readonly ofSurface: (paths: readonly string[]) => readonly string[];
}): Promise<string | null>;
/**
 * Why a receipt recorded at `commit` was not judged against all the head is held to, or null when it was.
 * The bar is read at `fork`, the merge-base of the target's tip and the checkout, which in CI's merge checkout
 * is newer than the one the branch was cut from: a surface, class list or door link registered since then is
 * one the receipt never saw. `doors` are the linked doors that cross a surface at the head.
 */
export declare function unjudgedCrossing(g: Git, top: string, commit: string, at: {
    readonly tip: string;
    readonly fork: string;
    readonly registry: string;
    readonly doors: readonly string[];
}): Promise<string | null>;
