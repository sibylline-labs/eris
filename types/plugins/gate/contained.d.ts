/**
 * contained.ts — which other open pull requests a merge would carry: the ones owning a commit in the
 * range `--unlock merge` judges (`<base>..<head>`). An issue's receipts speak for its own pull request
 * only, so a merge that carries another one ships a change whose door nobody read.
 *
 * GitHub's open pull request listing is the source, each with its head, base and commits. Its
 * commit-to-PR index (`associatedPullRequests`) is not: it returns nothing for the head of some open
 * pull requests. The listing must name the judged pull request, or it is some other repo's or not
 * complete; and a range narrower than that pull request's own base would hide what it carries. A
 * question that cannot be answered is `why`, never an empty answer.
 */
import { type Git } from "./git";
/** One open pull request: its head, the branch it targets, and (up to its first 100) commits past that branch. */
export interface OpenPull {
    readonly number: number;
    readonly head: string;
    readonly base: string;
    readonly commits: ReadonlySet<string>;
}
/** What a merge carries besides the judged pull request, or why that is not known. */
export type Contained = {
    readonly pulls: ReadonlyArray<OpenPull>;
} | {
    readonly why: string;
};
/**
 * The host `gh` must ask, from `origin`'s URL: `remoteSlug` drops it, and a same-named repo on gh's
 * default host would answer for this one. Undefined, for gh's default, when the URL names no real one:
 * an SSH alias (`work`, `github.com-work`), an IP address, or a git proxy (`/git/<owner>/<repo>`).
 */
export declare function originHost(g: Git, top: string): Promise<string | undefined>;
/**
 * Why `tip` is not a base to judge `head`, pull request `pr`'s, from; null when it is. The range must
 * leave the branch the pull request targets where `head` left it: a later start hides commits the merge
 * ships, and an earlier one reads the bar from an older registry.
 */
export declare function baseGap(g: Git, top: string, tip: string, head: string, pr: number, target: string): Promise<string | null>;
/** Whether `tip` is on origin's default branch (`origin/HEAD`, else `origin/main` or `origin/master`), as far as this checkout knows. */
export declare function onDefaultBranch(g: Git, top: string, tip: string): Promise<boolean>;
/**
 * The open pull requests on `slug`, other than the judged one, that own a commit in `tip..head`. The
 * judged one is `pr`, else the only one at `head`. One that holds `head` itself counts too: a parent
 * that merged this branch in looks the same as a child pointed at the wrong base, and only the second
 * can be put right by its base.
 */
export declare function readContained(g: Git, top: string, slug: string, at: {
    readonly tip: string;
    readonly head: string;
    readonly pr?: number | undefined;
}): Promise<Contained>;
