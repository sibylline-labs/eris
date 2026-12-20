/**
 * scope.ts — the audit's two narrowing options, both pure over a decoded snapshot or a finding list:
 * `--exclude-project` removes lanes another TPM owns, `--skip-review-files` drops the findings that ask
 * for edits to git files (.gitattributes, REVIEW.md).
 *
 * Invariants:
 *  - an excluded project leaves no trace in the snapshot a check reads: not its row, its issues, its
 *    review Epics, its enrolment, nor its place in an initiative's project list;
 *  - an `--exclude-project` ref that names nothing in the snapshot is reported under `unresolved`,
 *    never silently ignored, so a typo cannot read as a clean exclusion;
 *  - a ref matches a project by id or by exact name, compared case-insensitively.
 */

import type { TpmAuditSnapshot, TpmFinding, TpmUnresolved } from "./contract";
import { lower, unresolved } from "./shared";

/** The review checks whose fix is an edit to a file in the repo. */
export const REVIEW_FILE_CHECKS: ReadonlySet<string> = new Set(["review-gitattributes-missing", "review-md-missing", "review-md-drifted"]);

export const withoutReviewFiles = (findings: readonly TpmFinding[]): TpmFinding[] => findings.filter((f) => !REVIEW_FILE_CHECKS.has(f.id));

/** The snapshot without the projects `refs` name, and the refs that named none. */
export function excludeProjects(snapshot: TpmAuditSnapshot, refs: readonly string[]): { readonly snapshot: TpmAuditSnapshot; readonly unmatched: TpmUnresolved[] } {
  if (refs.length === 0) return { snapshot, unmatched: [] };
  const wanted = refs.map(lower);
  const ids = new Set<string>();
  const names = new Set<string>();
  const hit = new Set<string>();
  const take = (id: string | null | undefined, name: string | null | undefined): void => {
    for (const w of wanted) {
      if ((id != null && lower(id) === w) || (name != null && lower(name) === w)) {
        hit.add(w);
        if (id != null) ids.add(id);
        if (name != null) names.add(lower(name));
      }
    }
  };
  for (const p of snapshot.projects) take(p.id, p.name);
  for (const i of snapshot.issues ?? []) take(i.project_id, i.project_name);
  for (const e of snapshot.socrates?.epics ?? []) take(e.project_id, e.project);

  const inProject = (id: string | null | undefined, name: string | null | undefined): boolean => (id != null && ids.has(id)) || (name != null && names.has(lower(name)));
  const out: TpmAuditSnapshot = {
    ...snapshot,
    projects: snapshot.projects.filter((p) => !inProject(p.id, p.name)),
    initiatives: snapshot.initiatives.map((i) => ({ ...i, project_ids: i.project_ids.filter((id) => !ids.has(id)) })),
    ...(snapshot.issues !== undefined ? { issues: snapshot.issues.filter((i) => !inProject(i.project_id, i.project_name)) } : {}),
    socrates:
      snapshot.socrates === null
        ? null
        : {
            ...snapshot.socrates,
            enrolled_project_ids: snapshot.socrates.enrolled_project_ids.filter((id) => !ids.has(id)),
            epics: snapshot.socrates.epics.filter((e) => !inProject(e.project_id, e.project)),
          },
  };
  const unmatched = refs.filter((r) => !hit.has(lower(r))).map((r) => unresolved(r, "project", "--exclude-project matched no project, issue or review Epic in the scope"));
  return { snapshot: out, unmatched };
}
