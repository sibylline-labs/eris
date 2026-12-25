/**
 * plugins/tpm/olympus.ts `readLinearProject`: a long-lived project's closed history is never paged.
 * The fake gateway below serves `/v1/linear/projects` and `/v1/linear/issues` the way the real one does
 * (15 issues a page, repeatable `exclude_state_type`, `order_by=updatedAt` newest first, `parent`).
 */

import { describe, expect, it } from "bun:test";
import { readLinearProject } from "../plugins/tpm/olympus";

const NOW = Date.parse("2026-12-15T12:00:00Z");
const DAY = 86_400_000;
const PID = "11111111-1111-4111-8111-111111111111";
const PAGE = 15;
const TRACKER = "https://linear.app";

interface Row { key: string; type: string; ageDays: number; completedAgeDays?: number; parent?: string; title?: string; labels?: readonly string[]; comments?: readonly { createdAt: string; body: string }[] }

function gateway(rows: readonly Row[], projectStatus = "started") {
  const calls: URL[] = [];
  const wire = (r: Row) => ({
    identifier: r.key,
    title: r.title ?? r.key,
    url: `${TRACKER}/acme/issue/${r.key}`,
    createdAt: new Date(NOW - 400 * DAY).toISOString(),
    updatedAt: new Date(NOW - r.ageDays * DAY).toISOString(),
    completedAt: r.type === "completed" ? new Date(NOW - (r.completedAgeDays ?? r.ageDays) * DAY).toISOString() : null,
    state: { name: r.type, type: r.type },
    project: { id: PID, name: "Big" },
    parent: r.parent === undefined ? null : { identifier: r.parent },
    labels: { nodes: (r.labels ?? []).map((name) => ({ name })), pageInfo: { hasNextPage: false } },
    comments: { nodes: r.comments ?? [], pageInfo: { hasNextPage: false } },
  });
  const fetch = (async (input: string | URL | Request) => {
    const url = new URL(String(input));
    calls.push(url);
    const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
    if (url.pathname === "/v1/linear/projects") {
      return json({ projects: { nodes: [{ id: PID, name: "Big", url: `${TRACKER}/acme/project/big-abc`, status: { type: projectStatus, name: projectStatus }, labels: { nodes: [], pageInfo: { hasNextPage: false } } }], pageInfo: { hasNextPage: false } } });
    }
    const excluded = url.searchParams.getAll("exclude_state_type");
    const parent = url.searchParams.get("parent");
    let hit = rows.filter((r) => !excluded.includes(r.type) && (parent === null || r.parent === parent));
    if (url.searchParams.get("order_by") === "updatedAt") hit = [...hit].sort((a, b) => a.ageDays - b.ageDays);
    const start = Number(url.searchParams.get("after") ?? 0);
    const slice = hit.slice(start, start + PAGE);
    const more = start + PAGE < hit.length;
    return json({ issues: { nodes: slice.map(wire), pageInfo: { hasNextPage: more, endCursor: more ? String(start + PAGE) : null } } });
  }) as unknown as typeof globalThis.fetch;
  return { gw: { url: "https://gw.example", token: "t", fetch }, calls };
}

const read = (rows: readonly Row[], projectStatus = "started") => {
  const g = gateway(rows, projectStatus);
  return readLinearProject(g.gw, PID, { captureDays: 14, nowMs: NOW }).then((leg) => ({ leg, calls: g.calls }));
};
const many = (n: number, f: (i: number) => Row): Row[] => Array.from({ length: n }, (_, i) => f(i));

describe("readLinearProject on a Completed project", () => {
  // admits: a Completed project's recent shipped issues never read, so socrates-capture-missing stays silent on it; observed on the issue keys returned.
  it("reads the completed issues inside the capture window, and reads nothing for a canceled project", async () => {
    const rows = [...many(3, (i) => ({ key: `R-${i}`, type: "completed", ageDays: 2 })), ...many(5, (i) => ({ key: `C-${i}`, type: "completed", ageDays: 90 + i }))];
    const done = await read(rows, "completed");
    expect(done.leg.ok && done.leg.value.issues.filter((i) => i.key.startsWith("R-")).length).toBe(3);
    const canceled = await read(rows, "canceled");
    expect(canceled.leg.ok && canceled.leg.value.issues.length).toBe(0);
  });
});

describe("readLinearProject on a project with a long closed history", () => {
  // admits: a project with 700 closed issues failing the whole audit as tpm-audit-truncated; observed on the leg result and on the issue reads that never name a closed state.
  it("succeeds past 600 historical closed issues and never reads canceled or duplicate ones", async () => {
    const rows = [
      ...many(30, (i) => ({ key: `O-${i}`, type: "unstarted", ageDays: 1 })),
      ...many(400, (i) => ({ key: `C-${i}`, type: "completed", ageDays: 30 + i })),
      ...many(200, (i) => ({ key: `X-${i}`, type: "canceled", ageDays: 30 + i })),
      ...many(200, (i) => ({ key: `D-${i}`, type: "duplicate", ageDays: 30 + i })),
    ];
    const { leg, calls } = await read(rows);
    expect(leg.ok).toBe(true);
    if (!leg.ok) return;
    const keys = leg.value.issues.map((i) => i.key);
    expect(keys.filter((k) => k.startsWith("X-") || k.startsWith("D-"))).toEqual([]);
    expect(keys.filter((k) => k.startsWith("O-")).length).toBe(30);
    for (const u of calls.filter((c) => c.pathname === "/v1/linear/issues")) expect(u.searchParams.getAll("exclude_state_type")).toEqual(expect.arrayContaining(["canceled", "duplicate"]));
    expect(calls.filter((c) => c.pathname === "/v1/linear/issues").length).toBeLessThan(10);
  });

  // admits: completed work older than the capture window dropping out entirely, so a finished project reads as having no done issues and container-status-work-mismatch / container-complete-unclosed go silent; observed on the project's done count.
  it("keeps done > 0 when all completed work is older than the window, and drops the rest of it", async () => {
    const rows = [...many(2, (i) => ({ key: `O-${i}`, type: "started", ageDays: 1 })), ...many(50, (i) => ({ key: `C-${i}`, type: "completed", ageDays: 60 + i }))];
    const { leg } = await read(rows);
    expect(leg.ok).toBe(true);
    if (!leg.ok) return;
    expect(leg.value.issues.filter((i) => i.state.type === "completed").map((i) => i.key)).toEqual(["C-0"]);
    expect(leg.value.projects[0]!.issues.done).toBe(1);
  });

  // admits: completed issues inside the capture window missing from the snapshot, so the socrates capture checks see no shipped work; observed on the issue keys returned.
  it("keeps every completed issue inside the capture window", async () => {
    const rows = [...many(20, (i) => ({ key: `R-${i}`, type: "completed", ageDays: 1 + (i % 10) })), ...many(40, (i) => ({ key: `C-${i}`, type: "completed", ageDays: 90 + i }))];
    const { leg } = await read(rows);
    expect(leg.ok).toBe(true);
    if (!leg.ok) return;
    expect(leg.value.issues.filter((i) => i.key.startsWith("R-")).length).toBe(20);
    expect(leg.value.issues.filter((i) => i.key.startsWith("C-")).length).toBe(0);
  });

  // admits: an old done child of an open parent with open children being dropped with the closed history, so epic-straggler-held and starvation-tail-idle stop firing; observed on the issue keys returned.
  it("still returns old done children of an open parent that has open children", async () => {
    const rows = [
      { key: "P-1", type: "started", ageDays: 1 },
      { key: "P-1a", type: "unstarted", ageDays: 1, parent: "P-1" },
      { key: "P-1b", type: "completed", ageDays: 200, parent: "P-1" },
      { key: "P-1c", type: "canceled", ageDays: 200, parent: "P-1" },
      ...many(30, (i) => ({ key: `C-${i}`, type: "completed", ageDays: 90 + i })),
    ];
    const { leg } = await read(rows);
    expect(leg.ok).toBe(true);
    if (!leg.ok) return;
    const keys = leg.value.issues.map((i) => i.key);
    expect(keys).toContain("P-1b");
    expect(keys).not.toContain("P-1c");
    expect(new Set(keys).size).toBe(keys.length);
  });

  // admits: an old completed issue commented on today landing at the tail of page 0 and stopping pagination early on completed_at instead of updated_at, silently dropping recently completed issues on page 1; observed on the returned completed keys.
  it("keeps paging past an old completed issue whose updatedAt is recent", async () => {
    const rows = [
      ...many(14, (i) => ({ key: `R-${i}`, type: "completed", ageDays: 1 })),
      { key: "OLD-TOUCHED", type: "completed", ageDays: 2, completedAgeDays: 90 },
      { key: "R-NEXT", type: "completed", ageDays: 3, completedAgeDays: 3 },
      ...many(20, (i) => ({ key: `C-${i}`, type: "completed", ageDays: 90 + i })),
    ];
    const { leg } = await read(rows);
    expect(leg.ok).toBe(true);
    if (!leg.ok) return;
    const keys = leg.value.issues.map((i) => i.key);
    expect(keys).toContain("R-NEXT");
    expect(keys).not.toContain("OLD-TOUCHED");
  });

  // admits: a large healthy project (~650 open issues, over the old 600-issue cap) hitting the same truncation wall; observed on the leg result.
  it("reads 650 open issues without truncating", async () => {
    const { leg } = await read(many(650, (i) => ({ key: `T-${i}`, type: "triage", ageDays: 1 + i })));
    expect(leg.ok).toBe(true);
    if (leg.ok) expect(leg.value.issues.length).toBe(650);
  });

  // admits: an empty open Socrates review Epic's aged Done child (completed before captureDays) dropping out of the snapshot so socrates-epic-ready-to-resolve fires on an unanswered carry-over question; observed on the returned child and its comments plus the parent request query.
  it("reads completed children with comments for empty open review Epics even past captureDays", async () => {
    const question = { createdAt: "2026-12-15T08:00:00.000Z", body: "**Socrates** · carried over, not applied. One question before this entry can be applied." };
    const rows: Row[] = [
      { key: "E-1", type: "backlog", ageDays: 1, title: "Socrates review · Dec-15 · carried over", labels: ["Harmonize"] },
      { key: "C-OLD", type: "completed", ageDays: 0, completedAgeDays: 30, parent: "E-1", labels: ["Load-Bearing Decision"], comments: [question] },
      { key: "E-2", type: "backlog", ageDays: 1, title: "Socrates review · Dec-15" },
      { key: "C-STALE", type: "completed", ageDays: 60, completedAgeDays: 60, parent: "E-2", labels: ["Load-Bearing Decision"], comments: [question] },
      { key: "P-EMPTY", type: "backlog", ageDays: 1, title: "Regular empty parent" },
      { key: "P-DONE", type: "completed", ageDays: 60, completedAgeDays: 60, parent: "P-EMPTY" },
    ];
    const { leg, calls } = await read(rows);
    expect(leg.ok).toBe(true);
    if (!leg.ok) return;
    const byKey = new Map(leg.value.issues.map((i) => [i.key, i]));
    expect(byKey.get("C-OLD")?.comments).toHaveLength(1);
    expect(byKey.get("C-STALE")?.comments).toHaveLength(1);
    expect(byKey.has("P-DONE")).toBe(false);
    const parentCalls = calls.filter((c) => c.pathname === "/v1/linear/issues" && c.searchParams.has("parent"));
    expect(parentCalls.map((u) => [u.searchParams.get("parent"), u.searchParams.get("include")]).sort()).toEqual([
      ["E-1", "description,relations,comments"],
      ["E-2", "description,relations,comments"],
    ]);
  });
});
