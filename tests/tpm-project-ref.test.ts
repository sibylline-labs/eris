/**
 * plugins/tpm/olympus.ts `projectMatcher`: what `eris tpm audit --project <ref>` accepts, and how a
 * short `P-TEAM-N` key is refused. The rows are the shape the gateway's project list returns.
 */

import { describe, expect, it } from "bun:test";
import { projectMatcher } from "../plugins/tpm/olympus";

const TRACKER = "https://linear.app";
const ROWS = [
  { id: "250496c5-96cf-45d9-89bf-b188ed680dd3", name: "Eris TPM Hygiene", url: `${TRACKER}/acme/project/eris-tpm-hygiene-deafdeafdeaf` },
  { id: "f538353a-b2c9-4e18-9391-bdcada79b557", name: "Poteto Rungs", url: `${TRACKER}/acme/project/poteto-rungs-beadbeadbead` },
];
const pick = (ref: string): string[] => {
  const m = projectMatcher(ref);
  if (typeof m !== "function") throw new Error(m.what);
  return ROWS.filter(m).map((r) => r.name);
};

describe("eris tpm audit --project", () => {
  // admits: an attached project's `/project/<slug>` slug (which the Workbench hands the agent) matching nothing, so the audit exits 2 with "no such project"; observed on the matched rows.
  it("accepts a UUID, a URL, a full slug, a slug id and an exact name", () => {
    const want = ["Poteto Rungs"];
    expect(pick(ROWS[1]!.id)).toEqual(want);
    expect(pick(`${TRACKER}/acme/project/poteto-rungs-beadbeadbead`)).toEqual(want);
    expect(pick(`${TRACKER}/acme/project/poteto-rungs-beadbeadbead/overview`)).toEqual(want);
    expect(pick("poteto-rungs-beadbeadbead")).toEqual(want);
    expect(pick("beadbeadbead")).toEqual(want);
    expect(pick("Poteto Rungs")).toEqual(want);
    expect(pick("rungs")).toEqual([]);
  });

  // admits: a short key (`P-ABC-175`, which the Linear MCP prints) reported as "no such project" with no hint, costing the agent a turn; observed on the refusal text.
  it("refuses a short project key by naming the forms it takes", () => {
    const m = projectMatcher("P-ABC-175");
    expect(typeof m).toBe("object");
    expect((m as { what: string }).what).toContain("short project key cannot be looked up");
    expect((m as { what: string }).what).toContain("URL, slug, id or exact name");
  });
});
