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
import { type CheckResult, DAY_MS, dateOf, found, lower, ms, type TpmThresholds } from "./shared";

const NON_SHIPPING_LABELS = new Set(["epic", "harmonize", "load-bearing decision", "key assumption", "retro finding", "practice", "conflict", "prd", "1-pager", "canon", "supersession"]);
const REVIEW_LABELS = new Set([...NON_SHIPPING_LABELS].filter((l) => l !== "epic"));
const SUBMITTED_RE = /\bcand_[0-9A-Z]{20,}\b|(?:already\s+)?submitted:\s*cand_/i;
const LAUNCH_RE = /socrates-capture:\s*(?:launched|spawned)/i;
const CLOSEOUT_RE = /^## Close-out\b/m;
const NOTHING_RE = /\bnothing to capture\b/i;
const OWNED_ELSEWHERE_RE = /\b(?:owning_layer|owned-elsewhere)\b/i;
const CODE_TEST_DOC_RE = /(?:\b(?:tests?|src|docs)\/|\.test\.)/i;
const PRD_ID_RE = /\bPRD-[A-Z0-9]+(?:-[A-Z0-9]+)*\b/;
const SOURCE_PR_RE = /^\s*[*-]\s*Source:.*?(github\.com\/[^/\s)\]>]+\/[^/\s)\]>]+\/pull\/\d+)/im;
const PRD_AUTHORED_PREFIX = "prd authored:";
/** A review Epic may hold this many decision cards from one PR before it reads as over-filed. */
export const OVERFILED_MAX = 2;
const SKIPPED_ROW_RE = /\|\s*socrates\s*\|\s*(n\/a|held|fault|started)\s*\|\s*([^|\n]+)/i;
const CARRIED_OVER_RE = /^\*\*Socrates\*\*\s*·\s*carried over, not applied\b/i;
const ISSUE_KEY_RE = /\b[A-Z]{2,}-\d+\b/g;

const labelsOf = (i: TpmIssue): Set<string> => new Set(i.labels.map(lower));
export const isNonShipping = (i: TpmIssue): boolean => [...labelsOf(i)].some((l) => NON_SHIPPING_LABELS.has(l)) || lower(i.title).startsWith("[epic]") || lower(i.title).startsWith("socrates review");

/** A Socrates review Epic: carries the `harmonize` label or a `Socrates review` title. Socrates resolves it itself. */
export const isReviewEpic = (i: TpmIssue): boolean => labelsOf(i).has("harmonize") || lower(i.title).startsWith("socrates review");

/** Issue keys cited in the descriptions of Socrates review sub-issues in the snapshot. */
function citedByReviews(issues: readonly TpmIssue[]): Set<string> {
  const cited = new Set<string>();
  for (const i of issues) {
    if (![...labelsOf(i)].some((l) => REVIEW_LABELS.has(l))) continue;
    for (const k of (i.description ?? "").match(ISSUE_KEY_RE) ?? []) cited.add(k);
  }
  return cited;
}

const age = (deltaMs: number): string => {
  const mins = Math.floor(deltaMs / 60_000);
  return mins < 60 ? `${mins}m` : `${(deltaMs / 3_600_000).toFixed(1)}h`;
};

/** The legacy capture audit over issue rows: unenrolled projects with recent shipped work, then per-issue capture state. */
function capture(issues: readonly TpmIssue[], enrolled: ReadonlySet<string>, nowMs: number, t: TpmThresholds) {
  const window = t.capture_days * DAY_MS;
  const grace = t.grace_minutes * 60_000;
  const cited = citedByReviews(issues);
  const unenrolled = new Map<string, { name: string; keys: string[] }>();
  const perIssue = [];
  for (const i of issues) {
    if (isNonShipping(i) || i.state.type !== "completed") continue;
    const completed = i.completed_at ?? i.updated_at;
    if (nowMs - ms(completed) > window || i.project_id === null) continue;
    if (!enrolled.has(i.project_id)) {
      const entry = unenrolled.get(i.project_id) ?? { name: i.project_name ?? i.project_id, keys: [] };
      entry.keys.push(i.key);
      unenrolled.set(i.project_id, entry);
      continue;
    }
    if (cited.has(i.key)) continue;
    const comments = [...i.comments].sort((a, b) => ms(a.created_at) - ms(b.created_at));
    let launchAt: number | null = null;
    let pendingNothing: { at: number; body: string } | null = null;
    let lastSettlingNothing: { at: number; body: string } | null = null;
    let skipped: string | null = null;
    let submitted = false;
    for (const c of comments) {
      if (SUBMITTED_RE.test(c.body)) {
        submitted = true;
        break;
      }
      const at = ms(c.created_at);
      if (LAUNCH_RE.test(c.body)) {
        // Post-merge close-out posts its `## Close-out` row after spawning capture and running later
        // steps, so a fast session's unmatched `nothing to capture` can land just before it.
        if (CLOSEOUT_RE.test(c.body) && pendingNothing !== null && at - pendingNothing.at <= grace) {
          launchAt = null;
          lastSettlingNothing = pendingNothing;
          pendingNothing = null;
        } else {
          launchAt = at;
          pendingNothing = null;
          lastSettlingNothing = null;
        }
      }
      if (NOTHING_RE.test(c.body)) {
        if (launchAt !== null) {
          launchAt = null;
          lastSettlingNothing = { at, body: c.body };
          pendingNothing = null;
        } else {
          pendingNothing = { at, body: c.body };
          lastSettlingNothing = { at, body: c.body };
        }
      }
      const row = SKIPPED_ROW_RE.exec(c.body);
      if (row !== null) skipped = `${(row[1] as string).trim()}: ${(row[2] as string).trim().slice(0, 120)}`;
    }
    if (submitted) continue;
    if (launchAt !== null) {
      if (nowMs - launchAt > grace) {
        perIssue.push(
          found("socrates-capture-silent", i.key, `socrates-capture launched ${new Date(launchAt).toISOString()} (${age(nowMs - launchAt)} ago) with no capture result comment`, `inspect the launched capture session or run socrates-capture for ${i.key}`, i.url),
        );
      }
      continue;
    }
    if (lastSettlingNothing !== null) {
      if (OWNED_ELSEWHERE_RE.test(lastSettlingNothing.body) && CODE_TEST_DOC_RE.test(lastSettlingNothing.body) && !PRD_ID_RE.test(lastSettlingNothing.body)) {
        perIssue.push(
          found(
            "socrates-capture-suspect",
            i.key,
            "socrates-capture returned nothing to capture citing owned-elsewhere with code/test/doc paths",
            `spot-check ${i.key} PR decisions and re-run socrates-capture under updated owning_layer guidance if real decisions were dropped`,
            i.url,
          ),
        );
      }
      continue;
    }
    const evidence = skipped !== null ? `completed ${dateOf(completed)}; close-out socrates row ${skipped}` : `completed ${dateOf(completed)}; no Socrates capture comment, review sub-issue, or launch recorded`;
    perIssue.push(found("socrates-capture-missing", i.key, evidence, `launch socrates-capture for ${i.key} (covering all merged PRs on the issue)`, i.url));
  }
  perIssue.sort((a, b) => (a.ref < b.ref ? -1 : a.ref > b.ref ? 1 : 0));
  return { unenrolled, perIssue };
}

/** Epics with more than `OVERFILED_MAX` Load-Bearing Decision cards that cite one PR as their Source. */
function overfiledEpics(issues: readonly TpmIssue[]) {
  const byEpicPr = new Map<string, { epic: string; pr: string; keys: string[] }>();
  for (const i of issues) {
    if (i.parent === null || !labelsOf(i).has("load-bearing decision")) continue;
    const pr = SOURCE_PR_RE.exec(i.description ?? "")?.[1];
    if (pr === undefined) continue;
    const id = `${i.parent} ${pr}`;
    const entry = byEpicPr.get(id) ?? { epic: i.parent, pr, keys: [] };
    entry.keys.push(i.key);
    byEpicPr.set(id, entry);
  }
  return [...byEpicPr.values()]
    .filter((e) => e.keys.length > OVERFILED_MAX)
    .sort((a, b) => (a.epic + a.pr < b.epic + b.pr ? -1 : 1))
    .map((e) => found("socrates-capture-overfiled", e.epic, `${e.keys.length} decision cards cite ${e.pr} as their Source (limit ${OVERFILED_MAX})`, `check the PRD is registered (\`eris socrates submit --kind prd\`) and re-read the capture brief; fold or cancel the cards that restate the PRD`));
}

/** Enrolled projects whose Approved PRD has no `PRD authored:` issue. Silent when the reader found no PRD documents. */
function unregisteredPrds(soc: TpmSocrates, projects: readonly TpmProject[], issues: readonly TpmIssue[]) {
  const enrolled = new Set(soc.enrolled_project_ids);
  const registered = new Set(issues.filter((i) => lower(i.title).startsWith(PRD_AUTHORED_PREFIX)).map((i) => i.project_id));
  const out = [];
  for (const prd of soc.approved_prds ?? []) {
    if (!enrolled.has(prd.project_id) || registered.has(prd.project_id)) continue;
    const name = projects.find((p) => p.id === prd.project_id)?.name ?? prd.project_id;
    out.push(found("socrates-prd-unregistered", name, `Approved PRD '${prd.title}' has no 'PRD authored:' issue in the project`, "file it once with `eris socrates submit --kind prd`", prd.url ?? undefined));
  }
  return out;
}

const isTerminalProject = (p: TpmProject): boolean => p.state === "completed" || p.state === "canceled";
const isActiveProject = (p: TpmProject): boolean => p.state === "started" || (p.state === "planned" && p.issues.started + p.issues.done > 0);

/** Whether a project's non-canceled work is all done, Triage / Backlog stragglers aside. */
export const workAllDone = (p: TpmProject): boolean => p.issues.done > 0 && p.issues.unstarted === 0 && p.issues.started === 0;

/** The open review Epics this audit covers. */
export function epicsInScope(soc: TpmSocrates, projects: readonly TpmProject[], issues: readonly TpmIssue[]): TpmReviewEpic[] {
  const ids = new Set<string>(projects.map((p) => p.id));
  const names = new Set<string>(projects.map((p) => lower(p.name)));
  for (const i of issues) {
    if (i.project_id !== null) ids.add(i.project_id);
    if (i.project_name !== null) names.add(lower(i.project_name));
  }
  if (ids.size === 0 && names.size === 0) return [...soc.epics];
  return soc.epics.filter((e) => (e.project_id !== null && ids.has(e.project_id)) || (e.project != null && (names.has(lower(e.project)) || ids.has(e.project))));
}

const epicMatches = (e: TpmReviewEpic, p: TpmProject): boolean => e.project_id === p.id || (e.project != null && (lower(e.project) === lower(p.name) || e.project === p.id));

/** Completed children of `epicKey` whose latest chronological comment is an unanswered Socrates carry-over question. */
function awaitingClarification(issues: readonly TpmIssue[], epicKey: string): TpmIssue[] {
  const out: TpmIssue[] = [];
  for (const i of issues) {
    if (i.parent !== epicKey || i.state.type !== "completed" || i.comments.length === 0) continue;
    const last = [...i.comments].sort((a, b) => ms(a.created_at) - ms(b.created_at))[i.comments.length - 1]!;
    if (CARRIED_OVER_RE.test(last.body.trim())) out.push(i);
  }
  return out.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
}

export function socratesChecks(input: { readonly socrates: TpmSocrates; readonly projects: readonly TpmProject[]; readonly issues: readonly TpmIssue[] }, nowMs: number, t: TpmThresholds): CheckResult {
  const { socrates: soc, projects, issues } = input;
  const enrolled = new Set(soc.enrolled_project_ids);
  const projectsById = new Map(projects.map((p) => [p.id, p]));
  const { unenrolled, perIssue } = capture(issues, enrolled, nowMs, t);

  const notEnrolled = [];
  const seen = new Set<string>();
  for (const [pid, { name, keys }] of [...unenrolled].sort((a, b) => (lower(a[1].name) < lower(b[1].name) ? -1 : lower(a[1].name) > lower(b[1].name) ? 1 : 0))) {
    const project = projectsById.get(pid);
    if (project !== undefined && isTerminalProject(project)) continue;
    seen.add(pid);
    const sorted = [...keys].sort();
    const extra = sorted.length > 5 ? ` (+${sorted.length - 5} more)` : "";
    notEnrolled.push(
      found(
        "socrates-not-enrolled",
        name,
        `${keys.length} completed shipping issue(s) in last ${t.capture_days}d (${sorted.slice(0, 5).join(", ")}${extra}); project ${pid} not in eris socrates settings enrolment`,
        `ask the operator to enrol '${name}' via \`eris socrates enrol\``,
        project?.url,
      ),
    );
  }
  for (const p of projects) {
    if (seen.has(p.id) || enrolled.has(p.id) || !isActiveProject(p)) continue;
    notEnrolled.push(found("socrates-not-enrolled", p.name, `${p.state} project with ${p.issues.started} started / ${p.issues.done} done issues; project ${p.id} not in eris socrates settings enrolment`, `ask the operator to enrol '${p.name}' via \`eris socrates enrol\``, p.url));
  }

  const epics = epicsInScope(soc, projects, issues);
  const epicFindings = [];
  for (const e of epics) {
    if (e.open_children === 0) {
      const awaiting = awaitingClarification(issues, e.issue);
      if (awaiting.length > 0) {
        const keys = awaiting.map((i) => i.key);
        const more = keys.length > 5 ? ` (+${keys.length - 5} more)` : "";
        const listed = `${keys.slice(0, 5).join(", ")}${more}`;
        const noun = keys.length === 1 ? "1 Done child awaits" : `${keys.length} Done children await`;
        epicFindings.push(
          found(
            "socrates-harmonize-owed",
            e.issue,
            `review Epic${e.project != null ? ` for ${e.project}` : ""}: ${noun} a Socrates clarification answer (${listed})`,
            `answer the Socrates question on ${listed}, then close ${e.issue}`,
          ),
        );
        continue;
      }
      epicFindings.push(found("socrates-epic-ready-to-resolve", e.issue, `review Epic${e.project != null ? ` for ${e.project}` : ""} has 0 open children`, `resolve it: \`eris socrates resolve\` on ${e.issue}`));
      continue;
    }
    const ageDays = e.day === null ? null : (nowMs - Date.parse(`${e.day}T00:00:00Z`)) / DAY_MS;
    const old = ageDays !== null && ageDays > t.harmonize_days;
    const wide = e.open_children >= t.harmonize_min_children;
    if (old || wide) {
      const why = [...(old ? [`opened ${e.day} (${Math.floor(ageDays as number)}d ago)`] : []), ...(wide ? [`${e.open_children} open children`] : [])].join("; ");
      epicFindings.push(found("socrates-harmonize-owed", e.issue, `review Epic${e.project != null ? ` for ${e.project}` : ""}: ${why}`, `harmonize ${e.issue}: answer or resolve its open children`));
    }
  }

  const overfiled = overfiledEpics(issues);
  const unregistered = unregisteredPrds(soc, projects, issues);

  const stuck = [];
  if (soc.pending_candidates > 0 && soc.oldest_pending_at !== null && nowMs - ms(soc.oldest_pending_at) > t.candidate_grace_minutes * 60_000) {
    stuck.push(found("socrates-candidates-stuck", "socrates", `${soc.pending_candidates} candidate(s) pending; oldest since ${soc.oldest_pending_at}`, "check `eris socrates settings` health (stuck writes, webhook delivery) and re-run classification"));
  }

  const graduation = [];
  const missingKeys = new Set(perIssue.filter((f) => f.id === "socrates-capture-missing").map((f) => f.ref));
  for (const p of projects) {
    if (isTerminalProject(p) || !workAllDone(p) || !enrolled.has(p.id)) continue;
    const open = epics.filter((e) => epicMatches(e, p));
    const missing = issues.filter((i) => i.project_id === p.id && missingKeys.has(i.key)).length;
    if (open.length > 0 || missing > 0) {
      graduation.push(found("socrates-graduation-pending", p.name, `work all done; ${open.length} open review Epic(s), ${missing} missing capture(s)`, "harmonize its Epics and capture its shipped issues, then review its project LBDs for graduation before closing", p.url));
    }
  }

  return { findings: [...notEnrolled, ...perIssue, ...overfiled, ...unregistered, ...epicFindings, ...stuck, ...graduation], unresolved: [] };
}
