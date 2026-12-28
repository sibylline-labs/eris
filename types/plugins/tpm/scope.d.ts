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
/** The review checks whose fix is an edit to a file in the repo. */
export declare const REVIEW_FILE_CHECKS: ReadonlySet<string>;
export declare const withoutReviewFiles: (findings: readonly TpmFinding[]) => TpmFinding[];
/** The snapshot without the projects `refs` name, and the refs that named none. */
export declare function excludeProjects(snapshot: TpmAuditSnapshot, refs: readonly string[]): {
    readonly snapshot: TpmAuditSnapshot;
    readonly unmatched: TpmUnresolved[];
};
