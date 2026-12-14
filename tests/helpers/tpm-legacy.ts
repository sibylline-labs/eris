/**
 * tpm-legacy.ts — maps the issue and PR rows the three retired TPM audit scripts read (an
 * `eris linear issues --include … --output json` row, a `gh pr list --json …` row) onto the audit
 * contract's `TpmIssue` / `TpmPullRequest`, so the parity suite feeds the engine the scripts' own
 * fixtures and asserts the scripts' own answers.
 */

import type { TpmIssue, TpmPullRequest } from "../../plugins/tpm/contract";
import { fakeSnapshot } from "../../plugins/tpm/fakes";

type Row = Record<string, unknown>;
const at = (v: unknown): string => new Date(String(v)).toISOString();
const rec = (v: unknown): Row | null => (typeof v === "object" && v !== null ? (v as Row) : null);
const edges = (v: unknown, keyField: "issue"): { type: string; key: string }[] =>
  Array.isArray(v) ? v.map((r: Row) => ({ type: String(r.type), key: String(r[keyField]) })) : [];

export function legacyIssue(r: Row): TpmIssue {
  const state = rec(r.state) as Row;
  const project = rec(r.project);
  const milestone = rec(r.projectMilestone);
  return {
    key: String(r.identifier),
    title: String(r.title ?? ""),
    url: typeof r.url === "string" ? r.url : null,
    state: { name: String(state.name), type: String(state.type) },
    priority: typeof r.priority === "number" ? r.priority : 0,
    estimate: typeof r.estimate === "number" ? r.estimate : null,
    labels: Array.isArray(r.labels) ? r.labels.map((l: Row) => String(l.name)) : [],
    created_at: at(r.createdAt ?? r.updatedAt ?? r.completedAt),
    updated_at: at(r.updatedAt ?? r.createdAt),
    completed_at: typeof r.completedAt === "string" ? at(r.completedAt) : null,
    parent: rec(r.parent)?.identifier !== undefined ? String((r.parent as Row).identifier) : null,
    project_id: project?.id !== undefined ? String(project.id) : null,
    project_name: project?.name !== undefined ? String(project.name) : null,
    milestone: typeof milestone?.name === "string" ? milestone.name : null,
    description: typeof r.description === "string" ? r.description : null,
    relations: edges(r.relations, "issue"),
    inverse_relations: edges(r.inverseRelations, "issue"),
    comments: Array.isArray(r.comments) ? r.comments.map((c: Row) => ({ created_at: at(c.createdAt), body: String(c.body ?? "") })) : [],
  };
}

export function legacyPr(r: Row, repo = "example/repo"): TpmPullRequest {
  return {
    repo,
    number: Number(r.number),
    url: typeof r.url === "string" ? r.url : null,
    created_at: at(r.createdAt),
    draft: r.isDraft === true,
    mergeable: typeof r.mergeable === "string" ? r.mergeable : null,
    labels: Array.isArray(r.labels) ? r.labels.map((l: Row) => String(l.name)) : [],
  };
}

/** A snapshot holding only `issues` (and optionally PRs, enrolment), with no containers, repos or Socrates read. */
export function legacySnapshot(issues: readonly Row[], over: { prs?: readonly Row[]; enrolled?: readonly string[] | null } = {}) {
  return fakeSnapshot({
    projects: [],
    issues: issues.map(legacyIssue),
    prs: (over.prs ?? []).map((p) => legacyPr(p)),
    socrates: over.enrolled === undefined || over.enrolled === null ? null : { enrolled_project_ids: [...over.enrolled], epics: [], pending_candidates: 0, oldest_pending_at: null },
  });
}
