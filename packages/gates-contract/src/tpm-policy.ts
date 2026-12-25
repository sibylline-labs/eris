/**
 * tpm-policy.ts — the doctrine `policy.tpm` Schema: the thresholds a TPM hygiene audit reads (pulse
 * cadence, harmonize nudges, stale work, capture lookback, exempt labels), and how long a TPM session's
 * child may go without a report. Every key is optional and
 * `effectiveTpmPolicy` fills the defaults. The block sits beside the gates, sign-off and user-impact
 * floors and reaches none of them, so no value here can lower a floor. It imports nothing from
 * doctrine.ts, so the base policy can compose it.
 */

import * as Schema from "effect/Schema";
import { described, explained } from "./explain";

/** The longest any day threshold may be. */
export const TPM_DAYS_MAX = 90;
/** The largest open-children threshold. */
export const TPM_CHILDREN_MAX = 100;
/** The longest a child may go without a report: a day. */
export const TPM_STALL_MINUTES_MAX = 1440;
/** The most exempt labels, and the longest one. */
export const TPM_EXEMPT_LABELS_MAX = 50;
export const TPM_LABEL_MAX = 80;

const days = (summary: string, protects: string) =>
  Schema.Number.annotate(
    explained({
      summary: `${summary} (an integer from 1 to ${TPM_DAYS_MAX}).`,
      protects,
      raise: "Fewer days: the audit flags sooner, with more findings to clear.",
      lower: "More days: the audit flags later, and drift sits longer unseen.",
      stricter: "less",
    }),
  ).check(Schema.makeFilter((n) => Number.isInteger(n) && n >= 1 && n <= TPM_DAYS_MAX, { expected: `an integer from 1 to ${TPM_DAYS_MAX}` }));

const PulseDays = days("Days a started project or active initiative may go without a status update", "a project going quiet without anyone noticing.");
const HarmonizeDays = days("Days an open Socrates review Epic may wait before the operator is nudged to harmonize", "review Epics piling up unharmonized.");
const StaleWipDays = days("Days an in-progress issue or open pull request may sit without activity", "work stalling silently mid-flight.");
const CaptureDays = days("Days back the audit looks for completed issues missing a Socrates capture", "decisions shipping without being captured.");

const HarmonizeMinChildren = Schema.Number.annotate(
  explained({
    summary: `Open children on a review Epic that trigger a harmonize nudge at once, whatever its age (an integer from 1 to ${TPM_CHILDREN_MAX}).`,
    protects: "a review Epic growing too large to harmonize in one sitting.",
    raise: "A lower count: the operator is nudged sooner, on smaller Epics.",
    lower: "A higher count: Epics grow larger before anyone is nudged.",
    stricter: "less",
  }),
).check(Schema.makeFilter((n) => Number.isInteger(n) && n >= 1 && n <= TPM_CHILDREN_MAX, { expected: `an integer from 1 to ${TPM_CHILDREN_MAX}` }));

const ChildStallMinutes = Schema.Number.annotate(
  explained({
    summary: `Minutes a TPM session's child may work without a report before the session checks on it (an integer from 1 to ${TPM_STALL_MINUTES_MAX}).`,
    protects: "a child agent hanging without anyone being told.",
    raise: "Fewer minutes: a hang is told sooner, and a long quiet step is checked on too.",
    lower: "More minutes: a hung child sits longer before anyone is told.",
    stricter: "less",
  }),
).check(Schema.makeFilter((n) => Number.isInteger(n) && n >= 1 && n <= TPM_STALL_MINUTES_MAX, { expected: `an integer from 1 to ${TPM_STALL_MINUTES_MAX}` }));

const Label = Schema.String.annotate(described("A container label name.")).check(Schema.makeFilter((s) => s.trim().length > 0 && s.length <= TPM_LABEL_MAX, { expected: `a label name of 1 to ${TPM_LABEL_MAX} characters` }));
const ExemptLabels = Schema.Array(Label)
  .annotate(
    explained({
      summary: `Container labels exempt from pulse cadence checks (at most ${TPM_EXEMPT_LABELS_MAX}).`,
      protects: "intake or archive containers that never take status updates flooding the audit.",
      raise: "Fewer exemptions: every container is held to the pulse cadence.",
      lower: "More exemptions: labelled containers can go quiet without a finding.",
      stricter: "less",
    }),
  )
  .check(
    Schema.makeFilter((a) => a.length <= TPM_EXEMPT_LABELS_MAX && new Set(a).size === a.length, {
      expected: `at most ${TPM_EXEMPT_LABELS_MAX} distinct labels`,
    }),
  );

const EXPLAINED = explained({
  summary: "The TPM hygiene audit's thresholds (pulse cadence, harmonize nudges, stale work, capture lookback, exempt labels) and how long a TPM session's child may go without a report. It never changes a gate, a sign-off or a floor.",
  protects: "a hygiene audit running on thresholds nobody chose.",
  raise: "Tighter thresholds: more findings, raised sooner.",
  lower: "Looser thresholds: fewer findings, and drift is seen later.",
});

/** `policy.tpm`: the hygiene audit's thresholds, and a TPM session's child deadline. */
export const TpmPolicy = Schema.Struct({
  pulse_days: Schema.optionalKey(PulseDays),
  harmonize_days: Schema.optionalKey(HarmonizeDays),
  harmonize_min_children: Schema.optionalKey(HarmonizeMinChildren),
  stale_wip_days: Schema.optionalKey(StaleWipDays),
  capture_days: Schema.optionalKey(CaptureDays),
  exempt_labels: Schema.optionalKey(ExemptLabels),
  child_stall_minutes: Schema.optionalKey(ChildStallMinutes),
}).annotate(EXPLAINED);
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
export const TPM_POLICY_DEFAULTS: EffectiveTpmPolicy = Object.freeze({
  pulse_days: 7,
  harmonize_days: 3,
  harmonize_min_children: 5,
  stale_wip_days: 5,
  capture_days: 7,
  exempt_labels: Object.freeze([]) as readonly string[],
  child_stall_minutes: 45,
});

/** The posture's `tpm` block with every unset key filled from `TPM_POLICY_DEFAULTS`. */
export function effectiveTpmPolicy(policy: { readonly tpm?: TpmPolicy | undefined } | null | undefined): EffectiveTpmPolicy {
  return { ...TPM_POLICY_DEFAULTS, ...policy?.tpm };
}
