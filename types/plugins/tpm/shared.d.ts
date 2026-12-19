/**
 * shared.ts — what every TPM check shares: a finding builder that stamps the catalogued family and
 * bucket, the issue predicates the execution and capture checks agree on, and time arithmetic over
 * the snapshot's UTC instants.
 *
 * Invariants:
 *  - a finding's family and bucket come from `TPM_CHECKS` (or the `starvation-` rule), never from the
 *    check that raised it, so a check cannot mis-bucket a finding;
 *  - evidence and fix text are clipped to the contract's `Text` bound, so a long title never makes a
 *    report undecodable.
 */
import { type TpmCatalogedCheck, type TpmFinding, type TpmIssue, type TpmUnresolved } from "./contract";
export declare const HOUR_MS = 3600000;
export declare const DAY_MS: number;
/** The thresholds a check reads: `policy.tpm` with its defaults, plus the legacy constants it carries. */
export interface TpmThresholds {
    readonly pulse_days: number;
    readonly harmonize_days: number;
    readonly harmonize_min_children: number;
    readonly stale_wip_days: number;
    readonly capture_days: number;
    readonly exempt_labels: readonly string[];
    /** C14: how long an unblocked child of a nearly done parent may sit before it reads as idle. */
    readonly idle_hours: number;
    /** C16: how many later issues in a project make a wave that should have absorbed a Triage control. */
    readonly wave_min: number;
    /** C19: how long a launched capture may run before its silence is a finding. */
    readonly grace_minutes: number;
    /** How long a pending Socrates candidate may wait before it reads as stuck. */
    readonly candidate_grace_minutes: number;
    /** Projects about to be marked Completed (`--closing-project`), by id or name, compared case-insensitively. */
    readonly closing_projects: readonly string[];
}
export declare const LEGACY_THRESHOLDS: {
    readonly idle_hours: 48;
    readonly wave_min: 3;
    readonly grace_minutes: 15;
    readonly candidate_grace_minutes: 60;
};
/** What one check returns. */
export interface CheckResult {
    readonly findings: TpmFinding[];
    readonly unresolved: TpmUnresolved[];
}
export declare const none: () => CheckResult;
/** A finding of catalogued check `id` (or `starvation-<shape>`), its family and bucket filled from the catalogue. */
export declare function found(id: TpmCatalogedCheck | `starvation-${string}`, ref: string, evidence: string, fix: string, url?: string | null): TpmFinding;
export declare const unresolved: (ref: string, missing: string, why: string) => TpmUnresolved;
export declare const ms: (iso: string) => number;
export declare const isTerminal: (i: Pick<TpmIssue, "state">) => boolean;
export declare const isDismissed: (i: Pick<TpmIssue, "state">) => boolean;
export declare const stateName: (i: Pick<TpmIssue, "state">) => string;
export declare const lower: (s: string) => string;
/** `n` with one decimal and a unit: `6.5d`. */
export declare const daysText: (deltaMs: number) => string;
/** An instant's UTC date: `2026-12-01`. */
export declare const dateOf: (iso: string) => string;
/** The children of each issue key, in snapshot order. */
export declare function childrenOf(issues: readonly TpmIssue[]): Map<string, TpmIssue[]>;
export declare const merge: (...results: CheckResult[]) => CheckResult;
