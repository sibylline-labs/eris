/**
 * slice.ts — the size guard on an `understand-scope` receipt: a change that crosses more than
 * `MAX_CROSSED_SURFACES` registered surfaces is split before code is written, or recorded with a
 * `carve-override: <why>` evidence line.
 *
 * Invariants:
 *  - The crossing is the union of what the branch already changes (`--base`, else `origin/main`, to HEAD
 *    and to the working tree, untracked files included, so neither hides the other) and the registered names on a `surfaces:` evidence line,
 *    so a scope recorded before any code is still held to the surfaces it plans to touch.
 *  - The registry is read at the fork, the base's tip, HEAD and in the working tree, so no edit to
 *    `.claude/surfaces.yml`, committed or not, hides a surface another side registers. A registry that does not validate refuses.
 *  - With no `--base` and no `origin/main` to measure from, only the declared names count, and `say` is told.
 *  - A name neither registry holds is never counted. A repo with no registry crosses nothing.
 */
import { type Git } from "./git";
/** The gate this guard holds. */
export declare const SCOPE_GATE = "understand-scope";
/** The most registered surfaces one change may cross without a `carve-override:`. */
export declare const MAX_CROSSED_SURFACES = 3;
/** The names on each `surfaces:` line, split on commas and whitespace. */
export declare function declaredSurfaces(texts: ReadonlyArray<string>): string[];
/** Whether an evidence line says, in words a reviewer can check, why the change is not split. */
export declare function carveOverridden(texts: ReadonlyArray<string>): boolean;
export interface SliceInput {
    readonly g: Git;
    readonly cwd: string;
    readonly base?: string | undefined;
    /** The receipt's text evidence. */
    readonly texts: ReadonlyArray<string>;
    readonly say?: ((line: string) => void) | undefined;
}
/** The registered surfaces a change crosses, sorted: those its branch already touches and those `texts` declare. */
export declare function crossedSurfaces(input: SliceInput): Promise<string[]>;
/** Stops with `gate-mega-slice-uncarved` when the change crosses too many surfaces and no `carve-override:` line says why. */
export declare function refuseMegaSlice(input: SliceInput): Promise<void>;
