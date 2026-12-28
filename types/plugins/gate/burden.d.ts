/**
 * burden.ts — `eris gate check --burden <rubric>`: the evidence a change owes, derived from the
 * surfaces it crosses, never declared by the change itself.
 *
 * The rubric is a YAML map of surface to the evidence kinds it requires:
 *
 *   rubric: surface-burden@0      # optional label
 *   surfaces:
 *     auth: [test-run, e2e]
 *
 * The burden is the union of the kinds over the crossed surfaces (surfaces.ts says which). A kind
 * outside the receipt's evidence kinds refuses the rubric: a typo must never decode to a burden that
 * demands nothing.
 *
 * A gate can also owe a kind by what its own artifact holds (`owedBy`): a `define-future` over a
 * non-empty `eris.graph-target` delta owes a `screenshot` of the diff. That kind is owed by the
 * receipt itself, never paid by another gate's evidence.
 */
import * as Schema from "effect/Schema";
import { type GateEvidence } from "../../packages/gates-contract/src/index";
export declare const EvidenceKind: Schema.Literals<readonly ["text", "log", "test-run", "e2e", "screenshot", "video", "review-report"]>;
export type EvidenceKind = typeof EvidenceKind.Type;
export declare const BurdenRubric: Schema.Struct<{
    readonly rubric: Schema.optionalKey<Schema.String>;
    readonly surfaces: Schema.$Record<Schema.String, Schema.NonEmptyArray<Schema.Literals<readonly ["text", "log", "test-run", "e2e", "screenshot", "video", "review-report"]>>>;
}>;
export type BurdenRubric = typeof BurdenRubric.Type;
export declare function readBurdenRubric(file: string): BurdenRubric;
/** The kinds `surfaces` owe under `rubric`, sorted and distinct; a surface the rubric does not name owes nothing. */
export declare function burdenOf(rubric: BurdenRubric, surfaces: ReadonlyArray<string>): EvidenceKind[];
/** The required kinds no item of `evidence` carries. */
export declare function unmet(required: ReadonlyArray<EvidenceKind>, evidence: ReadonlyArray<GateEvidence>): EvidenceKind[];
export type TargetChanges = {
    readonly kind: "delta";
    readonly add: number;
    readonly remove: number;
    readonly change: number;
} | {
    readonly kind: "invalid";
};
/**
 * The add/remove/change counts of an `eris.graph-target` delta's bytes, nodes and edges summed:
 * `{ kind: "delta", ... }` when it decodes strictly (omitted `nodes`/`edges`/`add`/`remove`/`change`
 * default to empty), `{ kind: "invalid" }` when a JSON object claims `kind: "eris.graph-target"`
 * but fails strict decode (callers fail closed), or `null` when the bytes are not a graph-target
 * document.
 */
export declare function targetChanges(artifact: Uint8Array): TargetChanges | null;
/** The kinds a passing `gate` receipt owes by its artifact's bytes: a `screenshot` for a `define-future` over a non-empty delta. */
export declare function owedBy(gate: string, artifact: Uint8Array): EvidenceKind[];
/** The stderr warning printed when a receipt owes artifact-derived evidence it does not carry. */
export declare function owedWarning(gate: string, lacking: ReadonlyArray<EvidenceKind>): string;
