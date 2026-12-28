/**
 * contained.ts — which other open pull requests a merge would carry: the ones owning a commit in the
 * range `--unlock merge` judges (`<base>..<head>`). An issue's receipts speak for its own pull request
 * only, so a merge that carries another one ships a change whose door nobody read.
 *
 * GitHub's open pull request listing is the source, each with its head and commits. Its commit-to-PR
 * index (`associatedPullRequests`) is not: it returns nothing for the head of some open pull requests.
 * A listing that cannot be read is `why`, never an empty answer.
 */
import { type Git } from "./git";
/** One open pull request: its head and (up to its first 100) commits past its own base. */
export interface OpenPull {
    readonly number: number;
    readonly head: string;
    readonly commits: ReadonlySet<string>;
}
/** The open pull requests on `slug`, other than the judged one, that own a commit in `tip..head`. */
export declare function readContained(g: Git, top: string, slug: string, at: {
    readonly tip: string;
    readonly head: string;
    readonly pr?: number | undefined;
}): Promise<{
    readonly pulls: ReadonlyArray<OpenPull>;
} | {
    readonly why: string;
}>;
