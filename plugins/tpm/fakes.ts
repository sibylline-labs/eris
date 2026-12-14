/**
 * fakes.ts — builders for TPM audit snapshots, findings and reports, for tests of the checks, the
 * CLI and the ACP reflexes without Linear, Socrates or a repo on disk. Each builder returns a value
 * `contract.ts` decodes unchanged; a test overrides only the fields it is about.
 *
 * Invariant: nothing outside `tests/` imports this module.
 */

import {
  TPM_AUDIT_VERSION,
  type TpmAuditReport,
  type TpmAuditSnapshot,
  type TpmFinding,
  type TpmInitiative,
  type TpmProject,
  type TpmRepo,
  tpmAuditExit,
} from "./contract";

const AT = "2026-12-01T09:00:00.000Z";

export function fakeInitiative(over: Partial<TpmInitiative> = {}): TpmInitiative {
  return {
    id: "initiative-1",
    name: "Example initiative",
    url: "https://linear.example/initiative/example",
    status: "Active",
    priority: 2,
    health: "onTrack",
    target_date: null,
    started_at: AT,
    completed_at: null,
    health_updated_at: AT,
    last_update_at: AT,
    updates: 1,
    project_ids: ["project-1"],
    sub_initiative_ids: [],
    labels: [],
    ...over,
  };
}

export function fakeProject(over: Partial<TpmProject> = {}): TpmProject {
  return {
    id: "project-1",
    name: "Example project",
    url: "https://linear.example/project/example",
    state: "started",
    priority: 2,
    progress: 0.5,
    lead_id: "user-1",
    has_summary: true,
    target_date: null,
    started_at: AT,
    completed_at: null,
    canceled_at: null,
    health_updated_at: AT,
    last_update_at: AT,
    updates: 1,
    transitions: [],
    initiative_ids: ["initiative-1"],
    labels: [],
    issues: { triage: 0, backlog: 1, unstarted: 1, started: 1, done: 1, canceled: 0 },
    ...over,
  };
}

export function fakeRepo(over: Partial<TpmRepo> = {}): TpmRepo {
  return {
    path: "/work/example",
    origin: "example-org/example",
    visibility: "private",
    review_mechanism: "adversarial-review",
    gitattributes_review: true,
    review_md: true,
    review_md_in_sync: true,
    ...over,
  };
}

export function fakeSnapshot(over: Partial<TpmAuditSnapshot> = {}): TpmAuditSnapshot {
  return {
    version: TPM_AUDIT_VERSION,
    taken_at: AT,
    scope: { kind: "project", ref: "project-1" },
    initiatives: [],
    projects: [fakeProject()],
    repos: [],
    socrates: { enrolled_project_ids: ["project-1"], epics: [], pending_candidates: 0, oldest_pending_at: null },
    skipped_legs: [],
    ...over,
  };
}

export function fakeFinding(over: Partial<TpmFinding> = {}): TpmFinding {
  return {
    id: "pulse-missing",
    family: "pulse",
    bucket: "tpm-apply",
    ref: "project-1",
    evidence: "started project with no status update",
    fix: "post a project update",
    ...over,
  };
}

/** A report whose `exit` is derived from its findings, skipped legs and strictness unless overridden. */
export function fakeReport(over: Partial<Omit<TpmAuditReport, "exit">> = {}): TpmAuditReport {
  const base = { version: TPM_AUDIT_VERSION, taken_at: AT, scope: { kind: "project", ref: "project-1" }, findings: [], skipped_legs: [], strict: false, ...over } as const;
  return { ...base, exit: tpmAuditExit(base) };
}
