/**
 * signoff.ts — the doctrine `policy.signoff` contract: who signs each door (`one-way`, `two-way`),
 * whether registered surfaces may unlock one-way doors without a human (`unlock`, default `off`),
 * and extra gates a posture adds to a surface's repo-declared `one_way_unlock` bar (`raise`;
 * doctrine only raises). Shared by `GateDoctrinePolicy` (`doctrine.ts`) and `SignoffPolicy`
 * (`policy.ts`, which adds the explicit `waive` refusal for `eris doctrine check`).
 */
import * as Schema from "effect/Schema";
export declare const GATE_SIGNOFFS: readonly ["human", "self"];
export declare const GateSignoff: Schema.Literals<readonly ["human", "self"]>;
export type GateSignoff = typeof GateSignoff.Type;
/** Whether a posture lets a registered surface unlock a one-way door without a human. */
export declare const UNLOCK_SWITCH: readonly ["on", "off"];
export declare const UnlockSwitch: Schema.Literals<readonly ["on", "off"]>;
export type UnlockSwitch = typeof UnlockSwitch.Type;
/** `signoff.raise` keys: a registered surface name, or `*` for every surface. */
export declare const RAISE_ALL: "*";
export declare const UnlockRaiseActions: Schema.Struct<{
    readonly merge: Schema.optionalKey<Schema.$Array<Schema.String>>;
    readonly deploy: Schema.optionalKey<Schema.$Array<Schema.String>>;
    readonly effect: Schema.optionalKey<Schema.$Array<Schema.String>>;
}>;
export type UnlockRaiseActions = typeof UnlockRaiseActions.Type;
/**
 * `signoff.raise`: surface (or `*`) → action → gates added to the repo's `one_way_unlock.<action>`
 * (doctrine may only raise the bar). A raise never creates an unlock for an action the repo does
 * not list.
 */
export declare const UnlockRaise: Schema.$Record<Schema.String, Schema.Struct<{
    readonly merge: Schema.optionalKey<Schema.$Array<Schema.String>>;
    readonly deploy: Schema.optionalKey<Schema.$Array<Schema.String>>;
    readonly effect: Schema.optionalKey<Schema.$Array<Schema.String>>;
}>>;
export type UnlockRaise = typeof UnlockRaise.Type;
/** The hosted bundle's `policy.signoff` block: `one-way`, `two-way`, `unlock`, and `raise` (omits `waive` so strict bundle decode refuses it). */
export declare const GateSignoffPolicy: Schema.Struct<{
    readonly "one-way": Schema.optionalKey<Schema.Literals<readonly ["human", "self"]>>;
    readonly "two-way": Schema.optionalKey<Schema.Literals<readonly ["human", "self"]>>;
    readonly unlock: Schema.optionalKey<Schema.Literals<readonly ["on", "off"]>>;
    readonly raise: Schema.optionalKey<Schema.$Record<Schema.String, Schema.Struct<{
        readonly merge: Schema.optionalKey<Schema.$Array<Schema.String>>;
        readonly deploy: Schema.optionalKey<Schema.$Array<Schema.String>>;
        readonly effect: Schema.optionalKey<Schema.$Array<Schema.String>>;
    }>>>;
}>;
export type GateSignoffPolicy = typeof GateSignoffPolicy.Type;
