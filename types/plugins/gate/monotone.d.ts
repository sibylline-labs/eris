/**
 * monotone.ts — the monotone surface bar: pure classification comes from `eris/gates-contract`; this
 * module adds the git merge-base/working-tree reader (`readMonotoneSides`) and CLI/CI judge
 * (`judgeMonotone`). The reader also reads the root `eris.yaml`'s `ratchets:` and each declared JSON
 * file on both sides; anything it cannot read as declared stops with `gate-ratchet-invalid`.
 */
import { CLASS_HEADING, classIds, classifyClasses, classifyMonotone, classifySurface, contentTag, type Dim, EFFORTS, type FileState, inSkillDir, type MonotoneScope, type MonotoneSide, type MonotoneSignoff, type MonotoneVerdict, named, neededPaths, rowLine, skillDir, uncovered } from "../../packages/gates-contract/src/index";
import { type Git } from "./git";
export { CLASS_HEADING, classIds, classifyClasses, classifyMonotone, classifySurface, contentTag, type Dim, EFFORTS, type FileState, inSkillDir, type MonotoneScope, type MonotoneSide, type MonotoneVerdict, named, neededPaths, rowLine, skillDir, uncovered, };
export type Signoff = MonotoneSignoff;
export interface MonotoneSides {
    readonly top: string;
    readonly fork: string;
    readonly base: MonotoneSide;
    readonly head: MonotoneSide;
    readonly changed: ReadonlyArray<string>;
}
/**
 * The merge-base side (blobs at the fork of `base` and HEAD) and the working-tree side of the registry
 * and every file it points at, plus the changed paths.
 */
export declare function readMonotoneSides(input: {
    readonly cwd: string;
    readonly base: string;
    readonly registry: string;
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
    readonly issue?: string | undefined;
    readonly g: Git;
    readonly out: (line: string) => void;
    readonly err: (line: string) => void;
    readonly signoff?: ((issue: string) => Promise<Signoff>) | undefined;
}): Promise<void>;
