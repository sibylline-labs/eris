/**
 * policy.ts — the doctrine `policy:` contract: the structured block a `## <slug>` posture in a
 * doctrine.md carries, read by `eris doctrine check` and `gates`, and exported as JSON Schema by
 * `eris doctrine schema`. `DoctrinePolicy` composes `SignoffPolicy` (who signs each door, and
 * whether registered surfaces may unlock one-way doors) and `AskPolicy` (ask volume controls)
 * onto the base `GateDoctrinePolicy` (doctrine.ts), under the names the verbs use.
 */
import * as Schema from "effect/Schema";
import { GATE_MODES, GateCloseMode, GateEscalation, GateMode, GateRemediate, GateRemediateScope, GateRemediateTrigger, GateRequirement, GateRung, GateSignoff } from "./doctrine";
import { GATE_EXPLAINS, type GateUClass } from "./explains";
import { RAISE_ALL, UNLOCK_SWITCH, UnlockRaise, UnlockSwitch } from "./signoff";
export { GATE_EXPLAINS, GATE_MODES, GateMode, RAISE_ALL, UNLOCK_SWITCH, UnlockRaise, UnlockSwitch };
export declare const CloseMode: Schema.Literals<readonly ["on", "file-only", "off"]>;
export type CloseMode = GateCloseMode;
export declare const Signoff: Schema.Literals<readonly ["human", "self"]>;
export type Signoff = GateSignoff;
/**
 * Who signs each door, and whether registered surfaces may unlock one-way doors (`unlock`,
 * default off) under the bar the repo declares plus `raise`. `waive` is typed only to be refused:
 * the decoder strips unknown keys, so an untyped waiver would vanish silently instead of failing
 * `eris doctrine check`.
 */
export declare const SignoffPolicy: Schema.Struct<{
    readonly waive: Schema.optionalKey<Schema.Unknown>;
    readonly "one-way": Schema.optionalKey<Schema.Literals<readonly ["human", "self"]>>;
    readonly "two-way": Schema.optionalKey<Schema.Literals<readonly ["human", "self"]>>;
    readonly unlock: Schema.optionalKey<Schema.Literals<readonly ["on", "off"]>>;
    readonly raise: Schema.optionalKey<Schema.$Record<Schema.String, Schema.Struct<{
        readonly merge: Schema.optionalKey<Schema.$Array<Schema.String>>;
        readonly deploy: Schema.optionalKey<Schema.$Array<Schema.String>>;
        readonly effect: Schema.optionalKey<Schema.$Array<Schema.String>>;
    }>>>;
}>;
export type SignoffPolicy = typeof SignoffPolicy.Type;
export declare const RUNGS: readonly ["R0", "R1", "R2"];
export declare const Rung: Schema.Literals<readonly ["R0", "R1", "R2"]>;
export type Rung = GateRung;
export declare const Escalation: Schema.Literals<readonly ["one-way-door", "cross-repo-seam", "U1", "U2", "U3"]>;
export type Escalation = GateEscalation;
export declare const U_CLASSES: readonly ["U0", "U1", "U2", "U3"];
export type UClass = GateUClass;
export declare const REQUIREMENTS: readonly ["revert-path", "zero-downtime", "e2e", "rollback-rehearsal"];
export declare const Requirement: Schema.Literals<readonly ["revert-path", "zero-downtime", "e2e", "rollback-rehearsal"]>;
export type Requirement = GateRequirement;
export declare const USER_IMPACT_FLOOR: Readonly<Record<"U0" | "U1" | "U2" | "U3", readonly ("revert-path" | "zero-downtime" | "e2e" | "rollback-rehearsal")[]>>;
export declare const GUARDED_CLASSES: readonly ["U2", "U3"];
export declare const FLOOR_GATES: readonly ["final-gates", "user-impact"];
export declare const U_CLASS_CEILING: Readonly<Record<"U0" | "U1" | "U2" | "U3", "R0" | "R1" | "R2">>;
export declare const DOOR_CLASS: RegExp;
export declare const CLOSE_EXPLAINS: Readonly<Record<string, import("./explain").KeyExplain>>;
export declare const RemediateTrigger: Schema.Literals<readonly ["final-gates-fail", "unlock-gate-fail"]>;
export type RemediateTrigger = GateRemediateTrigger;
export declare const RemediateScope: Schema.Literals<readonly ["findings-only"]>;
export type RemediateScope = GateRemediateScope;
export declare const Remediate: Schema.Struct<{
    readonly on: Schema.$Array<Schema.Literals<readonly ["final-gates-fail", "unlock-gate-fail"]>>;
    readonly loop: Schema.optionalKey<Schema.String>;
    readonly runtime: Schema.optionalKey<Schema.Struct<{
        readonly default: Schema.optionalKey<Schema.String>;
        readonly escalate: Schema.optionalKey<Schema.String>;
    }>>;
    readonly max_rounds: Schema.optionalKey<Schema.Number>;
    readonly scope: Schema.optionalKey<Schema.Literals<readonly ["findings-only"]>>;
}>;
export type Remediate = GateRemediate;
export declare const LadderClasses: Schema.$Record<Schema.String, Schema.Literals<readonly ["R0", "R1", "R2"]>>;
/**
 * Ask volume controls: how long a two-way ask waits before the doctrine answers it with its
 * recommendation, how a non-blocking ask is rolled up, and how many asks one session may hold
 * open. An absent block means no timeout and the default budget, never a default-on timeout.
 */
export declare const ASK_TIMEOUT_FLOOR_HOURS = 4;
export declare const ASK_TIMEOUT_MAX_HOURS = 720;
export declare const SESSION_BUDGET_DEFAULT = 5;
export declare const SESSION_BUDGET_MAX = 20;
export declare const ASK_DIGESTS: readonly ["off", "hourly", "daily"];
export declare const AskDigest: Schema.Literals<readonly ["off", "hourly", "daily"]>;
export type AskDigest = typeof AskDigest.Type;
/** `"none"` is null, `"<n>h"` with n within the bounds is n, anything else is undefined. */
export declare function twoWayTimeoutHours(value: string): number | null | undefined;
export declare const ASK_MODES: readonly ["active", "paused"];
export declare const AskMode: Schema.Literals<readonly ["active", "paused"]>;
export type AskMode = typeof AskMode.Type;
export declare const AskPolicy: Schema.Struct<{
    readonly mode: Schema.optionalKey<Schema.Literals<readonly ["active", "paused"]>>;
    readonly two_way_timeout: Schema.optionalKey<Schema.String>;
    readonly digest: Schema.optionalKey<Schema.Literals<readonly ["off", "hourly", "daily"]>>;
    readonly session_budget: Schema.optionalKey<Schema.Number>;
}>;
export type AskPolicy = typeof AskPolicy.Type;
export declare const DoctrinePolicy: Schema.Struct<{
    readonly signoff: Schema.optionalKey<Schema.Struct<{
        readonly waive: Schema.optionalKey<Schema.Unknown>;
        readonly "one-way": Schema.optionalKey<Schema.Literals<readonly ["human", "self"]>>;
        readonly "two-way": Schema.optionalKey<Schema.Literals<readonly ["human", "self"]>>;
        readonly unlock: Schema.optionalKey<Schema.Literals<readonly ["on", "off"]>>;
        readonly raise: Schema.optionalKey<Schema.$Record<Schema.String, Schema.Struct<{
            readonly merge: Schema.optionalKey<Schema.$Array<Schema.String>>;
            readonly deploy: Schema.optionalKey<Schema.$Array<Schema.String>>;
            readonly effect: Schema.optionalKey<Schema.$Array<Schema.String>>;
        }>>>;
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
    readonly profile_default: Schema.optionalKey<Schema.String>;
    readonly escalate_on: Schema.optionalKey<Schema.$Array<Schema.Literals<readonly ["one-way-door", "cross-repo-seam", "U1", "U2", "U3"]>>>;
    readonly gates: Schema.optionalKey<Schema.$Record<Schema.String, Schema.Literals<readonly ["on", "lite", "once-at-end", "off"]>>>;
    readonly profile_gates: Schema.optionalKey<Schema.$Record<Schema.String, Schema.$Record<Schema.String, Schema.Literals<readonly ["on", "lite", "once-at-end"]>>>>;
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
}>;
export type DoctrinePolicy = typeof DoctrinePolicy.Type;
