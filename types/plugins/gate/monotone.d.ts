/**
 * monotone.ts — the monotone surface bar: pure classification comes from `eris/gates-contract`; this
 * module adds the git merge-base/working-tree reader (`readMonotoneSides`) and CLI/CI judge
 * (`judgeMonotone`). The reader also reads the root `eris.yaml`'s `ratchets:` and each declared JSON
 * file on both sides; anything it cannot read as declared stops with `gate-ratchet-invalid`.
 */
import { CLASS_HEADING, classIds, classifyClasses, classifyMonotone, classifySurface, contentTag, type Dim, EFFORTS, type FileState, inSkillDir, type MonotoneScope, type MonotoneSide, type MonotoneSignoff, type MonotoneVerdict, named, neededPaths, rowLine, skillDir, type SurfacesFile, uncovered } from "../../packages/gates-contract/src/index";
import { type Git } from "./git";
export { CLASS_HEADING, classIds, classifyClasses, classifyMonotone, classifySurface, contentTag, type Dim, EFFORTS, type FileState, inSkillDir, type MonotoneScope, type MonotoneSide, type MonotoneVerdict, named, neededPaths, rowLine, skillDir, uncovered, };
export type Signoff = MonotoneSignoff;
/**
 * True when a governance diff strictly tightens the bar for `--unlock`: zero `wider` rows across
 * every scope (including `ratchet`), at least one `tighter` row on a governance scope (`surface`,
 * `vocabulary`, or `review-skill`), no `review-skill` `entry` registration (review skills are
 * human-registered), no newly added surface setting `one_way_unlock`, `ledger`, or thresholds
 * looser than defaults, no newly created zero-class/non-class vocabulary or checklist, and only
 * positive repo-relative added path globs. A ratchet-only tighten or no-op edit returns false.
 */
export declare function isStrictlyTighterGovernance(rows: ReadonlyArray<Dim>, sides?: Pick<MonotoneSides, "base" | "head">): boolean;
/** Every path committed between `fromRev` and `toRev` (deletes, both sides of a rename, and submodule gitlink updates), or null when git failed. */
export declare function changedBetween(g: Git, top: string, fromRev: string, toRev: string): Promise<string[] | null>;
export interface MonotoneSides {
    readonly top: string;
    readonly fork: string;
    readonly headTip: string;
    readonly base: MonotoneSide;
    readonly head: MonotoneSide;
    readonly changed: ReadonlyArray<string>;
}
/**
 * Refuse (`gate-surfaces-invalid`) when `registry`, any vocabulary, any registered skill directory,
 * any file under a registered skill, or any ancestor directory along those paths is a symlink in `rev`.
 * Uses git tree entries only, so standing working-tree differences never trigger false positives.
 */
export declare function assertRegularGovernanceTree(g: Git, top: string, rev: string, label: string, registry: string, reg: SurfacesFile | null): Promise<void>;
/**
 * The merge-base side (blobs at the fork of `base` and `headRev ?? HEAD`) and the head side
 * (committed git tree when `headRev` is supplied, else the working tree) of the registry and every
 * file it points at, plus the changed paths.
 */
export declare function readMonotoneSides(input: {
    readonly cwd: string;
    readonly base: string;
    readonly headRev?: string | undefined;
    readonly registry: string;
    readonly registryExplicit?: boolean | undefined;
    readonly g: Git;
}): Promise<MonotoneSides>;
/**
 * The monotone verdict: print every changed row, pass when none widens, or when `issue`'s human
 * `surface-widen` receipt is head-bound and carries every wider row verbatim (and in working-tree
 * mode, all governance edits are committed at `HEAD`); else stop with `gate-monotone-wider`.
 */
export declare function judgeMonotone(input: {
    readonly cwd: string;
    readonly base: string;
    readonly headRev?: string | undefined;
    readonly registry: string;
    readonly registryExplicit?: boolean | undefined;
    readonly issue?: string | undefined;
    readonly g: Git;
    readonly out: (line: string) => void;
    readonly err: (line: string) => void;
    readonly signoff?: ((issue: string, head: {
        readonly headSha: string;
        readonly base: string;
    }) => Promise<Signoff>) | undefined;
}): Promise<void>;
