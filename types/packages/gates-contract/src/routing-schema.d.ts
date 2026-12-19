/**
 * routing-schema.ts — the doctrine `policy.routing` and `policy.review` Schemas, with their
 * explanations. The funnels that read them live in routing.ts; this module imports nothing from
 * doctrine.ts, so the base policy can compose these fields.
 */
import * as Schema from "effect/Schema";
/** The three roles a session can run as. */
export declare const ACP_ROLES: readonly ["tpm", "loop", "review"];
export type AcpRole = (typeof ACP_ROLES)[number];
/** The runtimes a session can run on. */
export declare const ROUTING_RUNTIMES: readonly ["claude", "opencode"];
export type RoutingRuntime = (typeof ROUTING_RUNTIMES)[number];
/** Reasoning effort, weakest first. */
export declare const ROUTING_EFFORTS: readonly ["low", "medium", "high", "xhigh", "max"];
export type RoutingEffort = (typeof ROUTING_EFFORTS)[number];
/** The work profiles routing chooses between, lightest first. */
export declare const ROUTING_PROFILES: readonly ["spine", "deep"];
export type RoutingProfile = (typeof ROUTING_PROFILES)[number];
/** How a pull request is reviewed. `both` runs the two reviews; `none` runs no review. */
export declare const REVIEW_MECHANISMS: readonly ["adversarial-review", "linear-review", "both", "none"];
export type ReviewMechanism = (typeof REVIEW_MECHANISMS)[number];
/** The review an unset policy and a floor fall back to. */
export declare const DEFAULT_REVIEW_MECHANISM: ReviewMechanism;
/** The gate the adversarial review records under. */
export declare const ADVERSARIAL_REVIEW_GATE = "adversarial-review";
/** The longest model id a policy or override names (the Workbench catalogue caps ids at 256). */
export declare const ROUTING_MODEL_MAX = 256;
/** The longest override text the parser reads; anything after it is ignored. */
export declare const ROUTING_OVERRIDE_TEXT_MAX = 4096;
export declare const RoutingRuntimeSchema: Schema.Literals<readonly ["claude", "opencode"]>;
export declare const RoutingEffortSchema: Schema.Literals<readonly ["low", "medium", "high", "xhigh", "max"]>;
export declare const ReviewMechanismSchema: Schema.Literals<readonly ["adversarial-review", "linear-review", "both", "none"]>;
export declare const RoleRouting: Schema.Struct<{
    readonly runtime: Schema.optionalKey<Schema.Literals<readonly ["claude", "opencode"]>>;
    readonly model: Schema.optionalKey<Schema.String>;
    readonly effort: Schema.optionalKey<Schema.Literals<readonly ["low", "medium", "high", "xhigh", "max"]>>;
}>;
export type RoleRouting = typeof RoleRouting.Type;
/** `policy.routing`: the posture's runtime, model and effort defaults, and per-role entries. */
export declare const RoutingPolicy: Schema.Struct<{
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
}>;
export type RoutingPolicy = typeof RoutingPolicy.Type;
/** `policy.review`: the default review mechanism and the one for one-way doors. */
export declare const ReviewPolicy: Schema.Struct<{
    readonly mechanism: Schema.optionalKey<Schema.Literals<readonly ["adversarial-review", "linear-review", "both", "none"]>>;
    readonly "one-way": Schema.optionalKey<Schema.Literals<readonly ["adversarial-review", "linear-review", "both", "none"]>>;
}>;
export type ReviewPolicy = typeof ReviewPolicy.Type;
/** What `parseRoutingOverride` may return: every field in range, so a parsed sentence can never carry a value the policy Schema refuses. */
export declare const RoutingOverrideSchema: Schema.Struct<{
    readonly runtime: Schema.optionalKey<Schema.Literals<readonly ["claude", "opencode"]>>;
    readonly model: Schema.optionalKey<Schema.String>;
    readonly effort: Schema.optionalKey<Schema.Literals<readonly ["low", "medium", "high", "xhigh", "max"]>>;
    readonly profile: Schema.optionalKey<Schema.Literals<readonly ["spine", "deep"]>>;
    readonly review: Schema.optionalKey<Schema.Literals<readonly ["adversarial-review", "linear-review", "both", "none"]>>;
    readonly selfSignoff: Schema.optionalKey<Schema.Boolean>;
    readonly waive: Schema.optionalKey<Schema.$Array<Schema.Literals<readonly ["revert-path", "zero-downtime", "e2e", "rollback-rehearsal"]>>>;
}>;
