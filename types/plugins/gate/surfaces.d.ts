/**
 * surfaces.ts — which surfaces a change crosses, for `eris gate check --burden`.
 *
 * The changed paths are the working tree against the merge-base of `<base>` and HEAD: every tracked
 * path the diff names (a delete, and both sides of a rename) plus the untracked ones. Each resolves to
 * the service holding the most specific `discover.paths` claim over it (an identical-path tie yields
 * every tied service); a path no claim covers crosses nothing.
 *
 * This build reads the claims of the checkout's root `eris.yaml` only. An estate with leaf manifests
 * under the root is refused (`gate-burden-unresolved`) rather than resolved from the root alone: a
 * leaf's narrower claim would own its paths, so the root's answer could name the wrong surface. An
 * estate that opts no manifest into discovery is refused too: no claims means the crossing is
 * unknowable, not empty.
 */
import { type Git } from "./git";
export interface Crossed {
    /** Every changed path, git-top-relative, sorted. */
    readonly changed: ReadonlyArray<string>;
    /** The surfaces those paths cross, sorted and distinct. */
    readonly surfaces: ReadonlyArray<string>;
    /** Every surface the estate claims, crossed or not (a rubric name outside it is likely a typo). */
    readonly known: ReadonlyArray<string>;
}
/** The surfaces the change since `base` crosses, by the root `eris.yaml`'s `discover.paths`. */
export declare function discoverPathsSurfaces(g: Git, cwd: string, base: string): Promise<Crossed>;
