/**
 * containers.ts — the container and pulse families over initiatives and projects.
 *
 *   container-complete-unclosed      a started project whose non-canceled work is all done (Triage / Backlog
 *                                    stragglers aside); a Planned one reports the mismatch below instead; an Active initiative whose projects are all terminal
 *   container-status-work-mismatch   a Planned project with started or done issues
 *   container-no-priority            an active project (planned, started, paused) or Active initiative at priority 0
 *   container-missing-metadata       an active project with no lead or no summary, or an active container open past
 *                                    its target date
 *   pulse-missing                    a started project or Active initiative with no status update
 *   pulse-stale                      its latest update older than `pulse_days`
 *   pulse-missing-after-transition   a status change in the last `pulse_days` newer than the latest update
 *
 * Invariants:
 *  - a container carrying an `exempt_labels` label is never a pulse finding;
 *  - a transition is read from `transitions` when the reader decoded history, and from
 *    `started_at` / `completed_at` / `canceled_at` otherwise, so an unreadable history never silences the check.
 */
import type { TpmInitiative, TpmProject } from "./contract";
import { type CheckResult, type TpmThresholds } from "./shared";
export declare function containerChecks(input: {
    readonly initiatives: readonly TpmInitiative[];
    readonly projects: readonly TpmProject[];
}, nowMs: number, t: TpmThresholds): CheckResult;
