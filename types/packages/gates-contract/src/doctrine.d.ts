/**
 * doctrine.ts — the base doctrine `policy:` Schema (gates, close stages, sign-off by door, ceilings,
 * lifts, remediation, the user-impact floor) and the pure evaluators over it: a gate's mode, the
 * effective gate map per profile, each class's requirements, the lifts and the remediation loop
 * with defaults filled. `policy.ts` composes the full `DoctrinePolicy` on top of it.
 */
import * as Schema from "effect/Schema";
import * as Explains from "./explains";
export * from "./signoff";
export { GATE_CLOSE_EXPLAINS, GATE_EXPLAINS, GATE_FLOOR_GATES, GATE_GUARDED_CLASSES, GATE_MAX_ROUNDS_CAP, GATE_REQUIREMENTS, GATE_U_CLASSES, GATE_USER_IMPACT_FLOOR, type GateUClass, } from "./explains";
type GateUClass = Explains.GateUClass;
export declare const GATE_MODES: readonly ["on", "lite", "once-at-end", "off"];
export declare const GateMode: Schema.Literals<readonly ["on", "lite", "once-at-end", "off"]>;
export type GateMode = typeof GateMode.Type;
/** The modes a profile may raise a gate to: `off` raises nothing, so it is not one. */
export declare const GATE_RAISED_MODES: readonly ["on", "lite", "once-at-end"];
export declare const GateRaisedMode: Schema.Literals<readonly ["on", "lite", "once-at-end"]>;
export type GateRaisedMode = typeof GateRaisedMode.Type;
export declare const GATE_CLOSE_MODES: readonly ["on", "file-only", "off"];
export declare const GateCloseMode: Schema.Literals<readonly ["on", "file-only", "off"]>;
export type GateCloseMode = typeof GateCloseMode.Type;
/** Door-class ladder rungs: R0 human-pre, R1 human-post, R2 auto. */
export declare const GATE_RUNGS: readonly ["R0", "R1", "R2"];
export declare const GateRung: Schema.Literals<readonly ["R0", "R1", "R2"]>;
export type GateRung = typeof GateRung.Type;
export declare const GATE_ESCALATIONS: readonly ["one-way-door", "cross-repo-seam", "U1", "U2", "U3"];
export declare const GateEscalation: Schema.Literals<readonly ["one-way-door", "cross-repo-seam", "U1", "U2", "U3"]>;
export type GateEscalation = typeof GateEscalation.Type;
export declare const GateRequirement: Schema.Literals<readonly ["revert-path", "zero-downtime", "e2e", "rollback-rehearsal"]>;
export type GateRequirement = typeof GateRequirement.Type;
/** The highest rung each class may reach: U3 is capped at R1. */
export declare const GATE_U_CLASS_CEILING: Readonly<Record<GateUClass, GateRung>>;
/** A door class: `all`, or a U-class optionally narrowed to one crossing kind (`U2:cross-repo-seam`). */
export declare const GATE_DOOR_CLASS: RegExp;
export declare const GATE_LIFT_CLASS: RegExp;
export declare const GATE_LIFT_RUNGS: readonly ["R1", "R2"];
export declare const GateDoorLifts: Schema.$Record<Schema.String, Schema.Literals<readonly ["R1", "R2"]>>;
export declare const GATE_REMEDIATE_TRIGGERS: readonly ["final-gates-fail", "unlock-gate-fail"];
export declare const GateRemediateTrigger: Schema.Literals<readonly ["final-gates-fail", "unlock-gate-fail"]>;
export type GateRemediateTrigger = typeof GateRemediateTrigger.Type;
export declare const GATE_REMEDIATE_SCOPES: readonly ["findings-only"];
export declare const GateRemediateScope: Schema.Literals<readonly ["findings-only"]>;
export type GateRemediateScope = typeof GateRemediateScope.Type;
export declare const GateRemediate: Schema.Struct<{
    readonly on: Schema.$Array<Schema.Literals<readonly ["final-gates-fail", "unlock-gate-fail"]>>;
    readonly loop: Schema.optionalKey<Schema.String>;
    readonly runtime: Schema.optionalKey<Schema.Struct<{
        readonly default: Schema.optionalKey<Schema.String>;
        readonly escalate: Schema.optionalKey<Schema.String>;
    }>>;
    readonly max_rounds: Schema.optionalKey<Schema.Number>;
    readonly scope: Schema.optionalKey<Schema.Literals<readonly ["findings-only"]>>;
}>;
export type GateRemediate = typeof GateRemediate.Type;
export declare const GATE_REMEDIATE_DEFAULTS: {
    readonly loop: "follow-up";
    readonly runtime: {
        readonly default: "opencode/vertex";
        readonly escalate: "claude";
    };
    readonly max_rounds: 2;
    readonly scope: "findings-only";
};
export declare const GateCeilings: Schema.$Record<Schema.String, Schema.Literals<readonly ["R0", "R1", "R2"]>>;
/** The door-class ladder's `classes:` map: the same rungs and caps as `ceilings`, its own explanation. */
export declare const GateLadderClasses: Schema.$Record<Schema.String, Schema.Literals<readonly ["R0", "R1", "R2"]>>;
export declare const GateDoctrinePolicy: Schema.Struct<{
    readonly profile_default: Schema.optionalKey<Schema.String>;
    readonly escalate_on: Schema.optionalKey<Schema.$Array<Schema.Literals<readonly ["one-way-door", "cross-repo-seam", "U1", "U2", "U3"]>>>;
    readonly gates: Schema.optionalKey<Schema.$Record<Schema.String, Schema.Literals<readonly ["on", "lite", "once-at-end", "off"]>>>;
    readonly profile_gates: Schema.optionalKey<Schema.$Record<Schema.String, Schema.$Record<Schema.String, Schema.Literals<readonly ["on", "lite", "once-at-end"]>>>>;
    readonly signoff: Schema.optionalKey<Schema.Struct<{
        readonly "one-way": Schema.optionalKey<Schema.Literals<readonly ["human", "self"]>>;
        readonly "two-way": Schema.optionalKey<Schema.Literals<readonly ["human", "self"]>>;
        readonly unlock: Schema.optionalKey<Schema.Literals<readonly ["on", "off"]>>;
        readonly raise: Schema.optionalKey<Schema.$Record<Schema.String, Schema.Struct<{
            readonly merge: Schema.optionalKey<Schema.$Array<Schema.String>>;
            readonly deploy: Schema.optionalKey<Schema.$Array<Schema.String>>;
            readonly effect: Schema.optionalKey<Schema.$Array<Schema.String>>;
        }>>>;
    }>>;
    readonly close: Schema.optionalKey<Schema.$Record<Schema.String, Schema.Literals<readonly ["on", "file-only", "off"]>>>;
    readonly ceilings: Schema.optionalKey<Schema.$Record<Schema.String, Schema.Literals<readonly ["R0", "R1", "R2"]>>>;
    readonly lifts: Schema.optionalKey<Schema.$Record<Schema.String, Schema.Literals<readonly ["R1", "R2"]>>>;
    readonly remediate: Schema.optionalKey<Schema.Struct<{
        readonly on: Schema.$Array<Schema.Literals<readonly ["final-gates-fail", "unlock-gate-fail"]>>;
        readonly loop: Schema.optionalKey<Schema.String>;
        readonly runtime: Schema.optionalKey<Schema.Struct<{
            readonly default: Schema.optionalKey<Schema.String>;
            readonly escalate: Schema.optionalKey<Schema.String>;
        }>>;
        readonly max_rounds: Schema.optionalKey<Schema.Number>;
        readonly scope: Schema.optionalKey<Schema.Literals<readonly ["findings-only"]>>;
    }>>;
    readonly routing: Schema.optionalKey<Schema.Struct<{
        readonly runtime: Schema.optionalKey<Schema.Literals<readonly ["claude", "opencode"]>>;
        readonly model: Schema.optionalKey<Schema.String>;
        readonly effort: Schema.optionalKey<Schema.Literals<readonly ["low", "medium", "high", "xhigh", "max"]>>;
        readonly roles: Schema.optionalKey<Schema.Struct<{
            readonly tpm: Schema.optionalKey<Schema.Struct<{
                readonly runtime: Schema.optionalKey<Schema.Literals<readonly ["claude", "opencode"]>>;
                readonly model: Schema.optionalKey<Schema.String>;
                readonly effort: Schema.optionalKey<Schema.Literals<readonly ["low", "medium", "high", "xhigh", "max"]>>;
            }>>;
            readonly loop: Schema.optionalKey<Schema.Struct<{
                readonly runtime: Schema.optionalKey<Schema.Literals<readonly ["claude", "opencode"]>>;
                readonly model: Schema.optionalKey<Schema.String>;
                readonly effort: Schema.optionalKey<Schema.Literals<readonly ["low", "medium", "high", "xhigh", "max"]>>;
            }>>;
            readonly review: Schema.optionalKey<Schema.Struct<{
                readonly runtime: Schema.optionalKey<Schema.Literals<readonly ["claude", "opencode"]>>;
                readonly model: Schema.optionalKey<Schema.String>;
                readonly effort: Schema.optionalKey<Schema.Literals<readonly ["low", "medium", "high", "xhigh", "max"]>>;
            }>>;
        }>>;
    }>>;
    readonly review: Schema.optionalKey<Schema.Struct<{
        readonly mechanism: Schema.optionalKey<Schema.Literals<readonly ["adversarial-review", "linear-review", "both", "none"]>>;
        readonly "one-way": Schema.optionalKey<Schema.Literals<readonly ["adversarial-review", "linear-review", "both", "none"]>>;
    }>>;
    readonly tpm: Schema.optionalKey<Schema.Struct<{
        readonly pulse_days: Schema.optionalKey<Schema.Number>;
        readonly harmonize_days: Schema.optionalKey<Schema.Number>;
        readonly harmonize_min_children: Schema.optionalKey<Schema.Number>;
        readonly stale_wip_days: Schema.optionalKey<Schema.Number>;
        readonly capture_days: Schema.optionalKey<Schema.Number>;
        readonly exempt_labels: Schema.optionalKey<Schema.$Array<Schema.String>>;
        readonly child_stall_minutes: Schema.optionalKey<Schema.Number>;
    }>>;
    readonly ask: Schema.optionalKey<Schema.Struct<{
        readonly mode: Schema.optionalKey<Schema.Literals<readonly ["active", "paused"]>>;
        readonly two_way_timeout: Schema.optionalKey<Schema.String>;
        readonly digest: Schema.optionalKey<Schema.Literals<readonly ["off", "hourly", "daily"]>>;
        readonly session_budget: Schema.optionalKey<Schema.Number>;
    }>>;
    readonly user_impact: Schema.optionalKey<Schema.Struct<{
        readonly U0: Schema.optionalKey<Schema.$Array<Schema.Literals<readonly ["revert-path", "zero-downtime", "e2e", "rollback-rehearsal"]>>>;
        readonly U1: Schema.optionalKey<Schema.$Array<Schema.Literals<readonly ["revert-path", "zero-downtime", "e2e", "rollback-rehearsal"]>>>;
        readonly U2: Schema.optionalKey<Schema.$Array<Schema.Literals<readonly ["revert-path", "zero-downtime", "e2e", "rollback-rehearsal"]>>>;
        readonly U3: Schema.optionalKey<Schema.$Array<Schema.Literals<readonly ["revert-path", "zero-downtime", "e2e", "rollback-rehearsal"]>>>;
    }>>;
}>;
export type GateDoctrinePolicy = typeof GateDoctrinePolicy.Type;
/** The gates a work profile must record, and the gates it must never record. */
export interface GateProfile {
    readonly require: readonly string[];
    readonly forbid: readonly string[];
}
/** The key that sets a gate's mode, and the mode. */
export interface GateModeSource {
    readonly key: string;
    readonly mode: GateMode;
    /** True when a profile's entry raised the mode the posture sets for every profile. */
    readonly raised?: true;
}
/**
 * The join of two gate modes in the mode lattice: `off` below `lite` and `once-at-end`, which are
 * unordered, below `on`. `lite` joined with `once-at-end` is `on`, since neither covers the other.
 */
export declare function joinGateMode(a: GateMode, b: GateMode): GateMode;
/**
 * Where `policy` sets `gate`'s mode (`gates.<gate>`, else `close.<gate>`) and the mode, or undefined.
 * Under `profile`, `profile_gates.<profile>.<gate>` is joined to it (`joinGateMode`): an entry that
 * raises the mode wins, and one that does not changes nothing, so none lowers a gate the posture or
 * the org's floor holds up. `lite` against `once-at-end`, either way round, resolves to `on`.
 */
export declare function gateModeSource(policy: GateDoctrinePolicy | null | undefined, gate: string, profile?: string): GateModeSource | undefined;
export declare const modeSource: typeof gateModeSource;
/** A gate's mode under `policy`, on `profile` when one is named: what it says, else `on`. */
export declare function gateMode(policy: GateDoctrinePolicy | null | undefined, gate: string, profile?: string): GateMode;
/** Each profile's required gates with their mode under `policy`, in profile order (`eris doctrine gates`). */
export declare function effectiveGateMap(profiles: Readonly<Record<string, GateProfile>>, policy: GateDoctrinePolicy | null | undefined): {
    profile: string;
    gate: string;
    mode: "on" | "off" | "lite" | "once-at-end";
}[];
/** What `cls` must prove: its floor ∪ the posture's `raise` (`policy.user_impact[cls]`), in `GATE_REQUIREMENTS` order. */
export declare function gateRequirementsFor(cls: GateUClass, raise?: ReadonlyArray<GateRequirement>): GateRequirement[];
export declare const requirementsFor: typeof gateRequirementsFor;
/** Each class's effective requirements under `policy` (floor ∪ `user_impact`), for the classes that owe any. */
export declare function effectiveRequirements(policy: GateDoctrinePolicy | null | undefined): {
    cls: GateUClass;
    reqs: GateRequirement[];
}[];
export declare const effectiveGateRequirements: typeof effectiveRequirements;
/** The posture's lifts, door class to rung, in authored order. */
export declare function effectiveLifts(policy: GateDoctrinePolicy | null | undefined): {
    door: string;
    rung: GateRung;
}[];
export declare const effectiveGateLifts: typeof effectiveLifts;
/** A posture's remediation loop with its defaults filled in. */
export interface GateEffectiveRemediate {
    readonly on: readonly GateRemediateTrigger[];
    readonly loop: string;
    readonly runtime: {
        readonly default: string;
        readonly escalate: string;
    };
    readonly max_rounds: number;
    readonly scope: string;
}
/** The posture's `remediate` block with defaults applied, or undefined when it has none. */
export declare function effectiveRemediate(policy: GateDoctrinePolicy | null | undefined): GateEffectiveRemediate | undefined;
export declare const effectiveGateRemediate: typeof effectiveRemediate;
/** One `[key, value]` per effective remediation setting, in a fixed order (`@remediate` rows in `eris doctrine gates`). */
export declare function remediateRows(policy: GateDoctrinePolicy | null | undefined): [string, string][];
export declare const gateRemediateRows: typeof remediateRows;
