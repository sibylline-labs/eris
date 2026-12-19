/**
 * mandated.ts — the org's policy floor (`bundle.mandated`): what no posture, team, project or
 * repository override may fall below. Shape only: the gateway clamps a policy to the floor when it
 * resolves one (`GET /v1/gates/policy/resolve`), and nothing here restates how.
 */
import * as Schema from "effect/Schema";
/** The floor, by dial. An absent field mandates nothing for its dial. */
export declare const GatesMandatedFloor: Schema.Struct<{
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
}>;
export type GatesMandatedFloor = typeof GatesMandatedFloor.Type;
