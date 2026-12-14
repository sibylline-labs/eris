/**
 * engine.ts — `auditTpm(snapshot, policy, now)`: every check family over one decoded snapshot, as one
 * report. Pure: it reads only its arguments, so the same snapshot and instant give the same report.
 *
 * Invariants:
 *  - findings come in family order (container, pulse, socrates, review, execution), each family in its
 *    checks' own order, and a finding repeated with the same id and ref is kept once;
 *  - the Socrates family runs only when the snapshot carries a Socrates read;
 *  - a report past `TPM_LIMITS.findings` is refused (`truncated`), never cut, so a caller never prints
 *    part of an audit as the whole;
 *  - the report's `exit` is `tpmAuditExit` of what it holds.
 */

import type { EffectiveTpmPolicy } from "eris/gates-contract";
import { containerChecks } from "./containers";
import { TPM_AUDIT_VERSION, TPM_FAMILIES, TPM_LIMITS, type TpmAuditReport, type TpmAuditSnapshot, type TpmFinding, tpmAuditExit } from "./contract";
import { executionChecks } from "./execution";
import { reviewChecks } from "./review";
import { type CheckResult, LEGACY_THRESHOLDS, merge, none, type TpmThresholds } from "./shared";
import { socratesChecks } from "./socrates";

export interface AuditOptions {
  readonly strict?: boolean;
  readonly closingProjects?: readonly string[];
}

export type AuditOutcome = { readonly ok: true; readonly report: TpmAuditReport } | { readonly ok: false; readonly reason: "truncated"; readonly findings: number };

export function thresholdsOf(policy: EffectiveTpmPolicy, opts: AuditOptions = {}): TpmThresholds {
  return { ...policy, ...LEGACY_THRESHOLDS, closing_projects: opts.closingProjects ?? [] };
}

export function auditTpm(snapshot: TpmAuditSnapshot, policy: EffectiveTpmPolicy, now: Date, opts: AuditOptions = {}): AuditOutcome {
  const t = thresholdsOf(policy, opts);
  const nowMs = now.getTime();
  const issues = snapshot.issues ?? [];
  const all: CheckResult = merge(
    containerChecks(snapshot, nowMs, t),
    snapshot.socrates === null ? none() : socratesChecks({ socrates: snapshot.socrates, projects: snapshot.projects, issues }, nowMs, t),
    reviewChecks({ repos: snapshot.repos, criteria: snapshot.review_criteria ?? null }),
    executionChecks({ issues, prs: snapshot.prs ?? [], sessions: snapshot.sessions ?? [] }, nowMs, t),
  );
  const seen = new Set<string>();
  const findings: TpmFinding[] = [];
  for (const family of TPM_FAMILIES) {
    for (const f of all.findings) {
      const key = `${f.id}\u0000${f.ref}`;
      if (f.family !== family || seen.has(key)) continue;
      seen.add(key);
      findings.push(f);
    }
  }
  if (findings.length > TPM_LIMITS.findings) return { ok: false, reason: "truncated", findings: findings.length };
  const unresolved = all.unresolved.slice(0, TPM_LIMITS.unresolved);
  const base = {
    version: TPM_AUDIT_VERSION,
    taken_at: snapshot.taken_at,
    scope: snapshot.scope,
    findings,
    ...(unresolved.length > 0 ? { unresolved } : {}),
    skipped_legs: snapshot.skipped_legs,
    strict: opts.strict ?? false,
  } as const;
  return { ok: true, report: { ...base, exit: tpmAuditExit(base) } };
}
