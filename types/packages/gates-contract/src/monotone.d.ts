/**
 * monotone.ts — pure monotone surface bar classification: compares two sides of `.claude/surfaces.yml`,
 * surface vocabularies, registered review-skill checklists and the `eris.yaml`-declared ratchet files
 * (./ratchet.ts), one row per dimension. Zero filesystem
 * or git I/O; the git reader and CLI driver live in the gate plugin.
 */
import { type SurfaceEntry, type SurfacesFile } from "./surfaces";
import { type RatchetSide } from "./ratchet";
export type MonotoneVerdict = "tighter" | "same" | "wider";
export type MonotoneScope = "surface" | "vocabulary" | "review-skill" | "ratchet";
export interface Dim {
    readonly scope: MonotoneScope;
    readonly subject: string;
    readonly field: string;
    readonly verdict: MonotoneVerdict;
    readonly detail: string;
}
/** A file on one side: absent, a symlink (never followed; its target text), or its text. */
export type FileState = {
    readonly kind: "absent";
} | {
    readonly kind: "symlink";
    readonly target: string;
} | {
    readonly kind: "text";
    readonly text: string;
};
export interface MonotoneSide {
    readonly registry: SurfacesFile | null;
    /** Every vocabulary and checklist path `neededPaths` names for either side. */
    readonly files: ReadonlyMap<string, FileState>;
    /** Head only: the content of each changed path under a review skill directory (`contentTag`). */
    readonly digests?: ReadonlyMap<string, string>;
    /** The root `eris.yaml`'s declared ratchet files on this side; absent reads as none declared. */
    readonly ratchets?: RatchetSide;
}
/** A human sign-off's gap (null: it holds) and, when it holds, the bytes of the artifact it signed. */
export interface MonotoneSignoff {
    readonly why: string | null;
    readonly bytes?: Uint8Array | undefined;
}
/**
 * The head content a wider row names, so a `surface-widen` artifact approves these bytes and no later
 * edit of the same file: `sha256:<12 hex>`, `deleted`, or `symlink -> <target>`.
 */
export declare function contentTag(f: FileState | Uint8Array): string;
/** The effort qualifiers of an unlock gate, weakest first (shared with `GATE_REVIEW_EFFORTS` and `ROUTING_EFFORTS`). */
export declare const EFFORTS: readonly ["low", "medium", "high", "xhigh", "max"];
/** The tab-separated payload line a row prints as, and the line a `surface-widen` artifact must carry. */
export declare const rowLine: (d: Dim) => string;
export declare const skillDir: (name: string) => string;
/** `path` is the skill's directory itself (replaced by a symlink or a file) or lies under it. */
export declare const inSkillDir: (path: string, name: string) => boolean;
/** The vocabulary and checklist paths a registry points at. */
export declare function neededPaths(reg: SurfacesFile | null): string[];
/** Every dimension of one surface present on both sides. */
export declare function classifySurface(name: string, base: SurfaceEntry, head: SurfaceEntry): Dim[];
/** An addition-only change to a vocabulary or class checklist is tighter; anything else is wider. */
export declare function classifyClasses(base: FileState, head: FileState): {
    verdict: MonotoneVerdict;
    detail: string;
};
/**
 * Every dimension across both sides, `same` rows included (callers print only the rest). `changed` is
 * every path the diff names, deletes and untracked files included, git-top-relative.
 */
export declare function classifyMonotone(base: MonotoneSide, head: MonotoneSide, changed: readonly string[]): Dim[];
/** The wider rows a `surface-widen` artifact's lines do not carry verbatim. */
export declare function uncovered(wider: readonly Dim[], artifact: string): Dim[];
/** `rows` named as a reason or a failure lists them: `<subject> <field> (<detail>)`. */
export declare const named: (rows: readonly Dim[], sep?: string) => string;
