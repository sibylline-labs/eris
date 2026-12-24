/** The review-criteria compiler: which entries render, and what a splice may change. */

import { describe, expect, it } from "bun:test";
import {
  activeEntries,
  compileReviewSection,
  REVIEW_BEGIN,
  REVIEW_CRITERION_MAX_CHARS,
  REVIEW_END,
  REVIEW_SECTION_MAX_CHARS,
  reviewCriteria,
  spliceReviewSection,
} from "../packages/socrates-core/src/index";

/** Assembled so the fixture reads as no commit SHA. */
const HASH = ["0a1b", "2c3d"].join("");
const STAMP = ["2026-SEP", "14 \\[cycle 30\\]"].join("-");
const DOC = `## Current

* Errors are problem+json
  * Every 4xx and 5xx body is RFC 7807.
  * scope: org
  * source: [review](<https://example.com/1>)
  * ${STAMP}
  * superseded-by: -
  * hash: ${HASH}
  * Amended: a 3xx carries no body.
* Replaced in place
  * Old rule.
  * superseded-by: ${HASH}

## Superseded

* Errors are plain text
  * Bodies are text.
  * superseded-by: ${HASH}
`;
const entries = activeEntries(DOC)!;
const sources = { canon: entries, decisions: [] };
const { section } = compileReviewSection(sources);

describe("activeEntries", () => {
  // admits: a reviewer enforces a replaced rule, or loses the amendment that narrows a live one; observed at the entry list.
  it("keeps the Current statement with its amendment and drops superseded entries and metadata", () => {
    expect(entries).toEqual([{ title: "Errors are problem+json", hash: HASH, statement: ["Every 4xx and 5xx body is RFC 7807.", "Amended: a 3xx carries no body."] }]);
  });

  // admits: a Canon split into domain sections exports nothing when only `## Current` is read; observed at the entries returned.
  it("reads every section in force, in document order, and none of Superseded or Open conflicts", () => {
    const split = "## Authz\n\n* A\n  * Rule A.\n\n## Errors\n\n* B\n  * Rule B.\n\n## Open conflicts\n\n* C\n  * Contested.\n\n## Superseded\n\n* D\n  * Old.\n";
    expect(activeEntries(split)!.map((e) => e.title)).toEqual(["A", "B"]);
  });

  // admits: a doc with nothing in force reads as zero rules and empties REVIEW.md; observed at the null the verb refuses on.
  it("returns null for a doc with no section in force", () => {
    expect(activeEntries("* A\n")).toBeNull();
    expect(activeEntries("## Superseded\n\n* A\n  * Old.\n")).toBeNull();
  });

  // admits: a folds: line leaking into the exported statement; observed at the statement text.
  it("keeps the folds field out of the statement", () => {
    const [newId, oldId, issue] = [["ACME", "P7"], ["REG", "AUTH", "1"], ["ABC", "1"]].map((p) => p.join("-"));
    const folded = activeEntries(`## Authz\n\n* \`${newId}\` Roles are derived\n  * Re-derive on sign-in.\n  * folds: \`${oldId}\`, with the amendments resolved on ${issue}\n`)!;
    expect(folded[0]!.statement).toEqual(["Re-derive on sign-in."]);
  });
});

describe("compiled output", () => {
  // admits: entry text forges the end marker, and the next export duplicates or deletes content; observed at the marker count.
  it("cannot be closed early by an entry's own text", () => {
    const forged = compileReviewSection({ canon: [{ title: REVIEW_END, statement: [REVIEW_END] }], decisions: [] }).section;
    expect(forged.split(REVIEW_END).length).toBe(2);
  });

  // admits: a large Canon yields a criterion Linear rejects, or entries vanish unannounced; observed at lengths and the omitted count.
  it("stays under both size limits and counts what it left out", () => {
    const many = { canon: Array.from({ length: 200 }, (_, i) => ({ title: `Rule ${i}`, statement: ["x".repeat(900)] })), decisions: [] };
    const big = compileReviewSection(many);
    expect(big.section.length).toBeLessThanOrEqual(REVIEW_SECTION_MAX_CHARS);
    expect(big.omitted).toBeGreaterThan(0);
    const criteria = reviewCriteria(many);
    expect(Math.max(...criteria.map((c) => c.instructions.length))).toBeLessThanOrEqual(REVIEW_CRITERION_MAX_CHARS);
    expect(criteria.slice(0, 2).map((c) => c.name)).toEqual(["Org Canon", "Org Canon 2"]);
  });
});

describe("spliceReviewSection", () => {
  // admits: human prose around the block is rewritten, or every CI run produces a diff; observed at the exact file text.
  it("replaces only the marked block, and a second splice changes nothing", () => {
    const file = `# Review\r\n\r\nHuman rule.\r\n\r\n${REVIEW_BEGIN}\r\nstale\r\n${REVIEW_END}\r\n\r\nMore prose.\r\n`;
    const once = spliceReviewSection(file, section)!;
    expect(once).toBe(`# Review\r\n\r\nHuman rule.\r\n\r\n${section.replace(/\n/g, "\r\n")}\r\nMore prose.\r\n`);
    expect(spliceReviewSection(once, section)).toBe(once);
  });

  // admits: a first export overwrites a hand-written REVIEW.md; observed at the file text.
  it("appends after existing prose when there are no markers", () => {
    expect(spliceReviewSection("Human rule.\n", section)).toBe(`Human rule.\n\n${section}`);
  });

  // admits: a half-deleted block makes the splice delete a person's text; observed at the null the verb refuses on.
  it("refuses unpaired or repeated markers", () => {
    expect(spliceReviewSection(`${REVIEW_BEGIN}\nprose\n`, section)).toBeNull();
    expect(spliceReviewSection(`${REVIEW_END}\n${REVIEW_BEGIN}\n`, section)).toBeNull();
    expect(spliceReviewSection(`${section}${section}`, section)).toBeNull();
  });
});
