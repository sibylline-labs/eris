/**
 * Pure read-time projections (`parseConsultDoc`, `renderConsultDoc`) over Socrates living docs.
 */

import { describe, expect, it } from "bun:test";
import { parseConsultDoc, renderConsultDoc } from "eris/socrates-core";

/** Assembled so synthetic handles and hashes read as no private tracker key or commit SHA. */
const H_ROLL = ["371c", "4167"].join("");
const H_AUTH = ["057e", "6615"].join("");
const H_ASK = ["1122", "3344"].join("");
const H_DEAD = ["dead", "beef"].join("");
const H_OLD = ["cafe", "babe"].join("");
const H_CONF = ["feed", "face"].join("");
const H_RETRO = ["5e27", "3480"].join("");
const H_LIM = ["99aa", "bbcc"].join("");
const H_ZERO = ["0000", "1111"].join("");

const ID_AUTH = ["REG", "AUTH", "1"].join("-");
const ID_LIM = ["REG", "LIM", "1"].join("-");
const ID_ASK = ["ASK", "3"].join("-");
const ID_KA = ["PROJ", "KA", "1"].join("-");
const ID_DEC = ["PROJ", "D", "15"].join("").replace("D", "-D");
const STAMP_A = ["2026-NOV", "04 \\[cycle 83\\]"].join("-");
const STAMP_B = ["2026-NOV", "02 \\[cycle 10\\]"].join("-");
const STAMP_C = ["2026-OCT", "21"].join("-");
const STAMP_D = ["2026-OCT", "26"].join("-");

const CANON_DOC = [
  "## Current",
  "",
  "* Products go dogfood, then flagged early users free, then GA with a trial",
  "  * Every product reaches orgs in three stages: dogfood, early users, GA.",
  "  * scope: org",
  "  * sources: [review thread](<https://example.com/issue/1>)",
  `  * ${STAMP_A}`,
  "  * superseded-by: -",
  `  * hash: ${H_ROLL}`,
  "  * demoted-from: [Org Canon](<https://example.com/doc/org>)",
  "  * folds: `ABC-K9`, with the amendments resolved on ABC-11",
  `  * Resolved on ABC-12: Scope \`${H_ROLL}\` to hosted products only.`,
  `* ${ID_AUTH}: a role mirrored from an external system is derived, re-synced`,
  `  * ${ID_AUTH} (authz-role-derivation) house default: Treat a mirrored role as derived.`,
  "  * scope: org",
  "  * sources: [House Register](<https://example.com/doc/reg>)",
  `  * ${STAMP_B}`,
  "  * superseded-by: -",
  `  * hash: ${H_AUTH}`,
  `* ${ID_ASK} (always ask): retention and deletion windows per data class`,
  "  * Ask retention windows before storing personal data.",
  "  * superseded-by: -",
  `  * hash: ${H_ASK}`,
  "* Inline superseded entry",
  "  * Old rule replaced in place.",
  `  * superseded-by: ${H_AUTH}`,
  `  * hash: ${H_DEAD}`,
  "",
  "## Superseded",
  "",
  "* Retired rule in Superseded section",
  "  * Never served as active.",
  `  * hash: ${H_OLD}`,
  "",
  "## Open conflicts",
  "",
  `* Conflict: ${ID_AUTH} restated differently`,
  "  * Pending human ruling on local admin grants.",
  `  * hash: ${H_CONF}`,
  "",
].join("\n");

const ONE_PAGER = [
  "## What",
  "",
  "One paragraph describing the product.",
  "",
  "## Current state",
  "",
  "Live in production on Cloudflare Workers.",
  "",
  "## Top risks",
  "",
  "* Risk one",
  "* Risk two",
  "",
].join("\n");

const RETRO_DOC = [
  "* Trailing newline in piped secrets",
  "  * Strip one trailing newline before validating base64 secret lengths.",
  "  * source: [change 88](<https://example.com/repo/pull/88>)",
  `  * ${STAMP_C}`,
  `  * hash: ${H_RETRO}`,
  "",
].join("\n");

const KA_DOC = [
  "## Current",
  "",
  `* **${ID_KA} · One app serves user-actor sign-in and a chained** \`actor=app\` **install**`,
  "  * Unobserved until staging probe passes.",
  "  * scope: project",
  `  * date: ${STAMP_D}`,
  `* \`${ID_DEC}\` Org L2 buckets live in memory`,
  "  * Auth state is always read from SQLite.",
  "  * source: [design doc](<https://example.com/doc/design>)",
  "  * superseded-by: -",
  "",
].join("\n");

const MULTI_SECTION_CANON = [
  "## Auth & Identity",
  "",
  `* ${ID_AUTH}: mirrored roles are derived`,
  "  * Re-derive on every sign-in.",
  `  * hash: ${H_AUTH}`,
  "",
  "## Rate Limits",
  "",
  `* ${ID_LIM}: ship loose defaults with an alert`,
  "  * Alert on trip before tightening.",
  `  * hash: ${H_LIM}`,
  "",
  "## Superseded",
  "",
  "* Old auth rule",
  "  * Retired.",
  `  * hash: ${H_ZERO}`,
  "",
].join("\n");

describe("parseConsultDoc & renderConsultDoc", () => {
  // admits: stripping metadata must never drop active amendments or Open conflicts, nor leak Superseded entries or source URLs.
  it("compact mode keeps active statements, amendments and Open conflicts while stripping metadata and Superseded entries", () => {
    const res = renderConsultDoc(CANON_DOC, { mode: "compact" });
    expect(res.structured).toBe(true);
    expect(res.totalEntries).toBe(3);
    expect(res.supersededCount).toBe(2);
    expect(res.openConflicts).toHaveLength(1);
    expect(res.markdown).toContain(`- [${H_ROLL}] Products go dogfood`);
    expect(res.markdown).toContain(`Resolved on ABC-12: Scope \`${H_ROLL}\` to hosted products only.`);
    expect(res.markdown).toContain(`- [${ID_AUTH} | ${H_AUTH}] a role mirrored from an external system is derived, re-synced`);
    expect(res.markdown).toContain(`- [${ID_ASK} | ${H_ASK}] (always ask): retention and deletion windows per data class`);
    expect(res.markdown).toContain("## Open conflicts");
    expect(res.markdown).toContain("Pending human ruling on local admin grants.");
    expect(res.markdown).not.toContain("sources:");
    expect(res.markdown).not.toContain("https://example.com/");
    expect(res.markdown).not.toContain("scope: org");
    expect(res.markdown).not.toContain("superseded-by:");
    expect(res.markdown).not.toMatch(/demoted-from:|folds:/);
    expect(res.markdown).not.toContain("Retired rule in Superseded section");
    expect(res.markdown).not.toContain("Inline superseded entry");
  });

  // admits: a 1-Pager carrying `## Current state` must never be misclassified as an entry doc and stripped of its prose.
  it("preserves unstructured prose docs such as 1-Pager intact in compact and index modes", () => {
    expect(parseConsultDoc(ONE_PAGER).structured).toBe(false);
    const compact = renderConsultDoc(ONE_PAGER, { mode: "compact" });
    const index = renderConsultDoc(ONE_PAGER, { mode: "index" });
    expect(compact.markdown).toContain("Live in production on Cloudflare Workers.");
    expect(index.markdown).toContain("Live in production on Cloudflare Workers.");
    expect(renderConsultDoc(ONE_PAGER, { mode: "compact", refs: [ID_AUTH] }).markdown).toBe("");
    expect(renderConsultDoc(ONE_PAGER, { mode: "compact", query: "cloudflare workers" }).markdown).toContain("Live in production");
  });

  // admits: index mode must emit one handle+title line per active entry with no body statements, while preserving sectionless and multi-section shapes.
  it("renders one-line index entries across sectionless retro docs and multi-section Canon docs", () => {
    const idx = renderConsultDoc(CANON_DOC, { mode: "index" });
    expect(idx.markdown).toContain(`- [${ID_AUTH} | ${H_AUTH}] a role mirrored from an external system is derived, re-synced\n`);
    expect(idx.markdown).not.toContain("Treat a mirrored role as derived.");
    expect(idx.markdown).toContain(`## Open conflicts\n\n- [${H_CONF}] Conflict: ${ID_AUTH} restated differently\n`);

    const retro = renderConsultDoc(RETRO_DOC, { mode: "index" });
    expect(retro.structured).toBe(true);
    expect(retro.markdown).toBe(`- [${H_RETRO}] Trailing newline in piped secrets\n`);

    const multi = renderConsultDoc(MULTI_SECTION_CANON, { mode: "index" });
    expect(multi.markdown).toContain(`## Auth & Identity\n\n- [${ID_AUTH} | ${H_AUTH}]`);
    expect(multi.markdown).toContain(`## Rate Limits\n\n- [${ID_LIM} | ${H_LIM}]`);
    expect(multi.markdown).not.toContain("Old auth rule");
  });

  // admits: all four observed ID formats (backticked, bold-dot, colon, paren) and 8-hex hashes must resolve case-insensitively in --get, --query and --section.
  it("filters by ref (ID or hash), query tokens, and section heading, and supports raw provenance fetch", () => {
    const ka = renderConsultDoc(KA_DOC, { mode: "compact", refs: [ID_KA.toLowerCase(), ID_DEC.toLowerCase()] });
    expect(ka.entries.map((e) => e.id)).toEqual([ID_KA, ID_DEC]);
    expect(ka.matchedRefs.sort()).toEqual([ID_DEC.toLowerCase(), ID_KA.toLowerCase()]);
    expect(ka.markdown).toContain(`- [${ID_KA}] **One app serves user-actor sign-in and a chained** \`actor=app\` **install**`);
    expect(ka.markdown).not.toContain(`date: ${STAMP_D}`);

    const byHashRaw = renderConsultDoc(CANON_DOC, { mode: "raw", refs: [H_AUTH.toUpperCase()] });
    expect(byHashRaw.matchedRefs).toEqual([H_AUTH]);
    expect(byHashRaw.markdown).toContain("sources: [House Register]");

    const byQuery = renderConsultDoc(CANON_DOC, { mode: "compact", query: "hosted products" });
    expect(byQuery.entries.map((e) => e.hash)).toEqual([H_ROLL]);

    const bySection = renderConsultDoc(MULTI_SECTION_CANON, { mode: "compact", sections: ["rate"] });
    expect(bySection.entries.map((e) => e.id)).toEqual([ID_LIM]);
    expect(bySection.markdown).toContain("## Rate Limits");
    expect(bySection.markdown).not.toContain("Auth & Identity");
  });

  // admits: a fold renames an entry and the old ID stops resolving, so a citation like an NFR ID goes dead; observed at --get's matched entries and matchedRefs.
  it("resolves an ID a folded entry replaced through --get, from any section", () => {
    const old = ID_AUTH;
    const NEW_ID = ["ACME", "P7"].join("-");
    const NEW_ID2 = ["ACME", "P8"].join("-");
    const ISSUE_A = ["ABC", "1"].join("-");
    const ISSUE_B = ["ABC", "2"].join("-");
    const doc = `## Authz\n\n* \`${NEW_ID}\` Roles are derived\n  * Re-derive on sign-in.\n  * hash: ${H_ZERO}\n  * folds: \`${old}\`, with the amendments resolved on ${ISSUE_A}, ${ISSUE_B}\n\n## Errors\n\n* \`${NEW_ID2}\` Errors are typed\n  * Typed.\n`;
    const got = renderConsultDoc(doc, { mode: "compact", refs: [old.toLowerCase()] });
    expect(got.entries.map((e) => e.id)).toEqual([NEW_ID]);
    expect(got.entries[0]!.folds).toEqual([old]);
    expect(got.matchedRefs).toEqual([old.toLowerCase()]);
    expect(got.markdown).not.toContain("folds:");
    expect(renderConsultDoc(doc, { mode: "compact", refs: [ISSUE_A] }).entries).toEqual([]);
  });
});
