/**
 * execution.ts — the execution family over issue rows, open PRs and local Workbench sessions:
 *
 *   parent-has-estimate   an open parent (an issue with children in the snapshot) carrying an estimate
 *   epic-straggler-held   an open parent with done children whose only open children are Triage / Backlog; a Socrates review Epic never counts
 *   stale-wip             an In Progress / In Review issue whose last qualifying comment is older than
 *                         `stale_wip_days` (no qualifying comment: its creation)
 *   stale-pr              an open PR created more than `stale_wip_days` ago (CONFLICTING and
 *                         `ready, no label` marked in the evidence)
 *   stale-session         a Workbench session untouched for more than `stale_wip_days`
 *   starvation-*          ./starvation.ts
 *
 * Invariants:
 *  - doctrine broadcasts, gate receipts and the agent-session thread marker never date activity: the
 *    broadcast rewrites `updatedAt` on every started issue, so `updated_at` is never read here for WIP;
 *  - stale issues are listed oldest first, then stale PRs oldest first, then stale sessions oldest first.
 */
import type { TpmIssue, TpmPullRequest, TpmSession } from "./contract";
import { type CheckResult, type TpmThresholds } from "./shared";
/** Whether a comment is progress, not a doctrine broadcast, a gate receipt or the thread marker. */
export declare function qualifies(body: string): boolean;
export declare function executionChecks(input: {
    readonly issues: readonly TpmIssue[];
    readonly prs: readonly TpmPullRequest[];
    readonly sessions: readonly TpmSession[];
}, nowMs: number, t: TpmThresholds): CheckResult;
