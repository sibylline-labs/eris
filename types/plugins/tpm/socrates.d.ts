/**
 * socrates.ts — the Socrates family: enrolment, candidate capture on shipped issues, and review Epic
 * health. Runs only when the snapshot carries a Socrates read (`socrates` non-null).
 *
 *   socrates-not-enrolled           a started project (or a Planned one with started/done work), or a non-terminal
 *                                   project with completed shipping issues in the last `capture_days`, absent from enrolment
 *   socrates-capture-missing        an enrolled project's completed shipping issue in the window with no submitted
 *                                   candidate, no review sub-issue citing it, no clean nothing-to-capture and no launch
 *   socrates-capture-silent         `socrates-capture: launched|spawned` older than `grace_minutes` with no result after
 *   socrates-capture-suspect        a nothing-to-capture citing owned-elsewhere alongside code/test/doc paths, and no PRD id
 *   socrates-capture-overfiled      a review Epic holding more than `OVERFILED_MAX` decision cards whose Source is one PR
 *   socrates-prd-unregistered       an enrolled project with an Approved PRD and no `PRD authored:` issue
 *   socrates-harmonize-owed         an open review Epic older than `harmonize_days`, with >= `harmonize_min_children`,
 *                                   or with 0 open children while a Done child awaits a Socrates clarification answer
 *   socrates-epic-ready-to-resolve  an open review Epic with no open children and no Done child awaiting a Socrates answer
 *   socrates-candidates-stuck       pending candidates whose oldest waits past `candidate_grace_minutes`
 *   socrates-graduation-pending     a project whose work is all done that still has open Epics or missing captures
 *
 * Invariants:
 *  - capture is judged on comments in order: a submitted candidate settles it, then an unmatched
 *    nothing-to-capture at or after the launch — or within `grace_minutes` before a `## Close-out`
 *    comment carrying the launch — then the launch's grace;
 *  - an Epic is in scope when its project id or name matches a project in the snapshot, or always when
 *    the snapshot names no project.
 */
import type { TpmIssue, TpmProject, TpmReviewEpic, TpmSocrates } from "./contract";
import { type CheckResult, type TpmThresholds } from "./shared";
/** A review Epic may hold this many decision cards from one PR before it reads as over-filed. */
export declare const OVERFILED_MAX = 2;
export declare const isNonShipping: (i: TpmIssue) => boolean;
/** A Socrates review Epic: carries the `harmonize` label or a `Socrates review` title. Socrates resolves it itself. */
export declare const isReviewEpic: (i: TpmIssue) => boolean;
/** Whether a project's non-canceled work is all done, Triage / Backlog stragglers aside. */
export declare const workAllDone: (p: TpmProject) => boolean;
/** The open review Epics this audit covers. */
export declare function epicsInScope(soc: TpmSocrates, projects: readonly TpmProject[], issues: readonly TpmIssue[]): TpmReviewEpic[];
export declare function socratesChecks(input: {
    readonly socrates: TpmSocrates;
    readonly projects: readonly TpmProject[];
    readonly issues: readonly TpmIssue[];
}, nowMs: number, t: TpmThresholds): CheckResult;
