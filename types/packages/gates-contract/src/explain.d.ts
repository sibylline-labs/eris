/**
 * explain.ts — the plain-English explanation contract for control Schemas.
 *
 * The doctrine `policy:` block and `.claude/surfaces.yml` carry on the Schema itself what each
 * knob does, what it guards against, and what turning it up or down costs. Builders read it from
 * the JSON Schema document (`x-eris-explain`); `eris doctrine gates --explain` and the effect
 * renderer read it from the AST. Nothing restates it.
 *
 * Two annotations, so a shared enum and the field that uses it never overwrite each other
 * (`.annotate()` merges shallowly):
 *  - `explain` on a field: `summary`, `protects`, `raise`, `lower`, plus `keys` for an open record
 *    whose keys are known names (gate names under `gates`, stage names under `close`).
 *  - `meanings` on an enum: `summary`, one line per value, and `rank` (loosest first) where ordered.
 *
 * Each annotation also sets `description`, so the standard JSON Schema keyword and the structured
 * form cannot drift. Annotate before `.check()`: an annotation after a check lands on the check
 * and never reaches JSON.
 */
import * as Schema from "effect/Schema";
import * as AST from "effect/SchemaAST";
/** One known key of an open record (a gate under `gates`), or the shared part of a field's explanation. */
export interface KeyExplain {
    /** What it does, one sentence: the inline summary. */
    readonly summary: string;
    /** What it guards against, completing "Guards against …". */
    readonly protects: string;
    /** What turning it up (stricter) does and costs, a full sentence. */
    readonly raise: string;
    /** What turning it down (looser) saves and risks, a full sentence. */
    readonly lower: string;
}
export interface Explain extends KeyExplain {
    /** Explanations for the known keys of an open record. */
    readonly keys?: Readonly<Record<string, KeyExplain>> | undefined;
    /** What an absent value means for the effect direction: no cap (`loosest`) or no allowance (`strictest`). */
    readonly unset?: "loosest" | "strictest" | undefined;
    /** For a number, a duration or a list: whether `less` or `more` is stricter (a list defaults to `more`). */
    readonly stricter?: "less" | "more" | undefined;
    /** For a free string with ordered values (`profile_default`): the values from loosest to strictest. */
    readonly order?: readonly string[] | undefined;
}
export interface Meanings {
    /** What the value set is, one sentence. */
    readonly summary: string;
    /** One line per value. */
    readonly values: Readonly<Record<string, string>>;
    /** The values from loosest to strictest, when they are ordered. */
    readonly rank?: readonly string[] | undefined;
}
declare module "effect/Schema" {
    namespace Annotations {
        interface Annotations {
            readonly explain?: Explain | undefined;
            readonly meanings?: Meanings | undefined;
        }
    }
}
/** The full description of a field or key: summary, what it guards against, and both directions. */
export declare function describe(e: KeyExplain): string;
/** The annotations for a control field: pass to `.annotate()` before any `.check()`. */
export declare function explained(e: Explain): Schema.Annotations.Annotations;
/** The annotations for an enum: what it is and what each value means. */
export declare function meant(m: Meanings): Schema.Annotations.Annotations;
/** A described list item, record value or root: the summary alone. */
export declare function described(summary: string): Schema.Annotations.Annotations;
/**
 * The node that carries the annotations: `optional(X)` and `NullOr(X)` are
 * `Union[X, Undefined | Null]`, annotated on X when the union itself is not.
 */
export declare function unwrap(ast: AST.AST): AST.AST;
/** Every literal of an enum node (a Literal, or a Union of them, flattened), or the empty list. */
export declare function literalsOf(ast: AST.AST): string[];
/** The `explain` annotation carried on an AST node (unwrapping `optionalKey` / `NullOr`). */
export declare function explainOf(ast: AST.AST): Explain | undefined;
/** An enum's meanings: its own, else (a union of annotated enums, `NullOr(Mode)`) its members' merged. */
export declare function meaningsOf(raw: AST.AST): Meanings | undefined;
export interface Gap {
    readonly path: string;
    readonly problem: string;
}
/**
 * Every place `schema` is under-explained: a field without a
 * description and a full `explain`, a record value or list item without a
 * description, an enum without a meaning per value, or a shape the walk cannot
 * read. Empty means fully explained. Paths read `<root>.field[*]` / `[]`.
 */
export declare function undocumented(schema: Schema.Top, root?: string): Gap[];
/**
 * `doc` (a `Schema.toJsonSchemaDocument(schema)` result) with each node's
 * `explain` and `meanings` merged in as `x-eris-explain`, which JSON Schema
 * generation drops. Node shapes are unchanged (enums stay `enum` arrays,
 * records stay `additionalProperties`), so existing readers are unaffected.
 */
export declare function explainDocument<D extends {
    readonly schema: unknown;
}>(schema: Schema.Top, doc: D): D;
