/**
 * starvation.ts — preventive controls left to starve, over the snapshot's issue rows. Each finding is
 * `starvation-<shape>` in the execution family:
 *
 *   blocker-cleared       a Backlog / Todo / Blocked issue whose `blocks` blockers are all terminal
 *   tail-idle             an In Progress parent >= 75 % done with an unblocked child idle past `idle_hours`
 *   deferral-untriggered  a deferred preventive control with no `revisit:` line
 *   deferral-expired      a deferred preventive control whose revisit issue is terminal or whose date passed
 *   close-guard           a Triage / deferred preventive control inside a `--closing-project`
 *   triage-unabsorbed     a Triage preventive control a later wave (>= `wave_min` issues) carved past
 *   priority-floor        an open shipping preventive control below P2 (priority 0, 3 or 4); Socrates review issues never count
 *
 * and one catalogued check beside them:
 *
 *   triage-inbox-nonzero  any open issue still in a Triage state (C20), whatever its title or labels
 *
 * Invariants:
 *  - a blocker or revisit key absent from the snapshot is listed as unresolved, never guessed terminal;
 *  - a preventive control is recognised from its title and label names only, never its description;
 *  - deferred is the state name Deprioritised / Deferred, or the milestone `v-next backlog`.
 */

import type { TpmIssue } from "./contract";
import { isNonShipping } from "./socrates";
import { type CheckResult, childrenOf, daysText, found, HOUR_MS, isDismissed, isTerminal, lower, ms, stateName, type TpmThresholds, unresolved } from "./shared";

const WAKE_STATES = new Set(["backlog", "todo", "blocked"]);
const DEFERRED_STATES = new Set(["deprioritised", "deferred"]);
const DEFERRED_MILESTONE = "v-next backlog";
const PRIORITY_FLOOR = new Set([1, 2]);
const ABSORBING_EDGES = new Set(["related", "blocks"]);
const TAIL_RATIO = 0.75;

/** The preventive-control classes: lint, type safety, security, test harness, gate enforcement, surface audit. */
const PREVENTIVE_RE = new RegExp(
  [
    "lint|oxlint|eslint|ruff|ast-grep|typecheck|\\btsc\\b|type[- ]safety|type assertion|unsafe",
    "|\\bcasts?\\b|as never|brands? (?:type|id|flow|cast)|lint-brand|security|red-team|e2e",
    "|test lane|\\btests?\\b|test harness|mutation|coverage|\\bgates?\\b|unlock|enforce|ratchet",
    "|surfaces?\\b|audit|baseline|hardening|posture",
  ].join(""),
  "i",
);
/** `revisit: KEY`, or the `[KEY](url)` form Linear writes when it links a pasted key. */
const REVISIT_RE = /^\s*revisit:\s*(?:\[([^\]\s]+)\]\([^)\s]*\)|(\S+))/im;
const KEY_RE = /^[A-Z][A-Z0-9]*-\d+$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export const isPreventive = (i: TpmIssue): boolean => PREVENTIVE_RE.test([i.title, ...i.labels].join(" "));
export const isDeferred = (i: TpmIssue): boolean => DEFERRED_STATES.has(stateName(i)) || lower(i.milestone ?? "") === DEFERRED_MILESTONE;

/** Keys of the issues that block this one (inverse `blocks` edges), self-edges dropped. */
const blockersOf = (i: TpmIssue): string[] => i.inverse_relations.filter((r) => r.type === "blocks" && r.key !== i.key).map((r) => r.key);

const edgesOf = (i: TpmIssue): Set<string> =>
  new Set([...i.relations, ...i.inverse_relations].filter((r) => ABSORBING_EDGES.has(r.type)).map((r) => r.key));

/** Whether every known blocker is terminal, and the keys missing from the snapshot. */
function blockerState(keys: readonly string[], index: ReadonlyMap<string, TpmIssue>): { allDone: boolean; missing: string[] } {
  const missing = keys.filter((k) => !index.has(k));
  const allDone = keys.every((k) => !index.has(k) || isTerminal(index.get(k) as TpmIssue));
  return { allDone, missing };
}

function c14(issues: readonly TpmIssue[], index: ReadonlyMap<string, TpmIssue>, nowMs: number, t: TpmThresholds): CheckResult {
  const out: CheckResult = { findings: [], unresolved: [] };
  for (const i of issues) {
    const keys = blockersOf(i);
    if (isTerminal(i) || keys.length === 0 || !WAKE_STATES.has(stateName(i))) continue;
    const { allDone, missing } = blockerState(keys, index);
    for (const k of missing) out.unresolved.push(unresolved(i.key, k, "blocker not in input"));
    if (allDone && missing.length === 0) {
      out.findings.push(found("starvation-blocker-cleared", i.key, `${i.state.name}; blockers ${keys.join(", ")} all terminal`, "surface at the top of the ready queue; propose a Delegate row", i.url));
    }
  }
  const idleMs = t.idle_hours * HOUR_MS;
  for (const [key, kids] of childrenOf(issues)) {
    const parent = index.get(key);
    if (parent === undefined || stateName(parent) !== "in progress") continue;
    const counted = kids.filter((k) => !isDismissed(k));
    const done = counted.filter((k) => k.state.type === "completed").length;
    if (counted.length === 0 || done / counted.length < TAIL_RATIO) continue;
    for (const kid of counted) {
      if (isTerminal(kid) || nowMs - ms(kid.updated_at) <= idleMs) continue;
      const { allDone, missing } = blockerState(blockersOf(kid), index);
      if (allDone && missing.length === 0) {
        out.findings.push(
          found(
            "starvation-tail-idle",
            parent.key,
            `${done}/${counted.length} children Done; ${kid.key} unblocked, idle since ${kid.updated_at}`,
            `surface ${kid.key} at the top of the ready queue; propose a Delegate row`,
            parent.url,
          ),
        );
      }
    }
  }
  return out;
}

type Revisit = { readonly status: "none" } | { readonly status: "expired" | "live" | "unresolved"; readonly ref: string };

function revisitOf(i: TpmIssue, index: ReadonlyMap<string, TpmIssue>, nowMs: number): Revisit {
  const m = REVISIT_RE.exec(i.description ?? "");
  if (m === null) return { status: "none" };
  const ref = (m[1] ?? (m[2] as string)).replace(/[.,;)]+$/, "");
  if (DATE_RE.test(ref)) {
    const endOfDay = Date.parse(`${ref}T00:00:00Z`) + 24 * HOUR_MS;
    if (!Number.isNaN(endOfDay)) return { status: nowMs >= endOfDay ? "expired" : "live", ref };
  }
  const key = ref.toUpperCase();
  const target = index.get(key);
  if (KEY_RE.test(key) && target !== undefined) return { status: isTerminal(target) ? "expired" : "live", ref: key };
  return { status: "unresolved", ref };
}

function c15(issues: readonly TpmIssue[], index: ReadonlyMap<string, TpmIssue>, nowMs: number, t: TpmThresholds): CheckResult {
  const out: CheckResult = { findings: [], unresolved: [] };
  const closing = new Set(t.closing_projects.map(lower));
  for (const i of issues) {
    if (isTerminal(i) || !isPreventive(i)) continue;
    const deferred = isDeferred(i);
    if (deferred) {
      const r = revisitOf(i, index, nowMs);
      if (r.status === "none") {
        out.findings.push(found("starvation-deferral-untriggered", i.key, `${i.state.name}; no revisit: line`, "add `revisit: <cutover KEY | YYYY-MM-DD>` or move back to Todo", i.url));
      } else if (r.status === "expired") {
        out.findings.push(found("starvation-deferral-expired", i.key, `${i.state.name}; revisit ${r.ref} has passed`, "re-triage now: Todo on the critical path, or a new revisit trigger", i.url));
      } else if (r.status === "unresolved") {
        out.unresolved.push(unresolved(i.key, r.ref, "revisit trigger not in input"));
      }
    }
    const inClosing = closing.has(lower(i.project_id ?? "")) || closing.has(lower(i.project_name ?? ""));
    if (inClosing && (deferred || i.state.type === "triage")) {
      out.findings.push(
        found(
          "starvation-close-guard",
          i.key,
          `${i.state.name} inside closing project ${i.project_name ?? i.project_id ?? "?"}`,
          "route it to a live project (Todo, or a deferral with revisit:) before marking the project Completed",
          i.url,
        ),
      );
    }
  }
  return out;
}

const projectKey = (i: TpmIssue): string | null => i.project_id ?? i.project_name;

function c16(issues: readonly TpmIssue[], t: TpmThresholds): CheckResult {
  const out: CheckResult = { findings: [], unresolved: [] };
  for (const i of issues) {
    if (isTerminal(i) || !isPreventive(i)) continue;
    if (!PRIORITY_FLOOR.has(i.priority) && !isNonShipping(i)) {
      out.findings.push(found("starvation-priority-floor", i.key, `P${i.priority} ${i.state.name}`, "raise to P2 and route to the cross-cutting hardening lane", i.url));
    }
    if (i.state.type !== "triage") continue;
    const created = ms(i.created_at);
    const project = projectKey(i);
    const wave = issues.filter((o) => o !== i && projectKey(o) === project && !isDismissed(o) && o.state.type !== "triage" && ms(o.created_at) > created);
    const own = edgesOf(i);
    const absorbed = wave.some((o) => own.has(o.key) || edgesOf(o).has(i.key) || o.parent === i.key || i.parent === o.key);
    if (wave.length >= t.wave_min && !absorbed) {
      out.findings.push(
        found(
          "starvation-triage-unabsorbed",
          i.key,
          `Triage since ${i.created_at}; ${wave.length} later issues carved in the project, none related`,
          "absorb it into the wave (relate or parent it) before minting new wave issues",
          i.url,
        ),
      );
    }
  }
  return out;
}

/** C20: every issue whose state type is `triage` is a finding; Triage is an inbox, so a non-empty one is never clean. */
function c20(issues: readonly TpmIssue[], nowMs: number): CheckResult {
  const out: CheckResult = { findings: [], unresolved: [] };
  for (const i of issues) {
    if (i.state.type !== "triage") continue;
    const labels = i.labels.length === 0 ? "no labels" : `labels ${i.labels.join(", ")}`;
    out.findings.push(
      found(
        "triage-inbox-nonzero",
        i.key,
        `${i.state.name} for ${daysText(nowMs - ms(i.created_at))}; P${i.priority}; ${labels}`,
        "move it out of Triage to Todo, Backlog, Deprioritised, Duplicate or Canceled, with a one-line comment saying why",
        i.url,
      ),
    );
  }
  return out;
}

/** C14, C15, C16 then C20 over `issues`, in that order; a repeated key keeps its first position and its last row. */
export function starvationChecks(issues: readonly TpmIssue[], nowMs: number, t: TpmThresholds): CheckResult {
  const index = new Map<string, TpmIssue>();
  for (const i of issues) index.set(i.key, i);
  const unique = [...index.values()];
  const a = c14(unique, index, nowMs, t);
  const b = c15(unique, index, nowMs, t);
  const c = c16(unique, t);
  const d = c20(unique, nowMs);
  return { findings: [...a.findings, ...b.findings, ...c.findings, ...d.findings], unresolved: [...a.unresolved, ...b.unresolved] };
}
