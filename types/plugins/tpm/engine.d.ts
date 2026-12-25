/**
 * engine.ts — `auditTpm(snapshot, policy, now)`: every check family over one decoded snapshot, as one
 * report. Pure: it reads only its arguments, so the same snapshot and instant give the same report.
 *
 * Invariants:
 *  - findings come in family order (container, pulse, socrates, review, execution), each family in its
 *    checks' own order, and a finding repeated with the same id and ref is kept once;
 *  - `excludeProjects` narrows the snapshot before any check reads it; `skipReviewFiles` filters the review findings after;
 *  - the Socrates family runs only when the snapshot carries a Socrates read;
 *  - a report past `TPM_LIMITS.findings` is refused (`truncated`), never cut, so a caller never prints
 *    part of an audit as the whole;
 *  - the report's `exit` is `tpmAuditExit` of what it holds.
 */
import type { EffectiveTpmPolicy } from "../../packages/gates-contract/src/index";
import { type TpmAuditReport, type TpmAuditSnapshot } from "./contract";
import { type TpmThresholds } from "./shared";
export interface AuditOptions {
    readonly strict?: boolean;
    readonly closingProjects?: readonly string[];
    /** Projects (id or exact name) whose findings are not wanted: another TPM owns the lane. */
    readonly excludeProjects?: readonly string[];
    /** Drop the review findings whose fix edits a git file (.gitattributes, REVIEW.md). */
    readonly skipReviewFiles?: boolean;
}
export type AuditOutcome = {
    readonly ok: true;
    readonly report: TpmAuditReport;
} | {
    readonly ok: false;
    readonly reason: "truncated";
    readonly findings: number;
};
export declare function thresholdsOf(policy: EffectiveTpmPolicy, opts?: AuditOptions): TpmThresholds;
export declare function auditTpm(input: TpmAuditSnapshot, policy: EffectiveTpmPolicy, now: Date, opts?: AuditOptions): AuditOutcome;
