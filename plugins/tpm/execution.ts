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
import { type CheckResult, childrenOf, DAY_MS, dateOf, daysText, found, isTerminal, merge, ms, stateName, type TpmThresholds } from "./shared";
import { isReviewEpic } from "./socrates";
import { starvationChecks } from "./starvation";

const STARTED_STATES = new Set(["in progress", "in review"]);
const IGNORED_PREFIXES = ["doctrine changed", "**gate receipt —", "+++ gate receipt"];
const THREAD_MARKER = "this thread is for an agent session with eris.";

/** Whether a comment is progress, not a doctrine broadcast, a gate receipt or the thread marker. */
export function qualifies(body: string): boolean {
  const text = body.trim().toLowerCase();
  return text !== THREAD_MARKER && !IGNORED_PREFIXES.some((p) => text.startsWith(p));
}

const lastActivity = (i: TpmIssue): string => {
  const stamps = i.comments.filter((c) => qualifies(c.body)).map((c) => c.created_at);
  return stamps.length === 0 ? i.created_at : stamps.reduce((a, b) => (ms(b) > ms(a) ? b : a));
};

function parents(issues: readonly TpmIssue[]): CheckResult {
  const out: CheckResult = { findings: [], unresolved: [] };
  const kids = childrenOf(issues);
  for (const i of issues) {
    const children = kids.get(i.key);
    if (children === undefined || isTerminal(i)) continue;
    if (i.estimate !== null) {
      out.findings.push(found("parent-has-estimate", i.key, `parent of ${children.length} sub-issue(s) carries estimate ${i.estimate}`, "set the parent's estimate to null; estimates live on its children", i.url));
    }
    const open = children.filter((c) => !isTerminal(c));
    const done = children.filter((c) => c.state.type === "completed");
    if (open.length > 0 && done.length > 0 && open.every((c) => c.state.type === "triage" || c.state.type === "backlog") && !isReviewEpic(i)) {
      out.findings.push(
        found(
          "epic-straggler-held",
          i.key,
          `${done.length} done; only open children are ${open.map((c) => `${c.key} (${c.state.name})`).join(", ")}`,
          "move each straggler to a live project or close it, then close the parent",
          i.url,
        ),
      );
    }
  }
  return out;
}

function staleWork(issues: readonly TpmIssue[], prs: readonly TpmPullRequest[], sessions: readonly TpmSession[], nowMs: number, t: TpmThresholds): CheckResult {
  const limit = t.stale_wip_days * DAY_MS;
  const wip = issues
    .filter((i) => STARTED_STATES.has(stateName(i)))
    .map((i) => ({ i, last: lastActivity(i) }))
    .filter(({ last }) => nowMs - ms(last) > limit)
    .sort((a, b) => ms(a.last) - ms(b.last))
    .map(({ i, last }) =>
      found("stale-wip", i.key, `${i.state.name}; last qualifying activity ${dateOf(last)} (${daysText(nowMs - ms(last))} ago)`, "ask the owner for a status, re-delegate, or move it out of started", i.url),
    );
  const stranded = prs
    .filter((p) => nowMs - ms(p.created_at) > limit)
    .sort((a, b) => ms(a.created_at) - ms(b.created_at))
    .map((p) => {
      const marks = [...(p.mergeable === "CONFLICTING" ? ["CONFLICTING"] : []), ...(!p.draft && p.labels.length === 0 ? ["ready, no label"] : [])];
      const extra = marks.length > 0 ? `; ${marks.join(", ")}` : "";
      return found("stale-pr", `${p.repo}#${p.number}`, `open since ${dateOf(p.created_at)} (${daysText(nowMs - ms(p.created_at))} ago)${extra}`, "merge or close it; resolve conflicts, or label it ready for the train", p.url);
    });
  const idle = sessions
    .filter((s) => nowMs - ms(s.updated_at) > limit)
    .sort((a, b) => ms(a.updated_at) - ms(b.updated_at))
    .map((s) =>
      found(
        "stale-session",
        s.id,
        `${s.role} session${s.issue !== null ? ` on ${s.issue}` : ""} untouched since ${dateOf(s.updated_at)} (${daysText(nowMs - ms(s.updated_at))} ago) in ${s.cwd}`,
        "wake the operator: resume the session, hand it back, or close it",
      ),
    );
  return { findings: [...wip, ...stranded, ...idle], unresolved: [] };
}

export function executionChecks(input: { readonly issues: readonly TpmIssue[]; readonly prs: readonly TpmPullRequest[]; readonly sessions: readonly TpmSession[] }, nowMs: number, t: TpmThresholds): CheckResult {
  return merge(parents(input.issues), starvationChecks(input.issues, nowMs, t), staleWork(input.issues, input.prs, input.sessions, nowMs, t));
}
