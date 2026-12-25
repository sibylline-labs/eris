/**
 * tpm-policy.ts — the doctrine `policy.tpm` Schema: the thresholds a TPM hygiene audit reads (pulse
 * cadence, harmonize nudges, stale work, capture lookback, exempt labels), and how long a TPM session's
 * child may go without a report. Every key is optional and
 * `effectiveTpmPolicy` fills the defaults. The block sits beside the gates, sign-off and user-impact
 * floors and reaches none of them, so no value here can lower a floor. It imports nothing from
 * doctrine.ts, so the base policy can compose it.
 */
import * as Schema from "effect/Schema";
/** The longest any day threshold may be. */
export declare const TPM_DAYS_MAX = 90;
/** The largest open-children threshold. */
export declare const TPM_CHILDREN_MAX = 100;
/** The longest a child may go without a report: a day. */
export declare const TPM_STALL_MINUTES_MAX = 1440;
/** The most exempt labels, and the longest one. */
export declare const TPM_EXEMPT_LABELS_MAX = 50;
export declare const TPM_LABEL_MAX = 80;
/** `policy.tpm`: the hygiene audit's thresholds, and a TPM session's child deadline. */
export declare const TpmPolicy: Schema.Struct<{
    readonly pulse_days: Schema.optionalKey<Schema.Number>;
    readonly harmonize_days: Schema.optionalKey<Schema.Number>;
    readonly harmonize_min_children: Schema.optionalKey<Schema.Number>;
    readonly stale_wip_days: Schema.optionalKey<Schema.Number>;
    readonly capture_days: Schema.optionalKey<Schema.Number>;
    readonly exempt_labels: Schema.optionalKey<Schema.$Array<Schema.String>>;
    readonly child_stall_minutes: Schema.optionalKey<Schema.Number>;
}>;
export type TpmPolicy = typeof TpmPolicy.Type;
/** Every threshold, set. */
export interface EffectiveTpmPolicy {
    readonly pulse_days: number;
    readonly harmonize_days: number;
    readonly harmonize_min_children: number;
    readonly stale_wip_days: number;
    readonly capture_days: number;
    readonly exempt_labels: readonly string[];
    readonly child_stall_minutes: number;
}
/** What an unset key means. */
export declare const TPM_POLICY_DEFAULTS: EffectiveTpmPolicy;
/** The posture's `tpm` block with every unset key filled from `TPM_POLICY_DEFAULTS`. */
export declare function effectiveTpmPolicy(policy: {
    readonly tpm?: TpmPolicy | undefined;
} | null | undefined): EffectiveTpmPolicy;
