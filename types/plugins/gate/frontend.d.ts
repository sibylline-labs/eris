/**
 * frontend.ts — which of a change's paths sit under a frontend root, for the floor's `e2e` row.
 *
 * The roots are `repo.frontend_roots` in the checkout's root `eris.yaml`, read from both the target
 * head (working tree when `headSha` is omitted, or the committed `headSha` tree when explicit
 * `--head-sha` is supplied) and the merge-base of `base` and that head, so a change cannot drop its
 * own root. Without `headSha`, the changed paths are the working tree against that merge-base plus
 * untracked files; with explicit `headSha`, the changed paths are the committed `merge-base..headSha`
 * diff. A list that cannot be read, a symlinked/non-regular manifest, an invalid/unknown `headSha`,
 * or listed roots with no diffable base is refused rather than read as "no frontend change".
 * Outside a git checkout there is no change to read, and nothing is touched.
 */
import { type Git } from "./git";
export interface FrontendTouch {
    /** The roots the change touches, sorted. */
    readonly roots: ReadonlyArray<string>;
    /** The changed paths under them, sorted. */
    readonly paths: ReadonlyArray<string>;
}
/** What the change since `base` touches under the frontend roots (against explicit `headSha` when given, else checkout working tree); empty when no side lists a root. */
export declare function frontendTouch(g: Git, cwd: string, base: string, headSha?: string): Promise<FrontendTouch>;
