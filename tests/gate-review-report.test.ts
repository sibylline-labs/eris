/**
 * `review-report@1` end-to-end: pure frontmatter parsing, canonical digest, pass/staleness
 * derivation, `eris gate record --review-report`, `eris gate check` (public fail-closed default vs
 * `gatePlugin({ reviews })` composed through `eris/sdk`), target head/diff resolution in real git
 * checkouts under `.scratch/`, and `eris gate ci` unlock judging.
 */

import { afterAll, beforeAll, beforeEach, describe, expect, it, setDefaultTimeout } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  classIds,
  computeGatesBundleSha,
  decodeReviewReport,
  deriveReviewPass,
  EFFORTS,
  effortMeets,
  extractReviewEndorseFinding,
  formatReviewReport,
  GATE_REVIEW_EFFORTS,
  GATE_REVIEW_REPORT_SCHEMA,
  type GateMandateStamp,
  type GateReviewFinding,
  type GateReviewReport,
  type GatesOrgBundle,
  type GatesSettings,
  headMatches,
  independenceFailure,
  isNonReviewerActor,
  isSessionActor,
  isSubagentActor,
  isValidTargetRepo,
  parseReviewReport,
  ROUTING_EFFORTS,
  reviewEndorseScope,
  reviewReceiptBindingFailure,
  reviewReportDigest,
  sameActor,
  scanOutsideFences,
  sha256Hex,
  skillDigest,
  staleness,
  vocabularyClasses,
} from "eris/gates-contract";
import { composeCli, gatePlugin, type GateReviews, HANDLERS, main, PLUGINS, REGISTRY, type ReviewFreshness } from "eris/sdk";
import { resolveActor } from "../plugins/gate/actor";
import { resolveTargetHead } from "../plugins/gate/artifact";
import { statusOf } from "../plugins/gate/check";
import { gateHandler, type GateDeps } from "../plugins/gate/gate";
import type { GateDefaults } from "../plugins/gate/index";
import { liveGit, memoReads } from "../plugins/gate/git";
import { GateFailure } from "../plugins/gate/failure";
import { knownActors } from "../plugins/gate/record";
import { surfaceHandler } from "../plugins/gate/surface-verb";
import { checkUnlock, humanSignoff } from "../plugins/gate/unlock";
import { CliExit } from "../src/cli/ts-verb";
import { type FakeGh, fakeGh } from "./helpers/fake-gh";

setDefaultTimeout(60_000);

const REPO = resolve(import.meta.dir, "..");
const ORG = "01HZX3K5Q8W2N4R6T8V0Y2B4D6";
const LOGIN = ["sib", ORG, "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_AbCdE"].join("_");
const ISSUE = "ABC-42";
const LEDGER = "ABC-99";
const SKILL_NAME = "code-quality-review";
const VOCAB_PATH = "docs/vocabulary/secrets.md";
const VOCAB_MD = [
  "# Secrets vocabulary",
  "",
  "## S1 — Secret leak",
  "Details.",
  "",
  "```markdown",
  "## S99 — Fenced example must not count",
  "```",
  "",
  "## Class S2 — Missing redaction",
  "Details.",
  "",
  "## S3: Weak token scope",
  "Details.",
  "",
].join("\n");
const VOCAB_SHA = sha256Hex(VOCAB_MD);
const SKILL_SHA = skillDigest([{ path: "SKILL.md", bytes: Buffer.from("# Review skill\n", "utf8") }]);
const HARNESS_SHA = "c".repeat(40);

function makeReport(over: Partial<GateReviewReport> = {}): GateReviewReport {
  return {
    schema: GATE_REVIEW_REPORT_SCHEMA,
    target: { repo: "example-org/example-repo", pr: 17, head_sha: "a".repeat(40), diff_sha256: "b".repeat(64) },
    surface: "secrets",
    effort: "high",
    reviewer: {
      actor: "session:reviewer-1",
      model: "model-alpha",
      fresh_context: true,
      skill: { name: SKILL_NAME, harness_sha: HARNESS_SHA, sha256: SKILL_SHA },
      vocabulary: { path: VOCAB_PATH, sha256: VOCAB_SHA },
    },
    author: { actor: "author@example.com" },
    classes_checked: ["S1", "S2", "S3"],
    findings: [],
    ...over,
  };
}

function makeFinding(over: Partial<GateReviewFinding> = {}): GateReviewFinding {
  return {
    id: "item-1",
    severity: "major",
    class: "S1",
    file: "src/secret.ts",
    line: 12,
    status: "open",
    evidence: "token logged verbatim",
    ...over,
  };
}

describe("pure review-report@1 parsing, digest, and derivation", () => {
  // admits: boundary-io: untrusted YAML frontmatter (BOM, CRLF, bare YAML, unclosed fences, non-map YAML, unknown keys, and any verdict key including null/empty) must parse or fail closed with gate-review-report-invalid before any write.
  it("parses valid frontmatter (BOM + CRLF + body, bare YAML) and refuses invalid or verdict-bearing reports", () => {
    const report = makeReport();
    const body = "## Summary\n\nClean review.";
    const crlf = `\uFEFF${formatReviewReport(report, body).replace(/\n/g, "\r\n")}`;
    const parsed = parseReviewReport(crlf, "--review-report r.md");
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value.report).toEqual(report);
    expect(parsed.value.body).toBe(body.replace(/\n/g, "\r\n"));
    expect(reviewReportDigest(parsed.value.report, parsed.value.body)).toBe(reviewReportDigest(report, body.replace(/\n/g, "\r\n")));

    const bare = parseReviewReport(JSON.stringify(report), "bare.json");
    expect(bare.ok).toBe(true);
    if (bare.ok) expect(bare.value.body).toBe("");

    for (const bad of [
      "---\nschema: review-report@1\nno closing fence",
      "---\n- list\n- not-a-map\n---\n",
      "---\n: bad: yaml: [\n---\n",
      formatReviewReport(report).replace("effort: high", "effort: high\nextra_field: nope"),
      formatReviewReport(report).replace("effort: high", "effort: high\nverdict: PASS"),
      formatReviewReport(report).replace("effort: high", "effort: high\nverdict: null"),
      formatReviewReport(report).replace("effort: high", "effort: high\nverdict:"),
    ]) {
      const res = parseReviewReport(bad, "bad.md");
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.failure.slug).toBe("gate-review-report-invalid");
        expect(res.failure.exit).toBe(3);
      }
    }
    expect(decodeReviewReport({ ...report, verdict: undefined })._tag).toBe("Failure");
  });

  // admits: algorithmic: multi-branch derivation across open findings, NFKC/zero-width actor matching, exact-row refutation endorsement, independence, class coverage, effort ordering, and head/diff source labels has no type or schema check.
  it("derives pass/blocking/drift across findings, refutations, independence, classes, effort, and head/diff", () => {
    const base = makeReport();
    expect(deriveReviewPass(base)).toEqual({ pass: true, verdict: "PASS" });

    // Open minor/nit or fixed blocking pass; open major fails.
    expect(deriveReviewPass(makeReport({ findings: [makeFinding({ severity: "minor" }), makeFinding({ id: "item-2", severity: "blocking", status: "fixed" })] })).pass).toBe(true);
    const openMajor = deriveReviewPass(makeReport({ findings: [makeFinding()] }));
    expect(openMajor).toMatchObject({ pass: false, status: "blocking", reason: "open-findings" });

    // Self-refuted and author-refuted (including zero-width / case tricks) fail; vouched second reviewer or human passes.
    const raised = makeFinding({ status: "open" });
    const refutedByRaiser = makeFinding({ status: "refuted", refuted_by: "session:REVIEWER-1\u200B" });
    expect(deriveReviewPass(makeReport({ findings: [refutedByRaiser] }))).toMatchObject({ pass: false, status: "blocking", reason: "self-refuted" });

    const refutedByAuthor = makeFinding({ status: "refuted", refuted_by: "AUTHOR@example.com" });
    expect(deriveReviewPass(makeReport({ findings: [refutedByAuthor] }))).toMatchObject({ pass: false, status: "blocking", reason: "self-refuted" });

    // Unvouched stranger named in agreed_by or raised_by does not count.
    const forged = makeFinding({ status: "refuted", raised_by: "session:stranger", agreed_by: ["session:other-stranger"] });
    expect(deriveReviewPass(makeReport({ findings: [forged] }))).toMatchObject({ pass: false, status: "blocking", reason: "self-refuted" });

    // Second reviewer's own report refuting a prior recorded finding row passes; mismatched finding row fails.
    const secondReport = makeReport({
      reviewer: { ...base.reviewer, actor: "session:reviewer-2" },
      findings: [{ ...raised, status: "refuted", raised_by: "session:reviewer-1", refuted_by: "session:reviewer-2" }],
    });
    expect(deriveReviewPass(secondReport, { known: { reviewed: [{ actor: "session:reviewer-1", findings: [raised] }], humans: [] } })).toEqual({ pass: true, verdict: "PASS" });
    expect(
      deriveReviewPass(secondReport, {
        known: { reviewed: [{ actor: "session:reviewer-1", findings: [{ ...raised, line: 99 }] }], humans: [] },
      }),
    ).toMatchObject({ pass: false, status: "blocking", reason: "self-refuted" });

    // Human-grant receipt actor endorsing a refutation passes.
    const humanEndorsed = makeReport({ findings: [{ ...raised, status: "refuted", agreed_by: ["human@example.com"] }] });
    expect(deriveReviewPass(humanEndorsed, { known: { reviewed: [], humans: ["human@example.com"] } })).toEqual({ pass: true, verdict: "PASS" });

    // Independence & fresh context.
    expect(sameActor("Author@Example.com", "author@example.com\u200B")).toBe(true);
    expect(deriveReviewPass(makeReport({ reviewer: { ...base.reviewer, actor: "AUTHOR@example.com" } }))).toMatchObject({ pass: false, status: "blocking", reason: "not-independent" });
    expect(deriveReviewPass(makeReport({ reviewer: { ...base.reviewer, fresh_context: false } }))).toMatchObject({ pass: false, status: "blocking", reason: "not-fresh" });

    // Vocabulary classes & effort.
    expect(deriveReviewPass(base, { vocabularyClasses: ["S1", "S2", "S3", "S4"] })).toMatchObject({ pass: false, status: "blocking", reason: "missing-classes" });
    expect(effortMeets("high", "medium")).toBe(true);
    expect(effortMeets("medium", "high")).toBe(false);
    expect(deriveReviewPass(base, { requiredEffort: "max" })).toMatchObject({ pass: false, status: "blocking", reason: "insufficient-effort" });

    // Head and diff drift + short/empty/non-hex/over-long sha fail-closed.
    expect(headMatches("a".repeat(40), "a".repeat(7))).toBe(true);
    expect(headMatches("A".repeat(40), "a".repeat(7))).toBe(true);
    expect(headMatches("a".repeat(64), "a".repeat(64))).toBe(true);
    expect(headMatches("a".repeat(40), "")).toBe(false);
    expect(headMatches("a".repeat(40), "aaaaaa")).toBe(false);
    expect(headMatches("zzzzzzz", "zzzzzzz")).toBe(false);
    expect(headMatches("aaaaaaa", "aaaaaaa-evil")).toBe(false);
    expect(headMatches("aaaaaaa-evil", "aaaaaaa")).toBe(false);
    expect(headMatches("a".repeat(65), "a".repeat(40))).toBe(false);
    expect(headMatches("a".repeat(40), "a".repeat(65))).toBe(false);
    expect(headMatches(` ${"a".repeat(40)}`, "a".repeat(40))).toBe(false);
    expect(headMatches("a".repeat(40), `${"a".repeat(40)}\n`)).toBe(false);
    expect(deriveReviewPass(base, { headSha: "d".repeat(40), headSource: "--head-sha" })).toMatchObject({
      pass: false,
      status: "drift",
      reason: "head-mismatch",
      why: `review-report target.head_sha ${"a".repeat(12)} does not match PR head (--head-sha) ${"d".repeat(12)}`,
    });
    expect(deriveReviewPass(base, { headSha: "a".repeat(40), diffSha256: "", headSource: "--head-sha" })).toMatchObject({
      pass: false,
      status: "drift",
      reason: "diff-mismatch",
      why: `review-report target.diff_sha256 ${"b".repeat(12)} does not match PR diff (--head-sha) (commit ${"a".repeat(12)} not in checkout)`,
    });
    expect(deriveReviewPass(base, { diffSha256: "e".repeat(64), diffSource: "--diff-sha256" })).toMatchObject({
      pass: false,
      status: "drift",
      reason: "diff-mismatch",
      why: `review-report target.diff_sha256 ${"b".repeat(12)} does not match PR diff (--diff-sha256) ${"e".repeat(12)}`,
    });
    // Programmatic report carrying "" or non-hex diff_sha256 must never match resolveTargetHead's "" sentinel or another non-hex string.
    expect(deriveReviewPass(makeReport({ target: { ...base.target, diff_sha256: "" } }), { diffSha256: "" })).toMatchObject({
      pass: false,
      status: "drift",
      reason: "diff-mismatch",
    });
    expect(deriveReviewPass(makeReport({ target: { ...base.target, diff_sha256: "z".repeat(64) } }), { diffSha256: "z".repeat(64) })).toMatchObject({
      pass: false,
      status: "drift",
      reason: "diff-mismatch",
    });
  });

  // admits: algorithmic: fenced-block exclusion, class heading formats, sorted NUL-delimited skill hashing, and staleness comparisons govern cross-build digest and staleness parity.
  it("extracts vocabulary classes outside fences, computes order-independent skillDigest, and reports staleness", () => {
    const dup = `${VOCAB_MD}\n## S1 - Duplicate\n`;
    expect(classIds(dup)).toEqual(["S1", "S2", "S3", "S1"]);
    expect(vocabularyClasses(dup)).toEqual(["S1", "S2", "S3"]);

    const a = { path: "SKILL.md", bytes: Buffer.from("one", "utf8") };
    const b = { path: "ref/check.md", bytes: Buffer.from("two", "utf8") };
    expect(skillDigest([a, b])).toBe(skillDigest([b, a]));
    expect(skillDigest([a, b])).not.toBe(skillDigest([a, { path: "ref/check.md", bytes: Buffer.from("three", "utf8") }]));

    const report = makeReport();
    expect(staleness(report, { skill: { sha256: SKILL_SHA, mainSha: HARNESS_SHA }, vocabulary: { sha256: VOCAB_SHA } })).toEqual([]);
    const moved = staleness(report, { skill: { sha256: "1".repeat(64), mainSha: "e".repeat(40) }, vocabulary: { sha256: "2".repeat(64) } });
    expect(moved).toHaveLength(2);
    expect(moved[0]).toContain("is behind main@eeeeeeeeeeee");
    expect(moved[1]).toContain("is behind main@222222222222");

    const unreadable = staleness(report, { skill: { why: "no harness clone" }, vocabulary: { why: "missing on main" } });
    expect(unreadable).toEqual([
      `cannot verify review skill ${SKILL_NAME}@${HARNESS_SHA.slice(0, 12)}: no harness clone`,
      `cannot verify review vocabulary ${VOCAB_PATH}: missing on main`,
    ]);
  });

  // admits: algorithmic: reviewEndorseScope must canonicalize valid finding/issue pairs and reject delimiter smuggling (&, =, ?, whitespace, comma), mixed-case bearer prefixes, and invalid issue keys; GateReviewFinding.id is NonEmptyText so no schema holds it.
  it("builds canonical review:endorse scopes and rejects smuggled or bearer-prefixed finding ids", () => {
    expect(reviewEndorseScope("item-1", "ABC-42")).toBe("sr:us:mandate:review:endorse?finding=item-1&work_ref=linear:ABC-42");
    expect(reviewEndorseScope("sec/finding.1:a_b", "ABC-42")).toBe("sr:us:mandate:review:endorse?finding=sec/finding.1:a_b&work_ref=linear:ABC-42");

    const mndPrefix = ["mnd", "01HZX3K5Q8W2N4R6T8V0Y2B4D6"].join("_");
    const mctPrefix = ["MCT", "01HZX3K5Q8W2N4R6T8V0Y2B4D6"].join("_");
    for (const badId of [
      "",
      "item-1&extra=1",
      "item-1&work_ref=linear:ABC-99",
      "item=1",
      "item?1",
      "item 1",
      "item,1",
      mndPrefix,
      mctPrefix,
      "x".repeat(500),
    ]) {
      expect(reviewEndorseScope(badId, "ABC-42")).toBeNull();
    }
    for (const badIssue of ["", "abc-42", "ABC-0", "ABC-01", "ABCDEFGHIJKLMNOPQ-1", "ABC-1000000000", "ABC-42&x=1", "not-an-issue"]) {
      expect(reviewEndorseScope("item-1", badIssue)).toBeNull();
    }
  });

  // admits: algorithmic: extractReviewEndorseFinding must select the single refuted blocking/major finding while ignoring minor/fixed findings and fail closed on 0 reports, open high findings, 0 or >1 refuted high findings, and invalid scopes.
  it("extracts a single refuted blocking/major finding and fails closed on every other report shape", () => {
    const refutedMajor = makeFinding({ id: "item-1", severity: "major", status: "refuted" });
    const fixedBlocking = makeFinding({ id: "item-2", severity: "blocking", status: "fixed" });
    const openMinor = makeFinding({ id: "item-3", severity: "minor", status: "open" });

    const single = extractReviewEndorseFinding([makeReport({ findings: [refutedMajor, fixedBlocking, openMinor] })], ISSUE);
    expect(single).toEqual({
      ok: true,
      finding: refutedMajor,
      findingId: "item-1",
      scope: `sr:us:mandate:review:endorse?finding=item-1&work_ref=linear:${ISSUE}`,
    });

    expect(extractReviewEndorseFinding([], ISSUE)).toMatchObject({ ok: false, reason: "no_review_report" });
    expect(
      extractReviewEndorseFinding([makeReport({ findings: [refutedMajor, makeFinding({ id: "item-4", severity: "blocking", status: "open" })] })], ISSUE),
    ).toMatchObject({ ok: false, reason: "open_findings" });
    expect(extractReviewEndorseFinding([makeReport({ findings: [fixedBlocking, openMinor] })], ISSUE)).toMatchObject({
      ok: false,
      reason: "no_refuted_high_finding",
    });
    expect(
      extractReviewEndorseFinding(
        [makeReport({ findings: [refutedMajor, makeFinding({ id: "item-5", severity: "blocking", status: "refuted" })] })],
        ISSUE,
      ),
    ).toMatchObject({ ok: false, reason: "multiple_refuted_high_findings" });
    const leakedMnd = ["mnd", ORG, "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_AbCdE"].join("_");
    const leakedMct = ["mct", ORG, "ZyXwVuTsRqPoNmLkJiHgFeDcBa9876543210-_ZyXwV"].join("_");
    for (const badId of ["item-1&extra=1", leakedMnd, leakedMct, "item-1\nslug: forged-slug"]) {
      const bad = extractReviewEndorseFinding([makeReport({ findings: [makeFinding({ id: badId, severity: "major", status: "refuted" })] })], ISSUE);
      expect(bad).toEqual({
        ok: false,
        reason: "invalid_scope",
        detail: "the finding id and issue do not form a review:endorse mandate scope",
      });
    }
  });

  // admits: algorithmic: direct-root MandateStamp recognition requires id === root_id, matching canonical review:endorse scope for (finding, issue), and exact finding-row equality; cross-field runtime invariants cannot be enforced by types.
  it("accepts a direct-root review:endorse MandateStamp and rejects delegated child, wrong finding, wrong issue, gate:skip stamp, and row swaps", () => {
    const finding = makeFinding({ id: "item-1", severity: "blocking", status: "refuted" });
    const report = makeReport({ findings: [finding] });
    const rootId = "01JZ8K3M4N5P6Q7R8S9T0V1W3R";
    const childId = "01JZ8K3M4N5P6Q7R8S9T0V1W3C";
    const scope = `sr:us:mandate:review:endorse?finding=item-1&work_ref=linear:${ISSUE}`;
    const directStamp: GateMandateStamp = {
      id: rootId,
      use_id: "01JZ8K3M4N5P6Q7R8S9T0V1W01",
      root_id: rootId,
      scope,
      chain_digest: "A".repeat(43),
      attestation: "aa.bb.cc",
    };

    expect(
      deriveReviewPass(report, {
        issue: ISSUE,
        mandateActive: true,
        known: { reviewed: [], humans: [], endorsed: [{ finding, issue: ISSUE, stamp: directStamp }] },
      }),
    ).toEqual({ pass: true, verdict: "PASS" });

    // Delegated child (id !== root_id) fails closed.
    expect(
      deriveReviewPass(report, {
        issue: ISSUE,
        mandateActive: true,
        known: { reviewed: [], humans: [], endorsed: [{ finding, issue: ISSUE, stamp: { ...directStamp, id: childId } }] },
      }),
    ).toMatchObject({ pass: false, status: "blocking", reason: "self-refuted" });

    // Wrong finding id in stamp scope fails closed.
    expect(
      deriveReviewPass(report, {
        issue: ISSUE,
        mandateActive: true,
        known: {
          reviewed: [],
          humans: [],
          endorsed: [{ finding, issue: ISSUE, stamp: { ...directStamp, scope: `sr:us:mandate:review:endorse?finding=item-2&work_ref=linear:${ISSUE}` } }],
        },
      }),
    ).toMatchObject({ pass: false, status: "blocking", reason: "self-refuted" });

    // Wrong issue in stamp scope or receipt issue fails closed.
    expect(
      deriveReviewPass(report, {
        issue: ISSUE,
        mandateActive: true,
        known: {
          reviewed: [],
          humans: [],
          endorsed: [{ finding, issue: "ABC-99", stamp: { ...directStamp, scope: "sr:us:mandate:review:endorse?finding=item-1&work_ref=linear:ABC-99" } }],
        },
      }),
    ).toMatchObject({ pass: false, status: "blocking", reason: "self-refuted" });

    // gate:skip stamp never counts as review:endorse.
    expect(
      deriveReviewPass(report, {
        issue: ISSUE,
        mandateActive: true,
        known: {
          reviewed: [],
          humans: [],
          endorsed: [{ finding, issue: ISSUE, stamp: { ...directStamp, scope: `sr:us:mandate:gate:skip?gate=adversarial-review&work_ref=linear:${ISSUE}` } }],
        },
      }),
    ).toMatchObject({ pass: false, status: "blocking", reason: "self-refuted" });

    // Finding-row swap with the same id (different line/evidence) fails closed.
    expect(
      deriveReviewPass(report, {
        issue: ISSUE,
        mandateActive: true,
        known: { reviewed: [], humans: [], endorsed: [{ finding: { ...finding, line: 99 }, issue: ISSUE, stamp: directStamp }] },
      }),
    ).toMatchObject({ pass: false, status: "blocking", reason: "self-refuted" });
  });

  // admits: algorithmic: under mandateActive: true, prose human grants must fail closed while second independent reviewers still pass; when mandateActive is false or omitted, legacy prose human grants still hold.
  it("fails closed on un-stamped human names under mandateActive while preserving second-reviewer and non-Mandate legacy behavior", () => {
    const raised = makeFinding({ id: "item-1", status: "open" });
    const humanEndorsed = makeReport({ findings: [{ ...raised, status: "refuted", agreed_by: ["human@example.com"] }] });

    expect(deriveReviewPass(humanEndorsed, { issue: ISSUE, mandateActive: false, known: { reviewed: [], humans: ["human@example.com"] } })).toEqual({
      pass: true,
      verdict: "PASS",
    });
    expect(deriveReviewPass(humanEndorsed, { issue: ISSUE, known: { reviewed: [], humans: ["human@example.com"] } })).toEqual({
      pass: true,
      verdict: "PASS",
    });
    const underMandate = deriveReviewPass(humanEndorsed, { issue: ISSUE, mandateActive: true, known: { reviewed: [], humans: ["human@example.com"] } });
    expect(underMandate).toMatchObject({ pass: false, status: "blocking", reason: "self-refuted" });
    if (!underMandate.pass) expect(underMandate.why).toContain("direct-root review:endorse mandate stamp");

    // Second independent reviewer still holds under mandateActive: true.
    const secondReport = makeReport({
      reviewer: { ...makeReport().reviewer, actor: "session:reviewer-2" },
      findings: [{ ...raised, status: "refuted", raised_by: "session:reviewer-1", refuted_by: "session:reviewer-2" }],
    });
    expect(
      deriveReviewPass(secondReport, {
        issue: ISSUE,
        mandateActive: true,
        known: { reviewed: [{ actor: "session:reviewer-1", findings: [raised] }], humans: [] },
      }),
    ).toEqual({ pass: true, verdict: "PASS" });
  });

  // admits: algorithmic: effortMeets must fail closed on unknown effort ranks (never 0 >= -1) and share one source of truth with EFFORTS and ROUTING_EFFORTS including xhigh.
  it("fails closed in effortMeets on unknown effort ranks and unifies GATE_REVIEW_EFFORTS, EFFORTS, and ROUTING_EFFORTS", () => {
    expect(GATE_REVIEW_EFFORTS).toBe(ROUTING_EFFORTS);
    expect(EFFORTS).toBe(GATE_REVIEW_EFFORTS);
    expect([...GATE_REVIEW_EFFORTS]).toEqual(["low", "medium", "high", "xhigh", "max"]);

    expect(effortMeets("xhigh", "high")).toBe(true);
    expect(effortMeets("high", "xhigh")).toBe(false);
    expect(effortMeets("max", "xhigh")).toBe(true);
    expect(effortMeets("low", "unknown" as never)).toBe(false);
    expect(effortMeets("unknown" as never, "low")).toBe(false);
    expect(effortMeets("unknown" as never, "unknown" as never)).toBe(false);
    expect(deriveReviewPass(makeReport({ effort: "high" }), { requiredEffort: "xhigh" })).toMatchObject({
      pass: false,
      status: "blocking",
      reason: "insufficient-effort",
    });
    expect(deriveReviewPass(makeReport({ effort: "xhigh" }), { requiredEffort: "xhigh" })).toEqual({ pass: true, verdict: "PASS" });
    expect(deriveReviewPass(makeReport({ effort: "low" }), { requiredEffort: "bogus" as never })).toMatchObject({
      pass: false,
      status: "blocking",
      reason: "insufficient-effort",
    });
  });

  // admits: algorithmic: target.repo must validate <owner>/<repo> slugs at schema decode and runtime, and deriveReviewPass must reject expectedRepo mismatches case-insensitively.
  it("validates target.repo slugs at schema decode and runtime and rejects expectedRepo mismatches", () => {
    for (const okRepo of ["o/r", "example-org/example-repo", "acme/.github", "Org_1/repo.name-2"]) {
      expect(isValidTargetRepo(okRepo), okRepo).toBe(true);
      expect(decodeReviewReport(makeReport({ target: { ...makeReport().target, repo: okRepo } }))._tag, okRepo).toBe("Success");
    }
    for (const badRepo of ["", "bare", "a/b/c", "../../evil", "org/..", "org/.", "org/-repo", "-org/repo", ".org/repo", "org/repo with space", "org/repo\nslug: x"]) {
      expect(isValidTargetRepo(badRepo), JSON.stringify(badRepo)).toBe(false);
      expect(decodeReviewReport(makeReport({ target: { ...makeReport().target, repo: badRepo } }))._tag, JSON.stringify(badRepo)).toBe("Failure");
      expect(deriveReviewPass(makeReport({ target: { ...makeReport().target, repo: badRepo } }))).toMatchObject({
        pass: false,
        status: "blocking",
        reason: "repo-mismatch",
      });
    }
    const rep = makeReport({ target: { ...makeReport().target, repo: "Example-Org/Example-Repo" } });
    expect(deriveReviewPass(rep, { expectedRepo: "example-org/example-repo" })).toEqual({ pass: true, verdict: "PASS" });
    expect(deriveReviewPass(rep, { expectedRepo: "other-org/example-repo" })).toMatchObject({
      pass: false,
      status: "blocking",
      reason: "repo-mismatch",
    });
    expect(deriveReviewPass(rep, { expectedRepo: "not-a-slug" })).toMatchObject({
      pass: false,
      status: "blocking",
      reason: "repo-mismatch",
    });

    // knownActors must not vouch reviewers or v3 review:endorse stamps from receipts targeting another repository.
    const foreignFinding = makeFinding({ id: "item-1", status: "refuted", raised_by: "session:reviewer-1", refuted_by: "session:rev-foreign" });
    const foreignRep = makeReport({
      target: { ...makeReport().target, repo: "other-org/unrelated-repo" },
      reviewer: { ...makeReport().reviewer, actor: "session:rev-foreign" },
      findings: [foreignFinding],
    });
    const rootId = "01JZ8K3M4N5P6Q7R8S9T0V1W9R";
    const foreignV3 = {
      schema: "gate-receipt@v3" as const,
      gate: "adversarial-review",
      issue: ISSUE,
      verdict: "PASS" as const,
      artifact: { _tag: "file" as const, path: "/tmp/x.md", sha256: "0".repeat(64) },
      actor: "session:rev-foreign",
      evidence: [{ kind: "review-report" as const, name: "f.md", report: foreignRep, sha256: reviewReportDigest(foreignRep) }],
      recorded_at: "2026-11-20T09:00:00.000Z",
      mandate: {
        id: rootId,
        use_id: "01JZ8K3M4N5P6Q7R8S9T0V1W91",
        root_id: rootId,
        scope: `sr:us:mandate:review:endorse?finding=item-1&work_ref=linear:${ISSUE}`,
        chain_digest: "A".repeat(43),
        attestation: "aa.bb.cc",
      },
    };
    const filteredKnown = knownActors(ISSUE, "adversarial-review", [foreignV3], undefined, { expectedRepo: "example-org/example-repo" });
    expect(filteredKnown.reviewed).toEqual([]);
    expect(filteredKnown.endorsed).toBeUndefined();
    const matchedKnown = knownActors(ISSUE, "adversarial-review", [foreignV3], undefined, { expectedRepo: "other-org/unrelated-repo" });
    expect(matchedKnown.reviewed).toHaveLength(1);
    expect(matchedKnown.endorsed).toHaveLength(1);
  });

  // admits: algorithmic: CommonMark §4.5 fenced code block parsing (mismatched fence chars, fence lengths, 0-3 vs 4 space indentation, inline backticks, non-closing info strings, unclosed fences) is a parser state machine no type or lint holds.
  it("tracks CommonMark fence character, length, indentation, info strings, and unclosed blocks in classIds and scanOutsideFences", () => {
    // Mismatched fence chars (``` vs ~~~) must not desynchronize.
    const mismatched = ["## AU1 — One", "```md", "~~~", "## AU2 — Inside backtick fence", "```", "## AU3 — After backtick fence"].join("\n");
    expect(classIds(mismatched)).toEqual(["AU1", "AU3"]);

    // 4-backtick fence ignores inner 3-backtick line and closes only at >= 4 backticks.
    const lengths = ["## AU1 — One", "````md", "```", "## AU2 — Still inside", "````", "## AU3 — Outside"].join("\n");
    expect(classIds(lengths)).toEqual(["AU1", "AU3"]);

    // 3-space indented fence opens/closes; 4-space indented backticks are not a fence.
    const indented = ["## AU1 — One", "   ```md", "## AU2 — Inside 3-space fence", "   ```   ", "    ```md", "## AU3 — Outside 4-space code"].join("\n");
    expect(classIds(indented)).toEqual(["AU1", "AU3"]);

    // Inline code on a line (backtick inside backtick info string) is not an opening fence; closing fence with info string does not close.
    const infoRules = ["## AU1 — One", "```inline```", "## AU2 — Not fenced", "```md", "```ts", "## AU3 — Still inside unclosed"].join("\n");
    const scanned = scanOutsideFences(infoRules);
    expect(scanned.unclosed).toBe(true);
    expect(classIds(infoRules)).toEqual(["AU1", "AU2"]);
  });
});

describe("gate record --review-report, gate check, and gatePlugin({ reviews }) seam", () => {
  interface StoredRow {
    comment_id: string;
    created_at: string;
    marker_version: "v2";
    payload: unknown;
    prose?: string;
  }

  let sandbox: string;
  let home: string;
  let server: ReturnType<typeof Bun.serve>;
  let store: Record<string, StoredRow[]>;
  let seen: Array<{ method: string; path: string; body: string }>;
  let clock: number;
  let bundle: GatesOrgBundle;
  let settings: GatesSettings;
  let mandateActive: boolean | undefined;
  let gh: FakeGh;
  let invalidByIssue: Record<string, number> = {};
  let asks: Array<Record<string, unknown>> = [];

  beforeAll(() => {
    mkdirSync(join(REPO, ".scratch"), { recursive: true });
    sandbox = realpathSync(mkdtempSync(join(REPO, ".scratch", "gate-review-")));
    gh = fakeGh(sandbox);
    server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      async fetch(req) {
        const url = new URL(req.url);
        const body = await req.text();
        seen.push({ method: req.method, path: url.pathname, body });
        const sha = await computeGatesBundleSha(bundle, settings);
        if (req.method === "GET" && url.pathname === "/v1/gates/policy") return Response.json({ contract: "gates-contract/v1.5", bundle, bundle_sha: sha });
        if (req.method === "GET" && url.pathname === "/v1/gates/settings") return Response.json({ contract: "gates-contract/v1.5", settings, bundle_sha: sha });
        if (req.method === "GET" && url.pathname === "/v1/gates/receipts") {
          const issue = url.searchParams.get("issue") ?? "";
          return Response.json({
            issue,
            receipts: store[issue] ?? [],
            invalid: invalidByIssue[issue] ?? 0,
            ...(mandateActive !== undefined ? { mandate_active: mandateActive } : {}),
            contract_version: "gates-contract/v1",
          });
        }
        if (req.method === "POST" && url.pathname === "/v1/gates/receipts") {
          const parsed = JSON.parse(body) as { comment_id: string; issue: string; receipt: { gate: string }; prose?: string };
          const row: StoredRow = {
            comment_id: parsed.comment_id,
            created_at: new Date(Date.UTC(2026, 10, 20, 10, 0, clock++)).toISOString(),
            marker_version: "v2",
            payload: parsed.receipt,
            prose: parsed.prose,
          };
          (store[parsed.issue] ??= []).push(row);
          return Response.json(
            { comment_id: parsed.comment_id, issue: parsed.issue, gate: parsed.receipt.gate, created_at: row.created_at, record_sha256: sha256Hex(JSON.stringify(parsed.receipt)), contract_version: "gates-contract/v1" },
            { status: 201 },
          );
        }
        if (req.method === "GET" && url.pathname === "/v1/asks") {
          const issue = url.searchParams.get("issue");
          return Response.json({ asks: issue === null ? asks : asks.filter((a) => (a.binds as { issue?: string }).issue === issue), next: null });
        }
        return Response.json({ status: 404, code: "not_found" }, { status: 404 });
      },
    });
  });

  afterAll(() => {
    server.stop(true);
    rmSync(sandbox, { recursive: true, force: true });
  });

  beforeEach(() => {
    home = realpathSync(mkdtempSync(join(sandbox, "home-")));
    mkdirSync(join(home, ".eris"), { recursive: true, mode: 0o700 });
    writeFileSync(join(home, ".eris", "yaks.json"), JSON.stringify({ url: `http://127.0.0.1:${server.port}`, token: LOGIN }), { mode: 0o600 });
    store = {};
    seen = [];
    clock = 0;
    mandateActive = undefined;
    invalidByIssue = {};
    asks = [];
    bundle = {
      active: "ci",
      postures: {
        ci: { name: "CI", bullets: ["CI posture."], policy: { profile_default: "ci", signoff: { "one-way": "human", "two-way": "self" } } },
      },
      profiles: { ci: ["adversarial-review"] },
      loops: {},
    };
    settings = { staleness: "soft", ci: { check_profile_in_ci: "on", untracked_prs: "block", bot_allowlist: [] } };
  });

  function git(cwd: string, ...args: string[]): string {
    const r = Bun.spawnSync(["git", "-c", "user.email=t@example.com", "-c", "user.name=T", "-c", "commit.gpgsign=false", ...args], { cwd, env: { PATH: process.env.PATH, HOME: home } });
    if (r.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr.toString()}`);
    return r.stdout.toString().trim();
  }

  function write(dir: string, rel: string, text: string): void {
    mkdirSync(join(dir, rel, ".."), { recursive: true });
    writeFileSync(join(dir, rel), text);
  }

  function makeRepo(slug: string, files: Record<string, string>): { dir: string; baseSha: string } {
    const dir = realpathSync(mkdtempSync(join(sandbox, "repo-")));
    git(dir, "init", "-q", "-b", "main");
    git(dir, "remote", "add", "origin", `https://github.com/${slug}.git`);
    for (const [rel, body] of Object.entries(files)) write(dir, rel, body);
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "init");
    const baseSha = git(dir, "rev-parse", "HEAD");
    git(dir, "update-ref", "refs/remotes/origin/main", baseSha);
    return { dir, baseSha };
  }

  function diffDigest(dir: string, base: string, head: string): string {
    const r = Bun.spawnSync(["git", "diff", "--no-ext-diff", "--no-color", base, head], { cwd: dir, env: { PATH: process.env.PATH, HOME: home } });
    if (r.exitCode !== 0) throw new Error(r.stderr.toString());
    return sha256Hex(r.stdout);
  }

  async function runGate(args: string[], opts: { cwd?: string; defaults?: GateDefaults; env?: Record<string, string | undefined> } = {}): Promise<{ code: number; out: string; err: string }> {
    let out = "";
    let err = "";
    const ctx = {
      erisDir: REPO,
      env: { HOME: home, PATH: gh.path, GIT_CEILING_DIRECTORIES: sandbox, ...opts.env },
      stdout: { write: (s: string) => ((out += s), true) },
      stderr: { write: (s: string) => ((err += s), true) },
      format: "text" as const,
    };
    const deps: GateDeps = { home, cwd: opts.cwd ?? sandbox, now: () => new Date("2026-11-20T10:00:00.000Z"), sleep: async () => {}, jitter: () => 0, expectDelaysMs: [0] };
    try {
      return { code: await gateHandler(opts.defaults ?? {}, deps)(args, ctx), out, err };
    } catch (e) {
      if (e instanceof CliExit) return { code: e.code, out, err };
      throw e;
    }
  }

  const freshReviews = (over: Partial<ReviewFreshness> = {}, skills?: GateReviews["skills"]): GateReviews => ({
    ...(skills !== undefined ? { skills } : {}),
    freshness: () => ({
      main: { skill: { sha256: SKILL_SHA, mainSha: HARNESS_SHA }, vocabulary: { sha256: VOCAB_SHA } },
      classes: ["S1", "S2", "S3"],
      notes: [],
      ...over,
    }),
  });

  // admits: algorithmic: actor classification (subagent/doctrine/repo/bare-session across NFKC, zero-width, case, and wrapper tricks), actor_info kind conflicts, and launched_by author matching cannot be enforced by types or Schema.
  it("rejects subagent/machine reviewer actors, actor_info kind mismatches, and author-launched reviewers as not-independent", () => {
    for (const sub of ["subagent:rev-1", "Subagent:rev-1", "\u200Bsubagent:rev-1", "sub\u00ADagent:rev-1", "sub-agent:rev-1", "subagent_1", "subagent/1", "subagent 1", "@subagent:1", "subagent"]) {
      expect(isSubagentActor(sub)).toBe(true);
      expect(isNonReviewerActor(sub)).toBe(true);
      const rep = makeReport({ reviewer: { ...makeReport().reviewer, actor: sub } });
      expect(independenceFailure(rep)).toMatchObject({ reason: "not-independent" });
      expect(deriveReviewPass(rep)).toMatchObject({ pass: false, status: "blocking", reason: "not-independent" });
      expect(reviewReceiptBindingFailure(rep, { actor: sub })).toContain("not-independent");
    }
    for (const machine of [
      `doctrine:rapid@${"a".repeat(12)}`,
      "Doctrine:ci",
      "repo:no-eris-yaml",
      "session:doctrine:fast",
      "session:repo:no-eris-yaml",
      "-doctrine:fast",
      "-repo:no-eris-yaml",
      "---",
      ".",
      "-session:reviewer-1",
      ":session:reviewer-1",
      "session:-session:reviewer-1",
      "session:---",
      "session:",
      "session:   ",
    ]) {
      expect(isNonReviewerActor(machine), machine).toBe(true);
      const rep = makeReport({ reviewer: { ...makeReport().reviewer, actor: machine } });
      expect(independenceFailure(rep), machine).toMatchObject({ reason: "not-independent" });
      expect(reviewReceiptBindingFailure(rep, { actor: machine }), machine).toContain("not-independent");
    }
    expect(isSubagentActor("session:reviewer-1")).toBe(false);
    expect(isSessionActor("session:reviewer-1")).toBe(true);
    for (const nonSession of ["session:   ", "session:-session:", "session:-session:alice", "session:---", "session:subagent:1", "session:doctrine:fast", "session:repo:foo", "reviewer@example.com"]) {
      expect(isSessionActor(nonSession), nonSession).toBe(false);
    }

    const rep = makeReport({ reviewer: { ...makeReport().reviewer, actor: "session:rev-1" }, author: { actor: "session:author-1" } });
    // Matching session actor_info passes; kind mismatch or author launch fails closed.
    expect(reviewReceiptBindingFailure(rep, { actor: "session:rev-1", actor_info: { kind: "session", name: "rev", runtime: "claude", launched_by: "session:tpm-1" } })).toBeNull();
    expect(reviewReceiptBindingFailure(rep, { actor: "session:rev-1", actor_info: { kind: "human", name: "rev" } })).toContain("conflicts with actor_info.kind human");
    expect(
      reviewReceiptBindingFailure(makeReport({ reviewer: { ...makeReport().reviewer, actor: "rev@example.com" } }), {
        actor: "rev@example.com",
        actor_info: { kind: "session", name: "rev", runtime: "claude" },
      }),
    ).toContain("conflicts with actor_info.kind session");
    expect(reviewReceiptBindingFailure(rep, { actor: "session:rev-1", actor_info: { kind: "session", name: "rev", runtime: "claude", launched_by: "session:author-1" } })).toContain("launched by author");
    expect(reviewReceiptBindingFailure(rep, { actor: "session:rev-1", actor_info: { kind: "session", name: "rev", runtime: "claude", launched_by: "author-1" } })).toContain("launched by author");
  });

  // admits: integration: record --review-report must refuse bad reports before any HTTP call, default --artifact, derive PASS/BLOCKING using exactly one GET listing, and store canonical sha256 with empty prose.
  it("records --review-report with derived verdict from one listing, canonical digest, empty prose, and fails invalid reports before sending", async () => {
    const dir = mkdtempSync(join(sandbox, "rec-"));
    const badPath = join(dir, "bad.md");
    writeFileSync(badPath, formatReviewReport(makeReport()).replace("effort: high", "effort: high\nverdict: PASS"));
    const badRes = await runGate(["record", "adversarial-review", "--issue", ISSUE, "--review-report", badPath], { env: { CLAUDE_CODE_SESSION_ID: "reviewer-1" } });
    expect(badRes.code).toBe(3);
    expect(badRes.err).toContain("slug: gate-review-report-invalid");
    expect(seen).toHaveLength(0);

    // Clean report with >20-line prose: derives PASS, defaults --artifact, sends only 1 GET listing.
    const cleanReport = makeReport({ findings: [makeFinding({ severity: "minor", status: "open" })] });
    const longBody = Array.from({ length: 24 }, (_, i) => `Line ${i + 1} of review prose.`).join("\n");
    const cleanPath = join(dir, "clean.md");
    writeFileSync(cleanPath, formatReviewReport(cleanReport, longBody));
    const okRes = await runGate(["record", "adversarial-review", "--issue", ISSUE, "--review-report", cleanPath], { env: { CLAUDE_CODE_SESSION_ID: "reviewer-1" } });
    expect(okRes.code).toBe(0);
    expect(seen.filter((s) => s.method === "GET" && s.path === "/v1/gates/receipts")).toHaveLength(1);
    const stored = store[ISSUE]![0]!;
    const rec = stored.payload as { verdict: string; evidence: Array<{ kind: string; sha256: string; body?: string }> };
    expect(rec.verdict).toBe("PASS");
    expect(rec.evidence[0]!.kind).toBe("review-report");
    expect(rec.evidence[0]!.sha256).toBe(reviewReportDigest(cleanReport, longBody));
    expect(stored.prose).toBe("");

    // Recording actor != reviewer.actor derives BLOCKING.
    const wrongActor = await runGate(["record", "adversarial-review", "--issue", ISSUE, "--review-report", cleanPath], { env: { CLAUDE_CODE_SESSION_ID: "someone-else" } });
    expect(wrongActor.code).toBe(0);
    expect((store[ISSUE]![1]!.payload as { verdict: string }).verdict).toBe("BLOCKING");

    // Open major finding derives BLOCKING; second reviewer refuting the exact finding row derives PASS.
    const openFinding = makeFinding({ status: "open" });
    const round1Path = join(dir, "round1.md");
    writeFileSync(round1Path, formatReviewReport(makeReport({ findings: [openFinding] })));
    await runGate(["record", "adversarial-review", "--issue", ISSUE, "--review-report", round1Path], { env: { CLAUDE_CODE_SESSION_ID: "reviewer-1" } });
    expect((store[ISSUE]![2]!.payload as { verdict: string }).verdict).toBe("BLOCKING");

    const round2Path = join(dir, "round2.md");
    writeFileSync(
      round2Path,
      formatReviewReport(
        makeReport({
          reviewer: { ...makeReport().reviewer, actor: "session:reviewer-2" },
          findings: [{ ...openFinding, status: "refuted", raised_by: "session:reviewer-1", refuted_by: "session:reviewer-2" }],
        }),
      ),
    );
    await runGate(["record", "adversarial-review", "--issue", ISSUE, "--review-report", round2Path], { env: { CLAUDE_CODE_SESSION_ID: "reviewer-2" } });
    expect((store[ISSUE]![3]!.payload as { verdict: string }).verdict).toBe("PASS");
  });

  // admits: integration: Probes B, C, and D must fail closed at both record time (gate-actor-override, zero HTTP calls, no runtime flag restores them) and check/knownActors time (not-independent / blocking), and resolveActor must not leak bridge URLs or classify subagents as human.
  it("closes Probes B (invented reviewer), D (subagent / author-launched), and C (in-session actor override and non-passing grants)", async () => {
    const dir = mkdtempSync(join(sandbox, "probes-"));
    const planPath = join(dir, "plan.md");
    writeFileSync(planPath, "# plan\n");

    // resolveActor hygiene: subagent/repo are never kind: "human", and bridge env never leaks onto another session.
    const subActor = await resolveActor({ flag: "subagent:rev-1", g: liveGit({ HOME: home, PATH: process.env.PATH }), cwd: dir });
    expect(subActor).toEqual({ actor: "subagent:rev-1" });
    const otherSession = await resolveActor({
      flag: "session:ghost",
      g: liveGit({ HOME: home, PATH: process.env.PATH, CLAUDE_CODE_SESSION_ID: "author-1", CLAUDE_CODE_BRIDGE_SESSION_ID: "cse_author_secret" }),
      cwd: dir,
    });
    expect(otherSession.actorInfo?.url).toBeUndefined();

    // Probe B: author session (and non-session shell) passing --actor session:ghost with --review-report -> exit 3 gate-actor-override, 0 HTTP calls.
    const ghostReport = makeReport({ reviewer: { ...makeReport().reviewer, actor: "session:ghost" }, author: { actor: "session:author-1" } });
    const ghostPath = join(dir, "ghost.md");
    writeFileSync(ghostPath, formatReviewReport(ghostReport, "Ghost review."));
    for (const env of [{ CLAUDE_CODE_SESSION_ID: "author-1" }, { OPENCODE_SESSION_ID: "ses_author_1" }, {}]) {
      const res = await runGate(["record", "adversarial-review", "--issue", ISSUE, "--review-report", ghostPath, "--actor", "session:ghost"], { cwd: dir, env });
      expect(res.code).toBe(3);
      expect(res.err).toContain("slug: gate-actor-override");
    }
    // Even passing --actor matching the live session is refused on --review-report (no runtime flag).
    const sameFlag = await runGate(["record", "adversarial-review", "--issue", ISSUE, "--review-report", ghostPath, "--actor", "session:ghost"], {
      cwd: dir,
      env: { CLAUDE_CODE_SESSION_ID: "ghost" },
    });
    expect(sameFlag.code).toBe(3);
    expect(sameFlag.err).toContain("slug: gate-actor-override");

    // Probe D: --actor subagent:... with --review-report (inside or outside a session) -> exit 3 gate-actor-override, 0 HTTP calls.
    const subReport = makeReport({ reviewer: { ...makeReport().reviewer, actor: "subagent:review-1" }, author: { actor: "session:author-1" } });
    const subPath = join(dir, "sub.md");
    writeFileSync(subPath, formatReviewReport(subReport, "Subagent review."));
    for (const env of [{ CLAUDE_CODE_SESSION_ID: "author-1" }, {}]) {
      const res = await runGate(["record", "adversarial-review", "--issue", ISSUE, "--review-report", subPath, "--actor", "subagent:review-1"], { cwd: dir, env });
      expect(res.code).toBe(3);
      expect(res.err).toContain("slug: gate-actor-override");
    }

    // Probe C at write time: inside a live session, --actor boss@x (and blank --actor) is refused across record, skip, surface lock, and custom resolveActor.
    const customActorCalls: string[] = [];
    const customDefaults: GateDefaults = {
      resolveActor: async (req) => {
        customActorCalls.push(req.flag ?? "(auto)");
        return { actor: req.flag ?? "session:author-1", actorInfo: { kind: "session", name: "author", runtime: "claude" } };
      },
    };
    const probeCRec = await runGate(
      ["record", "plan-review", "--issue", ISSUE, "--verdict", "PASS", "--artifact", planPath, "--actor", "boss@x", "--authorized", "alice asked: ok"],
      { cwd: dir, env: { CLAUDE_CODE_SESSION_ID: "author-1" }, defaults: customDefaults },
    );
    expect(probeCRec.code).toBe(3);
    expect(probeCRec.err).toContain("slug: gate-actor-override");
    expect(probeCRec.err).not.toContain("boss@x");
    expect(customActorCalls).toEqual([]);

    const probeCSkip = await runGate(
      ["skip", "e2e", "--issue", ISSUE, "--reason", "trying to override actor", "--authorized", "alice asked: ok", "--artifact", planPath, "--actor", "boss@x"],
      { cwd: dir, env: { OPENCODE_SESSION_ID: "ses_author_1" } },
    );
    expect(probeCSkip.code).toBe(3);
    expect(probeCSkip.err).toContain("slug: gate-actor-override");

    const blankInSession = await runGate(["record", "plan-review", "--issue", ISSUE, "--verdict", "PASS", "--artifact", planPath, "--actor", "   "], {
      cwd: dir,
      env: { CLAUDE_CODE_SESSION_ID: "author-1" },
    });
    expect(blankInSession.code).toBe(3);
    expect(blankInSession.err).toContain("slug: gate-actor-override");

    let surfErr = "";
    const surfRc = await surfaceHandler(customDefaults, { home, cwd: dir, now: () => new Date("2026-11-20T10:00:00Z"), sleep: async () => {}, jitter: () => 0 })(
      ["lock", "auth", "--reason", "freeze", "--authorized", "alice asked: lock", "--actor", "boss@x"],
      {
        erisDir: REPO,
        env: { HOME: home, PATH: process.env.PATH, GIT_CEILING_DIRECTORIES: sandbox, CLAUDE_CODE_SESSION_ID: "author-1" },
        stdout: { write: () => true },
        stderr: { write: (s: string) => ((surfErr += s), true) },
        format: "text",
      },
    );
    expect(surfRc).toBe(3);
    expect(surfErr).toContain("slug: gate-actor-override");
    expect(seen).toHaveLength(0);

    // Matching --actor on a non-report verb inside a live session canonicalises to the live session id (no zero-width leakage).
    const matchingRec = await runGate(
      ["record", "plan-review", "--issue", ISSUE, "--verdict", "PASS", "--artifact", planPath, "--actor", "session:AuthorOne\u200B"],
      { cwd: dir, env: { CLAUDE_CODE_SESSION_ID: "authorone" } },
    );
    expect(matchingRec.code).toBe(0);
    expect((store[ISSUE]![0]!.payload as { actor: string }).actor).toBe("session:authorone");

    // Probe B without --actor inside author-1: records as session:author-1, derives BLOCKING, and fails check as not-independent.
    store = {};
    const unboundRec = await runGate(["record", "adversarial-review", "--issue", ISSUE, "--review-report", ghostPath], { cwd: dir, env: { CLAUDE_CODE_SESSION_ID: "author-1" } });
    expect(unboundRec.code).toBe(0);
    expect(store[ISSUE]![0]!.payload).toMatchObject({ actor: "session:author-1", verdict: "BLOCKING" });
    const unboundChk = await runGate(["check", "--issue", ISSUE, "--gates", "adversarial-review"], { cwd: dir, defaults: { reviews: freshReviews() } });
    expect(unboundChk.code).toBe(3);
    expect(unboundChk.out).toBe("adversarial-review\tblocking\tBLOCKING\n");
    expect(unboundChk.err).toContain("not-independent");

    // Stored Probe D (subagent), actor_info.kind conflict, and author-launched receipts all fail check as blocking (not-independent) AND never enter knownActors.
    const storedArtifact = { _tag: "file" as const, path: subPath, sha256: sha256Hex(formatReviewReport(subReport, "Subagent review.")) };
    const cases: Array<[string, Record<string, unknown>]> = [
      ["subagent actor", { actor: "subagent:review-1", actor_info: { kind: "human", name: "subagent:review-1" }, evidence: [{ kind: "review-report", name: "sub.md", report: subReport, sha256: reviewReportDigest(subReport) }] }],
      ["actor_info kind conflict", { actor: "session:ghost", actor_info: { kind: "human", name: "ghost" }, evidence: [{ kind: "review-report", name: "ghost.md", report: ghostReport, sha256: reviewReportDigest(ghostReport) }] }],
      ["launched by author", { actor: "session:ghost", actor_info: { kind: "session", name: "child", runtime: "claude", launched_by: "session:author-1" }, evidence: [{ kind: "review-report", name: "ghost.md", report: ghostReport, sha256: reviewReportDigest(ghostReport) }] }],
    ];
    for (const [label, extra] of cases) {
      store[ISSUE] = [
        {
          comment_id: `stored-${label}`,
          created_at: "2026-11-20T09:00:00.000Z",
          marker_version: "v2",
          payload: {
            schema: "gate-receipt@v2",
            gate: "adversarial-review",
            issue: ISSUE,
            verdict: "PASS",
            artifact: storedArtifact,
            recorded_at: "2026-11-20T09:00:00.000Z",
            ...extra,
          },
        },
      ];
      const chk = await runGate(["check", "--issue", ISSUE, "--gates", "adversarial-review", "--head-sha", "a".repeat(40), "--diff-sha256", "b".repeat(64)], {
        cwd: dir,
        defaults: { reviews: freshReviews() },
      });
      expect([label, chk.code, chk.out]).toEqual([label, 3, "adversarial-review\tblocking\tPASS\n"]);
      expect(chk.err).toContain("not-independent");
      // Never enters known.reviewed even if it carries findings.
      const known = knownActors(ISSUE, "adversarial-review", [store[ISSUE]![0]!.payload as never]);
      expect(known.reviewed).toEqual([]);
    }

    // Non-passing (BLOCKING/SKIPPED) and subagent receipts with --authorized never enter known.humans.
    const badHumanKnown = knownActors(ISSUE, "adversarial-review", [
      { schema: "gate-receipt@v2", gate: "plan-review", issue: ISSUE, verdict: "BLOCKING", artifact: storedArtifact, actor: "boss@x", authorized: "alice asked: ok", evidence: [], recorded_at: "2026-11-20T09:00:00.000Z" },
      { schema: "gate-receipt@v2", gate: "e2e", issue: ISSUE, verdict: "SKIPPED", artifact: storedArtifact, actor: "boss@x", authorized: "alice asked: ok", reason: "skip reason here", evidence: [], recorded_at: "2026-11-20T09:01:00.000Z" },
      { schema: "gate-receipt@v2", gate: "plan-review", issue: ISSUE, verdict: "PASS", artifact: storedArtifact, actor: "subagent:boss", authorized: "alice asked: ok", evidence: [], recorded_at: "2026-11-20T09:02:00.000Z" },
    ]);
    expect(badHumanKnown.humans).toEqual([]);

    // Audit hardening: symmetric session: prefix matching, full Unicode \p{Cf}/\p{Cc} stripping,
    // extended subagent spellings, resolveActor case canonicalisation, ambiguous dual-session refusal,
    // custom resolveActor post-verification, and digest/skill/effort filtering in knownActors.
    expect(independenceFailure(makeReport({ reviewer: { ...makeReport().reviewer, actor: "session:author-1" }, author: { actor: "author-1" } }))?.reason).toBe("not-independent");
    expect(independenceFailure(makeReport({ reviewer: { ...makeReport().reviewer, actor: "session:author-1" }, author: { actor: "session: author-1" } }))?.reason).toBe("not-independent");
    expect(independenceFailure(makeReport({ reviewer: { ...makeReport().reviewer, actor: "session:author-1" }, author: { actor: "session:author-1\u2066" } }))?.reason).toBe("not-independent");
    expect(
      reviewReceiptBindingFailure(makeReport({ reviewer: { ...makeReport().reviewer, actor: "session:rev-1" }, author: { actor: "author-1" } }), {
        actor: "session:rev-1",
        actor_info: { kind: "session", name: "child", runtime: "claude", launched_by: "session:author-1" },
      }),
    ).toContain("launched by author");
    expect(
      reviewReceiptBindingFailure(makeReport({ reviewer: { ...makeReport().reviewer, actor: "session:rev-1" }, author: { actor: "session: author-1" } }), {
        actor: "session:rev-1",
        actor_info: { kind: "session", name: "child", runtime: "claude", launched_by: "author-1" },
      }),
    ).toContain("launched by author");

    for (const bad of [
      "",
      "\u200B",
      "sub\u2066agent:rev-1",
      "sub\u202Eagent:rev-1",
      "doc\u2066trine:fast",
      "session:\u2066",
      "(session:)",
      "sub_agent:rev-1",
      "sub agent:rev-1",
      "sub.agent:rev-1",
      "subagent.rev-1",
      "subagent@rev-1",
      "session:subagent:rev-1",
    ]) {
      expect([bad, isNonReviewerActor(bad)]).toEqual([bad, true]);
    }
    expect(parseReviewReport(formatReviewReport(makeReport({ reviewer: { ...makeReport().reviewer, actor: "\u200B" } }))).ok).toBe(false);

    // resolveActor canonicalises mixed-case/format-char session flags to kind: "session", never "human".
    const upperSession = await resolveActor({ flag: "SESSION:rev-upper", g: liveGit({ HOME: home, PATH: process.env.PATH }), cwd: dir });
    expect(upperSession.actor).toBe("session:rev-upper");
    expect(upperSession.actorInfo?.kind).toBe("session");

    // Dual session env vars: OPENCODE=1 selects OpenCode; ambiguous dual env fails closed with gate-actor-override.
    store = {};
    const dualDisambig = await runGate(["record", "plan-review", "--issue", ISSUE, "--verdict", "PASS", "--artifact", planPath], {
      cwd: dir,
      env: { CLAUDE_CODE_SESSION_ID: "claude-parent", OPENCODE_SESSION_ID: "ses_oc_child", OPENCODE: "1" },
    });
    expect(dualDisambig.code).toBe(0);
    expect((store[ISSUE]![0]!.payload as { actor: string }).actor).toBe("session:ses_oc_child");

    seen = [];
    const dualAmbig = await runGate(["record", "plan-review", "--issue", ISSUE, "--verdict", "PASS", "--artifact", planPath], {
      cwd: dir,
      env: { CLAUDE_CODE_SESSION_ID: "claude-parent", OPENCODE_SESSION_ID: "ses_oc_child" },
    });
    expect(dualAmbig.code).toBe(3);
    expect(dualAmbig.err).toContain("slug: gate-actor-override");
    expect(seen).toEqual([]);

    // Custom defaults.resolveActor returning a different actor inside a live session fails closed.
    const badCustomHook = await runGate(
      ["record", "plan-review", "--issue", ISSUE, "--verdict", "PASS", "--artifact", planPath],
      { cwd: dir, env: { CLAUDE_CODE_SESSION_ID: "author-1" }, defaults: { resolveActor: async () => ({ actor: "session:impostor" }) } },
    );
    expect(badCustomHook.code).toBe(3);
    expect(badCustomHook.err).toContain("slug: gate-actor-override");
    expect(seen).toEqual([]);

    // Blank or invisible-only --actor outside a live session fails closed (exit 2) rather than silently falling back.
    for (const badBlank of ["   ", "\u200B"]) {
      const blankOutside = await runGate(["record", "plan-review", "--issue", ISSUE, "--verdict", "PASS", "--artifact", planPath, "--actor", badBlank], { cwd: dir });
      expect(blankOutside.code).toBe(2);
      expect(blankOutside.err).toContain("--actor is blank");
    }
    expect(seen).toEqual([]);

    // knownActors excludes tampered-digest, unregistered-skill, below-effort, and unbound v3 stamped reports.
    const badDigestReport = makeReport({
      reviewer: { ...makeReport().reviewer, actor: "session:rev-2", skill: { name: "unregistered-skill", harness_sha: "c".repeat(40), sha256: SKILL_SHA } },
      effort: "low",
      findings: [{ id: "item-1", severity: "blocking", class: "S1", file: "a.ts", line: 1, status: "refuted", evidence: "x", raised_by: "session:reviewer-1", refuted_by: "session:rev-2" }],
    });
    const unregReceipt = {
      schema: "gate-receipt@v2" as const,
      gate: "adversarial-review",
      issue: ISSUE,
      verdict: "PASS" as const,
      artifact: storedArtifact,
      actor: "session:rev-2",
      evidence: [{ kind: "review-report" as const, name: "unreg.md", report: badDigestReport, sha256: reviewReportDigest(badDigestReport) }],
      recorded_at: "2026-11-20T09:01:00.000Z",
    };
    const badKnown = knownActors(
      ISSUE,
      "adversarial-review",
      [
        {
          schema: "gate-receipt@v2",
          gate: "adversarial-review",
          issue: ISSUE,
          verdict: "PASS",
          artifact: storedArtifact,
          actor: "session:rev-2",
          evidence: [{ kind: "review-report", name: "bad-digest.md", report: badDigestReport, sha256: "0".repeat(64) }],
          recorded_at: "2026-11-20T09:00:00.000Z",
        },
        unregReceipt,
      ],
      undefined,
      { reviewSkills: [SKILL_NAME], requiredEffort: "high" },
    );
    expect(badKnown.reviewed).toEqual([]);

    // statusOf without Checking.skills (as called by unlock.ts:humanSignoff) still enforces reviews.skills in knownActors.
    const { gatesEndpoint } = await import("eris/gates-contract");
    const epRes = gatesEndpoint(`http://127.0.0.1:${server.port}`, LOGIN);
    expect(epRes.ok).toBe(true);
    if (epRes.ok) {
      const mainReport = makeReport({
        findings: [{ id: "item-1", severity: "blocking", class: "S1", file: "a.ts", line: 1, status: "refuted", evidence: "x", agreed_by: ["session:rev-2"] }],
      });
      const mainReceipt = {
        schema: "gate-receipt@v2" as const,
        gate: "adversarial-review",
        issue: ISSUE,
        verdict: "PASS" as const,
        artifact: storedArtifact,
        actor: "session:reviewer-1",
        evidence: [{ kind: "review-report" as const, name: "main.md", report: mainReport, sha256: reviewReportDigest(mainReport) }],
        recorded_at: "2026-11-20T09:02:00.000Z",
      };
      const judgedNoSkillsSlot = await statusOf(
        {
          input: {
            ep: epRes.value,
            g: liveGit({ HOME: home, PATH: process.env.PATH }),
            cwd: dir,
            issue: ISSUE,
            reviews: freshReviews({}, [SKILL_NAME]),
            head: { headSha: "a".repeat(40), diffSha256: "b".repeat(64) },
            issueReceipts: [unregReceipt, mainReceipt],
          },
          digests: new Map(),
          gitRepos: [],
        },
        { receipt: mainReceipt, version: "v2", at: "2026-11-20T09:02:00.000Z" },
        null,
      );
      expect(judgedNoSkillsSlot.status).toBe("blocking");
      expect(judgedNoSkillsSlot.why).toContain("item-1");
    }
  });

  // admits: integration: public default (no reviews seam) must fail closed as blocking; composed via eris/sdk with gatePlugin({ reviews }) must judge skill allowlists, unbound reviewer, effort, head/diff, staleness, and human-grant acceptance.
  it("fails closed under public default and judges review-report evidence when composed with gatePlugin({ reviews }) via eris/sdk", async () => {
    const dir = mkdtempSync(join(sandbox, "chk-"));
    const reportPath = join(dir, "report.md");
    writeFileSync(reportPath, formatReviewReport(makeReport(), "Clean review."));
    const rec = await runGate(["record", "adversarial-review", "--issue", ISSUE, "--review-report", reportPath], { env: { CLAUDE_CODE_SESSION_ID: "reviewer-1" } });
    expect(rec.code).toBe(0);

    // Public default (no reviews seam): fails closed as blocking.
    const pubCheck = await runGate(["check", "--issue", ISSUE, "--gates", "adversarial-review"]);
    expect(pubCheck.code).toBe(3);
    expect(pubCheck.out).toBe("adversarial-review\tblocking\tPASS\n");
    expect(pubCheck.err).toContain("review-report evidence is judged only by an eris build that registers review skills");

    // Composed via eris/sdk `gatePlugin({ reviews })` through `composeCli` + `main`: passes!
    let skillCalls = 0;
    const distGate = gatePlugin({
      reviews: freshReviews({}, async () => {
        skillCalls += 1;
        return [SKILL_NAME];
      }),
    });
    const distCli = composeCli(REGISTRY, HANDLERS, [...PLUGINS.filter((p) => p.name !== "gate"), distGate]);
    let sdkOut = "";
    let sdkErr = "";
    const sdkRc = await main(
      ["gate", "check", "--issue", ISSUE, "--gates", "adversarial-review", "--effort", "high", "--head-sha", "a".repeat(40), "--diff-sha256", "b".repeat(64)],
      { HOME: home, PATH: process.env.PATH, GIT_CEILING_DIRECTORIES: sandbox },
      { cli: distCli, stdout: { write: (s: string) => ((sdkOut += s), true) }, stderr: { write: (s: string) => ((sdkErr += s), true) } },
    );
    expect({ rc: sdkRc, out: sdkOut, err: sdkErr, skillCalls }).toEqual({ rc: 0, out: "adversarial-review\tpass\tPASS\n", err: "", skillCalls: 1 });

    // Empty or mismatched distribution `reviews.skills` fails closed as blocking.
    const emptySkills = await runGate(["check", "--issue", ISSUE, "--gates", "adversarial-review"], { defaults: { reviews: freshReviews({}, []) } });
    expect(emptySkills.code).toBe(3);
    expect(emptySkills.out).toBe("adversarial-review\tblocking\tPASS\n");
    expect(emptySkills.err).toContain(`review skill ${SKILL_NAME} is not a registered review skill (registered: none)`);

    // Invalid --effort exits 2 with gate-usage; higher --effort fails blocking; mismatched --head-sha/--diff-sha256 fails drift.
    const badEffort = await runGate(["check", "--issue", ISSUE, "--gates", "adversarial-review", "--effort", "extreme"], { defaults: { reviews: freshReviews() } });
    expect(badEffort.code).toBe(2);
    expect(badEffort.err).toContain("slug: gate-usage");

    const lowEffort = await runGate(["check", "--issue", ISSUE, "--gates", "adversarial-review", "--effort", "max"], { defaults: { reviews: freshReviews() } });
    expect(lowEffort.code).toBe(3);
    expect(lowEffort.out).toBe("adversarial-review\tblocking\tPASS\n");
    expect(lowEffort.err).toContain("effort high is below required max");

    const badHead = await runGate(["check", "--issue", ISSUE, "--gates", "adversarial-review", "--head-sha", "f".repeat(40)], { defaults: { reviews: freshReviews() } });
    expect(badHead.code).toBe(3);
    expect(badHead.out).toBe("adversarial-review\tdrift\tPASS\n");

    // Stale skill/vocabulary fails review-stale and prints freshness notes; human grant accepts it with WARN, doctrine grant does not.
    const staleReviews = freshReviews({
      main: { skill: { sha256: "9".repeat(64), mainSha: "e".repeat(40) }, vocabulary: { sha256: VOCAB_SHA } },
      notes: ["WARN harness fetch failed; judging against local origin/main"],
    });
    const targetFlags = ["--head-sha", "a".repeat(40), "--diff-sha256", "b".repeat(64)];
    const staleCheck = await runGate(["check", "--issue", ISSUE, "--gates", "adversarial-review", ...targetFlags], { defaults: { reviews: staleReviews } });
    expect(staleCheck.code).toBe(3);
    expect(staleCheck.out).toBe("adversarial-review\treview-stale\tPASS\n");
    expect(staleCheck.err).toContain("WARN harness fetch failed");
    expect(staleCheck.err).toContain("needs human approval");

    // Re-record with a doctrine grant: still review-stale.
    await runGate(["record", "adversarial-review", "--issue", ISSUE, "--review-report", reportPath, "--authorized", "doctrine:ci"], { env: { CLAUDE_CODE_SESSION_ID: "reviewer-1" } });
    const docGrant = await runGate(["check", "--issue", ISSUE, "--gates", "adversarial-review", ...targetFlags], { defaults: { reviews: staleReviews } });
    expect(docGrant.code).toBe(3);
    expect(docGrant.out).toBe("adversarial-review\treview-stale\tPASS\n");

    // Re-record with a human grant: passes with acceptance WARN.
    await runGate(["record", "adversarial-review", "--issue", ISSUE, "--review-report", reportPath, "--authorized", "alice asked: accept stale skill"], { env: { CLAUDE_CODE_SESSION_ID: "reviewer-1" } });
    const humanGrant = await runGate(["check", "--issue", ISSUE, "--gates", "adversarial-review", ...targetFlags], { defaults: { reviews: staleReviews } });
    expect(humanGrant.code).toBe(0);
    expect(humanGrant.out).toBe("adversarial-review\tpass\tPASS\n");
    expect(humanGrant.err).toContain('accepted by human grant "alice asked: accept stale skill"');

    // Unbound reviewer (receipt actor != reviewer.actor) fails blocking even with explicit --verdict PASS.
    await runGate(["record", "adversarial-review", "--issue", ISSUE, "--verdict", "PASS", "--review-report", reportPath], { env: { CLAUDE_CODE_SESSION_ID: "impostor" } });
    const unbound = await runGate(["check", "--issue", ISSUE, "--gates", "adversarial-review"], { defaults: { reviews: freshReviews() } });
    expect(unbound.code).toBe(3);
    expect(unbound.out).toBe("adversarial-review\tblocking\tPASS\n");
    expect(unbound.err).toContain("is not the recording actor session:impostor");
  });

  // admits: integration: judge() must fail closed as unresolved whenever target.repo has no resolvable checkout (or merge-base) and either --head-sha or --diff-sha256 is omitted, even with a human grant, and priorReceipts() in gate record must fail closed on undecodable prior rows and order by UTC epoch ms.
  it("fails closed as unresolved when target head/diff cannot be resolved, and fails priorReceipts on undecodable rows", async () => {
    const dir = mkdtempSync(join(sandbox, "unres-"));
    const reportPath = join(dir, "report.md");
    writeFileSync(reportPath, formatReviewReport(makeReport(), "Clean review."));
    const rec = await runGate(["record", "adversarial-review", "--issue", ISSUE, "--review-report", reportPath, "--authorized", "alice asked: accept"], {
      env: { CLAUDE_CODE_SESSION_ID: "reviewer-1" },
    });
    expect(rec.code).toBe(0);

    // Uncloned target.repo with neither flag, head-only, or diff-only fails closed as unresolved (even with human grant).
    for (const [label, extra] of [
      ["no flags", []],
      ["matching --head-sha only", ["--head-sha", "a".repeat(40)]],
      ["matching --diff-sha256 only", ["--diff-sha256", "b".repeat(64)]],
    ] as const) {
      const res = await runGate(["check", "--issue", ISSUE, "--gates", "adversarial-review", ...extra], { cwd: dir, defaults: { reviews: freshReviews() } });
      expect([label, res.code, res.out]).toEqual([label, 3, "adversarial-review\tunresolved\tPASS\n"]);
      expect(res.err).toContain("cannot verify review-report target");
    }

    // Paired positive control: supplying both matching --head-sha and --diff-sha256 resolves and passes.
    const both = await runGate(["check", "--issue", ISSUE, "--gates", "adversarial-review", "--head-sha", "a".repeat(40), "--diff-sha256", "b".repeat(64)], {
      cwd: dir,
      defaults: { reviews: freshReviews() },
    });
    expect({ code: both.code, out: both.out }).toEqual({ code: 0, out: "adversarial-review\tpass\tPASS\n" });

    // Local checkout of target.repo lacking origin/main (merge-base fails -> resolved.diffSha256 === "") fails closed as drift unless --diff-sha256 is given.
    const noBaseDir = realpathSync(mkdtempSync(join(sandbox, "nobase-")));
    git(noBaseDir, "init", "-q", "-b", "feat");
    git(noBaseDir, "remote", "add", "origin", "git@github.com:example-org/no-base-repo.git");
    write(noBaseDir, "src/x.ts", "export const x = 1;\n");
    git(noBaseDir, "add", "src/x.ts");
    git(noBaseDir, "commit", "-q", "-m", "only commit");
    const onlySha = git(noBaseDir, "rev-parse", "HEAD");
    const noBaseReportPath = join(dir, "nobase-report.md");
    writeFileSync(
      noBaseReportPath,
      formatReviewReport(makeReport({ target: { repo: "example-org/no-base-repo", pr: 2, head_sha: onlySha, diff_sha256: "b".repeat(64) } }), "No base."),
    );
    store = {};
    expect((await runGate(["record", "adversarial-review", "--issue", ISSUE, "--review-report", noBaseReportPath], { cwd: noBaseDir, env: { CLAUDE_CODE_SESSION_ID: "reviewer-1" } })).code).toBe(0);
    const noBaseChk = await runGate(["check", "--issue", ISSUE, "--gates", "adversarial-review"], { cwd: noBaseDir, defaults: { reviews: freshReviews() } });
    expect({ code: noBaseChk.code, out: noBaseChk.out }).toEqual({ code: 3, out: "adversarial-review\tdrift\tPASS\n" });
    expect(noBaseChk.err).toContain("diff_sha256");

    // priorReceipts() in gate record --review-report fails closed on an undecodable structured receipt row with 0 POSTs.
    store = {
      [ISSUE]: [
        {
          comment_id: "c-v4-prior",
          created_at: "2026-11-20T09:00:00Z",
          marker_version: "v2",
          payload: { schema: "gate-receipt@v4", gate: "adversarial-review", issue: ISSUE, verdict: "BLOCKING" },
        },
      ],
    };
    seen = [];
    const badPrior = await runGate(["record", "adversarial-review", "--issue", ISSUE, "--review-report", reportPath], { cwd: dir, env: { CLAUDE_CODE_SESSION_ID: "reviewer-1" } });
    expect(badPrior.code).toBe(3);
    expect(badPrior.err).toContain("slug: gate-contract-mismatch");
    expect(badPrior.err).toContain("unsupported schema gate-receipt@v4");
    expect(seen.filter((s) => s.method === "POST")).toEqual([]);

    // priorReceipts() in gate record --review-report also fails closed on listing.invalid > 0 with 0 POSTs.
    store = { [ISSUE]: [] };
    invalidByIssue[ISSUE] = 2;
    seen = [];
    const invalidPrior = await runGate(["record", "adversarial-review", "--issue", ISSUE, "--review-report", reportPath], { cwd: dir, env: { CLAUDE_CODE_SESSION_ID: "reviewer-1" } });
    expect(invalidPrior.code).toBe(3);
    expect(invalidPrior.err).toContain("slug: gate-contract-mismatch");
    expect(invalidPrior.err).toContain(`${ISSUE}: 2 comment(s) carry a gate-receipt marker that does not decode`);
    expect(seen.filter((s) => s.method === "POST")).toEqual([]);
  });

  // admits: boundary-io: real git checkout target head/diff resolution must keep thoughts/-only post-review commits bound, honour recorded merged-PR base, and fail closed as drift when explicit --head-sha cannot be diffed.
  it("resolves target head/diff in real git (thoughts/-only commit, merged-PR context base, and explicit --head-sha fail-closed)", async () => {
    const slug = "example-org/git-target";
    const list = "thoughts/lists/secrets.md";
    const { dir, baseSha } = makeRepo(slug, { "src/app.ts": "export const v = 1;\n", [list]: VOCAB_MD });
    git(dir, "checkout", "-q", "-b", "feat/work");
    write(dir, "src/app.ts", "export const v = 2;\n");
    git(dir, "add", "src/app.ts");
    git(dir, "commit", "-q", "-m", "code change");
    const reviewedSha = git(dir, "rev-parse", "HEAD");
    const prDiffSha = diffDigest(dir, baseSha, reviewedSha);

    const report = makeReport({
      target: { repo: slug, pr: 55, head_sha: reviewedSha, diff_sha256: prDiffSha },
      reviewer: { ...makeReport().reviewer, vocabulary: { path: list, sha256: VOCAB_SHA } },
    });
    const reportPath = join(home, "git-report.md");
    writeFileSync(reportPath, formatReviewReport(report, "Verified code change."));
    const rec = await runGate(["record", "adversarial-review", "--issue", ISSUE, "--review-report", reportPath], { cwd: dir, env: { CLAUDE_CODE_SESSION_ID: "reviewer-1" } });
    expect({ code: rec.code, err: rec.err }).toEqual({ code: 0, err: expect.stringContaining("recorded adversarial-review PASS") });

    // A thoughts/-only commit after review keeps the report bound to reviewedSha and passes.
    write(dir, "thoughts/notes.md", "# note\n");
    git(dir, "add", "thoughts/notes.md");
    git(dir, "commit", "-q", "-m", "add note");
    const afterNoteSha = git(dir, "rev-parse", "HEAD");
    const bound = await runGate(["check", "--issue", ISSUE, "--gates", "adversarial-review", "--head-sha", afterNoteSha], {
      cwd: dir,
      defaults: { reviews: freshReviews() },
    });
    expect({ code: bound.code, out: bound.out, err: bound.err }).toEqual({ code: 0, out: "adversarial-review\tpass\tPASS\n", err: "" });

    // A plain check knows no target branch, but the report names its class list: an edit of it is no mere note.
    git(dir, "checkout", "-q", "-b", "feat/edited");
    write(dir, list, `${VOCAB_MD}\n## Z9: added after the review\n`);
    git(dir, "add", list);
    git(dir, "commit", "-q", "-m", "edit the class list");
    const edited = await runGate(["check", "--issue", ISSUE, "--gates", "adversarial-review", "--head-sha", git(dir, "rev-parse", "HEAD")], { cwd: dir, defaults: { reviews: freshReviews() } });
    expect({ code: edited.code, out: edited.out }).toEqual({ code: 3, out: "adversarial-review\tdrift\tPASS\n" });
    git(dir, "checkout", "-q", "feat/work");

    // Once origin/main advances past reviewedSha (merged PR), recorded context.json base reproduces the PR diff.
    git(dir, "update-ref", "refs/remotes/origin/main", afterNoteSha);
    const gitDir = git(dir, "rev-parse", "--absolute-git-dir");
    mkdirSync(join(gitDir, "eris", "review-55"), { recursive: true });
    writeFileSync(join(gitDir, "eris", "review-55", "context.json"), JSON.stringify({ base: baseSha }));
    const merged = await runGate(["check", "--issue", ISSUE, "--gates", "adversarial-review", "--head-sha", afterNoteSha], {
      cwd: dir,
      defaults: { reviews: freshReviews() },
    });
    expect(merged.code).toBe(0);

    // Explicit --head-sha not present in checkout (or option-shaped) fails closed as drift.
    const missingCommit = await runGate(["check", "--issue", ISSUE, "--gates", "adversarial-review", "--head-sha", "f".repeat(40)], {
      cwd: dir,
      defaults: { reviews: freshReviews() },
    });
    expect(missingCommit.code).toBe(3);
    expect(missingCommit.out).toBe("adversarial-review\tdrift\tPASS\n");

    const optShaped = await runGate(["check", "--issue", ISSUE, "--gates", "adversarial-review", "--head-sha=--all"], {
      cwd: dir,
      defaults: { reviews: freshReviews() },
    });
    expect(optShaped.code).toBe(3);
    expect(optShaped.out).toBe("adversarial-review\tdrift\tPASS\n");

    // Code commit after review drifts.
    write(dir, "src/app.ts", "export const v = 3;\n");
    git(dir, "add", "src/app.ts");
    git(dir, "commit", "-q", "-m", "more code");
    const drifted = await runGate(["check", "--issue", ISSUE, "--gates", "adversarial-review"], {
      cwd: dir,
      defaults: { reviews: freshReviews() },
    });
    expect(drifted.code).toBe(3);
    expect(drifted.out).toBe("adversarial-review\tdrift\tPASS\n");
  });

  // admits: boundary-io: local resolveTargetHead without --head-sha must fail closed (diffSha256: "") when merge-base/diff fails and must refuse leading-dash base arguments before invoking git merge-base.
  it("fails closed in local resolveTargetHead on missing merge-base and option-shaped base arguments", async () => {
    /** When resolveTargetHead returns diffSha256: undefined on local merge-base failure or passes an option-shaped base (such as --all) to git merge-base, review diff binding is skipped — observed directly on resolveTargetHead and through gate check. */
    const slug = "example-org/local-diff-failclosed";
    const { dir, baseSha } = makeRepo(slug, { "src/app.ts": "export const v = 1;\n", [VOCAB_PATH]: VOCAB_MD });
    git(dir, "checkout", "-q", "-b", "feat/work");
    write(dir, "src/app.ts", "export const v = 2;\n");
    git(dir, "add", "src/app.ts");
    git(dir, "commit", "-q", "-m", "code change");
    const headSha = git(dir, "rev-parse", "HEAD");
    const realDiffSha = diffDigest(dir, baseSha, headSha);
    const g = liveGit({ ...process.env, HOME: home });

    // Option-shaped or empty base fails closed with diffSha256: "" without falling back to origin/main.
    expect(await resolveTargetHead(g, dir, slug, "--all")).toEqual({ headSha, diffSha256: "" });
    expect(await resolveTargetHead(g, dir, slug, "")).toEqual({ headSha, diffSha256: "" });

    // Absent context.json (ENOENT) falls back to origin/main; corrupt, invalid, option-shaped, or unreadable context.json fails closed (diffSha256: "").
    expect(await resolveTargetHead(g, dir, slug, undefined, headSha, undefined, 58)).toEqual({ headSha, diffSha256: realDiffSha });
    const ctxDir = join(git(dir, "rev-parse", "--absolute-git-dir"), "eris", "review-58");
    mkdirSync(ctxDir, { recursive: true });
    const ctxFile = join(ctxDir, "context.json");
    for (const bad of ["{corrupt-json", "null", "[]", "{}", JSON.stringify({ base: "" }), JSON.stringify({ base: "--all" }), JSON.stringify({ base: "main\n" }), JSON.stringify({ base: 42 })]) {
      writeFileSync(ctxFile, bad);
      expect(await resolveTargetHead(g, dir, slug, undefined, headSha, undefined, 58), bad).toEqual({ headSha, diffSha256: "" });
    }
    rmSync(ctxFile);
    mkdirSync(ctxFile);
    expect(await resolveTargetHead(g, dir, slug, undefined, headSha, undefined, 58)).toEqual({ headSha, diffSha256: "" });
    rmSync(ctxDir, { recursive: true, force: true });

    // Missing origin/main (merge-base fails) without explicit rev also returns diffSha256: "".
    git(dir, "update-ref", "-d", "refs/remotes/origin/main");
    expect(await resolveTargetHead(g, dir, slug)).toEqual({ headSha, diffSha256: "" });

    // gate check without --head-sha or --diff-sha256 fails closed as drift when local diff cannot be verified.
    const reportPath = join(home, "local-failclosed-report.md");
    writeFileSync(reportPath, formatReviewReport(makeReport({ target: { repo: slug, pr: 56, head_sha: headSha, diff_sha256: realDiffSha } }), "Reviewed."));
    const rec = await runGate(["record", "adversarial-review", "--issue", ISSUE, "--review-report", reportPath], { cwd: dir, env: { CLAUDE_CODE_SESSION_ID: "reviewer-1" } });
    expect(rec.code).toBe(0);

    const localFail = await runGate(["check", "--issue", ISSUE, "--gates", "adversarial-review"], {
      cwd: dir,
      defaults: { reviews: freshReviews() },
    });
    expect(localFail.code).toBe(3);
    expect(localFail.out).toBe("adversarial-review\tdrift\tPASS\n");

    const dashBaseFail = await runGate(["check", "--issue", ISSUE, "--gates", "adversarial-review", "--base=--all"], {
      cwd: dir,
      defaults: { reviews: freshReviews() },
    });
    expect(dashBaseFail.code).toBe(3);
    expect(dashBaseFail.out).toBe("adversarial-review\tdrift\tPASS\n");

    // Explicit --diff-sha256 still overrides unresolved local diff when it matches the report.
    const explicitDiff = await runGate(["check", "--issue", ISSUE, "--gates", "adversarial-review", "--diff-sha256", realDiffSha], {
      cwd: dir,
      defaults: { reviews: freshReviews() },
    });
    expect(explicitDiff.code).toBe(0);
    expect(explicitDiff.out).toBe("adversarial-review\tpass\tPASS\n");

    // `.gitmodules` `ignore = all` must not make resolveTargetHead omit committed submodule gitlink changes from diffSha256.
    const sub = realpathSync(mkdtempSync(join(sandbox, "sub-")));
    write(sub, "x.txt", "v1\n");
    git(sub, "init", "-q", "-b", "main");
    git(sub, "add", ".");
    git(sub, "commit", "-qm", "sub v1");
    const subMain = makeRepo("example-org/sub-diff", { "a.txt": "1\n" }).dir;
    git(subMain, "-c", "protocol.file.allow=always", "submodule", "add", "-q", sub, "vendor/sub");
    git(subMain, "config", "-f", ".gitmodules", "submodule.vendor/sub.ignore", "all");
    git(subMain, "add", ".");
    git(subMain, "commit", "-qm", "base with ignored sub");
    const subBase = git(subMain, "rev-parse", "HEAD");
    git(subMain, "update-ref", "refs/remotes/origin/main", subBase);
    write(sub, "x.txt", "v2\n");
    git(sub, "add", ".");
    git(sub, "commit", "-qm", "sub v2");
    const subV2 = git(sub, "rev-parse", "HEAD");
    git(join(subMain, "vendor/sub"), "pull", "-q", "--ff-only");
    // Stage gitlink explicitly so newer git versions commit the bump even with `.gitmodules` `ignore = all`.
    git(subMain, "update-index", "--cacheinfo", `160000,${subV2},vendor/sub`);
    git(subMain, "commit", "-qm", "bump sub");
    const subHead = git(subMain, "rev-parse", "HEAD");
    expect(git(subMain, "rev-parse", "HEAD:vendor/sub")).toBe(subV2);
    const subResolved = await resolveTargetHead(g, subMain, "example-org/sub-diff");
    expect(subResolved?.headSha).toBe(subHead);
    expect(subResolved?.diffSha256).toBeDefined();
    expect(subResolved?.diffSha256).not.toBe("");
    expect(subResolved?.diffSha256).not.toBe(sha256Hex(""));
  });

  // admits: integration: gate ci unlock leg with gatePlugin({ reviews }) must enforce merge-base review_skills, effort qualifier, surface/vocabulary match (wrong-surface), GET-only invariant, and fail closed under default plugin.
  it("judges review-report bar gates in gate ci unlock with gatePlugin({ reviews }) and stays GET-only", async () => {
    const slug = "example-org/ci-reviews";
    const surfacesYaml = [
      "surfaces:",
      "  secrets:",
      "    paths:",
      "      - src/secrets/**",
      `    class_taxonomy: ${VOCAB_PATH}`,
      "    one_way_unlock:",
      "      merge: [adversarial-review:high]",
      `    ledger: ${LEDGER}`,
      "    change_budget: 2",
      "review_skills:",
      `  ${SKILL_NAME}:`,
      "    checklist: SKILL.md",
      "",
    ].join("\n");
    const { dir, baseSha } = makeRepo(slug, {
      ".claude/surfaces.yml": surfacesYaml,
      [VOCAB_PATH]: VOCAB_MD,
      "src/secrets/token.ts": "export const k = 1;\n",
    });
    git(dir, "checkout", "-q", "-b", `dev/${ISSUE.toLowerCase()}-review`);
    write(dir, "src/secrets/token.ts", "export const k = 2;\n");
    git(dir, "add", "src/secrets/token.ts");
    git(dir, "commit", "-q", "-m", "touch secrets");
    const headSha = git(dir, "rev-parse", "HEAD");
    git(dir, "update-ref", `refs/remotes/origin/dev/${ISSUE.toLowerCase()}-review`, headSha);
    const prDiffSha = diffDigest(dir, baseSha, headSha);

    // Seed passing posture-check, ledger audit-surfaces baseline, and unlocked-merge announcement at headSha.
    const noteSha = sha256Hex("export const k = 2;\n");
    const gitArtifact = { _tag: "git", repo: slug, ref: `dev/${ISSUE.toLowerCase()}-review`, commit: headSha, path: "src/secrets/token.ts", sha256: noteSha };
    const seed = (issue: string, payload: Record<string, unknown>) => {
      (store[issue] ??= []).push({
        comment_id: `c-${clock}`,
        created_at: new Date(Date.UTC(2026, 10, 20, 9, 0, clock++)).toISOString(),
        marker_version: "v2",
        payload: {
          schema: "gate-receipt@v2",
          issue,
          verdict: "PASS",
          artifact: gitArtifact,
          actor: "session:reviewer-1",
          evidence: [],
          recorded_at: "2026-11-20T09:00:00.000Z",
          ...payload,
        },
      });
    };
    seed(LEDGER, { gate: "audit-surfaces", artifact: { _tag: "git", repo: slug, ref: "main", commit: baseSha, path: ".claude/surfaces.yml", sha256: sha256Hex(surfacesYaml) } });
    seed(LEDGER, { gate: "unlocked-merge", evidence: [{ kind: "text", content: `issue: ${ISSUE} head: ${headSha}`, sha256: sha256Hex(`issue: ${ISSUE} head: ${headSha}`) }] });
    seed(ISSUE, { gate: "posture-check" });

    const report = makeReport({ target: { repo: slug, pr: 9, head_sha: headSha, diff_sha256: prDiffSha } });
    seed(ISSUE, {
      gate: "adversarial-review",
      evidence: [{ kind: "review-report", name: "review.md", report, sha256: reviewReportDigest(report) }],
    });

    const eventPath = join(sandbox, "event.json");
    gh.list([[9, headSha, [headSha]]]);
    writeFileSync(
      eventPath,
      JSON.stringify({
        pull_request: {
          number: 9,
          title: `${ISSUE}: review test`,
          user: { login: "alice" },
          head: { ref: `dev/${ISSUE.toLowerCase()}-review`, sha: headSha },
          base: { ref: "main", sha: baseSha },
        },
      }),
    );

    // Public default fails closed as blocking on the review report.
    seen = [];
    const pubCi = await runGate(["ci", "--event", eventPath], { cwd: dir });
    expect(pubCi.code).toBe(3);
    expect(pubCi.out).toContain("@unlock\thuman\tmerge");
    expect(seen.every((s) => s.method === "GET")).toBe(true);

    // With gatePlugin({ reviews }): bar gate passes (and door-signoff human-signs), stays GET-only.
    seed(ISSUE, {
      gate: "door-signoff",
      authorized: "alice asked: ship it",
      evidence: [{ kind: "text", content: "door: merge", sha256: sha256Hex("door: merge") }],
    });
    seen = [];
    let targetRootSeen = "" as string | null;
    const distReviews: GateReviews = {
      freshness: async (req) => {
        targetRootSeen = await req.targetRoot();
        return {
          main: { skill: { sha256: SKILL_SHA, mainSha: HARNESS_SHA }, vocabulary: { sha256: VOCAB_SHA } },
          classes: ["S1", "S2", "S3"],
        };
      },
    };
    const okCi = await runGate(["ci", "--event", eventPath], { cwd: dir, defaults: { reviews: distReviews } });
    expect(okCi.code).toBe(0);
    expect(okCi.out).toContain("adversarial-review:high\tpass\tPASS");
    expect(okCi.out).toContain("@unlock\thuman-signed\tmerge");
    expect(targetRootSeen).toBe(dir);
    expect(seen.every((s) => s.method === "GET")).toBe(true);

    // Direct checkUnlock with signoff.unlock: on unlocks automatically once the review-report bar gate passes.
    const { gatesEndpoint, readDoctrine } = await import("eris/gates-contract");
    const ep = gatesEndpoint(`http://127.0.0.1:${server.port}`, LOGIN);
    expect(ep.ok).toBe(true);
    if (!ep.ok) return;
    const unlockOut: string[] = [];
    const unlocked = await checkUnlock({
      ep: ep.value,
      issue: ISSUE,
      action: "merge",
      base: baseSha,
      headSha,
      registry: ".claude/surfaces.yml",
      cwd: dir,
      g: memoReads(liveGit({ HOME: home, PATH: gh.path, GIT_CEILING_DIRECTORIES: sandbox })),
      doctrine: { file: "doctrine.md", read: readDoctrine("active: auto\n\n## auto\n\nAuto posture.\n\n```yaml\npolicy:\n  signoff:\n    unlock: on\n```\n") },
      reviews: distReviews,
      now: new Date("2026-11-20T10:00:00.000Z"),
      readRetry: { delaysMs: [], maxWaitMs: 0, sleep: async () => {}, jitter: () => 0 },
      out: (l) => unlockOut.push(l),
      warn: () => {},
    });
    expect(unlocked).toBe("unlocked");
    expect(unlockOut).toContain("adversarial-review:high\tpass\tPASS");
    expect(unlockOut).toContain("@unlock\tunlocked\tmerge");

    // Wrong surface/vocabulary on the report fails as wrong-surface (remove door-signoff so unlock fails visibly).
    store[ISSUE] = store[ISSUE]!.filter((r) => (r.payload as { gate: string }).gate !== "door-signoff");

    // Mismatched target.repo on the review-report fails closed as blocking (repo-mismatch) on unlock even though headSha matches (and even if another repo were cloned locally).
    const bogusRepoRep = makeReport({ target: { repo: "example-org/misspelled-repo", pr: 9, head_sha: headSha, diff_sha256: "0".repeat(64) } });
    seed(ISSUE, {
      gate: "adversarial-review",
      evidence: [{ kind: "review-report", name: "bogus-repo.md", report: bogusRepoRep, sha256: reviewReportDigest(bogusRepoRep) }],
    });
    const bogusOut: string[] = [];
    let bogusErr: GateFailure | undefined;
    try {
      await checkUnlock({
        ep: ep.value,
        issue: ISSUE,
        action: "merge",
        base: baseSha,
        headSha,
        registry: ".claude/surfaces.yml",
        cwd: dir,
        g: memoReads(liveGit({ HOME: home, PATH: gh.path, GIT_CEILING_DIRECTORIES: sandbox })),
        doctrine: { file: "doctrine.md", read: readDoctrine("active: auto\n\n## auto\n\nAuto posture.\n\n```yaml\npolicy:\n  signoff:\n    unlock: on\n```\n") },
        reviews: distReviews,
        now: new Date("2026-11-20T10:00:00.000Z"),
        readRetry: { delaysMs: [], maxWaitMs: 0, sleep: async () => {}, jitter: () => 0 },
        out: (l) => bogusOut.push(l),
        warn: () => {},
      });
    } catch (e) {
      if (e instanceof GateFailure) bogusErr = e;
      else throw e;
    }
    expect(bogusErr?.failure.slug).toBe("gate-unlock-human");
    expect(bogusErr?.failure.what).toContain("does not match expected repo");
    expect(bogusOut).toContain("adversarial-review:high\tblocking\tPASS");

    const wrongSurf = makeReport({ target: { repo: slug, pr: 9, head_sha: headSha, diff_sha256: prDiffSha }, surface: "other" });
    seed(ISSUE, {
      gate: "adversarial-review",
      evidence: [{ kind: "review-report", name: "wrong.md", report: wrongSurf, sha256: reviewReportDigest(wrongSurf) }],
    });
    const wrongCi = await runGate(["ci", "--event", eventPath], { cwd: dir, defaults: { reviews: distReviews } });
    expect(wrongCi.code).toBe(3);
    expect(wrongCi.out).toContain("adversarial-review:high\twrong-surface\tPASS");

    // Unregistered skill (not in merge-base review_skills) fails as blocking.
    const unknownSkill = makeReport({
      target: { repo: slug, pr: 9, head_sha: headSha, diff_sha256: prDiffSha },
      reviewer: { ...report.reviewer, skill: { name: "unregistered-skill", harness_sha: HARNESS_SHA, sha256: SKILL_SHA } },
    });
    seed(ISSUE, {
      gate: "adversarial-review",
      evidence: [{ kind: "review-report", name: "unreg.md", report: unknownSkill, sha256: reviewReportDigest(unknownSkill) }],
    });
    const unregCi = await runGate(["ci", "--event", eventPath], { cwd: dir, defaults: { reviews: distReviews } });
    expect(unregCi.code).toBe(3);
    expect(unregCi.out).toContain("adversarial-review:high\tblocking\tPASS");
    expect(unregCi.err).toContain("is not a registered review skill (review_skills at the merge-base:");

    // Under mandate_active: true, checkUnlock refuses an un-stamped human-grant refutation and accepts a direct-root review:endorse stamp.
    mandateActive = true;
    const refutedFinding = makeFinding({ id: "item-1", status: "refuted", agreed_by: ["human@example.com"] });
    const refutedRep = makeReport({ target: { repo: slug, pr: 9, head_sha: headSha, diff_sha256: prDiffSha }, findings: [refutedFinding] });
    seed(ISSUE, { gate: "plan-review", actor: "human@example.com", authorized: "alice asked: endorse refutation" });
    seed(ISSUE, {
      gate: "adversarial-review",
      evidence: [{ kind: "review-report", name: "refuted.md", report: refutedRep, sha256: reviewReportDigest(refutedRep) }],
    });
    const blockedOut: string[] = [];
    let blockedErr: GateFailure | undefined;
    try {
      await checkUnlock({
        ep: ep.value,
        issue: ISSUE,
        action: "merge",
        base: baseSha,
        headSha,
        registry: ".claude/surfaces.yml",
        cwd: dir,
        g: memoReads(liveGit({ HOME: home, PATH: gh.path, GIT_CEILING_DIRECTORIES: sandbox })),
        doctrine: { file: "doctrine.md", read: readDoctrine("active: auto\n\n## auto\n\nAuto posture.\n\n```yaml\npolicy:\n  signoff:\n    unlock: on\n```\n") },
        reviews: distReviews,
        now: new Date("2026-11-20T10:00:00.000Z"),
        readRetry: { delaysMs: [], maxWaitMs: 0, sleep: async () => {}, jitter: () => 0 },
        out: (l) => blockedOut.push(l),
        warn: () => {},
      });
    } catch (e) {
      if (e instanceof GateFailure) blockedErr = e;
      else throw e;
    }
    expect(blockedErr?.failure.slug).toBe("gate-unlock-human");
    expect(blockedErr?.failure.what).toContain("direct-root review:endorse mandate stamp");
    expect(blockedOut).toContain("adversarial-review:high\tblocking\tPASS");
    expect(blockedOut).toContain("@unlock\thuman\tmerge");

    const rootId = "01JZ8K3M4N5P6Q7R8S9T0V1W7R";
    seed(ISSUE, {
      schema: "gate-receipt@v3",
      gate: "adversarial-review",
      evidence: [{ kind: "review-report", name: "refuted.md", report: refutedRep, sha256: reviewReportDigest(refutedRep) }],
      mandate: {
        id: rootId,
        use_id: "01JZ8K3M4N5P6Q7R8S9T0V1W71",
        root_id: rootId,
        scope: `sr:us:mandate:review:endorse?finding=item-1&work_ref=linear:${ISSUE}`,
        chain_digest: "A".repeat(43),
        attestation: "aa.bb.cc",
      },
    });
    const stampedUnlock = await checkUnlock({
      ep: ep.value,
      issue: ISSUE,
      action: "merge",
      base: baseSha,
      headSha,
      registry: ".claude/surfaces.yml",
      cwd: dir,
      g: memoReads(liveGit({ HOME: home, PATH: gh.path, GIT_CEILING_DIRECTORIES: sandbox })),
      doctrine: { file: "doctrine.md", read: readDoctrine("active: auto\n\n## auto\n\nAuto posture.\n\n```yaml\npolicy:\n  signoff:\n    unlock: on\n```\n") },
      reviews: distReviews,
      now: new Date("2026-11-20T10:00:00.000Z"),
      readRetry: { delaysMs: [], maxWaitMs: 0, sleep: async () => {}, jitter: () => 0 },
      out: () => {},
      warn: () => {},
    });
    expect(stampedUnlock).toBe("unlocked");

    // humanSignoff must also thread mandate_active: a door-signoff carrying an un-stamped human-endorsed review-report fails under mandate_active=true and passes under mandate_active=false.
    const signoffInput = {
      ep: ep.value,
      g: memoReads(liveGit({ HOME: home, PATH: gh.path, GIT_CEILING_DIRECTORIES: sandbox })),
      cwd: dir,
      readRetry: { delaysMs: [], maxWaitMs: 0, sleep: async () => {}, jitter: () => 0 },
      reviews: distReviews,
    };
    seed(ISSUE, {
      gate: "door-signoff",
      authorized: "alice asked: sign off",
      evidence: [{ kind: "review-report", name: "signoff-refuted.md", report: refutedRep, sha256: reviewReportDigest(refutedRep) }],
    });
    mandateActive = true;
    expect((await humanSignoff(signoffInput, ISSUE, "door-signoff")).why).toBe("blocking");
    mandateActive = false;
    expect((await humanSignoff(signoffInput, ISSUE, "door-signoff")).why).toBeNull();
    // humanSignoff fails closed (gate-contract-mismatch, exit 3) when the issue listing carries invalid markers.
    invalidByIssue[ISSUE] = 1;
    let signoffInvalidErr: GateFailure | undefined;
    try {
      await humanSignoff(signoffInput, ISSUE, "door-signoff");
    } catch (e) {
      if (e instanceof GateFailure) signoffInvalidErr = e;
      else throw e;
    }
    expect(signoffInvalidErr?.failure.slug).toBe("gate-contract-mismatch");
    expect(signoffInvalidErr?.failure.exit).toBe(3);
    expect(signoffInvalidErr?.failure.what).toContain(`${ISSUE}: 1 comment(s) carry a gate-receipt marker that does not decode`);
    invalidByIssue[ISSUE] = 0;
    store[ISSUE] = store[ISSUE]!.filter((r) => (r.payload as { gate: string }).gate !== "door-signoff");

    // Ledger audit-surfaces must also thread mandate_active: an un-stamped human-endorsed review-report on LEDGER's audit-surfaces blocks checkUnlock under mandate_active=true and unlocks under mandate_active=false.
    const ledgerRep = makeReport({ target: { repo: slug, pr: 9, head_sha: headSha, diff_sha256: prDiffSha }, findings: [refutedFinding] });
    seed(LEDGER, { gate: "plan-review", actor: "human@example.com", authorized: "alice asked: endorse ledger refutation" });
    seed(LEDGER, {
      gate: "audit-surfaces",
      artifact: { _tag: "git", repo: slug, ref: "main", commit: baseSha, path: ".claude/surfaces.yml", sha256: sha256Hex(surfacesYaml) },
      evidence: [{ kind: "review-report", name: "ledger-refuted.md", report: ledgerRep, sha256: reviewReportDigest(ledgerRep) }],
    });
    seed(LEDGER, { gate: "unlocked-merge", evidence: [{ kind: "text", content: `issue: ${ISSUE} head: ${headSha}`, sha256: sha256Hex(`issue: ${ISSUE} head: ${headSha}`) }] });
    mandateActive = true;
    let ledgerBlocked: GateFailure | undefined;
    try {
      await checkUnlock({
        ep: ep.value,
        issue: ISSUE,
        action: "merge",
        base: baseSha,
        headSha,
        registry: ".claude/surfaces.yml",
        cwd: dir,
        g: memoReads(liveGit({ HOME: home, PATH: gh.path, GIT_CEILING_DIRECTORIES: sandbox })),
        doctrine: { file: "doctrine.md", read: readDoctrine("active: auto\n\n## auto\n\nAuto posture.\n\n```yaml\npolicy:\n  signoff:\n    unlock: on\n```\n") },
        reviews: distReviews,
        now: new Date("2026-11-20T10:00:00.000Z"),
        readRetry: { delaysMs: [], maxWaitMs: 0, sleep: async () => {}, jitter: () => 0 },
        out: () => {},
        warn: () => {},
      });
    } catch (e) {
      if (e instanceof GateFailure) ledgerBlocked = e;
      else throw e;
    }
    expect(ledgerBlocked?.failure.slug).toBe("gate-unlock-human");
    expect(ledgerBlocked?.failure.what).toContain(`audit-surfaces baseline on ${LEDGER} is failing`);
    mandateActive = false;
    expect(
      await checkUnlock({
        ep: ep.value,
        issue: ISSUE,
        action: "merge",
        base: baseSha,
        headSha,
        registry: ".claude/surfaces.yml",
        cwd: dir,
        g: memoReads(liveGit({ HOME: home, PATH: gh.path, GIT_CEILING_DIRECTORIES: sandbox })),
        doctrine: { file: "doctrine.md", read: readDoctrine("active: auto\n\n## auto\n\nAuto posture.\n\n```yaml\npolicy:\n  signoff:\n    unlock: on\n```\n") },
        reviews: distReviews,
        now: new Date("2026-11-20T10:00:00.000Z"),
        readRetry: { delaysMs: [], maxWaitMs: 0, sleep: async () => {}, jitter: () => 0 },
        out: () => {},
        warn: () => {},
      }),
    ).toBe("unlocked");
  });

  // admits: integration: a review-report recorded against HEAD's monotone-tighter vocabulary must pass check and checkUnlock (strictly-tighter governance unlocks cleanly when the review bar holds), and fail closed on missing new class, stale skill, wider edit, moved main, mismatched base blob, and symlinked vocabulary.
  it("judges monotone-tighter HEAD vocabulary against HEAD while failing closed on wider, moved, missing-class, stale-skill, mismatched-base, and symlink cases", async () => {
    const slug = "example-org/tighter-vocab";
    const surfacesYaml = [
      "surfaces:",
      "  secrets:",
      "    paths:",
      "      - src/secrets/**",
      `    class_taxonomy: ${VOCAB_PATH}`,
      "    one_way_unlock:",
      "      merge: [adversarial-review:high]",
      `    ledger: ${LEDGER}`,
      "    change_budget: 2",
      "review_skills:",
      `  ${SKILL_NAME}:`,
      "    checklist: SKILL.md",
      "",
    ].join("\n");
    const { dir, baseSha } = makeRepo(slug, {
      ".claude/surfaces.yml": surfacesYaml,
      [VOCAB_PATH]: VOCAB_MD,
      "src/secrets/token.ts": "export const k = 1;\n",
    });
    git(dir, "checkout", "-q", "-b", "feat/tighter-vocab");
    const tighterVocab = `${VOCAB_MD}\n## S4 — Extra class\nA tighter check.\n`;
    const tighterSha = sha256Hex(tighterVocab);
    write(dir, VOCAB_PATH, tighterVocab);
    write(dir, "src/secrets/token.ts", "export const k = 2;\n");
    git(dir, "add", VOCAB_PATH, "src/secrets/token.ts");
    git(dir, "commit", "-q", "-m", "add S4 class");
    const headSha = git(dir, "rev-parse", "HEAD");
    const prDiffSha = diffDigest(dir, baseSha, headSha);

    const seed = (issue: string, payload: Record<string, unknown>) => {
      (store[issue] ??= []).push({
        comment_id: `c-${clock}`,
        created_at: new Date(Date.UTC(2026, 10, 20, 9, 0, clock++)).toISOString(),
        marker_version: "v2",
        payload: {
          schema: "gate-receipt@v2",
          issue,
          verdict: "PASS",
          artifact: { _tag: "git", repo: slug, ref: "feat/tighter-vocab", commit: headSha, path: "src/secrets/token.ts", sha256: sha256Hex("export const k = 2;\n") },
          actor: "session:reviewer-1",
          evidence: [],
          recorded_at: "2026-11-20T09:00:00.000Z",
          ...payload,
        },
      });
    };
    const seedReview = (report: GateReviewReport) => {
      seed(ISSUE, {
        gate: "adversarial-review",
        evidence: [{ kind: "review-report", name: "review.md", report, sha256: reviewReportDigest(report) }],
      });
    };
    seed(LEDGER, { gate: "audit-surfaces", artifact: { _tag: "git", repo: slug, ref: "main", commit: baseSha, path: ".claude/surfaces.yml", sha256: sha256Hex(surfacesYaml) } });
    seed(LEDGER, { gate: "unlocked-merge", evidence: [{ kind: "text", content: `issue: ${ISSUE} head: ${headSha}`, sha256: sha256Hex(`issue: ${ISSUE} head: ${headSha}`) }] });
    seed(ISSUE, { gate: "posture-check" });

    const headReport = makeReport({
      target: { repo: slug, pr: 12, head_sha: headSha, diff_sha256: prDiffSha },
      reviewer: { ...makeReport().reviewer, vocabulary: { path: VOCAB_PATH, sha256: tighterSha } },
      classes_checked: ["S1", "S2", "S3", "S4"],
    });
    seedReview(headReport);

    // Tighter HEAD vocabulary passes gate check.
    const okCheck = await runGate(["check", "--issue", ISSUE, "--gates", "adversarial-review", "--head-sha", headSha], {
      cwd: dir,
      defaults: { reviews: freshReviews() },
    });
    expect({ code: okCheck.code, out: okCheck.out, err: okCheck.err }).toEqual({ code: 0, out: "adversarial-review\tpass\tPASS\n", err: "" });

    // checkUnlock marks adversarial-review PASS while @governance still enforces human sign-off.
    const { gatesEndpoint, readDoctrine } = await import("eris/gates-contract");
    const ep = gatesEndpoint(`http://127.0.0.1:${server.port}`, LOGIN);
    expect(ep.ok).toBe(true);
    if (!ep.ok) return;
    const runUnlock = async (base: string, reviews = freshReviews()) => {
      const out: string[] = [];
      let err: GateFailure | undefined;
      gh.list([[1, headSha, [headSha]]]);
      try {
        await checkUnlock({
          ep: ep.value,
          issue: ISSUE,
          action: "merge",
          base,
          headSha,
          registry: ".claude/surfaces.yml",
          cwd: dir,
          g: memoReads(liveGit({ HOME: home, PATH: gh.path, GIT_CEILING_DIRECTORIES: sandbox })),
          doctrine: { file: "doctrine.md", read: readDoctrine("active: auto\n\n## auto\n\nAuto posture.\n\n```yaml\npolicy:\n  signoff:\n    unlock: on\n```\n") },
          reviews,
          now: new Date("2026-11-20T10:00:00.000Z"),
          readRetry: { delaysMs: [], maxWaitMs: 0, sleep: async () => {}, jitter: () => 0 },
          out: (l) => out.push(l),
          warn: () => {},
        });
      } catch (e) {
        if (e instanceof GateFailure) err = e;
        else throw e;
      }
      return { out, err };
    };
    // checkUnlock marks adversarial-review PASS and unlocks cleanly on the strictly-tighter vocabulary diff.
    const unlockRes = await runUnlock("origin/main");
    expect(unlockRes.err).toBeUndefined();
    expect(unlockRes.out).toContain(`@governance\t${VOCAB_PATH}`);
    expect(unlockRes.out).toContain(`@monotone\tvocabulary\t${VOCAB_PATH}\tclasses\ttighter\tclasses added S4`);
    expect(unlockRes.out).toContain("adversarial-review:high\tpass\tPASS");
    expect(unlockRes.out).toContain("@unlock\tunlocked\tmerge");

    // Stale review skill on main still fails review-stale even when vocabulary is tighter.
    const staleSkill = await runGate(["check", "--issue", ISSUE, "--gates", "adversarial-review", "--head-sha", headSha], {
      cwd: dir,
      defaults: { reviews: freshReviews({ main: { skill: { sha256: "9".repeat(64), mainSha: "e".repeat(40) }, vocabulary: { sha256: VOCAB_SHA } } }) },
    });
    expect(staleSkill.code).toBe(3);
    expect(staleSkill.out).toBe("adversarial-review\treview-stale\tPASS\n");
    expect(staleSkill.err).toContain("review skill");

    // Mismatched base blob (main moved past baseSha while reviews.freshness reports moved main sha) stays review-stale.
    const movedVocab = `${VOCAB_MD}\n## S5 — Moved main\nAdded on main.\n`;
    const movedSha = sha256Hex(movedVocab);
    const mismatchBase = await runGate(["check", "--issue", ISSUE, "--gates", "adversarial-review", "--head-sha", headSha], {
      cwd: dir,
      defaults: { reviews: freshReviews({ main: { skill: { sha256: SKILL_SHA, mainSha: HARNESS_SHA }, vocabulary: { sha256: movedSha } } }) },
    });
    expect(mismatchBase.code).toBe(3);
    expect(mismatchBase.out).toBe("adversarial-review\treview-stale\tPASS\n");

    // origin/main actually moved to add S5 while HEAD only has S4 -> classifyClasses returns wider -> review-stale.
    git(dir, "checkout", "-q", "-b", "temp-main", baseSha);
    write(dir, VOCAB_PATH, movedVocab);
    git(dir, "add", VOCAB_PATH);
    git(dir, "commit", "-q", "-m", "main adds S5");
    const movedMainSha = git(dir, "rev-parse", "HEAD");
    git(dir, "update-ref", "refs/remotes/origin/main", movedMainSha);
    git(dir, "checkout", "-q", "feat/tighter-vocab");
    const movedMain = await runGate(["check", "--issue", ISSUE, "--gates", "adversarial-review", "--head-sha", headSha], {
      cwd: dir,
      defaults: { reviews: freshReviews({ main: { skill: { sha256: SKILL_SHA, mainSha: HARNESS_SHA }, vocabulary: { sha256: movedSha } } }) },
    });
    expect(movedMain.code).toBe(3);
    expect(movedMain.out).toBe("adversarial-review\treview-stale\tPASS\n");
    git(dir, "update-ref", "refs/remotes/origin/main", baseSha);

    // Review missing the newly added S4 class fails blocking (missing-classes).
    seedReview(makeReport({
      target: { repo: slug, pr: 12, head_sha: headSha, diff_sha256: prDiffSha },
      reviewer: { ...makeReport().reviewer, vocabulary: { path: VOCAB_PATH, sha256: tighterSha } },
      classes_checked: ["S1", "S2", "S3"],
    }));
    const missingNewClass = await runGate(["check", "--issue", ISSUE, "--gates", "adversarial-review", "--head-sha", headSha], {
      cwd: dir,
      defaults: { reviews: freshReviews() },
    });
    expect(missingNewClass.code).toBe(3);
    expect(missingNewClass.out).toBe("adversarial-review\tblocking\tPASS\n");
    expect(missingNewClass.err).toContain("S4");

    // Wider vocabulary edit (modifies existing class body while keeping S1..S3) stays review-stale.
    const widerVocab = `${VOCAB_MD}Extra note inside S3.\n`;
    const widerSha = sha256Hex(widerVocab);
    write(dir, VOCAB_PATH, widerVocab);
    git(dir, "add", VOCAB_PATH);
    git(dir, "commit", "-q", "-m", "wider edit");
    const widerHead = git(dir, "rev-parse", "HEAD");
    seedReview(makeReport({
      target: { repo: slug, pr: 12, head_sha: widerHead, diff_sha256: diffDigest(dir, baseSha, widerHead) },
      reviewer: { ...makeReport().reviewer, vocabulary: { path: VOCAB_PATH, sha256: widerSha } },
      classes_checked: ["S1", "S2", "S3"],
    }));
    const widerCheck = await runGate(["check", "--issue", ISSUE, "--gates", "adversarial-review", "--head-sha", widerHead], {
      cwd: dir,
      defaults: { reviews: freshReviews() },
    });
    expect(widerCheck.code).toBe(3);
    expect(widerCheck.out).toBe("adversarial-review\treview-stale\tPASS\n");

    // Symlinked vocabulary file on HEAD stays review-stale.
    git(dir, "checkout", "-q", "-b", "feat/symlink-vocab", baseSha);
    write(dir, "other.md", tighterVocab);
    git(dir, "rm", "-q", VOCAB_PATH);
    git(dir, "add", "other.md");
    mkdirSync(join(dir, "docs", "vocabulary"), { recursive: true });
    const { symlinkSync } = await import("node:fs");
    symlinkSync("../../other.md", join(dir, VOCAB_PATH));
    git(dir, "add", VOCAB_PATH);
    git(dir, "commit", "-q", "-m", "symlink vocab");
    const symHead = git(dir, "rev-parse", "HEAD");
    seedReview(makeReport({
      target: { repo: slug, pr: 12, head_sha: symHead, diff_sha256: diffDigest(dir, baseSha, symHead) },
      reviewer: { ...makeReport().reviewer, vocabulary: { path: VOCAB_PATH, sha256: tighterSha } },
      classes_checked: ["S1", "S2", "S3", "S4"],
    }));
    const symCheck = await runGate(["check", "--issue", ISSUE, "--gates", "adversarial-review", "--head-sha", symHead], {
      cwd: dir,
      defaults: { reviews: freshReviews() },
    });
    expect(symCheck.code).toBe(3);
    expect(symCheck.out).toBe("adversarial-review\treview-stale\tPASS\n");
  });

  // admits: integration: standalone gate check --gates/--profile must enforce expectedRepo when --repo is passed, refuse invalid --repo slugs, preserve cross-repo checks when --repo is omitted, and scope --pr asks to --repo.
  it("supports opt-in --repo binding on standalone gate check without breaking cross-repo checks", async () => {
    /** When standalone gate check omits --repo, cross-repo checks with explicit --head-sha/--diff-sha256 still pass from another checkout; when --repo is supplied, invalid slugs exit 1 (gate-usage), mismatched target.repo fails blocking (repo-mismatch), and matching target.repo passes case-insensitively. */
    const dir = mkdtempSync(join(sandbox, "standalone-repo-"));
    const reportPath = join(dir, "report.md");
    writeFileSync(reportPath, formatReviewReport(makeReport(), "Clean review."));
    const rec = await runGate(["record", "adversarial-review", "--issue", ISSUE, "--review-report", reportPath], {
      cwd: dir,
      env: { CLAUDE_CODE_SESSION_ID: "reviewer-1" },
    });
    expect(rec.code).toBe(0);

    // Checkout of a DIFFERENT repository: standalone check WITHOUT --repo still passes (cross-repo check preserved).
    const otherCheckout = makeRepo("other-org/unrelated-repo", { "README.md": "hi\n" });
    const targetFlags = ["--head-sha", "a".repeat(40), "--diff-sha256", "b".repeat(64)];
    const crossRepo = await runGate(["check", "--issue", ISSUE, "--gates", "adversarial-review", ...targetFlags], {
      cwd: otherCheckout.dir,
      defaults: { reviews: freshReviews() },
    });
    expect({ code: crossRepo.code, out: crossRepo.out }).toEqual({ code: 0, out: "adversarial-review\tpass\tPASS\n" });

    // Matching --repo (case-insensitive) passes on both --gates and --profile.
    const matched = await runGate(["check", "--issue", ISSUE, "--gates", "adversarial-review", "--repo", "Example-Org/Example-Repo", ...targetFlags], {
      cwd: otherCheckout.dir,
      defaults: { reviews: freshReviews() },
    });
    expect({ code: matched.code, out: matched.out }).toEqual({ code: 0, out: "adversarial-review\tpass\tPASS\n" });

    // Mismatched --repo fails closed as blocking (repo-mismatch).
    const mismatched = await runGate(["check", "--issue", ISSUE, "--gates", "adversarial-review", "--repo", "other-org/unrelated-repo", ...targetFlags], {
      cwd: otherCheckout.dir,
      defaults: { reviews: freshReviews() },
    });
    expect({ code: mismatched.code, out: mismatched.out }).toEqual({ code: 3, out: "adversarial-review\tblocking\tPASS\n" });
    expect(mismatched.err).toContain("does not match expected repo other-org/unrelated-repo");

    // Empty --repo fails at argv parse (flag-value-missing, exit 1); malformed --repo slugs fail CLI validation (gate-usage, exit 1).
    const emptyRepo = await runGate(["check", "--issue", ISSUE, "--gates", "adversarial-review", "--repo", "", ...targetFlags], {
      cwd: otherCheckout.dir,
      defaults: { reviews: freshReviews() },
    });
    expect(emptyRepo.code).toBe(1);
    expect(emptyRepo.err).toContain("slug: flag-value-missing");

    for (const badRepo of ["   ", "bare", "org/..", "org/.", "org/-repo", "../evil", "org/repo with space"]) {
      const bad = await runGate(["check", "--issue", ISSUE, "--gates", "adversarial-review", "--repo", badRepo, ...targetFlags], {
        cwd: otherCheckout.dir,
        defaults: { reviews: freshReviews() },
      });
      expect(bad.code, JSON.stringify(badRepo)).toBe(1);
      expect(bad.err, JSON.stringify(badRepo)).toContain("slug: gate-usage");
    }

    // With --pr and --repo from another checkout, --repo scopes asks to the target repo rather than the cwd's origin.
    asks = [
      { id: "ask_other_repo", question: "Hold other?", door: "one-way", blocking: true, state: "open", binds: { issue: ISSUE, pr: 17, repo: "other-org/unrelated-repo" }, schema: "ask@1" },
    ];
    const scopedAsksClear = await runGate(["check", "--issue", ISSUE, "--gates", "adversarial-review", "--pr", "17", "--asks", "--repo", "example-org/example-repo", ...targetFlags], {
      cwd: otherCheckout.dir,
      defaults: { reviews: freshReviews() },
    });
    expect(scopedAsksClear.code).toBe(0);
    expect(scopedAsksClear.out).toContain("@asks\tclear\t0\n");

    asks = [
      { id: "ask_target_repo", question: "Hold target?", door: "one-way", blocking: true, state: "open", binds: { issue: ISSUE, pr: 17, repo: "example-org/example-repo" }, schema: "ask@1" },
    ];
    const scopedAsksHeld = await runGate(["check", "--issue", ISSUE, "--gates", "adversarial-review", "--pr", "17", "--asks", "--repo", "example-org/example-repo", ...targetFlags], {
      cwd: otherCheckout.dir,
      defaults: { reviews: freshReviews() },
    });
    expect(scopedAsksHeld.code).toBe(3);
    expect(scopedAsksHeld.out).toContain("@asks\topen\t1\n");
    expect(scopedAsksHeld.err).toContain("ask_target_repo");

    // Issue-wide asks (no binds.pr, even with another binds.repo) still hold when --pr and --repo are supplied.
    asks = [
      { id: "ask_issue_wide_repo", question: "Hold whole issue?", door: "one-way", blocking: true, state: "open", binds: { issue: ISSUE, repo: "other-org/unrelated-repo" }, schema: "ask@1" },
    ];
    const issueWideHeld = await runGate(["check", "--issue", ISSUE, "--gates", "adversarial-review", "--pr", "17", "--asks", "--repo", "example-org/example-repo", ...targetFlags], {
      cwd: otherCheckout.dir,
      defaults: { reviews: freshReviews() },
    });
    expect(issueWideHeld.code).toBe(3);
    expect(issueWideHeld.out).toContain("@asks\topen\t1\n");
    expect(issueWideHeld.err).toContain("ask_issue_wide_repo");

    // Unverified --repo on a non-review-report check (e.g. final-gates file artifact) must NOT drop PR asks bound to the real repo, and repo-dependent changeImpact must fail closed when no checkout of --repo exists.
    const diffPath = join(dir, "final-gates.diff");
    writeFileSync(diffPath, "diff --git a/x b/x\n");
    const recFinal = await runGate(["record", "final-gates", "--issue", ISSUE, "--verdict", "PASS", "--artifact", diffPath, "--impact", "U0"], { cwd: dir });
    expect(recFinal.code).toBe(0);
    asks = [
      { id: "ask_real_repo", question: "Hold real repo PR?", door: "one-way", blocking: true, state: "open", binds: { issue: ISSUE, pr: 17, repo: "other-org/unrelated-repo" }, schema: "ask@1" },
    ];
    const unverifiedRepoAsks = await runGate(["check", "--issue", ISSUE, "--gates", "final-gates", "--pr", "17", "--repo", "bogus-org/bogus-repo"], {
      cwd: otherCheckout.dir,
    });
    expect(unverifiedRepoAsks.code).toBe(3);
    expect(unverifiedRepoAsks.out).toContain("@asks\topen\t1\n");
    expect(unverifiedRepoAsks.err).toContain("ask_real_repo");

    asks = [];
    let impactCalled = false;
    const unclonedImpact = await runGate(["check", "--issue", ISSUE, "--gates", "final-gates", "--repo", "bogus-org/bogus-repo"], {
      cwd: otherCheckout.dir,
      defaults: {
        changeImpact: async () => {
          impactCalled = true;
          return { ingress: [], refusals: [] };
        },
      },
    });
    expect(unclonedImpact.code).toBe(3);
    expect(impactCalled).toBe(false);
    expect(unclonedImpact.err).toContain("cannot compute change impact for --repo bogus-org/bogus-repo");

    // --repo must also bind issueRoots so define-future repo:no-eris-yaml auto-skip (and skip verification) never falls back to an unrelated cwd lacking eris.yaml.
    const profilesFile = join(dir, "profiles.yaml");
    writeFileSync(profilesFile, "deep: [define-future]\n");
    const unclonedProfile = await runGate(["check", "--issue", ISSUE, "--profile", "deep", "--profiles", profilesFile, "--dry-run", "--repo", "bogus-org/has-eris-yaml"], {
      cwd: otherCheckout.dir,
    });
    expect(unclonedProfile.code).toBe(3);
    expect(unclonedProfile.out).toBe("define-future\tmissing\t-\n");

    const skipFile = join(dir, "skip-df.md");
    writeFileSync(skipFile, "# skip\n");
    store[ISSUE] = [
      {
        comment_id: "c-df-skip",
        created_at: "2026-11-20T10:00:00.000Z",
        marker_version: "v2",
        payload: {
          schema: "gate-receipt@v2",
          gate: "define-future",
          issue: ISSUE,
          verdict: "SKIPPED",
          reason: "no root eris.yaml",
          authorized: "repo:no-eris-yaml",
          artifact: { _tag: "file", path: skipFile, sha256: sha256Hex("# skip\n") },
          actor: "repo:no-eris-yaml",
          evidence: [],
          recorded_at: "2026-11-20T10:00:00.000Z",
        },
      },
    ];
    const staleSkip = await runGate(["check", "--issue", ISSUE, "--gates", "define-future", "--repo", "bogus-org/has-eris-yaml"], {
      cwd: otherCheckout.dir,
    });
    expect(staleSkip.code).toBe(3);
    expect(staleSkip.out).toBe("define-future\tdoctrine-stale\tSKIPPED\n");
  });
});
