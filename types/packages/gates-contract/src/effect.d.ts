/**
 * effect.ts — the effect-diff renderer: given the before and after values of a control Schema,
 * one sentence per changed knob, read from the Schema's own explanations (explain.ts), e.g.
 *
 *   gates.plan-review: lite → on. Plans now get the full review before any code, adding about one review round.
 *
 * `effects` is generic over any explained Schema. Doctrine semantics (an unnamed gate is `on`, a
 * class owes its floor) live in `policyEffects`'s normalizer, so the walk never learns them.
 * `eris doctrine effect` prints the result.
 */
import * as Schema from "effect/Schema";
import { type Outcome } from "./failure";
import { DoctrinePolicy } from "./policy";
import type { Profile } from "./profile";
import { SurfacesFile } from "./surfaces";
export declare const EffectValue: Schema.Union<readonly [Schema.String, Schema.Number, Schema.$Array<Schema.String>, Schema.Null]>;
export type EffectValue = typeof EffectValue.Type;
export declare const EFFECT_DIRECTIONS: readonly ["raise", "lower", "change"];
/** One changed knob: where (`path`, joined as `knob`), from what, to what, which way, and the sentence a human reads. */
export declare const ControlEffect: Schema.Struct<{
    readonly path: Schema.$Array<Schema.String>;
    readonly knob: Schema.String;
    readonly before: Schema.Union<readonly [Schema.String, Schema.Number, Schema.$Array<Schema.String>, Schema.Null]>;
    readonly after: Schema.Union<readonly [Schema.String, Schema.Number, Schema.$Array<Schema.String>, Schema.Null]>;
    readonly direction: Schema.Literals<readonly ["raise", "lower", "change"]>;
    readonly sentence: Schema.String;
}>;
export type ControlEffect = typeof ControlEffect.Type;
type Json = Record<string, unknown>;
/** One effect per knob whose value differs between `before` and `after` (either may be null: all unset). */
export declare function effects(schema: Schema.Top, before: unknown, after: unknown): ControlEffect[];
/**
 * The policy as it takes effect, over one key universe for both sides: every
 * gate the profiles require or either side names, at its effective mode; every
 * gate either side raises on a profile, at its effective mode there; every
 * close stage either side names, default `on`; each class's requirements as
 * floor ∪ raise; `signoff` with `unlock` default `off` and `raise` surfaces aligned; a `remediate` block with its defaults filled; an `ask` block, when either side has one, with its defaults filled. A null policy is the all-defaults posture.
 */
export declare function effectivePolicyView(profiles: Readonly<Record<string, Profile>>, policy: DoctrinePolicy | null | undefined, other: DoctrinePolicy | null | undefined): Json;
/** The effects of switching from posture policy `before` to `after`, as `gate check` would apply them. */
export declare function policyEffects(profiles: Readonly<Record<string, Profile>>, before: DoctrinePolicy | null | undefined, after: DoctrinePolicy | null | undefined): ControlEffect[];
/** The effects of an edit to `.claude/surfaces.yml`, with each surface's defaults filled in on both sides. */
export declare function surfacesEffects(before: SurfacesFile | null | undefined, after: SurfacesFile | null | undefined): ControlEffect[];
/** What `eris doctrine effect` reads on stdin: which contract, and its two values (absent or null: all defaults). */
export declare const EffectInput: Schema.Struct<{
    readonly contract: Schema.Literals<readonly ["policy", "surfaces"]>;
    readonly before: Schema.optionalKey<Schema.Unknown>;
    readonly after: Schema.optionalKey<Schema.Unknown>;
}>;
/**
 * The effects of the `{contract, before, after}` text `raw` (stdin): bad JSON or shape is
 * `doctrine-usage`; a side that does not decode is `doctrine-policy-invalid` /
 * `gate-surfaces-invalid`, naming `before:` or `after:`.
 */
export declare function effectsOfInput(raw: string, profiles: Readonly<Record<string, Profile>>, fix: string): Outcome<ControlEffect[]>;
export {};
