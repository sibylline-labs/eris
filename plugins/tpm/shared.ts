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

import { TPM_CHECKS, TPM_LIMITS, type TpmCatalogedCheck, type TpmFinding, type TpmIssue, type TpmUnresolved } from "./contract";

export const HOUR_MS = 3_600_000;
export const DAY_MS = 24 * HOUR_MS;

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

export const LEGACY_THRESHOLDS = { idle_hours: 48, wave_min: 3, grace_minutes: 15, candidate_grace_minutes: 60 } as const;

/** What one check returns. */
export interface CheckResult {
  readonly findings: TpmFinding[];
  readonly unresolved: TpmUnresolved[];
}

export const none = (): CheckResult => ({ findings: [], unresolved: [] });

const clip = (s: string): string => {
  const t = s.trim() === "" ? "-" : s;
  return t.length <= TPM_LIMITS.text ? t : `${t.slice(0, TPM_LIMITS.text - 1)}…`;
};

/** A finding of catalogued check `id` (or `starvation-<shape>`), its family and bucket filled from the catalogue. */
export function found(id: TpmCatalogedCheck | `starvation-${string}`, ref: string, evidence: string, fix: string, url?: string | null): TpmFinding {
  const entry = Object.hasOwn(TPM_CHECKS, id) ? TPM_CHECKS[id as TpmCatalogedCheck] : { family: "execution", bucket: "tpm-apply" } as const;
  return { id, family: entry.family, bucket: entry.bucket, ref: clip(ref), evidence: clip(evidence), fix: clip(fix), ...(url ? { url: clip(url) } : {}) };
}

export const unresolved = (ref: string, missing: string, why: string): TpmUnresolved => ({ ref: clip(ref), missing: clip(missing), why: clip(why) });

export const ms = (iso: string): number => Date.parse(iso);

/** Linear's terminal state types. */
const TERMINAL = new Set(["completed", "canceled", "duplicate"]);
/** State types that leave a ratio's denominator. */
const DISMISSED = new Set(["canceled", "duplicate"]);

export const isTerminal = (i: Pick<TpmIssue, "state">): boolean => TERMINAL.has(i.state.type);
export const isDismissed = (i: Pick<TpmIssue, "state">): boolean => DISMISSED.has(i.state.type);
export const stateName = (i: Pick<TpmIssue, "state">): string => i.state.name.trim().toLowerCase();
export const lower = (s: string): string => s.trim().toLowerCase();

/** `n` with one decimal and a unit: `6.5d`. */
export const daysText = (deltaMs: number): string => `${(deltaMs / DAY_MS).toFixed(1)}d`;

/** An instant's UTC date: `2026-12-01`. */
export const dateOf = (iso: string): string => iso.slice(0, 10);

/** The children of each issue key, in snapshot order. */
export function childrenOf(issues: readonly TpmIssue[]): Map<string, TpmIssue[]> {
  const out = new Map<string, TpmIssue[]>();
  for (const i of issues) {
    if (i.parent === null) continue;
    const list = out.get(i.parent) ?? [];
    list.push(i);
    out.set(i.parent, list);
  }
  return out;
}

export const merge = (...results: CheckResult[]): CheckResult => ({ findings: results.flatMap((r) => r.findings), unresolved: results.flatMap((r) => r.unresolved) });
