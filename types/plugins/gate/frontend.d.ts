/**
 * frontend.ts — which of a change's paths sit under a frontend root, for the floor's `e2e` row.
 *
 * The roots are `repo.frontend_roots` in the checkout's root `eris.yaml`, read from both the working
 * tree and the merge-base of the base and HEAD, so a change cannot drop its own root. The changed
 * paths are the working tree against that merge-base plus the untracked ones. A list that cannot be
 * read, or listed roots with no diffable base, is refused rather than read as "no frontend change".
 * Outside a git checkout there is no change to read, and nothing is touched.
 */
import { type Git } from "./git";
export interface FrontendTouch {
    /** The roots the change touches, sorted. */
    readonly roots: ReadonlyArray<string>;
    /** The changed paths under them, sorted. */
    readonly paths: ReadonlyArray<string>;
}
/** What the change since `base` touches under the frontend roots; empty when no side lists a root. */
export declare function frontendTouch(g: Git, cwd: string, base: string): Promise<FrontendTouch>;
