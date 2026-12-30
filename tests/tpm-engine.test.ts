/**
 * The TPM audit engine's own checks — the container, pulse, review, Socrates Epic and execution
 * checks the retired scripts never had (their cases live in tpm-parity.test.ts). Each case is one
 * snapshot on each side of a check's condition; a condition that drifts turns a case red. Also pins
 * the engine's report-level rules: family order, one finding per id and ref, and refusal past the
 * findings bound.
 */

import { describe, expect, it } from "bun:test";
import { TPM_POLICY_DEFAULTS } from "eris/gates-contract";
import { TPM_LIMITS, type TpmAuditSnapshot, type TpmIssue } from "../plugins/tpm/contract";
import { auditTpm } from "../plugins/tpm/engine";
import { fakeInitiative, fakeProject, fakeRepo, fakeSnapshot } from "../plugins/tpm/fakes";

const NOW = new Date("2026-12-14T12:00:00.000Z");
const ids = (s: TpmAuditSnapshot, policy = TPM_POLICY_DEFAULTS): string[] => {
  const out = auditTpm(s, policy, NOW);
  if (!out.ok) throw new Error("truncated");
  return out.report.findings.map((f) => `${f.id} ${f.ref}`);
};
const issue = (key: string, over: Partial<TpmIssue> = {}): TpmIssue => ({
  key,
  title: "ship it",
  url: null,
  state: { name: "Todo", type: "unstarted" },
  priority: 2,
  estimate: null,
  labels: [],
  created_at: "2026-12-01T00:00:00.000Z",
  updated_at: "2026-12-13T00:00:00.000Z",
  completed_at: null,
  parent: null,
  project_id: "project-1",
  project_name: "Example project",
  milestone: null,
  description: null,
  relations: [],
  inverse_relations: [],
  comments: [],
  ...over,
});
const fresh = { last_update_at: "2026-12-13T00:00:00.000Z", started_at: "2026-11-01T00:00:00.000Z" };
const DONE = { name: "Done", type: "completed" };

describe("container and pulse checks", () => {
  // admits: algorithmic: each container condition (all done but open, Planned with work, no priority, missing lead/summary/target) is a branch on runtime Linear state.
  it.each([
    ["container-complete-unclosed", fakeProject({ ...fresh, issues: { triage: 1, backlog: 0, unstarted: 0, started: 0, done: 3, canceled: 0 } }), true],
    ["container-complete-unclosed", fakeProject({ ...fresh, issues: { triage: 0, backlog: 0, unstarted: 1, started: 0, done: 3, canceled: 0 } }), false],
    ["container-complete-unclosed", fakeProject({ ...fresh, state: "planned", issues: { triage: 0, backlog: 0, unstarted: 0, started: 0, done: 3, canceled: 0 } }), false],
    ["container-status-work-mismatch", fakeProject({ ...fresh, state: "planned", issues: { triage: 0, backlog: 1, unstarted: 0, started: 1, done: 0, canceled: 0 } }), true],
    ["container-status-work-mismatch", fakeProject({ ...fresh, state: "planned", issues: { triage: 0, backlog: 2, unstarted: 0, started: 0, done: 0, canceled: 0 } }), false],
    ["container-no-priority", fakeProject({ ...fresh, priority: 0 }), true],
    ["container-no-priority", fakeProject({ ...fresh, state: "completed", priority: 0 }), false],
    ["container-missing-metadata", fakeProject({ ...fresh, lead_id: null }), true],
    ["container-missing-metadata", fakeProject({ ...fresh, target_date: "2026-12-01" }), true],
    ["container-missing-metadata", fakeProject({ ...fresh, target_date: "2026-12-30" }), false],
  ])("%s on %#", (id, project, expected) => {
    expect(ids(fakeSnapshot({ projects: [project] })).some((f) => f.startsWith(`${id} `))).toBe(expected);
  });

  // admits: algorithmic: pulse cadence (none, stale past pulse_days, a transition newer than the last update) and the exempt-label escape are date arithmetic no type holds.
  it.each([
    ["pulse-missing", fakeProject({ updates: 0, last_update_at: null }), true],
    ["pulse-stale", fakeProject({ ...fresh, last_update_at: "2026-12-06T00:00:00.000Z" }), true],
    ["pulse-stale", fakeProject({ ...fresh, last_update_at: "2026-12-08T00:00:00.000Z" }), false],
    ["pulse-missing-after-transition", fakeProject({ ...fresh, started_at: "2026-12-13T12:00:00.000Z" }), true],
    ["pulse-missing-after-transition", fakeProject({ state: "completed", completed_at: "2026-12-12T00:00:00.000Z", last_update_at: "2026-12-01T00:00:00.000Z" }), true],
    ["pulse-missing-after-transition", fakeProject({ state: "completed", completed_at: "2026-11-01T00:00:00.000Z", last_update_at: "2026-10-01T00:00:00.000Z" }), false],
    ["pulse-missing-after-transition", fakeProject({ ...fresh, transitions: [{ to: "paused", at: "2026-12-13T12:00:00.000Z" }] }), true],
    ["pulse-missing", fakeProject({ updates: 0, last_update_at: null, labels: ["Maintenance"] }), false],
  ])("%s on %#", (id, project, expected) => {
    const policy = { ...TPM_POLICY_DEFAULTS, exempt_labels: ["maintenance"] };
    expect(ids(fakeSnapshot({ projects: [project] }), policy).some((f) => f.startsWith(`${id} `))).toBe(expected);
  });

  // admits: algorithmic: an Active initiative is checked for pulse, priority and closure over its projects' states; a Planned one is not.
  it("checks Active initiatives", () => {
    const init = fakeInitiative({ priority: 0, updates: 0, last_update_at: null, project_ids: ["project-1"] });
    const got = ids(fakeSnapshot({ initiatives: [init], projects: [fakeProject({ ...fresh, state: "completed" })] }));
    expect(got).toEqual(expect.arrayContaining(["container-complete-unclosed Example initiative", "container-no-priority Example initiative", "pulse-missing Example initiative"]));
    expect(ids(fakeSnapshot({ initiatives: [{ ...init, status: "Planned" }], projects: [] }))).toEqual([]);
  });
});

describe("review checks", () => {
  const criteria = [{ name: "core", enabled: true, repos: ["example-org/example"] }];
  // admits: algorithmic: the review matrix (mechanism x visibility x criteria) decides each finding; a wrong branch either nags a public repo for criteria or misses a private one.
  it.each([
    [fakeRepo({ gitattributes_review: false }), null, ["review-gitattributes-missing"]],
    [fakeRepo({ review_mechanism: "none", gitattributes_review: false, review_md: false }), null, []],
    [fakeRepo({ review_md_in_sync: false }), null, ["review-md-drifted"]],
    [fakeRepo({ visibility: "public", review_mechanism: "linear-review" }), null, ["review-policy-visibility-mismatch"]],
    [fakeRepo({ review_mechanism: "linear-review" }), [], ["review-criteria-gap"]],
    [fakeRepo({ review_mechanism: "both" }), [{ ...criteria[0], enabled: false }], ["review-criteria-gap"]],
    [fakeRepo({ review_mechanism: "both" }), criteria, []],
    [fakeRepo({ review_mechanism: "both", visibility: "public" }), [], []],
  ] as const)("repo %# yields %j", (repo, crit, expected) => {
    const got = ids(fakeSnapshot({ projects: [], repos: [repo], review_criteria: crit === null ? null : [...crit] }));
    expect(got.map((f) => f.split(" ")[0])).toEqual([...expected]);
  });
});

describe("Socrates over-filing and unregistered-PRD checks", () => {
  const soc = (over: Partial<NonNullable<TpmAuditSnapshot["socrates"]>>) => ({ enrolled_project_ids: ["project-1"], epics: [], pending_candidates: 0, oldest_pending_at: null, ...over });
  const card = (key: string, pr: string): TpmIssue =>
    issue(key, { parent: "ABC-1", labels: ["Load-Bearing Decision"], description: `Body.\n\n* Kind: decision\n* Source: [github.com/o/r/pull/${pr}](<https://github.com/o/r/pull/${pr}>) · Evidence: x` });
  const overfiled = (issues: TpmIssue[]) => ids(fakeSnapshot({ projects: [fakeProject(fresh)], socrates: soc({}), issues })).filter((f) => f.startsWith("socrates-capture-overfiled"));
  const prd = { project_id: "project-1", title: "Example PRD", url: null };
  const unregistered = (issues: TpmIssue[], approved = [prd]) => ids(fakeSnapshot({ projects: [fakeProject(fresh)], socrates: soc({ approved_prds: approved }), issues })).filter((f) => f.startsWith("socrates-prd-unregistered"));

  // admits: algorithmic: the more-than-two-cards-from-one-PR threshold; three cards from one PR fire, two do not, and three cards across two PRs do not.
  it("fires on a third decision card from one PR in one Epic only", () => {
    expect(overfiled([card("A-1", "9"), card("A-2", "9"), card("A-3", "9")])).toEqual(["socrates-capture-overfiled ABC-1"]);
    expect(overfiled([card("A-1", "9"), card("A-2", "9")])).toEqual([]);
    expect(overfiled([card("A-1", "9"), card("A-2", "9"), card("A-3", "10")])).toEqual([]);
  });

  // admits: algorithmic: an Approved PRD with no `PRD authored:` issue fires and registering it clears it; no PRD read stays silent.
  it("fires for an Approved PRD with no registered issue until one is filed", () => {
    expect(unregistered([])).toEqual(["socrates-prd-unregistered Example project"]);
    expect(unregistered([issue("A-9", { title: "PRD authored: Example", labels: ["PRD"] })])).toEqual([]);
    expect(unregistered([], [])).toEqual([]);
    expect(ids(fakeSnapshot({ projects: [fakeProject(fresh)], socrates: soc({}), issues: [] })).filter((f) => f.startsWith("socrates-prd-unregistered"))).toEqual([]);
  });
});

describe("Socrates Epic checks", () => {
  const soc = (over: Partial<NonNullable<TpmAuditSnapshot["socrates"]>>) => ({ enrolled_project_ids: ["project-1"], epics: [], pending_candidates: 0, oldest_pending_at: null, ...over });
  const epic = (over: object) => ({ issue: "ABC-1", project_id: "project-1", day: "2026-12-13", open_children: 1, ...over });
  // admits: algorithmic: harmonize age and width thresholds, the empty-Epic resolve, stuck candidates and unenrolled started projects are runtime-state branches.
  it.each([
    [soc({ epics: [epic({ day: "2026-12-10" })] }), "socrates-harmonize-owed ABC-1"],
    [soc({ epics: [epic({ open_children: 5 })] }), "socrates-harmonize-owed ABC-1"],
    [soc({ epics: [epic({ open_children: 0 })] }), "socrates-epic-ready-to-resolve ABC-1"],
    [soc({ epics: [epic({ day: null, project_id: null, project: "Example project", open_children: 6 })] }), "socrates-harmonize-owed ABC-1"],
    [soc({ pending_candidates: 2, oldest_pending_at: "2026-12-14T09:00:00.000Z" }), "socrates-candidates-stuck socrates"],
    [soc({ enrolled_project_ids: [] }), "socrates-not-enrolled Example project"],
  ])("case %# raises %s", (s, expected) => {
    expect(ids(fakeSnapshot({ projects: [fakeProject(fresh)], socrates: s }))).toContain(expected);
  });

  // admits: algorithmic: a young, narrow Epic and a fresh pending candidate stay quiet; an Epic for a project outside the scope is not this audit's.
  it("stays quiet below the thresholds and outside the scope", () => {
    const s = soc({ epics: [epic({}), epic({ issue: "ABC-2", project_id: "other", open_children: 9 })], pending_candidates: 1, oldest_pending_at: "2026-12-14T11:30:00.000Z" });
    expect(ids(fakeSnapshot({ projects: [fakeProject(fresh)], socrates: s }))).toEqual([]);
  });

  // admits: algorithmic: filtering unenrolled projects against TpmProject.state for completed/canceled while keeping started/planned-with-work/paused enrolment checks and enrolled completed capture checks is runtime state-branch logic no type or lint rule holds.
  it("excludes completed and canceled projects from socrates-not-enrolled while keeping active projects and enrolled completed capture checks", () => {
    const recentDone = (key: string, project_id: string, project_name: string) =>
      issue(key, { project_id, project_name, state: DONE, completed_at: "2026-12-13T00:00:00.000Z", updated_at: "2026-12-13T00:00:00.000Z" });
    const completed = fakeProject({ ...fresh, id: "p-done", name: "Done project", state: "completed", completed_at: "2026-12-13T00:00:00.000Z" });
    const canceled = fakeProject({ ...fresh, id: "p-cancel", name: "Canceled project", state: "canceled", canceled_at: "2026-12-13T00:00:00.000Z" });
    const started = fakeProject({ ...fresh, id: "p-started", name: "Started project", state: "started" });
    const plannedWithWork = fakeProject({ ...fresh, id: "p-planned", name: "Planned project", state: "planned", issues: { triage: 0, backlog: 0, unstarted: 0, started: 1, done: 0, canceled: 0 } });
    const paused = fakeProject({ ...fresh, id: "p-paused", name: "Paused project", state: "paused" });

    const notEnrolledIds = ids(
      fakeSnapshot({
        projects: [completed, canceled, started, plannedWithWork, paused],
        socrates: soc({ enrolled_project_ids: [] }),
        issues: [
          recentDone("A-1", completed.id, completed.name),
          recentDone("A-2", canceled.id, canceled.name),
          recentDone("A-3", paused.id, paused.name),
        ],
      }),
    ).filter((f) => f.startsWith("socrates-not-enrolled "));
    expect(notEnrolledIds).toEqual([
      "socrates-not-enrolled Paused project",
      "socrates-not-enrolled Started project",
      "socrates-not-enrolled Planned project",
    ]);

    const enrolledCompleted = ids(
      fakeSnapshot({
        projects: [completed],
        socrates: soc({ enrolled_project_ids: [completed.id] }),
        issues: [recentDone("A-4", completed.id, completed.name)],
      }),
    ).filter((f) => f.startsWith("socrates-"));
    expect(enrolledCompleted).toEqual(["socrates-capture-missing A-4"]);
  });

  // admits: algorithmic: a carry-over review Epic with 0 open children whose Done child awaits a Socrates clarification answer must emit operator-harmonize (socrates-harmonize-owed), never tpm-apply (socrates-epic-ready-to-resolve), across comment order, repeated questions, replies, quotes, re-asked questions, and canceled children; observed on the finding id, bucket and evidence.
  it("routes empty review Epics with unanswered carry-over Done children to operator-harmonize instead of ready-to-resolve", () => {
    const q = { created_at: "2026-12-13T10:00:00.000Z", body: "**Socrates** · carried over, not applied. One question before this entry can be applied:\n\nHow should this be worded?" };
    const q2 = { created_at: "2026-12-14T10:00:00.000Z", body: "**Socrates** · carried over, not applied. One question before this entry can be applied:\n\nStill awaiting reply." };
    const prior = { created_at: "2026-12-12T10:00:00.000Z", body: "Clarification before carry-over." };
    const reply = { created_at: "2026-12-14T09:00:00.000Z", body: "apply as filed" };
    const quoted = { created_at: "2026-12-14T09:30:00.000Z", body: "> **Socrates** · carried over, not applied.\n\nApply as filed." };
    const run = (issues: TpmIssue[]) => {
      const out = auditTpm(fakeSnapshot({ projects: [fakeProject(fresh)], socrates: soc({ epics: [epic({ open_children: 0, day: null })] }), issues }), TPM_POLICY_DEFAULTS, NOW);
      if (!out.ok) throw new Error("truncated");
      return out.report.findings.filter((f) => f.id === "socrates-epic-ready-to-resolve" || f.id === "socrates-harmonize-owed");
    };

    const unanswered = run([issue("ABC-2", { parent: "ABC-1", state: DONE, labels: ["Load-Bearing Decision"], comments: [q2, prior, q] })]);
    expect(unanswered.map((f) => [f.id, f.bucket, f.ref])).toEqual([["socrates-harmonize-owed", "operator-harmonize", "ABC-1"]]);
    expect(unanswered[0]?.evidence).toContain("ABC-2");
    expect(unanswered[0]?.fix).toContain("ABC-2");

    const reasked = run([issue("ABC-2", { parent: "ABC-1", state: DONE, labels: ["Load-Bearing Decision"], comments: [prior, q, reply, q2] })]);
    expect(reasked.map((f) => f.id)).toEqual(["socrates-harmonize-owed"]);

    const answered = run([issue("ABC-2", { parent: "ABC-1", state: DONE, labels: ["Load-Bearing Decision"], comments: [prior, q, reply] })]);
    expect(answered.map((f) => [f.id, f.bucket])).toEqual([["socrates-epic-ready-to-resolve", "tpm-apply"]]);

    const quotedReply = run([issue("ABC-2", { parent: "ABC-1", state: DONE, labels: ["Load-Bearing Decision"], comments: [q, quoted] })]);
    expect(quotedReply.map((f) => f.id)).toEqual(["socrates-epic-ready-to-resolve"]);

    const canceledChild = run([issue("ABC-2", { parent: "ABC-1", state: { name: "Canceled", type: "canceled" }, labels: ["Load-Bearing Decision"], comments: [q] })]);
    expect(canceledChild.map((f) => f.id)).toEqual(["socrates-epic-ready-to-resolve"]);
  });
});

describe("execution checks", () => {
  // admits: algorithmic: a parent with children carrying an estimate, and an Epic held open only by Triage/Backlog stragglers, are tree branches over runtime issue rows.
  it("flags estimated parents and straggler-held Epics", () => {
    const issues = [
      issue("ABC-1", { estimate: 3, state: { name: "In Progress", type: "started" } }),
      issue("ABC-2", { parent: "ABC-1", state: DONE }),
      issue("ABC-3", { parent: "ABC-1", state: { name: "Triage", type: "triage" } }),
      issue("ABC-4", { estimate: 2 }),
      issue("ABC-5", { parent: "ABC-4" }),
      issue("ABC-6", { parent: "ABC-4", state: DONE }),
    ];
    const got = ids(fakeSnapshot({ projects: [], socrates: null, issues }));
    expect(got.filter((f) => f.startsWith("parent-") || f.startsWith("epic-"))).toEqual(["parent-has-estimate ABC-1", "epic-straggler-held ABC-1", "parent-has-estimate ABC-4"]);
  });

  // admits: a Socrates review Epic held by Backlog stragglers raising epic-straggler-held, whose fix (unparent and close) breaks Socrates auto-resolution; observed on the finding ids.
  it("leaves Socrates review Epics to the Socrates family", () => {
    const issues = [
      issue("ABC-1", { title: "Socrates review · Dec-09", labels: ["Harmonize"] }),
      issue("ABC-2", { parent: "ABC-1", state: DONE }),
      issue("ABC-3", { parent: "ABC-1" }),
    ];
    expect(ids(fakeSnapshot({ projects: [], socrates: null, issues })).filter((f) => f.startsWith("epic-"))).toEqual([]);
  });

  // admits: algorithmic: C20 flags exactly the issues whose state type is triage, with age, priority and labels in the evidence; a scope with none stays clean, whatever the state's display name.
  it("flags every Triage issue and nothing else", () => {
    const triage = (key: string, over: Partial<TpmIssue> = {}) => issue(key, { state: { name: "Triage", type: "triage" }, ...over });
    const issues = [
      triage("ABC-1", { priority: 3, labels: ["Bug", "CLI"], created_at: "2026-12-04T12:00:00.000Z", url: "https://linear.example/ABC-1" }),
      triage("ABC-2", { state: { name: "Inbox", type: "triage" }, title: "unrelated chore" }),
      issue("ABC-3", { state: { name: "Backlog", type: "backlog" } }),
      issue("ABC-4", { state: { name: "Triage review", type: "started" } }),
    ];
    const out = auditTpm(fakeSnapshot({ projects: [], socrates: null, issues }), TPM_POLICY_DEFAULTS, NOW);
    if (!out.ok) throw new Error("truncated");
    const c20 = out.report.findings.filter((f) => f.id === "triage-inbox-nonzero");
    expect(c20.map((f) => f.ref)).toEqual(["ABC-1", "ABC-2"]);
    expect(c20[0]).toMatchObject({ family: "execution", bucket: "tpm-apply", url: "https://linear.example/ABC-1" });
    expect(c20[0]?.evidence).toBe("Triage for 10.0d; P3; labels Bug, CLI");
    expect(c20[1]?.evidence).toContain("no labels");
    expect(ids(fakeSnapshot({ projects: [], socrates: null, issues: [issues[2] as TpmIssue, issues[3] as TpmIssue] }))).toEqual([]);
  });

  // admits: algorithmic: a Workbench session untouched past stale_wip_days wakes the operator; a recent one does not.
  it("flags a stale Workbench session", () => {
    const sessions = [
      { id: "s-old", role: "loop", issue: "ABC-1", cwd: "/w", updated_at: "2026-12-08T00:00:00.000Z" },
      { id: "s-new", role: "tpm", issue: null, cwd: "/w", updated_at: "2026-12-13T00:00:00.000Z" },
    ];
    expect(ids(fakeSnapshot({ projects: [], socrates: null, sessions }))).toEqual(["stale-session s-old"]);
  });
});

describe("report rules", () => {
  // admits: integration: findings arrive in family order with one row per id and ref, whatever order the checks ran; a consumer groups on that order.
  it("orders by family and dedupes", () => {
    const got = ids(fakeSnapshot({ projects: [fakeProject({ updates: 0, last_update_at: null, priority: 0 })], repos: [fakeRepo({ review_md: false })] }));
    expect(got).toEqual(["container-no-priority Example project", "pulse-missing Example project", "review-md-missing example-org/example"]);
  });

  // admits: boundary-io: past the findings bound the report is refused as truncated, never cut, so no caller prints part of an audit as the whole.
  it("refuses a report past the findings bound", () => {
    const sessions = Array.from({ length: TPM_LIMITS.sessions }, (_, n) => ({ id: `s${n}`, role: "loop", issue: null, cwd: "/w", updated_at: "2026-11-01T00:00:00.000Z" }));
    const issues = Array.from({ length: TPM_LIMITS.findings }, (_, n) => issue(`AB-${n}`, { priority: 0, title: "lint gate" }));
    const out = auditTpm(fakeSnapshot({ projects: [], socrates: null, sessions, issues }), TPM_POLICY_DEFAULTS, NOW);
    expect(out.ok).toBe(false);
  });
});

describe("narrowing the audit: --exclude-project and --skip-review-files", () => {
  const noCapture = (project_id: string, project_name: string, key: string) =>
    issue(key, { project_id, project_name, state: DONE, completed_at: "2026-12-13T00:00:00.000Z", updated_at: "2026-12-13T00:00:00.000Z" });
  const base = (): TpmAuditSnapshot =>
    fakeSnapshot({
      projects: [fakeProject({ ...fresh, id: "project-1", name: "Mine" }), fakeProject({ ...fresh, id: "project-2", name: "Other lane", priority: 0 })],
      initiatives: [fakeInitiative({ project_ids: ["project-1", "project-2"] })],
      issues: [noCapture("project-1", "Mine", "A-1"), noCapture("project-2", "Other lane", "B-2")],
      socrates: { enrolled_project_ids: ["project-1"], epics: [], pending_candidates: 0, oldest_pending_at: null },
      repos: [fakeRepo({ gitattributes_review: false, review_md: false })],
    });
  const run = (s: TpmAuditSnapshot, opts: Parameters<typeof auditTpm>[3]) => {
    const out = auditTpm(s, TPM_POLICY_DEFAULTS, NOW, opts);
    if (!out.ok) throw new Error("truncated");
    return out.report;
  };

  // admits: algorithmic: an excluded lane must vanish from every family at once (container, capture, execution) and a ref matching nothing must surface as unresolved; both are runtime joins over snapshot rows, observed in the report's findings and unresolved.
  it("drops an excluded project's findings by name or id and reports a ref that matched nothing", () => {
    const all = run(base(), {});
    expect(all.findings.some((f) => f.evidence.includes("B-2") || f.ref.includes("Other lane") || f.ref === "project-2")).toBe(true);
    const r = run(base(), { excludeProjects: ["other lane", "nope"] });
    expect(r.findings.some((f) => f.evidence.includes("B-2") || f.ref.includes("Other lane") || f.ref === "project-2")).toBe(false);
    expect(run(base(), { excludeProjects: ["project-2"] }).findings).toEqual(r.findings);
    expect(r.unresolved?.map((u) => u.ref)).toEqual(["nope"]);
  });

  // admits: algorithmic: the three git-file review checks are filtered by id after the checks run, and the other review findings must survive; observed in the report's finding ids.
  it("skips only the three git-file review findings", () => {
    const s = { ...base(), repos: [fakeRepo({ gitattributes_review: false, review_md: false, visibility: "public", review_mechanism: "linear-review" })] };
    const on = run(s, { skipReviewFiles: true }).findings.map((f) => f.id);
    const off = run(s, {}).findings.map((f) => f.id);
    expect(off).toEqual(expect.arrayContaining(["review-gitattributes-missing", "review-md-missing", "review-policy-visibility-mismatch"]));
    expect(on).toContain("review-policy-visibility-mismatch");
    expect(on).not.toContain("review-gitattributes-missing");
    expect(on).not.toContain("review-md-missing");
  });
});
