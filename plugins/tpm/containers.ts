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
import { type CheckResult, DAY_MS, dateOf, found, lower, ms, type TpmThresholds } from "./shared";
import { workAllDone } from "./socrates";

const ACTIVE_PROJECT = new Set(["planned", "started", "paused"]);
const TERMINAL_PROJECT = new Set(["completed", "canceled"]);

const exempt = (labels: readonly string[], t: TpmThresholds): boolean => {
  const ex = new Set(t.exempt_labels.map(lower));
  return labels.some((l) => ex.has(lower(l)));
};

const today = (nowMs: number): string => new Date(nowMs).toISOString().slice(0, 10);

function projects(list: readonly TpmProject[], nowMs: number, t: TpmThresholds): CheckResult {
  const out: CheckResult = { findings: [], unresolved: [] };
  const day = today(nowMs);
  for (const p of list) {
    const c = p.issues;
    const active = ACTIVE_PROJECT.has(p.state);
    if (p.state === "started" && workAllDone(p)) {
      const stragglers = c.triage + c.backlog > 0 ? `; stragglers: ${c.triage} triage, ${c.backlog} backlog` : "";
      out.findings.push(found("container-complete-unclosed", p.name, `${p.state}; ${c.done}/${c.done + c.triage + c.backlog} non-canceled issues done${stragglers}`, "route the stragglers, then mark the project Completed", p.url));
    }
    if (p.state === "planned" && c.started + c.done > 0) {
      out.findings.push(found("container-status-work-mismatch", p.name, `Planned with ${c.started} started and ${c.done} done issues`, "move the project to In Progress (started)", p.url));
    }
    if (active && p.priority === 0) out.findings.push(found("container-no-priority", p.name, `${p.state} project with no priority`, "set the project's priority", p.url));
    if (active) {
      const gaps = [...(p.lead_id === null ? ["no lead"] : []), ...(!p.has_summary ? ["no summary"] : []), ...(p.target_date !== null && p.target_date < day ? [`open past target date ${p.target_date}`] : [])];
      if (gaps.length > 0) out.findings.push(found("container-missing-metadata", p.name, `${p.state} project: ${gaps.join(", ")}`, "set a lead and a summary, or move the target date", p.url));
    }
    if (exempt(p.labels, t)) continue;
    out.findings.push(
      ...(p.state === "started" ? pulse(p.name, p.url, "started project", p.updates, p.last_update_at, transitionsOf(p), nowMs, t) : afterTransition(p.name, p.url, p.last_update_at, transitionsOf(p), nowMs, t)),
    );
  }
  return out;
}

function transitionsOf(p: TpmProject): { to: string; at: string }[] {
  if (p.transitions.length > 0) return p.transitions.map((x) => ({ to: x.to, at: x.at }));
  return [
    ...(p.started_at !== null ? [{ to: "started", at: p.started_at }] : []),
    ...(p.completed_at !== null ? [{ to: "completed", at: p.completed_at }] : []),
    ...(p.canceled_at !== null ? [{ to: "canceled", at: p.canceled_at }] : []),
  ];
}

function afterTransition(ref: string, url: string, lastUpdate: string | null, transitions: readonly { to: string; at: string }[], nowMs: number, t: TpmThresholds) {
  const recent = transitions.filter((x) => nowMs - ms(x.at) <= t.pulse_days * DAY_MS);
  const latest = recent.reduce<{ to: string; at: string } | null>((a, b) => (a === null || ms(b.at) > ms(a.at) ? b : a), null);
  if (latest === null || (lastUpdate !== null && ms(lastUpdate) >= ms(latest.at))) return [];
  return [found("pulse-missing-after-transition", ref, `moved to ${latest.to} ${dateOf(latest.at)}; latest update ${lastUpdate === null ? "none" : dateOf(lastUpdate)}`, "post a status update that says why the status changed", url)];
}

function pulse(ref: string, url: string, what: string, updates: number, lastUpdate: string | null, transitions: readonly { to: string; at: string }[], nowMs: number, t: TpmThresholds) {
  if (updates === 0 || lastUpdate === null) return [found("pulse-missing", ref, `${what} with no status update`, "post a status update (health and what changed)", url)];
  const out = [];
  if (nowMs - ms(lastUpdate) > t.pulse_days * DAY_MS) {
    out.push(found("pulse-stale", ref, `latest update ${dateOf(lastUpdate)} is ${Math.floor((nowMs - ms(lastUpdate)) / DAY_MS)}d old (limit ${t.pulse_days}d)`, "post a status update", url));
  }
  out.push(...afterTransition(ref, url, lastUpdate, transitions, nowMs, t));
  return out;
}

function initiatives(list: readonly TpmInitiative[], projectsById: ReadonlyMap<string, TpmProject>, nowMs: number, t: TpmThresholds): CheckResult {
  const out: CheckResult = { findings: [], unresolved: [] };
  const day = today(nowMs);
  for (const i of list) {
    if (i.status !== "Active") continue;
    const known = i.project_ids.map((id) => projectsById.get(id));
    if (known.length > 0 && known.every((p) => p !== undefined && TERMINAL_PROJECT.has(p.state)) && i.sub_initiative_ids.length === 0) {
      out.findings.push(found("container-complete-unclosed", i.name, `Active; all ${known.length} projects completed or canceled`, "mark the initiative Completed, or add the work still to come", i.url));
    }
    if (i.priority === 0) out.findings.push(found("container-no-priority", i.name, "Active initiative with no priority", "set the initiative's priority", i.url));
    if (i.target_date !== null && i.target_date < day) out.findings.push(found("container-missing-metadata", i.name, `Active initiative open past target date ${i.target_date}`, "move the target date or close the initiative", i.url));
    if (exempt(i.labels, t)) continue;
    const transitions = [...(i.started_at !== null ? [{ to: "Active", at: i.started_at }] : [])];
    out.findings.push(...pulse(i.name, i.url, "Active initiative", i.updates, i.last_update_at, transitions, nowMs, t));
  }
  return out;
}

export function containerChecks(input: { readonly initiatives: readonly TpmInitiative[]; readonly projects: readonly TpmProject[] }, nowMs: number, t: TpmThresholds): CheckResult {
  const byId = new Map(input.projects.map((p) => [p.id, p]));
  const a = projects(input.projects, nowMs, t);
  const b = initiatives(input.initiatives, byId, nowMs, t);
  return { findings: [...b.findings, ...a.findings], unresolved: [] };
}
