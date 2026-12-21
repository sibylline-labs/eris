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
 * True when a governance diff strictly tightens the bar: zero `wider` rows across every scope
 * (including `ratchet`) and at least one `tighter` row on a governance scope (`surface`,
 * `vocabulary`, or `review-skill`). A ratchet-only tighten or a no-op/comment edit returns false.
 */
export declare function isStrictlyTighterGovernance(rows: ReadonlyArray<Dim>): boolean;
export interface MonotoneSides {
    readonly top: string;
    readonly fork: string;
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
 * The merge-base side (blobs at the fork of `base` and HEAD) and the working-tree side of the registry
 * and every file it points at, plus the changed paths.
 */
export declare function readMonotoneSides(input: {
    readonly cwd: string;
    readonly base: string;
    readonly registry: string;
    readonly registryExplicit?: boolean | undefined;
    readonly g: Git;
}): Promise<MonotoneSides>;
/**
 * The monotone verdict: print every changed row, pass when none widens, or when `issue`'s human
 * `surface-widen` receipt carries every wider row verbatim; else stop with `gate-monotone-wider`.
 */
export declare function judgeMonotone(input: {
    readonly cwd: string;
    readonly base: string;
    readonly registry: string;
    readonly registryExplicit?: boolean | undefined;
    readonly issue?: string | undefined;
    readonly g: Git;
    readonly out: (line: string) => void;
    readonly err: (line: string) => void;
    readonly signoff?: ((issue: string) => Promise<Signoff>) | undefined;
}): Promise<void>;
