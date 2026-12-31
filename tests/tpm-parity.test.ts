/**
 * Parity with the three standalone TPM audit scripts `eris tpm audit` replaces: the starvation sweep
 * (blocked-but-cleared, idle tails, deferrals, close guards, unabsorbed triage, priority floors), the
 * stale-WIP / stranded-PR sweep and the Socrates capture audit. Every case the scripts' own suites
 * asserted is asserted here over the same rows (keys and names rewritten for this tree), through the
 * engine the CLI runs. A finding the scripts raised that the engine drops, or one they stayed quiet on
 * that it raises, turns this red.
 */

import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { TPM_POLICY_DEFAULTS } from "eris/gates-contract";
import type { TpmAuditReport } from "../plugins/tpm/contract";
import { type AuditOptions, auditTpm } from "../plugins/tpm/engine";
import { fakeProject, fakeSnapshot } from "../plugins/tpm/fakes";
import { legacyIssue, legacyPr, legacySnapshot } from "./helpers/tpm-legacy";

type Row = Record<string, unknown>;

function run(snapshot: ReturnType<typeof fakeSnapshot>, now: string, opts: AuditOptions = {}, policy = TPM_POLICY_DEFAULTS): TpmAuditReport {
  const out = auditTpm(snapshot, policy, new Date(now), opts);
  if (!out.ok) throw new Error("truncated");
  return out.report;
}
const pairs = (r: TpmAuditReport, prefix: string): [string, string][] => r.findings.filter((f) => f.id.startsWith(prefix)).map((f) => [f.ref, f.id.replace(/^starvation-/, "")]);
const pairSet = (r: TpmAuditReport, prefix: string): Set<string> => new Set(pairs(r, prefix).map(([ref, shape]) => `${ref} ${shape}`));

// --- starvation -----------------------------------------------------------------------------------

const RETRO = JSON.parse(readFileSync(join(import.meta.dir, "fixtures/tpm/starvation-retro.json"), "utf8")).issues as Row[];
const RETRO_NOW = "2026-11-28T18:00:00Z";

function sIssue(key: string, state: string, type: string, kw: Row = {}): Row {
  return {
    identifier: key,
    title: kw.title ?? "core: lint gate",
    state: { name: state, type },
    priority: kw.priority ?? 2,
    labels: ((kw.labels as string[] | undefined) ?? []).map((name) => ({ name })),
    createdAt: kw.createdAt ?? "2026-11-01T00:00:00Z",
    updatedAt: kw.updatedAt ?? "2026-11-01T00:00:00Z",
    parent: kw.parent ?? null,
    project: { id: "p1", name: "P" },
    projectMilestone: null,
    description: kw.description ?? "",
    relations: kw.relations ?? [],
    inverseRelations: kw.inverseRelations ?? [],
  };
}

describe("parity: starvation sweep", () => {
  // admits: integration: each retro control yields its shape through decode-shaped rows -> index -> every check, and every suppressor row yields none; Linear state is runtime data no type sees.
  it("the retro fixture yields the scripts' fourteen findings and one unresolved blocker", () => {
    const r = run(legacySnapshot(RETRO), RETRO_NOW);
    expect(pairSet(r, "starvation-")).toEqual(
      new Set([
        "ABC-2474 deferral-untriggered",
        "ABC-2474 priority-floor",
        "ABC-3345 triage-unabsorbed",
        "ABC-3346 deferral-untriggered",
        "ABC-3346 priority-floor",
        "ABC-3991 deferral-expired",
        "ABC-3991 priority-floor",
        "ABC-4976 blocker-cleared",
        "ABC-4976 priority-floor",
        "ABC-5240 tail-idle",
        "ABC-5665 priority-floor",
        "ABC-4663 blocker-cleared",
        "ABC-4663 priority-floor",
        "ABC-5506 priority-floor",
      ]),
    );
    expect(pairs(r, "starvation-")).toHaveLength(14);
    expect(r.unresolved).toEqual([{ ref: "ABC-9006", missing: "ABC-9999", why: "blocker not in input" }]);
    const closing = run(legacySnapshot(RETRO), RETRO_NOW, { closingProjects: ["Core Unit Testing"] });
    expect(new Set(pairs(closing, "starvation-close-guard").map(([ref]) => ref))).toEqual(new Set(["ABC-2474", "ABC-9003"]));
  });

  // admits: algorithmic: an open blocker or a self-edge must not wake an issue, and a Deprioritised issue (type unstarted, like Todo) is the deferral check's, not the blocker check's.
  it("blocker-cleared ignores open blockers, self-edges and deferred issues", () => {
    const done = sIssue("A-1", "Done", "completed", { title: "x" });
    const cases = [
      sIssue("A-2", "Todo", "unstarted", { inverseRelations: [{ type: "blocks", issue: "A-1" }] }),
      sIssue("A-3", "Todo", "unstarted", { inverseRelations: [{ type: "blocks", issue: "A-3" }] }),
      sIssue("A-4", "Deprioritised", "unstarted", { inverseRelations: [{ type: "blocks", issue: "A-1" }], description: "revisit: 2027-01-01" }),
      sIssue("A-5", "Blocked", "started", { inverseRelations: [{ type: "blocks", issue: "A-1" }, { type: "related", issue: "A-9" }] }),
      sIssue("A-6", "Backlog", "backlog", { inverseRelations: [{ type: "blocks", issue: "A-1" }, { type: "blocks", issue: "A-7" }] }),
      sIssue("A-7", "In Progress", "started", { title: "x" }),
      sIssue("A-8", "Todo", "unstarted", { inverseRelations: [{ type: "blocks", issue: "A-10" }] }),
      sIssue("A-10", "Duplicate", "duplicate", { title: "x" }),
    ];
    const r = run(legacySnapshot([done, ...cases]), RETRO_NOW);
    expect(new Set(pairs(r, "starvation-blocker-cleared").map(([ref]) => ref))).toEqual(new Set(["A-2", "A-5", "A-8"]));
  });

  // admits: algorithmic: the 75 % done ratio (canceled children leave the denominator) and the 48 h idle window, both sides of each boundary.
  it("tail-idle holds the 75 % ratio and the 48 h window", () => {
    const epic = (states: [string, string][], idleUpdated: string) => {
      const kids = states.map(([name, type], n) => sIssue(`E-${n + 1}`, name, type, { parent: { identifier: "E-0" }, title: "x" }));
      kids.push(sIssue("E-99", "Todo", "unstarted", { parent: { identifier: "E-0" }, title: "x", updatedAt: idleUpdated }));
      return pairs(run(legacySnapshot([sIssue("E-0", "In Progress", "started", { title: "x" }), ...kids]), RETRO_NOW), "starvation-tail-idle");
    };
    const done: [string, string] = ["Done", "completed"];
    const canceled: [string, string] = ["Canceled", "canceled"];
    const old = "2026-11-26T17:59:00Z";
    const fresh = "2026-11-26T18:01:00Z";
    expect(epic([done, done, done], old)).toHaveLength(1);
    expect(epic([done, done, done], fresh)).toHaveLength(0);
    expect(epic([done, done], old)).toHaveLength(0);
    expect(epic([done, done, canceled, canceled, done], old)).toHaveLength(1);
  });

  // admits: algorithmic: a revisit trigger expires on a terminal key or a past bare date (end of that day UTC) and holds on an open key, a future date or the day itself.
  it("deferral revisit triggers expire and hold as the script's did", () => {
    const shape = (desc: string, extra: Row[] = []) =>
      run(legacySnapshot([sIssue("D-1", "Deprioritised", "unstarted", { description: desc }), ...extra]), RETRO_NOW)
        .findings.filter((f) => f.ref === "D-1" && f.id.startsWith("starvation-deferral"))
        .map((f) => f.id.replace("starvation-", ""));
    expect(shape("")).toEqual(["deferral-untriggered"]);
    expect(shape("revisit: 2026-11-27")).toEqual(["deferral-expired"]);
    expect(shape("revisit: 2026-11-28")).toEqual([]);
    expect(shape("revisit: D-2", [sIssue("D-2", "Canceled", "canceled", { title: "x" })])).toEqual(["deferral-expired"]);
    expect(shape("revisit: D-2", [sIssue("D-2", "Todo", "unstarted", { title: "x" })])).toEqual([]);
    expect(shape("Revisit: D-3")).toEqual([]);
  });

  // admits: boundary-io: Linear writes a pasted key into a description as `[KEY](url)`; the trigger must read as KEY, observed as an expired or live finding and no unresolved ref.
  it("a revisit trigger written as a Linear link reads as its key", () => {
    const link = (key: string) => `revisit: [${key}](https://tracker.example/issue/${key})`;
    const at = (desc: string, extra: Row[]) => run(legacySnapshot([sIssue("D-1", "Deprioritised", "unstarted", { description: desc }), ...extra]), RETRO_NOW);
    const done = [sIssue("D-2", "Canceled", "canceled", { title: "x" })];
    const open = [sIssue("D-2", "Todo", "unstarted", { title: "x" })];
    expect(at(link("D-2"), done).findings.some((f) => f.ref === "D-1" && f.id === "starvation-deferral-expired")).toBe(true);
    expect(at(link("D-2"), open).findings.some((f) => f.ref === "D-1" && f.id.startsWith("starvation-deferral"))).toBe(false);
    expect(at(link("D-2"), open).unresolved ?? []).toEqual([]);
    expect((at(link("D-9"), open).unresolved ?? []).map((u) => u.missing)).toEqual(["D-9"]);
  });

  // admits: algorithmic: a Socrates review issue is not shipping work, so a low priority on one is never a priority-floor finding while a shipping control still is.
  it("priority-floor skips Socrates review issues", () => {
    const floor = (labels: string[], title = "core: lint gate") =>
      pairs(run(legacySnapshot([sIssue("R-1", "Todo", "unstarted", { priority: 4, labels, title })]), RETRO_NOW), "starvation-priority-floor").length;
    expect(floor([])).toBe(1);
    expect(floor(["Load-Bearing Decision"])).toBe(0);
    expect(floor(["PRD"])).toBe(0);
    expect(floor([], "Socrates review: lint gate")).toBe(0);
  });

  // admits: algorithmic: only a related/blocks/parent edge to a later wave issue absorbs a Triage control; a duplicate edge or a canceled wave does not count.
  it("triage-unabsorbed is suppressed only by an absorbing edge to the wave", () => {
    const unabsorbed = (rel: string, wave: [string, string] = ["Done", "completed"]) => {
      const triage = sIssue("T-1", "Triage", "triage", { relations: [{ type: rel, issue: "W-1" }] });
      const waves = [1, 2, 3].map((n) => sIssue(`W-${n}`, wave[0], wave[1], { title: "x", createdAt: "2026-11-13T00:00:00Z" }));
      return pairs(run(legacySnapshot([triage, ...waves]), RETRO_NOW), "starvation-triage-unabsorbed").length > 0;
    };
    expect(unabsorbed("related")).toBe(false);
    expect(unabsorbed("blocks")).toBe(false);
    expect(unabsorbed("duplicate")).toBe(true);
    expect(unabsorbed("duplicate", ["Canceled", "canceled"])).toBe(false);
  });
});

describe("parity: triage inbox", () => {
  // admits: integration: a Triage row from a Linear-shaped export reaches C20 through decode-shaped rows -> index -> starvationChecks, alongside the C16 finding on the same row; a clean scope yields none.
  it("a Triage issue is flagged by C20 even when C16 also flags it, and a clean scope is quiet", () => {
    const triage = sIssue("T-1", "Triage", "triage", { labels: ["Improvement"] });
    const waves = [1, 2, 3].map((n) => sIssue(`W-${n}`, "Done", "completed", { title: "x", createdAt: "2026-11-13T00:00:00Z" }));
    const r = run(legacySnapshot([triage, ...waves]), RETRO_NOW);
    expect(r.findings.filter((f) => f.ref === "T-1").map((f) => f.id)).toEqual(["starvation-triage-unabsorbed", "triage-inbox-nonzero"]);
    expect(r.findings.some((f) => f.id === "triage-inbox-nonzero" && f.ref !== "T-1")).toBe(false);
    expect(run(legacySnapshot(waves), RETRO_NOW).findings.some((f) => f.id === "triage-inbox-nonzero")).toBe(false);
  });
});

// --- stale WIP and stranded PRs ---------------------------------------------------------------------

const WIP_NOW = "2026-12-09T12:00:00Z";
const wIssue = (key: string, state = "In Progress", created = "2026-11-01T00:00:00Z", comments: [string, string][] = []): Row => ({
  identifier: key,
  title: `title ${key}`,
  state: { name: state, type: "started" },
  createdAt: created,
  updatedAt: "2026-12-09T11:00:00Z",
  comments: comments.map(([createdAt, body]) => ({ createdAt, body })),
});
const pr = (n: number, created: string, o: { draft?: boolean; mergeable?: string; labels?: string[] } = {}): Row => ({
  number: n,
  title: `pr ${n}`,
  createdAt: created,
  isDraft: o.draft ?? false,
  mergeable: o.mergeable ?? "MERGEABLE",
  labels: (o.labels ?? []).map((name) => ({ name })),
  url: `https://example.test/pull/${n}`,
});

describe("parity: stale WIP and stranded PRs", () => {
  // admits: boundary-io: doctrine, receipt and thread-marker bodies arrive as free text and must not reset a stall's age; the filter works on runtime comment content no type sees.
  it("ignored comments do not reset a stall's age", () => {
    const stalled = wIssue("A-1", "In Progress", "2026-11-01T00:00:00Z", [
      ["2026-11-20T00:00:00Z", "real progress note"],
      ["2026-12-09T09:00:00Z", "Doctrine changed: spine now requires plan-review"],
      ["2026-12-09T09:01:00Z", "+++ Gate receipt — understand-scope: PASS\n\nThe gate passed."],
      ["2026-12-09T09:01:30Z", "**Gate receipt — `premise-gate`: PASS.** The gate passed."],
      ["2026-12-09T09:02:00Z", "This thread is for an agent session with eris."],
    ]);
    const fresh = wIssue("A-2", "In Progress", "2026-11-01T00:00:00Z", [["2026-12-08T00:00:00Z", "real note yesterday"]]);
    const r = run(legacySnapshot([stalled, fresh]), WIP_NOW);
    expect(pairs(r, "stale-")).toEqual([["A-1", "stale-wip"]]);
    expect(r.findings.find((f) => f.id === "stale-wip")?.evidence).toContain("2026-11-20");
  });

  // admits: algorithmic: the stale_wip_days boundary and the oldest-first ordering are arithmetic and sort branches.
  it("holds the days boundary and lists oldest first", () => {
    const issues = [
      wIssue("A-A", "In Progress", undefined, [["2026-12-03T00:00:00Z", "n"]]),
      wIssue("A-B", "In Progress", undefined, [["2026-11-10T00:00:00Z", "n"]]),
      wIssue("A-C", "In Progress", undefined, [["2026-12-04T12:00:00Z", "n"]]),
      wIssue("A-D", "In Review", "2026-11-25T00:00:00Z"),
      wIssue("A-E", "Todo", "2026-01-01T00:00:00Z"),
    ];
    expect(pairs(run(legacySnapshot(issues), WIP_NOW), "stale-wip").map(([ref]) => ref)).toEqual(["A-B", "A-D", "A-A"]);
    const wider = run(legacySnapshot(issues), WIP_NOW, {}, { ...TPM_POLICY_DEFAULTS, stale_wip_days: 20 });
    expect(pairs(wider, "stale-wip").map(([ref]) => ref)).toEqual(["A-B"]);
  });

  // admits: algorithmic: PR age plus the CONFLICTING and ready-without-label marks decide the evidence text.
  it("classifies stranded PRs with the script's marks", () => {
    const prs = [pr(1, "2026-11-20T00:00:00Z", { mergeable: "CONFLICTING", draft: true }), pr(2, "2026-12-01T00:00:00Z"), pr(3, "2026-12-02T00:00:00Z", { labels: ["train-ready"] }), pr(4, "2026-12-08T00:00:00Z")];
    const r = run(legacySnapshot([], { prs }), WIP_NOW);
    expect(pairs(r, "stale-pr")).toEqual([
      ["example/repo#1", "stale-pr"],
      ["example/repo#2", "stale-pr"],
      ["example/repo#3", "stale-pr"],
    ]);
    const by = new Map(r.findings.map((f) => [f.ref, f.evidence]));
    expect(by.get("example/repo#1")).toContain("CONFLICTING");
    expect(by.get("example/repo#2")).toContain("ready, no label");
    expect(by.get("example/repo#3")).not.toContain("ready, no label");
    expect(by.get("example/repo#3")).not.toContain("CONFLICTING");
  });

  // admits: integration: the PR mapping keeps the number and repo the stale-pr ref is built from; a lost field reads as a different PR.
  it("maps a gh row onto the contract's PR", () => {
    expect(legacyPr(pr(7, "2026-12-01T00:00:00Z"), "o/r")).toMatchObject({ repo: "o/r", number: 7, draft: false, mergeable: "MERGEABLE", labels: [] });
  });
});

// --- Socrates capture -----------------------------------------------------------------------------

const CAP_NOW = "2026-12-10T20:00:00Z";
const ENROLLED = { id: "8ce6f999-9ae0-48c7-bc40-ffd6147c87d1", name: "Platform MCP & Skills" };
const UNENROLLED = { id: "11111111-2222-3333-4444-555555555555", name: "Unenrolled Project" };

function cIssue(key: string, o: { title?: string; stateType?: string; stateName?: string; completedAt?: string | null; project?: Row | null; labels?: string[]; description?: string | null; comments?: [string, string][] } = {}): Row {
  return {
    identifier: key,
    title: o.title ?? `ship ${key}`,
    description: o.description ?? null,
    state: { name: o.stateName ?? "Done", type: o.stateType ?? "completed" },
    completedAt: o.completedAt === undefined ? "2026-12-10T18:00:00Z" : o.completedAt,
    updatedAt: "2026-12-10T18:00:00Z",
    project: o.project === undefined ? ENROLLED : o.project,
    labels: (o.labels ?? ["Feature"]).map((name) => ({ name })),
    comments: (o.comments ?? []).map(([createdAt, body]) => ({ createdAt, body })),
  };
}
const capture = (issues: Row[]) => run(legacySnapshot(issues, { enrolled: [ENROLLED.id] }), CAP_NOW);
const socPairs = (r: TpmAuditReport) => pairs(r, "socrates-");

describe("parity: Socrates capture", () => {
  // admits: algorithmic: the not-enrolled branch fires on completed shipping work in the window and stays silent outside it.
  it("flags an unenrolled project only when it shipped in the window", () => {
    const r = capture([cIssue("A-10", { project: UNENROLLED, completedAt: "2026-12-09T12:00:00Z" }), cIssue("A-11", { project: UNENROLLED, stateType: "started", stateName: "In Progress", completedAt: null })]);
    expect(socPairs(r)).toEqual([[UNENROLLED.name, "socrates-not-enrolled"]]);
    expect(r.findings[0]?.evidence).toContain("A-10");
    expect(socPairs(capture([cIssue("A-12", { project: UNENROLLED, completedAt: "2026-11-01T00:00:00Z" })]))).toEqual([]);
  });

  // admits: algorithmic: pairing issue-level unenrolled grouping with snapshot projects terminal states suppresses false positives while preserving issue-only legacy parity; runtime join logic invisible to static types.
  it("suppresses socrates-not-enrolled when a snapshot marks the project completed or canceled", () => {
    const shipped = [cIssue("A-13", { project: UNENROLLED, completedAt: "2026-12-09T12:00:00Z" })];
    for (const state of ["completed", "canceled"] as const) {
      const snap = {
        ...legacySnapshot(shipped, { enrolled: [ENROLLED.id] }),
        projects: [fakeProject({ id: UNENROLLED.id, name: UNENROLLED.name, state, last_update_at: CAP_NOW })],
      };
      expect(socPairs(run(snap, CAP_NOW))).toEqual([]);
    }
  });

  // admits: algorithmic: missing / skipped capture detection, skipping Epics, review issues, old issues and issues a review sub-issue cites.
  it("flags missing captures and skipped close-out rows", () => {
    const r = capture([
      cIssue("A-6466", { comments: [["2026-12-10T18:31:00Z", "| socrates | n/a | socrates: not run, Platform MCP & Skills not Socrates-enrolled |"]] }),
      cIssue("A-6465", { comments: [["2026-12-10T14:50:00Z", "PR merged."]] }),
      cIssue("A-6330", { comments: [["2026-12-10T15:00:00Z", "Submitted: `submitted: cand_01M9E1ZF8C86XS7Y6NE21WNZF9`"]] }),
      cIssue("ABC-6467", { comments: [["2026-12-10T19:31:00Z", "| socrates | n/a | socrates: not run |"]] }),
      cIssue("A-6498", { labels: ["Load-Bearing Decision"], stateType: "backlog", stateName: "Backlog", completedAt: null, description: "Evidence: merged with (ABC-6467)." }),
      cIssue("A-6462", { title: "[EPIC] wave one", labels: ["Epic"] }),
      cIssue("A-6489", { title: "Socrates review · Dec-10", labels: ["Harmonize"] }),
      cIssue("A-100", { completedAt: "2026-11-01T00:00:00Z" }),
    ]);
    expect(socPairs(r)).toEqual([
      ["A-6465", "socrates-capture-missing"],
      ["A-6466", "socrates-capture-missing"],
    ]);
    expect(r.findings.find((f) => f.ref === "A-6466")?.evidence).toContain("close-out socrates row");
  });

  // admits: algorithmic: the grace arithmetic for a launched capture, with and without a later result.
  it("flags a silent launch only past the grace window", () => {
    const r = capture([
      cIssue("A-20", { comments: [["2026-12-10T19:20:00Z", "| socrates | done | socrates-capture: launched · ses_abc |"]] }),
      cIssue("A-21", { comments: [["2026-12-10T19:55:00Z", "| socrates | done | socrates-capture: launched · ses_def |"]] }),
      cIssue("A-22", {
        comments: [
          ["2026-12-10T19:00:00Z", "| socrates | done | socrates-capture: launched · ses_ghi |"],
          ["2026-12-10T19:05:00Z", "nothing to capture: typo fix only."],
        ],
      }),
    ]);
    expect(socPairs(r)).toEqual([["A-20", "socrates-capture-silent"]]);
  });

  // admits: algorithmic: pre-close-out nothing-to-capture matching settles fast captures while keeping already-matched, stale, and standalone launches loud.
  it("settles a close-out launch with a recent unmatched nothing-to-capture only", () => {
    const closeout = "## Close-out — org/repo#10 (TPM approve 2026-12-10) · profile tpm-merge\n| socrates | done | socrates-capture: launched · ses_123 |";
    const r = capture([
      cIssue("A-30", {
        comments: [
          ["2026-12-10T19:00:00Z", "nothing to capture: typo fix only."],
          ["2026-12-10T19:01:19Z", closeout],
        ],
      }),
      cIssue("A-31", {
        comments: [
          ["2026-12-10T19:00:00Z", "nothing to capture: rejected: owning_layer (owned-elsewhere) in src/core/foo.ts."],
          ["2026-12-10T19:00:30Z", closeout],
        ],
      }),
      cIssue("A-32", {
        comments: [
          ["2026-12-10T19:00:00Z", closeout],
          ["2026-12-10T19:02:00Z", "nothing to capture: first PR settled."],
          ["2026-12-10T19:05:00Z", closeout.replace("#10", "#11")],
        ],
      }),
      cIssue("A-33", {
        comments: [
          ["2026-12-10T18:40:00Z", "nothing to capture: older than grace window."],
          ["2026-12-10T19:00:00Z", closeout],
        ],
      }),
      cIssue("A-34", {
        comments: [
          ["2026-12-10T19:00:00Z", "nothing to capture: prior run."],
          ["2026-12-10T19:01:00Z", "| socrates | done | socrates-capture: launched · ses_manual |"],
        ],
      }),
    ]);
    expect(socPairs(r)).toEqual([
      ["A-31", "socrates-capture-suspect"],
      ["A-32", "socrates-capture-silent"],
      ["A-33", "socrates-capture-silent"],
      ["A-34", "socrates-capture-silent"],
    ]);
  });

  // admits: algorithmic: owned-elsewhere false-rejection detection, keeping a clean nothing-to-capture and a submitted receipt quiet.
  it("flags a suspect owned-elsewhere rejection", () => {
    const r = capture([
      cIssue("B-71", { comments: [["2026-12-10T14:13:17Z", "nothing to capture: every decision classified `rejected: owning_layer (owned-elsewhere)` under `rubric@v4`: owned by `src/core/hal/` and tests in `test/hal.test.ts`."]] }),
      cIssue("A-5637", { comments: [["2026-12-09T14:12:47Z", "nothing to capture: restored omitted wording in docs; no new decision."]] }),
      cIssue("A-6330", { comments: [["2026-12-09T18:45:42Z", "Submitted: cand_01M9E1ZF8C86XS7Y6NE21WNZF9. Not filed: owned-elsewhere in src/lint/kinds.ts."]] }),
    ]);
    expect(socPairs(r)).toEqual([["B-71", "socrates-capture-suspect"]]);
  });

  // admits: algorithmic: the script's open-Epic summary became findings: an Epic at the child threshold owes a harmonize, and a clean issue set stays clean.
  it("turns a wide open review Epic into a harmonize nudge and keeps a submitted issue clean", () => {
    const snap = legacySnapshot([cIssue("A-6330", { comments: [["2026-12-10T18:10:00Z", "submitted: cand_01M9E1ZF8C86XS7Y6NE21WNZF9"]] })], { enrolled: [ENROLLED.id] });
    const withEpic = { ...snap, socrates: { ...(snap.socrates as NonNullable<typeof snap.socrates>), epics: [{ issue: "A-6489", project_id: null, project: ENROLLED.name, day: "2026-12-10", open_children: 5 }] } };
    const r = run(withEpic, CAP_NOW);
    expect(socPairs(r)).toEqual([["A-6489", "socrates-harmonize-owed"]]);
    expect(socPairs(capture([cIssue("A-6330", { comments: [["2026-12-10T18:10:00Z", "submitted: cand_01M9E1ZF8C86XS7Y6NE21WNZF9"]] })]))).toEqual([]);
  });

  // admits: integration: the issue mapping keeps the fields capture reads (project id, completion, comment bodies); a dropped field silences the check.
  it("maps a legacy row onto the contract's issue", () => {
    expect(legacyIssue(cIssue("A-1", { comments: [["2026-12-10T18:10:00Z", "x"]] }))).toMatchObject({ key: "A-1", project_id: ENROLLED.id, completed_at: "2026-12-10T18:00:00.000Z", comments: [{ body: "x" }] });
  });
});
