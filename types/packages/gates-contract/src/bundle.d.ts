/**
 * bundle.ts — the hosted org policy bundle (`gates-contract/v1.5`): what `GET /v1/gates/policy` and
 * `/settings` serve, the 12-hex `bundle_sha` taken over them, and the files the bundle is written to
 * disk as (docs/dev/GATES-CLIENT.md#the-pulled-tree).
 *
 * Invariants:
 *  - Every posture's `policy` is a `GateDoctrinePolicy`, so decoding a bundle enforces the floor.
 *  - `active` names a posture; every `profile_default` names a profile; every posture's effective
 *    remediation loop names a loop; every `profile_gates` names profiles its scope holds, under any override;
 *    the loops total at most `GATES_LOOPS_MAX_BYTES` UTF-8 bytes.
 *  - A `layer` override holds the same floor and cross-references as the postures it layers over. What a
 *    `complete` override or the org's floor (`mandated`) makes of the default is the gateway's to judge on
 *    a save and to compute on a read: this package resolves no scope (client.ts names the ones that may
 *    govern, `governingScopes`).
 *  - `bundle_sha` is taken over the decoded values, so keys a lax decode dropped never reach it.
 *  - Bundles and settings have versions: a stated `bundle_version` or `settings_version` only picks the
 *    wording of a refusal; a value is accepted by a strict decode and a bundle by its recomputed `bundle_sha`.
 *  - `renderBundle` is a byte contract: every eris build writes the same files for the same bundle,
 *    so builds on one machine share one tree. `bundleFromFiles` reads those files back to the
 *    bundle they were rendered from.
 */
import * as Schema from "effect/Schema";
/** The policy surface's version. */
export declare const GATES_POLICY_CONTRACT_VERSION: "gates-contract/v1.5";
/** The loops' total UTF-8 size cap. */
export declare const GATES_LOOPS_MAX_BYTES: number;
export declare const GatesBundleSha: Schema.String;
export type GatesBundleSha = typeof GatesBundleSha.Type;
/** A posture: the `## <slug>` section of `doctrine.md` as data. */
export declare const GatesPosture: Schema.Struct<{
    readonly name: Schema.String;
    readonly bullets: Schema.$Array<Schema.String>;
    readonly policy: Schema.Struct<{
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
}>;
export type GatesPosture = typeof GatesPosture.Type;
/**
 * One scope's override. `complete` runs in place of the org default: what it sets replaces the org's.
 * `layer` puts a partial `policy` over every posture and merges `profiles` by name. An absent `mode`
 * reads as `isLayer` does.
 */
export declare const GatesScopeOverride: Schema.Struct<{
    /** Display text; the key holds the identity. */
    readonly label: Schema.optionalKey<Schema.String>;
    readonly mode: Schema.optionalKey<Schema.Literals<readonly ["complete", "layer"]>>;
    readonly active: Schema.optionalKey<Schema.String>;
    readonly postures: Schema.optionalKey<Schema.$Record<Schema.String, Schema.Struct<{
        readonly name: Schema.String;
        readonly bullets: Schema.$Array<Schema.String>;
        readonly policy: Schema.Struct<{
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
    }>>>;
    readonly policy: Schema.optionalKey<Schema.Struct<{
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
    }>>;
    readonly profiles: Schema.optionalKey<Schema.$Record<Schema.String, Schema.Union<readonly [Schema.NonEmptyArray<Schema.String>, Schema.Struct<{
        readonly require: Schema.NonEmptyArray<Schema.String>;
        readonly forbid: Schema.optionalKey<Schema.$Array<Schema.String>>;
    }>]>>>;
    readonly loops: Schema.optionalKey<Schema.$Record<Schema.String, Schema.String>>;
}>;
export type GatesScopeOverride = typeof GatesScopeOverride.Type;
/** The org's versioned policy bundle. */
export declare const GatesOrgBundle: Schema.Struct<{
    readonly active: Schema.String;
    readonly postures: Schema.$Record<Schema.String, Schema.Struct<{
        readonly name: Schema.String;
        readonly bullets: Schema.$Array<Schema.String>;
        readonly policy: Schema.Struct<{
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
    }>>;
    readonly profiles: Schema.$Record<Schema.String, Schema.Union<readonly [Schema.NonEmptyArray<Schema.String>, Schema.Struct<{
        readonly require: Schema.NonEmptyArray<Schema.String>;
        readonly forbid: Schema.optionalKey<Schema.$Array<Schema.String>>;
    }>]>>;
    readonly loops: Schema.$Record<Schema.String, Schema.String>;
    readonly overrides: Schema.optionalKey<Schema.$Record<Schema.String, Schema.Struct<{
        /** Display text; the key holds the identity. */
        readonly label: Schema.optionalKey<Schema.String>;
        readonly mode: Schema.optionalKey<Schema.Literals<readonly ["complete", "layer"]>>;
        readonly active: Schema.optionalKey<Schema.String>;
        readonly postures: Schema.optionalKey<Schema.$Record<Schema.String, Schema.Struct<{
            readonly name: Schema.String;
            readonly bullets: Schema.$Array<Schema.String>;
            readonly policy: Schema.Struct<{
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
        }>>>;
        readonly policy: Schema.optionalKey<Schema.Struct<{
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
        }>>;
        readonly profiles: Schema.optionalKey<Schema.$Record<Schema.String, Schema.Union<readonly [Schema.NonEmptyArray<Schema.String>, Schema.Struct<{
            readonly require: Schema.NonEmptyArray<Schema.String>;
            readonly forbid: Schema.optionalKey<Schema.$Array<Schema.String>>;
        }>]>>>;
        readonly loops: Schema.optionalKey<Schema.$Record<Schema.String, Schema.String>>;
    }>>>;
    readonly mandated: Schema.optionalKey<Schema.Struct<{
        readonly gates: Schema.optionalKey<Schema.$Record<Schema.String, Schema.Literals<readonly ["on", "once-at-end", "lite"]>>>;
        readonly required_gates: Schema.optionalKey<Schema.$Array<Schema.String>>;
        readonly signoff: Schema.optionalKey<Schema.Struct<{
            readonly "one-way": Schema.optionalKey<Schema.Literal<"human">>;
            readonly "two-way": Schema.optionalKey<Schema.Literal<"human">>;
            readonly unlock: Schema.optionalKey<Schema.Literal<"off">>;
            readonly raise: Schema.optionalKey<Schema.$Record<Schema.String, Schema.Struct<{
                readonly merge: Schema.optionalKey<Schema.$Array<Schema.String>>;
                readonly deploy: Schema.optionalKey<Schema.$Array<Schema.String>>;
                readonly effect: Schema.optionalKey<Schema.$Array<Schema.String>>;
            }>>>;
        }>>;
        readonly review: Schema.optionalKey<Schema.Struct<{
            readonly mechanism: Schema.optionalKey<Schema.Literals<readonly ["adversarial-review", "linear-review", "both", "none"]>>;
            readonly "one-way": Schema.optionalKey<Schema.Literals<readonly ["adversarial-review", "linear-review", "both", "none"]>>;
        }>>;
        readonly user_impact: Schema.optionalKey<Schema.Struct<{
            readonly U0: Schema.optionalKey<Schema.$Array<Schema.Literals<readonly ["revert-path", "zero-downtime", "e2e", "rollback-rehearsal"]>>>;
            readonly U1: Schema.optionalKey<Schema.$Array<Schema.Literals<readonly ["revert-path", "zero-downtime", "e2e", "rollback-rehearsal"]>>>;
            readonly U2: Schema.optionalKey<Schema.$Array<Schema.Literals<readonly ["revert-path", "zero-downtime", "e2e", "rollback-rehearsal"]>>>;
            readonly U3: Schema.optionalKey<Schema.$Array<Schema.Literals<readonly ["revert-path", "zero-downtime", "e2e", "rollback-rehearsal"]>>>;
        }>>;
        readonly close: Schema.optionalKey<Schema.$Record<Schema.String, Schema.Literals<readonly ["on", "file-only"]>>>;
        readonly ceilings: Schema.optionalKey<Schema.$Record<Schema.String, Schema.Literals<readonly ["R0", "R1", "R2"]>>>;
        readonly escalate_on: Schema.optionalKey<Schema.$Array<Schema.Literals<readonly ["one-way-door", "cross-repo-seam", "U1", "U2", "U3"]>>>;
        readonly forbid_lifts: Schema.optionalKey<Schema.$Array<Schema.String>>;
    }>>;
}>;
export type GatesOrgBundle = typeof GatesOrgBundle.Type;
/** What CI does with a pull request: profile checks on or off, untracked PRs, and the bots exempt from an issue key. */
export declare const GatesCiSettings: Schema.Struct<{
    readonly check_profile_in_ci: Schema.Literals<readonly ["on", "off"]>;
    readonly untracked_prs: Schema.Literals<readonly ["block", "warn", "allow"]>;
    readonly bot_allowlist: Schema.$Array<Schema.String>;
}>;
export type GatesCiSettings = typeof GatesCiSettings.Type;
/** Bounds and default for the org's CLI passkey approval lifetime (`approval_ttl_seconds`). */
export declare const GATES_APPROVAL_TTL_MIN_S = 60;
export declare const GATES_APPROVAL_TTL_MAX_S = 3600;
export declare const GATES_APPROVAL_TTL_DEFAULT_S = 300;
/** The org's Gates settings: the newest shape. */
export declare const GatesSettings: Schema.Struct<{
    readonly approval_ttl_seconds: Schema.optionalKey<Schema.Number>;
    readonly skills_repo: Schema.optionalKey<Schema.String>;
    readonly staleness: Schema.Literals<readonly ["soft", "hard"]>;
    readonly ci: Schema.Struct<{
        readonly check_profile_in_ci: Schema.Literals<readonly ["on", "off"]>;
        readonly untracked_prs: Schema.Literals<readonly ["block", "warn", "allow"]>;
        readonly bot_allowlist: Schema.$Array<Schema.String>;
    }>;
    readonly spend_cap_calls: Schema.optionalKey<Schema.Number>;
}>;
export type GatesSettings = typeof GatesSettings.Type;
export interface GatesSettingsShape {
    readonly version: number;
    readonly schema: Schema.Decoder<Partial<GatesSettings>>;
    /** The first published eris that reads this version, or null while none does. */
    readonly min_eris: string | null;
}
/** Every settings shape, oldest first. The last one is `GatesSettings`. */
export declare const GATES_SETTINGS_VERSIONS: readonly [GatesSettingsShape, ...GatesSettingsShape[]];
/** The newest settings version this build reads. */
export declare const GATES_SETTINGS_VERSION: number;
/** The refusal code a Gates server answers a policy save with when the stored settings are ahead of it. */
export declare const GATES_SETTINGS_VERSION_UNSUPPORTED: "settings_version_unsupported";
/** The lowest version whose shape holds every key `settings` sets. */
export declare const gatesSettingsVersionOf: (settings: GatesSettings) => number;
/** The fields a settings reply carries beside `settings`: the version it needs, and the eris that reads it when one is published. */
export declare function gatesSettingsNeeds(settings: GatesSettings): {
    readonly settings_version: number;
    readonly min_eris?: string;
};
export type OpenedGatesSettings = 
/** Every key is known. A client still checks `bundle_sha` over `settings`. */
{
    readonly _tag: "current";
    readonly settings: GatesSettings;
}
/** The value needs a newer build. `known` is the part this build reads: never hash it, save it, or treat it as the org's whole settings. */
 | {
    readonly _tag: "ahead";
    readonly needs: number;
    readonly supports: number;
    readonly known: GatesSettings;
} | {
    readonly _tag: "invalid";
};
/** Read `raw` settings from a reply, with the `settings_version` stated beside them. */
export declare function openGatesSettings(raw: unknown, stated?: number | null): OpenedGatesSettings;
/** `GET /v1/gates/policy`, as a server sends it. */
export declare const GatesPolicyReply: Schema.Struct<{
    readonly contract: Schema.Literal<"gates-contract/v1.5">;
    readonly bundle: Schema.Struct<{
        readonly active: Schema.String;
        readonly postures: Schema.$Record<Schema.String, Schema.Struct<{
            readonly name: Schema.String;
            readonly bullets: Schema.$Array<Schema.String>;
            readonly policy: Schema.Struct<{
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
        }>>;
        readonly profiles: Schema.$Record<Schema.String, Schema.Union<readonly [Schema.NonEmptyArray<Schema.String>, Schema.Struct<{
            readonly require: Schema.NonEmptyArray<Schema.String>;
            readonly forbid: Schema.optionalKey<Schema.$Array<Schema.String>>;
        }>]>>;
        readonly loops: Schema.$Record<Schema.String, Schema.String>;
        readonly overrides: Schema.optionalKey<Schema.$Record<Schema.String, Schema.Struct<{
            /** Display text; the key holds the identity. */
            readonly label: Schema.optionalKey<Schema.String>;
            readonly mode: Schema.optionalKey<Schema.Literals<readonly ["complete", "layer"]>>;
            readonly active: Schema.optionalKey<Schema.String>;
            readonly postures: Schema.optionalKey<Schema.$Record<Schema.String, Schema.Struct<{
                readonly name: Schema.String;
                readonly bullets: Schema.$Array<Schema.String>;
                readonly policy: Schema.Struct<{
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
            }>>>;
            readonly policy: Schema.optionalKey<Schema.Struct<{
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
            }>>;
            readonly profiles: Schema.optionalKey<Schema.$Record<Schema.String, Schema.Union<readonly [Schema.NonEmptyArray<Schema.String>, Schema.Struct<{
                readonly require: Schema.NonEmptyArray<Schema.String>;
                readonly forbid: Schema.optionalKey<Schema.$Array<Schema.String>>;
            }>]>>>;
            readonly loops: Schema.optionalKey<Schema.$Record<Schema.String, Schema.String>>;
        }>>>;
        readonly mandated: Schema.optionalKey<Schema.Struct<{
            readonly gates: Schema.optionalKey<Schema.$Record<Schema.String, Schema.Literals<readonly ["on", "once-at-end", "lite"]>>>;
            readonly required_gates: Schema.optionalKey<Schema.$Array<Schema.String>>;
            readonly signoff: Schema.optionalKey<Schema.Struct<{
                readonly "one-way": Schema.optionalKey<Schema.Literal<"human">>;
                readonly "two-way": Schema.optionalKey<Schema.Literal<"human">>;
                readonly unlock: Schema.optionalKey<Schema.Literal<"off">>;
                readonly raise: Schema.optionalKey<Schema.$Record<Schema.String, Schema.Struct<{
                    readonly merge: Schema.optionalKey<Schema.$Array<Schema.String>>;
                    readonly deploy: Schema.optionalKey<Schema.$Array<Schema.String>>;
                    readonly effect: Schema.optionalKey<Schema.$Array<Schema.String>>;
                }>>>;
            }>>;
            readonly review: Schema.optionalKey<Schema.Struct<{
                readonly mechanism: Schema.optionalKey<Schema.Literals<readonly ["adversarial-review", "linear-review", "both", "none"]>>;
                readonly "one-way": Schema.optionalKey<Schema.Literals<readonly ["adversarial-review", "linear-review", "both", "none"]>>;
            }>>;
            readonly user_impact: Schema.optionalKey<Schema.Struct<{
                readonly U0: Schema.optionalKey<Schema.$Array<Schema.Literals<readonly ["revert-path", "zero-downtime", "e2e", "rollback-rehearsal"]>>>;
                readonly U1: Schema.optionalKey<Schema.$Array<Schema.Literals<readonly ["revert-path", "zero-downtime", "e2e", "rollback-rehearsal"]>>>;
                readonly U2: Schema.optionalKey<Schema.$Array<Schema.Literals<readonly ["revert-path", "zero-downtime", "e2e", "rollback-rehearsal"]>>>;
                readonly U3: Schema.optionalKey<Schema.$Array<Schema.Literals<readonly ["revert-path", "zero-downtime", "e2e", "rollback-rehearsal"]>>>;
            }>>;
            readonly close: Schema.optionalKey<Schema.$Record<Schema.String, Schema.Literals<readonly ["on", "file-only"]>>>;
            readonly ceilings: Schema.optionalKey<Schema.$Record<Schema.String, Schema.Literals<readonly ["R0", "R1", "R2"]>>>;
            readonly escalate_on: Schema.optionalKey<Schema.$Array<Schema.Literals<readonly ["one-way-door", "cross-repo-seam", "U1", "U2", "U3"]>>>;
            readonly forbid_lifts: Schema.optionalKey<Schema.$Array<Schema.String>>;
        }>>;
    }>;
    /** The bundle version the reply needs (`gatesBundleNeeds`). Absent from a server that predates it. */
    readonly bundle_version: Schema.optionalKey<Schema.Number>;
    /** The first published eris that reads `bundle_version`. Absent while none does. */
    readonly min_eris: Schema.optionalKey<Schema.String>;
    readonly bundle_sha: Schema.String;
}>;
export type GatesPolicyReply = typeof GatesPolicyReply.Type;
/** `GET /v1/gates/policy`, as a client reads it: `bundle` stays undecoded until `openGatesOrgBundle` has judged it. */
export declare const GatesPolicyWireReply: Schema.Struct<{
    readonly contract: Schema.Literal<"gates-contract/v1.5">;
    readonly bundle: Schema.Unknown;
    /** The bundle version the reply needs (`gatesBundleNeeds`). Absent from a server that predates it. */
    readonly bundle_version: Schema.optionalKey<Schema.Number>;
    /** The first published eris that reads `bundle_version`. Absent while none does. */
    readonly min_eris: Schema.optionalKey<Schema.String>;
    readonly bundle_sha: Schema.String;
}>;
export type GatesPolicyWireReply = typeof GatesPolicyWireReply.Type;
/** `GET /v1/gates/policy/resolve`: the bundle with one scope's override and the org's floor applied, decoded by the caller. */
export declare const GatesResolveReply: Schema.Struct<{
    readonly contract: Schema.Literal<"gates-contract/v1.5">;
    readonly bundle: Schema.Unknown;
    readonly bundle_sha: Schema.String;
    readonly resolution: Schema.Struct<{
        /** The scope key whose override won, or `org`. */
        readonly matched_scope: Schema.String;
        readonly mode: Schema.optionalKey<Schema.Literals<readonly ["complete", "layer"]>>;
        readonly active_posture: Schema.String;
        readonly candidates_checked: Schema.$Array<Schema.String>;
        /** The dials the org's floor holds, as paths (`gates.plan-review`). */
        readonly clamped_fields: Schema.$Array<Schema.String>;
        /** Present when the issue was in flight before the org tightened its policy: `bundle` is the policy it was working under. */
        readonly grandfathered: Schema.optionalKey<Schema.Struct<{
            /** The issue's first receipt. */
            readonly started_at: Schema.String;
            /** The policy version kept. */
            readonly version: Schema.Number;
            /** The posture an issue started now runs. */
            readonly live_posture: Schema.String;
        }>>;
    }>;
}>;
export type GatesResolveReply = typeof GatesResolveReply.Type;
/** `GET /v1/gates/settings`, as a server sends it. */
export declare const GatesSettingsReply: Schema.Struct<{
    readonly contract: Schema.Literal<"gates-contract/v1.5">;
    readonly settings: Schema.Struct<{
        readonly approval_ttl_seconds: Schema.optionalKey<Schema.Number>;
        readonly skills_repo: Schema.optionalKey<Schema.String>;
        readonly staleness: Schema.Literals<readonly ["soft", "hard"]>;
        readonly ci: Schema.Struct<{
            readonly check_profile_in_ci: Schema.Literals<readonly ["on", "off"]>;
            readonly untracked_prs: Schema.Literals<readonly ["block", "warn", "allow"]>;
            readonly bot_allowlist: Schema.$Array<Schema.String>;
        }>;
        readonly spend_cap_calls: Schema.optionalKey<Schema.Number>;
    }>;
    /** The settings version the reply needs (`gatesSettingsNeeds`). Absent from a server that predates it. */
    readonly settings_version: Schema.optionalKey<Schema.Number>;
    /** The first published eris that reads `settings_version`. Absent while none does. */
    readonly min_eris: Schema.optionalKey<Schema.String>;
    readonly bundle_sha: Schema.String;
}>;
export type GatesSettingsReply = typeof GatesSettingsReply.Type;
/** `GET /v1/gates/settings`, as a client reads it: `settings` stays undecoded until `openGatesSettings` has judged it. */
export declare const GatesSettingsWireReply: Schema.Struct<{
    readonly contract: Schema.Literal<"gates-contract/v1.5">;
    readonly settings: Schema.Unknown;
    /** The settings version the reply needs (`gatesSettingsNeeds`). Absent from a server that predates it. */
    readonly settings_version: Schema.optionalKey<Schema.Number>;
    /** The first published eris that reads `settings_version`. Absent while none does. */
    readonly min_eris: Schema.optionalKey<Schema.String>;
    readonly bundle_sha: Schema.String;
}>;
export type GatesSettingsWireReply = typeof GatesSettingsWireReply.Type;
/** Deterministic JSON: object keys sorted, `undefined` members dropped, `undefined` array slots as `null`. */
export declare function canonicalJson(value: unknown): string;
/** The 12-hex `bundle_sha`: SHA-256 over the canonical JSON of `{ bundle, settings }`, first 12 lowercase hex. */
export declare function computeGatesBundleSha(bundle: GatesOrgBundle, settings: GatesSettings): Promise<GatesBundleSha>;
/**
 * The parts of `base` that `next` changes, in bundle order: `active`, `posture <slug> added|removed|changed`,
 * `profiles`, `loop <slug> added|removed|edited`, `override <scope> added|removed|changed`, `mandated`. Key order is not a change; equal bundles answer `[]`.
 */
export declare function bundleChanges(base: GatesOrgBundle, next: GatesOrgBundle): string[];
export declare const BUNDLE_DOCTRINE_FILE = "doctrine.md";
export declare const BUNDLE_PROFILES_FILE = "profiles.yaml";
export declare const BUNDLE_LOOPS_DIR = "loops";
/** Written only when the bundle carries `overrides`; an empty map still hashes, so it is kept. */
export declare const BUNDLE_OVERRIDES_FILE = "overrides.yaml";
/** Written only when the bundle carries `mandated`, as `overrides.yaml` is. */
export declare const BUNDLE_MANDATED_FILE = "mandated.yaml";
/** The files a bundle renders to, as a refusal lists them. */
export declare const BUNDLE_FILES_TEXT = "doctrine.md, profiles.yaml, overrides.yaml, mandated.yaml, loops/<slug>.md";
/** The files a bundle is written as, by path relative to the tree. */
export declare function renderBundle(bundle: GatesOrgBundle): Record<string, string>;
/** Whether `rel` is a path a bundle renders to (`BUNDLE_FILES_TEXT`). */
export declare function isBundleFile(rel: string): boolean;
/**
 * Decode an operator-edited bundle strictly, refusing any undeclared object key in `doctrine.md`
 * posture `policy:` blocks, `overrides.yaml`, `mandated.yaml` or `profiles.yaml` profile structs (plus any `extraKeys` from a fence
 * root), returning each refused key path without echoing values.
 */
export declare function decodeOrgBundleStrict(input: unknown, extraKeys?: readonly string[]): {
    readonly ok: true;
    readonly bundle: GatesOrgBundle;
} | {
    readonly ok: false;
    readonly unsupportedKeys: readonly string[];
};
/**
 * The bundle a tree's files hold, undecoded (the caller decodes it as `GatesOrgBundle`), or the first
 * file that cannot be read as one. Each posture's policy is its fence's raw `policy:` value, so the
 * bundle decode, not the doctrine reader's wider policy Schema, decides what it holds.
 */
export declare function bundleFromFiles(files: Readonly<Record<string, string>>): {
    readonly value: unknown;
    readonly extraKeys: readonly string[];
} | {
    readonly bad: string;
};
