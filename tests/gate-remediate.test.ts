/**
 * `@remediate` row judging in `eris gate check`: pure round folding (`stateOf`), actor separation
 * and head freshness (`independence`), surface-widening detection (`gitSurfaceBar` against real
 * git), and CLI-seam wiring through `gateHandler` over loopback HTTP.
 */

import { afterAll, beforeAll, beforeEach, describe, expect, it, setDefaultTimeout } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  doorSignoffScope,
  formatReviewReport,
  GATE_RECEIPT_SCHEMA_V3,
  GATE_REVIEW_REPORT_SCHEMA,
  type GateReviewReport,
  type ListedReceipt,
  sha256Hex,
} from "eris/gates-contract";
import { gateHandler } from "../plugins/gate/gate";
import { liveGit } from "../plugins/gate/git";
import type { GateDefaults } from "../plugins/gate/index";
import {
  gitSurfaceBar,
  handOffStands,
  independence,
  REMEDIATE_GATE,
  remediateRow,
  remediationSpan,
  ROUND_EVIDENCE,
  type ReviewReportLike,
  type RoundRecord,
  stateOf,
  type SurfaceBar,
} from "../plugins/gate/remediate";
import { CliExit } from "../src/cli/ts-verb";

setDefaultTimeout(60_000);

const REPO = resolve(import.meta.dir, "..");
const ORG = "01JZ8K3M4N5P6Q7R8S9T0V1W2Z";
const LOGIN = ["sib", ORG, "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_AbCdE"].join("_");
const ISSUE = "ABC-9";
const H0 = "a".repeat(40);
const H1 = "b".repeat(40);
const H2 = "c".repeat(40);
const NOW = new Date("2026-11-18T12:00:00Z");

const noBar: SurfaceBar = { wider: async () => [] };

function report(head: string, reviewer: string, author: string, open: boolean): GateReviewReport {
  return {
    schema: GATE_REVIEW_REPORT_SCHEMA,
    target: { repo: "o/r", pr: 7, head_sha: head, diff_sha256: "2".repeat(64) },
    surface: "secrets",
    effort: "high",
    reviewer: {
      actor: reviewer,
      model: "model-alpha",
      fresh_context: true,
      skill: { name: "code-quality-review", harness_sha: "f".repeat(40), sha256: "d".repeat(64) },
      vocabulary: { path: "docs/vocabulary/secrets.md", sha256: "e".repeat(64) },
    },
    author: { actor: author },
    classes_checked: ["secret-in-argv"],
    findings: [
      { id: "finding-1", severity: "blocking", class: "secret-in-argv", file: "src/a.ts", line: 3, status: open ? "open" : "fixed", evidence: "checked" },
      { id: "finding-2", severity: "minor", class: "nit", file: "src/b.ts", line: 9, status: "open", evidence: "minor note" },
    ],
  };
}

const baseReceipt = (gate: string, verdict: string, evidence: unknown[], extra: Record<string, unknown> = {}) => ({
  schema: "gate-receipt@v2",
  gate,
  issue: ISSUE,
  verdict,
  artifact: { _tag: "file", path: "plan.md", sha256: sha256Hex("# plan\n") },
  actor: "session:caller",
  evidence,
  recorded_at: "2026-11-18T00:00:00Z",
  ...extra,
});

const reviewPayload = (r: ReviewReportLike, issue = ISSUE) =>
  baseReceipt("adversarial-review", "BLOCKING", [{ kind: "review-report", report: r, sha256: "1".repeat(64) }], { issue });

const roundRec = (n: number, head: string, session: string, max = 2): RoundRecord => ({
  round: n,
  max_rounds: max,
  loop: "follow-up",
  runtime: n === 1 ? "opencode" : "claude",
  session,
  head,
  findings: ["finding-1"],
  report: "c0",
});

const launchPayload = (round: RoundRecord) =>
  baseReceipt(REMEDIATE_GATE, "AMENDED", [{ kind: "text", name: ROUND_EVIDENCE, content: JSON.stringify(round), sha256: sha256Hex(JSON.stringify(round)) }]);

function records(...payloads: unknown[]): ListedReceipt[] {
  return payloads.map((payload, i) => ({
    id: `c${i}`,
    createdAt: new Date(Date.UTC(2026, 10, 18, 0, 0, i)).toISOString(),
    version: "v2",
    payload,
  }));
}

describe("remediate: stateOf, independence, and remediateRow (pure)", () => {
  // admits: algorithmic: chronological receipt folding, evidence-kind discrimination (text vs log), issue filtering, and human-grant clearance rules.
  it("partitions rounds chronologically, ignores log-kind remediate-round and other issues, and clears a hand-off only on human-granted PASS", async () => {
    const r0 = reviewPayload(report(H0, "session:rev1", "session:author", true));
    const otherIssue = reviewPayload(report(H0, "session:other", "session:other", true), "ABC-99");
    const forgedLog = baseReceipt(REMEDIATE_GATE, "AMENDED", [
      { kind: "log", name: ROUND_EVIDENCE, content: JSON.stringify(roundRec(1, H0, "ses_fake")), sha256: "3".repeat(64) },
    ]);
    const l1 = launchPayload(roundRec(1, H0, "ses_rem1"));
    const r1 = reviewPayload(report(H1, "session:rev2", "session:ses_rem1", false));

    // Deliberately pass out-of-order records to verify chronological sort (including mixed fractional precision & TZ offset).
    const chronological = records(r0, otherIssue, forgedLog, l1, r1);
    const shuffled = [chronological[4]!, chronological[2]!, chronological[0]!, chronological[3]!, chronological[1]!];
    const s = stateOf(ISSUE, shuffled);
    expect(s.any).toBe(true);
    expect(s.rounds.length).toBe(2);
    expect(s.rounds[0]!.reports.length).toBe(1);

    const mixedTz = stateOf(ISSUE, [
      { id: "later-frac", createdAt: "2026-11-18T09:00:00.500Z", version: "v2", payload: r1 },
      { id: "launch-whole", createdAt: "2026-11-18T09:00:00Z", version: "v2", payload: l1 },
      { id: "earlier-tz", createdAt: "2026-11-18T10:00:00+02:00", version: "v2", payload: r0 },
    ]);
    expect(mixedTz.rounds.length).toBe(2);
    expect(mixedTz.rounds[0]!.reports.map((x) => x.comment)).toEqual(["earlier-tz"]);
    expect(mixedTz.rounds[1]!.reports.map((x) => x.comment)).toEqual(["later-frac"]);

    // Unparseable createdAt must never sort to the end to clear a hand-off or satisfy a pending round.
    const undatedPass = stateOf(ISSUE, [
      { id: "c-l1", createdAt: "2026-11-18T10:00:00Z", version: "v2", payload: l1 },
      { id: "c-hand", createdAt: "2026-11-18T10:05:00Z", version: "v2", payload: baseReceipt(REMEDIATE_GATE, "BLOCKING", []) },
      { id: "c-bad-pass", createdAt: "2026-11-18T09:00:00", version: "v2", payload: baseReceipt(REMEDIATE_GATE, "PASS", [], { authorized: "alice asked: clear" }) },
    ]);
    expect(handOffStands(undatedPass)).toBe(true);
    expect(undatedPass.invalidTimestamps).toEqual(["c-bad-pass"]);
    const undatedOnly = stateOf(ISSUE, [
      { id: "c-l1", createdAt: "2026-11-18T10:00:00Z", version: "v2", payload: l1 },
      { id: "c-bad-rep", createdAt: "not-a-timestamp", version: "v2", payload: r1 },
    ]);
    expect(await remediateRow(undatedOnly, noBar)).toMatchObject({ status: "violated", why: ["receipt comment c-bad-rep has an unparseable created_at timestamp"] });
    expect(s.rounds[1]!.reports.length).toBe(1);
    expect(s.rounds[1]!.launch?.record.session).toBe("ses_rem1");
    expect(remediationSpan(s)).toEqual({ base: H0, head: H1 });

    // Hand-off clearance: only human-granted PASS clears it.
    const hand = baseReceipt(REMEDIATE_GATE, "BLOCKING", []);
    const barePass = baseReceipt(REMEDIATE_GATE, "PASS", []);
    const doctrinePass = baseReceipt(REMEDIATE_GATE, "PASS", [], { authorized: "doctrine:lock-in" });
    const laterLaunch = launchPayload(roundRec(2, H1, "ses_forged"));
    for (const after of [barePass, doctrinePass, laterLaunch]) {
      expect(handOffStands(stateOf(ISSUE, records(r0, l1, hand, after)))).toBe(true);
    }
    const humanPass = baseReceipt(REMEDIATE_GATE, "PASS", [], { authorized: "alice asked: ship it" });
    expect(handOffStands(stateOf(ISSUE, records(r0, l1, hand, humanPass)))).toBe(false);
  });

  // admits: algorithmic: multi-round actor-set induction and fresh-head comparison across rounds 0, 1, and 2.
  it("flags self-review, prior-reviewer re-review, original-author remediation, cross-round author review, and reused launch head", () => {
    const r0 = reviewPayload(report(H0, "session:rev1", "session:author", true));
    const l1 = launchPayload(roundRec(1, H0, "ses_rem1"));

    expect(independence(stateOf(ISSUE, records(r0, l1, reviewPayload(report(H1, "session:rev2", "session:ses_rem1", false)))))).toEqual([]);
    expect(independence(stateOf(ISSUE, records(r0, l1, reviewPayload(report(H1, "session:ses_rem1", "session:ses_rem1", false)))))).toContain(
      "round 1: reviewer session:ses_rem1 authored round 1",
    );
    expect(independence(stateOf(ISSUE, records(r0, l1, reviewPayload(report(H1, "session:rev1", "session:ses_rem1", false)))))).toEqual([
      "round 1: reviewer session:rev1 already reviewed round 0",
    ]);
    expect(independence(stateOf(ISSUE, records(r0, l1, reviewPayload(report(H1, "session:rev2", "session:author", false)))))).toEqual([
      "round 1: the remediator session:author is the original author",
    ]);
    const reused = independence(stateOf(ISSUE, records(r0, l1, reviewPayload(report(H0, "session:rev2", "session:ses_rem1", false)))));
    expect(reused[0]).toContain("is bound to the launch head");

    // Abbreviated prefix variants of the launch head must never pass as fresh in independence; schema-invalid uppercase/whitespace/non-hex variants fail closed at decode in stateOf AND are rejected by independence directly.
    for (const variant of [H0.slice(0, 12), H0.slice(0, 7)]) {
      const s = stateOf(ISSUE, records(r0, l1, reviewPayload(report(variant, "session:rev2", "session:ses_rem1", false))));
      expect(independence(s).length, variant).toBeGreaterThan(0);
    }
    for (const variant of [H0.toUpperCase(), ` ${H0} `, "not-a-sha"]) {
      const s = stateOf(ISSUE, records(r0, l1, reviewPayload(report(variant, "session:rev2", "session:ses_rem1", false))));
      expect(s.invalidRounds, variant).toEqual(["c2"]);
      expect(
        independence({
          any: true,
          rounds: [
            { n: 0, reports: [{ report: report(H0, "session:rev1", "session:author", true), comment: "c0", at: "2026-11-18T00:00:00Z" }] },
            { n: 1, launch: { record: roundRec(1, H0, "ses_rem1"), comment: "c1", at: "2026-11-18T00:00:01Z" }, reports: [{ report: report(variant, "session:rev2", "session:ses_rem1", false), comment: "c2", at: "2026-11-18T00:00:02Z" }] },
          ],
        }).length,
        variant,
      ).toBeGreaterThan(0);
    }

    // Round 2's reviewer may not be round 1's remediator.
    const l2 = launchPayload(roundRec(2, H1, "ses_rem2"));
    const r1 = reviewPayload(report(H1, "session:rev2", "session:ses_rem1", true));
    const r2 = reviewPayload(report(H2, "session:ses_rem1", "session:ses_rem2", false));
    expect(independence(stateOf(ISSUE, records(r0, l1, r1, l2, r2)))).toEqual(["round 2: reviewer session:ses_rem1 authored round 1"]);
  });

  // admits: algorithmic: independence(state) must normalize actor identities across case, whitespace, NFKC homoglyphs, format/control chars, and session: prefix equivalence (plus launched session & non-reviewer checks) so actor reuse cannot slip past raw Set/Map equality.
  it("normalizes actor comparisons in independence across case, whitespace, NFKC, format chars, session: prefix, launched sessions, and non-reviewer identities", () => {
    const r0 = reviewPayload(report(H0, "session:Rev1", "session:Author", true));
    const l1 = launchPayload(roundRec(1, H0, "ses_rem1"));

    // Remediator matching original author across case, bare id, space after session:, zero-width char, NFKC fullwidth, punctuation-wrapped, or nested session: prefixes.
    for (const alias of [
      "AUTHOR",
      "author",
      "session: author",
      "session:au\u200Bthor",
      "  \uFEFFsession:Author  ",
      "ｓｅｓｓｉｏｎ：ａｕｔｈｏｒ",
      "session:session:author",
      "session::author",
      "session :author",
      "-session:author",
      ":session:author",
      "session:-session:author",
    ]) {
      const violations = independence(stateOf(ISSUE, records(r0, l1, reviewPayload(report(H1, "session:rev2", alias, false)))));
      expect(violations.some((v) => v.includes("is the original author")), alias).toBe(true);
    }

    // Re-reviewer matching round 0 reviewer across case, bare id, format chars, whitespace, or nested session: prefixes.
    for (const alias of ["rev1", "REV1", "session: rev1", "session:re\u034Fv1", "  session:rev1  "]) {
      const violations = independence(stateOf(ISSUE, records(r0, l1, reviewPayload(report(H1, alias, "session:ses_rem1", false)))));
      expect(violations.some((v) => v.includes("already reviewed round 0")), alias).toBe(true);
    }

    // Re-reviewer matching round 1 author or launched session (even when report claims another author!).
    for (const alias of ["ses_rem1", "SESSION:SES_REM1", "session: ses_rem1", "session:ses_\u200Brem1"]) {
      const violations = independence(stateOf(ISSUE, records(r0, l1, reviewPayload(report(H1, alias, "session:other_rem", false)))));
      expect(violations.some((v) => v.includes("authored round 1")), alias).toBe(true);
    }

    // Launched session matching original author fails closed even if report names another author.
    const lOrig = launchPayload(roundRec(1, H0, "AUTHOR"));
    expect(independence(stateOf(ISSUE, records(r0, lOrig, reviewPayload(report(H1, "session:rev2", "session:other", false))))).some((v) => v.includes("is the original author"))).toBe(true);

    // Non-reviewer identities (subagent:, nested/wrapped session:, punctuation-only, session:doctrine:/repo:, blank format-only) fail closed in independence.
    for (const badRev of [
      "subagent:rev2",
      "session:sub-agent:rev2",
      "session:session:subagent:rev2",
      "session:session:rev2",
      "session::rev2",
      "-session:rev2",
      ":session:rev2",
      "session:-session:rev2",
      "session:doctrine:fast",
      "session:repo:foo",
      "---",
      ".",
      "doctrine:rapid-prototype",
      "\u200B",
    ]) {
      const direct = independence({
        any: true,
        rounds: [
          { n: 0, reports: [{ report: report(H0, "session:rev1", "session:author", true), comment: "c0", at: "2026-11-18T00:00:00Z" }] },
          {
            n: 1,
            launch: { record: roundRec(1, H0, "ses_rem1"), comment: "c1", at: "2026-11-18T00:00:01Z" },
            reports: [{ report: report(H1, badRev, "session:ses_rem1", false), comment: "c2", at: "2026-11-18T00:00:02Z" }],
          },
        ],
      });
      expect(direct.some((v) => v.includes("not an independent reviewer identity")), badRev).toBe(true);
    }

    // Bare, repeated-colon, spaced, and punctuation-separated empty `session:` authors/launch sessions and missing launch records fail closed without throwing.
    for (const blankAuth of [
      "session:",
      "session:   ",
      "session::",
      "session:session:",
      "session::session:",
      "session: :session:",
      "session: : :session:",
      "session:::session:::",
      "session:-session:",
      ":session:",
    ]) {
      const blankViolations = independence({
        any: true,
        rounds: [
          { n: 0, reports: [{ report: report(H0, "session:rev1", "session:author", true), comment: "c0", at: "2026-11-18T00:00:00Z" }] },
          {
            n: 1,
            launch: { record: roundRec(1, H0, "ses_rem1"), comment: "c1", at: "2026-11-18T00:00:01Z" },
            reports: [{ report: report(H1, "session:rev2", blankAuth, false), comment: "c2", at: "2026-11-18T00:00:02Z" }],
          },
        ],
      });
      expect(blankViolations.some((v) => v.includes("blank author actor")), blankAuth).toBe(true);
      const blankLaunchViolations = independence({
        any: true,
        rounds: [
          { n: 0, reports: [{ report: report(H0, "session:rev1", "session:author", true), comment: "c0", at: "2026-11-18T00:00:00Z" }] },
          {
            n: 1,
            launch: { record: roundRec(1, H0, blankAuth), comment: "c1", at: "2026-11-18T00:00:01Z" },
            reports: [{ report: report(H1, "session:rev2", "session:ses_rem1", false), comment: "c2", at: "2026-11-18T00:00:02Z" }],
          },
        ],
      });
      expect(blankLaunchViolations.some((v) => v.includes("blank remediation session")), blankAuth).toBe(true);
    }
    const missingLaunch = independence({
      any: true,
      rounds: [
        { n: 0, reports: [{ report: report(H0, "session:rev1", "session:author", true), comment: "c0", at: "2026-11-18T00:00:00Z" }] },
        { n: 1, reports: [{ report: report(H1, "session:rev2", "session:ses_rem1", false), comment: "c2", at: "2026-11-18T00:00:02Z" }] },
      ],
    });
    expect(missingLaunch).toContain("round 1: missing launch record");
  });

  // admits: algorithmic: state-to-row precedence across absent, pending, ok, violated (independence or surface widening), and hand-off.
  it("returns undefined without remediate receipts and ok/pending/violated/hand-off with exact round formatting", async () => {
    const r0 = reviewPayload(report(H0, "session:rev1", "session:author", true));
    const l1 = launchPayload(roundRec(1, H0, "ses_rem1"));

    expect(await remediateRow(stateOf(ISSUE, records(r0)), noBar)).toBeUndefined();
    expect(await remediateRow(stateOf(ISSUE, records(r0, l1)), noBar)).toEqual({ status: "pending", round: "round 1/2", why: [] });

    const good = records(r0, l1, reviewPayload(report(H1, "session:rev2", "session:ses_rem1", false)));
    expect(await remediateRow(stateOf(ISSUE, good), noBar)).toEqual({ status: "ok", round: "round 1/2", why: [] });

    const widened = await remediateRow(stateOf(ISSUE, good), { wider: async () => [".claude/surfaces.yml"] });
    expect(widened?.status).toBe("violated");
    expect(widened?.round).toBe("round 1/2");
    expect(widened?.why[0]).toContain(".claude/surfaces.yml");

    const hand = await remediateRow(stateOf(ISSUE, records(r0, l1, baseReceipt(REMEDIATE_GATE, "BLOCKING", []))), noBar);
    expect(hand?.status).toBe("hand-off");
    expect(hand?.round).toBe("round 1/2");
  });

  // admits: algorithmic: multi-cycle hand-off transitions in stateOf must open a new uncleared handOff when a subsequent remediate BLOCKING arrives after an earlier human clear, and clear it only on a later human-granted PASS.
  it("tracks subsequent remediate BLOCKING hand-offs after an earlier hand-off was cleared", async () => {
    const r0 = reviewPayload(report(H0, "session:rev1", "session:author", true));
    const l1 = launchPayload(roundRec(1, H0, "ses_rem1"));
    const r1 = reviewPayload(report(H1, "session:rev2", "session:ses_rem1", false));
    const hand1 = baseReceipt(REMEDIATE_GATE, "BLOCKING", []);
    const clear1 = baseReceipt(REMEDIATE_GATE, "PASS", [], { authorized: "alice asked: clear round 1" });
    const hand2 = baseReceipt(REMEDIATE_GATE, "BLOCKING", []);
    const barePass = baseReceipt(REMEDIATE_GATE, "PASS", []);
    const doctrinePass = baseReceipt(REMEDIATE_GATE, "PASS", [], { authorized: "doctrine:rapid-prototype" });
    const clear2 = baseReceipt(REMEDIATE_GATE, "PASS", [], { authorized: "bob asked: clear round 2" });

    const reopened = stateOf(ISSUE, records(r0, l1, r1, hand1, clear1, hand2));
    expect(handOffStands(reopened)).toBe(true);
    expect(reopened.handOff).toEqual({ comment: "c5" });
    const rowReopened = await remediateRow(reopened, noBar);
    expect(rowReopened).toEqual({ status: "hand-off", round: "round 1/2", why: ["max_rounds reached; a human signs off (c5)"] });

    // Bare or doctrine PASS after the second hand-off must leave it standing.
    for (const weak of [barePass, doctrinePass]) {
      const stillBlocked = stateOf(ISSUE, records(r0, l1, r1, hand1, clear1, hand2, weak));
      expect(handOffStands(stillBlocked)).toBe(true);
      expect(stillBlocked.handOff).toEqual({ comment: "c5" });
    }

    // Only a subsequent human-granted PASS clears the second hand-off.
    const clearedAgain = stateOf(ISSUE, records(r0, l1, r1, hand1, clear1, hand2, clear2));
    expect(handOffStands(clearedAgain)).toBe(false);
    expect(clearedAgain.handOff).toEqual({ comment: "c5", cleared: "c6" });
    expect(await remediateRow(clearedAgain, noBar)).toEqual({ status: "ok", round: "round 1/2", why: [] });
  });

  // admits: algorithmic: post-cutover prose remediate PASS must not clear a max_rounds hand-off, delegated/mismatched v3 stamps must fail closed even pre-cutover, and only a direct-root v3 door:signoff (door=remediate) PASS clears it past proseCutoverAt.
  it("retires post-cutover prose hand-off clears and requires direct-root v3 door:signoff (door=remediate) stamps", async () => {
    const ROOT = "01JZ8K3M4N5P6Q7R8S9T0V1W3R";
    const CHILD = "01JZ8K3M4N5P6Q7R8S9T0V1W3A";
    const stamp = (scope: string, id = ROOT) => ({
      id,
      use_id: "01JZ8K3M4N5P6Q7R8S9T0V1W01",
      root_id: ROOT,
      scope,
      chain_digest: "A".repeat(43),
      attestation: "aa.bb.cc",
    });
    const r0 = reviewPayload(report(H0, "session:rev1", "session:author", true));
    const l1 = launchPayload(roundRec(1, H0, "ses_rem1"));
    const r1 = reviewPayload(report(H1, "session:rev2", "session:ses_rem1", false));
    const hand = baseReceipt(REMEDIATE_GATE, "BLOCKING", []);
    const proseClear = baseReceipt(REMEDIATE_GATE, "PASS", [], { authorized: "alice asked: clear hand-off" });

    // records() assigns timestamps starting at 2026-11-18T00:00:00Z + i seconds.
    const BEFORE_ALL = "2026-11-17T23:00:00.000Z";
    const AFTER_ALL = "2026-11-18T01:00:00.000Z";

    // Pre-cutover prose still clears; post-cutover prose (or requireMandate) leaves hand-off standing.
    expect(handOffStands(stateOf(ISSUE, records(r0, l1, r1, hand, proseClear), { proseCutoverAt: AFTER_ALL }))).toBe(false);
    expect(handOffStands(stateOf(ISSUE, records(r0, l1, r1, hand, proseClear), { requireMandate: true }))).toBe(true);
    const postProse = stateOf(ISSUE, records(r0, l1, r1, hand, proseClear), { proseCutoverAt: BEFORE_ALL });
    expect(handOffStands(postProse)).toBe(true);
    expect((await remediateRow(postProse, noBar))?.status).toBe("hand-off");

    // Unparseable proseCutoverAt fails closed.
    expect(handOffStands(stateOf(ISSUE, records(r0, l1, r1, hand, proseClear), { proseCutoverAt: "not-a-timestamp" }))).toBe(true);

    // Mismatched v3 scope (`door=merge`) or delegated child (`id !== root_id`) fails closed even pre-cutover with prose!
    const wrongDoor = { ...proseClear, schema: GATE_RECEIPT_SCHEMA_V3, mandate: stamp(doorSignoffScope("merge", ISSUE)!) };
    const delegated = { ...proseClear, schema: GATE_RECEIPT_SCHEMA_V3, mandate: stamp(doorSignoffScope(REMEDIATE_GATE, ISSUE)!, CHILD) };
    expect(handOffStands(stateOf(ISSUE, records(r0, l1, r1, hand, wrongDoor), { proseCutoverAt: AFTER_ALL }))).toBe(true);
    expect(handOffStands(stateOf(ISSUE, records(r0, l1, r1, hand, delegated), { proseCutoverAt: AFTER_ALL }))).toBe(true);

    // Direct-root v3 door:signoff (`door=remediate`) PASS clears past cutover without prose authorized.
    const validV3 = {
      ...baseReceipt(REMEDIATE_GATE, "PASS", []),
      schema: GATE_RECEIPT_SCHEMA_V3,
      mandate: stamp(doorSignoffScope(REMEDIATE_GATE, ISSUE)!),
    };
    const cleared = stateOf(ISSUE, records(r0, l1, r1, hand, validV3), { proseCutoverAt: BEFORE_ALL });
    expect(handOffStands(cleared)).toBe(false);
    expect(await remediateRow(cleared, noBar)).toEqual({ status: "ok", round: "round 1/2", why: [] });
  });

  // admits: algorithmic: monotone governing max_rounds, positive-integer RoundRecord bounds, invalid-round fail-closed tracking, and launches.length > max_rounds enforcement without a BLOCKING hand-off.
  it("enforces governing max_rounds without allowing later launches to raise it and fails closed on invalid or over-cap launches", async () => {
    const H3 = "d".repeat(40);
    const r0 = reviewPayload(report(H0, "session:rev1", "session:author", true));
    const l1 = launchPayload(roundRec(1, H0, "ses_rem1", 2));
    const r1 = reviewPayload(report(H1, "session:rev2", "session:ses_rem1", true));
    const l2Raised = launchPayload(roundRec(2, H1, "ses_rem2", 5));
    const r2 = reviewPayload(report(H2, "session:rev3", "session:ses_rem2", true));
    const l3Raised = launchPayload(roundRec(3, H2, "ses_rem3", 5));
    const r3 = reviewPayload(report(H3, "session:rev4", "session:ses_rem3", false));

    // Later launch raising max_rounds from 2 -> 5 stays governed by 2.
    const atCap = await remediateRow(stateOf(ISSUE, records(r0, l1, r1, l2Raised, r2)), noBar);
    expect(atCap).toEqual({ status: "ok", round: "round 2/2", why: [] });

    // Exceeding governing max_rounds (3 > 2) fails closed even with no BLOCKING hand-off receipt.
    const overCap = await remediateRow(stateOf(ISSUE, records(r0, l1, r1, l2Raised, r2, l3Raised, r3)), noBar);
    expect(overCap?.status).toBe("violated");
    expect(overCap?.round).toBe("round 3/2");
    expect(overCap?.why).toContain("remediation launches (3) exceeded max_rounds (2)");

    // Monotone tightening (3 -> 1) governs and fails closed when launches exceed the tightened cap.
    const l1Cap3 = launchPayload(roundRec(1, H0, "ses_rem1", 3));
    const l2Cap1 = launchPayload(roundRec(2, H1, "ses_rem2", 1));
    const tightened = await remediateRow(stateOf(ISSUE, records(r0, l1Cap3, r1, l2Cap1, r2)), noBar);
    expect(tightened?.status).toBe("violated");
    expect(tightened?.round).toBe("round 2/1");

    // A single launch declaring round > max_rounds fails closed.
    const overDeclared = await remediateRow(stateOf(ISSUE, records(r0, launchPayload(roundRec(3, H0, "ses_rem1", 2)), r1)), noBar);
    expect(overDeclared?.status).toBe("violated");
    expect(overDeclared?.why[0]).toContain("declared round 3 exceeding max_rounds (2)");

    // Non-positive, non-integer, over-cap, or duplicate text remediate-round records fail closed instead of silently reading ok.
    for (const bad of [
      { round: 0, max_rounds: 2 },
      { round: -1, max_rounds: 2 },
      { round: 1.5, max_rounds: 2 },
      { round: 1, max_rounds: 0 },
      { round: 1, max_rounds: -2 },
      { round: 1, max_rounds: 2.5 },
      { round: 1, max_rounds: 6 },
    ]) {
      const rec = { ...roundRec(1, H0, "ses_rem1"), ...bad };
      const payload = baseReceipt(REMEDIATE_GATE, "AMENDED", [
        { kind: "text", name: ROUND_EVIDENCE, content: JSON.stringify(rec), sha256: sha256Hex(JSON.stringify(rec)) },
      ]);
      const st = stateOf(ISSUE, records(r0, payload));
      expect(st.rounds.length).toBe(1);
      expect(st.invalidRounds).toEqual(["c1"]);
      const row = await remediateRow(st, noBar);
      expect(row?.status).toBe("violated");
      expect(row?.why).toContain("receipt comment c1 has an invalid remediate-round record");
    }

    const dup = baseReceipt(REMEDIATE_GATE, "AMENDED", [
      { kind: "text", name: ROUND_EVIDENCE, content: JSON.stringify(roundRec(1, H0, "ses_a", 2)), sha256: "1".repeat(64) },
      { kind: "text", name: ROUND_EVIDENCE, content: JSON.stringify(roundRec(1, H0, "ses_b", 5)), sha256: "2".repeat(64) },
    ]);
    const dupState = stateOf(ISSUE, records(r0, dup));
    expect(dupState.invalidRounds).toEqual(["c1"]);
    expect((await remediateRow(dupState, noBar))?.status).toBe("violated");

    // Undecodable payloads (unknown schema, corrupted gate/issue, null, or undecodable non-remediate review payload) must all fail closed without calling reportsOf.
    const undecodable = { ...baseReceipt(REMEDIATE_GATE, "BLOCKING", []), schema: "gate-receipt@v4" };
    const undecState = stateOf(ISSUE, records(r0, undecodable));
    expect(undecState.any).toBe(true);
    expect(undecState.invalidRounds).toEqual(["c1"]);
    expect((await remediateRow(undecState, noBar))?.status).toBe("violated");

    const badGateField = { ...baseReceipt(REMEDIATE_GATE, "BLOCKING", []), schema: "gate-receipt@v4", gate: 123 };
    const badIssueField = { ...baseReceipt(REMEDIATE_GATE, "BLOCKING", []), schema: "gate-receipt@v4", issue: null };
    const undecReview = { ...reviewPayload(report(H1, "session:rev2", "session:ses_rem1", false)), schema: "gate-receipt@v4" };
    for (const malformed of [badGateField, badIssueField, null, undecReview]) {
      const st = stateOf(ISSUE, [{ id: "c-bad", createdAt: "2026-11-18T12:00:05.000Z", version: "v2", payload: malformed }]);
      expect(st.any).toBe(true);
      expect(st.invalidRounds).toEqual(["c-bad"]);
      expect(st.rounds[0]!.reports).toEqual([]);
      expect((await remediateRow(st, noBar))?.status).toBe("violated");
    }
  });
});

// ---- real gitSurfaceBar + CLI seam over loopback HTTP ----

let sandbox: string;
let home: string;
let repoDir: string;
let server: ReturnType<typeof Bun.serve>;
let store: Record<string, Array<{ comment_id: string; created_at: string; marker_version: "v2"; payload: unknown }>>;
let clock: number;
let mandateActive: boolean | undefined;

function git(dir: string, args: string[]): string {
  const res = Bun.spawnSync(["git", "-C", dir, ...args], {
    env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" },
  });
  if (res.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${res.stderr.toString()}`);
  return res.stdout.toString("utf8").trim();
}

function commitFile(dir: string, rel: string, content: string, msg: string): string {
  const full = join(dir, rel);
  mkdirSync(resolve(full, ".."), { recursive: true });
  writeFileSync(full, content);
  git(dir, ["add", rel]);
  git(dir, ["commit", "-q", "-m", msg]);
  return git(dir, ["rev-parse", "HEAD"]);
}

beforeAll(() => {
  sandbox = realpathSync(mkdtempSync(join(tmpdir(), "eris-gate-remediate-")));
  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const url = new URL(req.url);
      if (req.method === "GET" && url.pathname === "/v1/gates/receipts") {
        const issue = url.searchParams.get("issue") ?? "";
        const receipts = (store[issue] ?? []).map((r) => ({ ...r, source: "olympus", record_sha256: null }));
        return Response.json({
          issue,
          receipts,
          invalid: 0,
          ...(mandateActive !== undefined ? { mandate_active: mandateActive } : {}),
          contract_version: "gates-contract/v1",
        });
      }
      if (req.method === "POST" && url.pathname === "/v1/gates/receipts") {
        const body = (await req.json()) as { comment_id: string; issue: string; receipt: { gate: string } };
        const created_at = new Date(Date.UTC(2026, 10, 18, 12, 0, clock++)).toISOString();
        const row = { comment_id: body.comment_id, created_at, marker_version: "v2" as const, payload: body.receipt };
        (store[body.issue] ??= []).push(row);
        return Response.json(
          {
            comment_id: body.comment_id,
            issue: body.issue,
            gate: body.receipt.gate,
            created_at,
            record_sha256: sha256Hex(JSON.stringify(body.receipt)),
            contract_version: "gates-contract/v1",
          },
          { status: 201 },
        );
      }
      if (req.method === "GET" && url.pathname === "/v1/asks") return Response.json({ asks: [], next: null });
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
  repoDir = realpathSync(mkdtempSync(join(sandbox, "repo-")));
  git(repoDir, ["init", "-q"]);
  commitFile(repoDir, "plan.md", "# plan\n", "init");
  store = {};
  clock = 0;
  mandateActive = undefined;
});

function put(payload: unknown): void {
  const id = `c${clock}`;
  const created_at = new Date(Date.UTC(2026, 10, 18, 12, 0, clock++)).toISOString();
  (store[ISSUE] ??= []).push({ comment_id: id, created_at, marker_version: "v2", payload });
}

async function runGate(args: string[], opts: { cwd?: string; defaults?: GateDefaults; env?: Record<string, string | undefined> } = {}): Promise<{ rc: number; stdout: string; stderr: string }> {
  let stdout = "";
  let stderr = "";
  const handler = gateHandler(opts.defaults ?? {}, { cwd: opts.cwd ?? repoDir, home, now: () => NOW, sleep: async () => undefined, jitter: () => 0 });
  let rc: number;
  try {
    rc = await handler(args, {
      erisDir: REPO,
      env: { PATH: process.env.PATH, HOME: home, GIT_CEILING_DIRECTORIES: sandbox, ERIS_YAKS_TOKEN: LOGIN, ERIS_YAKS_URL: `http://127.0.0.1:${server.port}`, ...opts.env },
      stdout: { write: (s: string) => ((stdout += s), true) },
      stderr: { write: (s: string) => ((stderr += s), true) },
      format: "text",
    });
  } catch (e) {
    if (!(e instanceof CliExit)) throw e;
    rc = e.code;
  }
  return { rc, stdout, stderr };
}

async function runCheck(): Promise<{ rc: number; stdout: string; stderr: string }> {
  return runGate(["check", "--issue", ISSUE, "--gates", "plan-review"]);
}

describe("remediate: gitSurfaceBar and gate check CLI wiring", () => {
  // admits: boundary-io: real git diff --name-only subprocess detects surface/review-skill edits and fails closed on unknown or flag-shaped SHAs.
  it("gitSurfaceBar allows normal edits, flags .claude/surfaces.yml and skills/*review*/, and fails closed on invalid or unknown SHAs", async () => {
    const bar = gitSurfaceBar(liveGit(process.env), repoDir);
    const sha0 = git(repoDir, ["rev-parse", "HEAD"]);
    const sha1 = commitFile(repoDir, "src/app.ts", "export const x = 1;\n", "normal edit");
    expect(await bar.wider({ base: sha0, head: sha1 })).toEqual([]);

    const sha2 = commitFile(repoDir, ".claude/surfaces.yml", "surfaces: {}\n", "touch surfaces");
    expect(await bar.wider({ base: sha0, head: sha2 })).toEqual([".claude/surfaces.yml"]);

    const sha3 = commitFile(repoDir, "skills/code-review/SKILL.md", "# review\n", "touch review skill");
    expect(await bar.wider({ base: sha2, head: sha3 })).toEqual(["skills/code-review/SKILL.md"]);

    const missing = await bar.wider({ base: "0".repeat(40), head: sha3 });
    expect(missing[0]).toContain("failed in");

    const flagInjection = await bar.wider({ base: "--no-index", head: sha3 });
    expect(flagInjection[0]).toContain("failed in");
  });

  // admits: boundary-io: gitSurfaceBar / WIDER_PATH must flag gates.yaml, surface vocabularies (docs/dev/surfaces/*.md), .gates/jwks.json, custom --registry paths, and registry-declared class_taxonomy over real git diffs, and fail closed on escaping --registry paths.
  it("flags gates.yaml, surface vocabularies, .gates/jwks.json, custom --registry, and registry-declared class_taxonomy", async () => {
    const baseSha = git(repoDir, ["rev-parse", "HEAD"]);
    const bar = gitSurfaceBar(liveGit(process.env), repoDir);

    const shaGates = commitFile(repoDir, "gates.yaml", "schema: gates-policy@2\n", "edit gates.yaml");
    expect(await bar.wider({ base: baseSha, head: shaGates })).toEqual(["gates.yaml"]);

    const shaVocab = commitFile(repoDir, "docs/dev/surfaces/auth.md", "## AU1\n", "edit auth vocab");
    expect(await bar.wider({ base: shaGates, head: shaVocab })).toEqual(["docs/dev/surfaces/auth.md"]);

    const shaJwks = commitFile(repoDir, ".gates/jwks.json", '{"keys":[]}\n', "edit jwks");
    expect(await bar.wider({ base: shaVocab, head: shaJwks })).toEqual([".gates/jwks.json"]);

    // Custom --registry path and its declared class_taxonomy are both flagged, and --registry flows through gate check.
    const customReg = "config/custom-surfaces.yml";
    const shaReg = commitFile(
      repoDir,
      customReg,
      "surfaces:\n  auth:\n    paths: [src/**]\n    class_taxonomy: security/custom-vocab.md\n",
      "add custom registry",
    );
    const customBar = gitSurfaceBar(liveGit(process.env), repoDir, { registry: customReg });
    expect(await customBar.wider({ base: shaJwks, head: shaReg })).toEqual([customReg]);

    const shaCustomVocab = commitFile(repoDir, "security/custom-vocab.md", "## X1\n", "edit custom taxonomy");
    expect(await customBar.wider({ base: shaReg, head: shaCustomVocab })).toEqual(["security/custom-vocab.md"]);

    // Invoking gitSurfaceBar from a subdirectory must still resolve the repo-root registry and flag custom taxonomy.
    const subBar = gitSurfaceBar(liveGit(process.env), join(repoDir, "security"), { registry: customReg });
    expect(await subBar.wider({ base: shaReg, head: shaCustomVocab })).toEqual(["security/custom-vocab.md"]);

    // Escaping or trailing-slash --registry fails closed.
    const escapingBar = gitSurfaceBar(liveGit(process.env), repoDir, { registry: "../../outside.yml" });
    expect((await escapingBar.wider({ base: shaReg, head: shaCustomVocab }))[0]).toContain("invalid --registry");
    const trailingSlashBar = gitSurfaceBar(liveGit(process.env), repoDir, { registry: `${customReg}/` });
    expect((await trailingSlashBar.wider({ base: shaReg, head: shaCustomVocab }))[0]).toContain("invalid --registry");

    // End-to-end gate check --registry flags custom taxonomy edit as @remediate violated (exit 3).
    const planPass = baseReceipt("plan-review", "PASS", [], { artifact: { _tag: "file", path: join(repoDir, "plan.md"), sha256: sha256Hex("# plan\n") } });
    put(planPass);
    put(reviewPayload(report(shaReg, "session:rev1", "session:author", true)));
    put(launchPayload(roundRec(1, shaReg, "ses_rem1")));
    put(reviewPayload(report(shaCustomVocab, "session:rev2", "session:ses_rem1", false)));
    const checkCustom = await runGate(["check", "--issue", ISSUE, "--gates", "plan-review", "--registry", customReg]);
    expect(checkCustom.rc).toBe(3);
    expect(checkCustom.stdout).toContain("@remediate\tviolated\tround 1/2\n");
    expect(checkCustom.stderr).toContain("security/custom-vocab.md");
  });

  // admits: integration: full gate check wiring from loopback receipt listing through stateOf + gitSurfaceBar + remediateRow to stdout, stderr, and exit code.
  it("prints @remediate ok, pending, violated (surface widening), and hand-off (cleared by human PASS) on gate check", async () => {
    const sha0 = git(repoDir, ["rev-parse", "HEAD"]);
    const shaClean = commitFile(repoDir, "src/fix.ts", "export const ok = true;\n", "fix finding");
    const planPass = baseReceipt("plan-review", "PASS", [], { artifact: { _tag: "file", path: join(repoDir, "plan.md"), sha256: sha256Hex("# plan\n") } });

    put(planPass);
    put(reviewPayload(report(sha0, "session:rev1", "session:author", true)));
    put(launchPayload(roundRec(1, sha0, "ses_rem1")));

    const pending = await runCheck();
    expect({ rc: pending.rc, stdout: pending.stdout }).toEqual({ rc: 0, stdout: "plan-review\tpass\tPASS\n@remediate\tpending\tround 1/2\n" });

    put(reviewPayload(report(shaClean, "session:rev2", "session:ses_rem1", false)));
    const okRun = await runCheck();
    expect({ rc: okRun.rc, stdout: okRun.stdout }).toEqual({ rc: 0, stdout: "plan-review\tpass\tPASS\n@remediate\tok\tround 1/2\n" });

    // A widening edit in round 2 flips @remediate to violated (exit 3).
    const shaWide = commitFile(repoDir, ".claude/surfaces.yml", "surfaces: {}\n", "widen surface");
    put(launchPayload(roundRec(2, shaClean, "ses_rem2")));
    put(reviewPayload(report(shaWide, "session:rev3", "session:ses_rem2", false)));
    const violated = await runCheck();
    expect({ rc: violated.rc, stdout: violated.stdout }).toEqual({ rc: 3, stdout: "plan-review\tpass\tPASS\n@remediate\tviolated\tround 2/2\n" });
    expect(violated.stderr).toContain("WARN @remediate: violated: the remediation diff widens a surface: .claude/surfaces.yml");

    // Hand-off overrides into hand-off (exit 3); human PASS clears hand-off (then surface violation still holds on that history).
    put(baseReceipt(REMEDIATE_GATE, "BLOCKING", []));
    const hand = await runCheck();
    expect({ rc: hand.rc, stdout: hand.stdout }).toEqual({ rc: 3, stdout: "plan-review\tpass\tPASS\n@remediate\thand-off\tround 2/2\n" });
    expect(hand.stderr).toContain("WARN @remediate: hand-off: max_rounds reached; a human signs off");
  });

  // admits: integration: recording review-report@1 receipts via gate record --review-report around a remediate launch must let gate check with gatePlugin({ reviews }) judge both the review gate and @remediate in one pass (and fail closed on the review gate without reviews).
  it("records review-report@1 receipts around a remediate launch and judges both the review gate (via reviews seam) and @remediate together", async () => {
    const hostedDir = realpathSync(mkdtempSync(join(sandbox, "hosted-")));
    git(hostedDir, ["init", "-q", "-b", "main"]);
    git(hostedDir, ["remote", "add", "origin", "https://github.com/o/r.git"]);
    const baseSha = commitFile(hostedDir, "plan.md", "# plan\n", "base");
    git(hostedDir, ["update-ref", "refs/remotes/origin/main", baseSha]);
    const diffSha = (head: string) => {
      const r = Bun.spawnSync(["git", "-C", hostedDir, "diff", "--no-ext-diff", "--no-color", baseSha, head]);
      if (r.exitCode !== 0) throw new Error(r.stderr.toString());
      return sha256Hex(r.stdout);
    };
    const skillSha = "d".repeat(64);
    const vocabSha = "e".repeat(64);
    const fullReport = (head: string, reviewer: string, author: string, open: boolean): GateReviewReport => ({
      schema: GATE_REVIEW_REPORT_SCHEMA,
      target: { repo: "o/r", pr: 7, head_sha: head, diff_sha256: diffSha(head) },
      surface: "secrets",
      effort: "high",
      reviewer: {
        actor: reviewer,
        model: "model-alpha",
        fresh_context: true,
        skill: { name: "code-quality-review", harness_sha: "f".repeat(40), sha256: skillSha },
        vocabulary: { path: "docs/vocabulary/secrets.md", sha256: vocabSha },
      },
      author: { actor: author },
      classes_checked: ["S1"],
      findings: [{ id: "finding-1", severity: "blocking", class: "S1", file: "src/app.ts", line: 1, status: open ? "open" : "fixed", evidence: "checked" }],
    });

    const sha0 = commitFile(hostedDir, "src/app.ts", "export const v = 0;\n", "initial change");
    const r0Path = join(home, "r0.md");
    writeFileSync(r0Path, formatReviewReport(fullReport(sha0, "session:rev1", "session:author", true), "Round 0 found a blocker.\n"));
    const rec0 = await runGate(["record", "adversarial-review", "--issue", ISSUE, "--review-report", r0Path], { cwd: hostedDir, env: { CLAUDE_CODE_SESSION_ID: "rev1" } });
    expect(rec0.rc).toBe(0);
    expect(rec0.stderr).toContain("recorded adversarial-review BLOCKING");

    put(launchPayload(roundRec(1, sha0, "ses_rem1")));

    const sha1 = commitFile(hostedDir, "src/app.ts", "export const v = 1;\n", "fix blocker");
    const r1Path = join(home, "r1.md");
    writeFileSync(r1Path, formatReviewReport(fullReport(sha1, "session:rev2", "session:ses_rem1", false), "Round 1 verified fix.\n"));
    const rec1 = await runGate(["record", "adversarial-review", "--issue", ISSUE, "--review-report", r1Path], { cwd: hostedDir, env: { CLAUDE_CODE_SESSION_ID: "rev2" } });
    expect(rec1.rc).toBe(0);
    expect(rec1.stderr).toContain("recorded adversarial-review PASS");

    const reviews: NonNullable<GateDefaults["reviews"]> = {
      skills: ["code-quality-review"],
      freshness: () => ({ main: { skill: { sha256: skillSha, mainSha: "f".repeat(40) }, vocabulary: { sha256: vocabSha } }, classes: ["S1"] }),
    };
    const judged = await runGate(["check", "--issue", ISSUE, "--gates", "adversarial-review"], { cwd: hostedDir, defaults: { reviews } });
    expect({ rc: judged.rc, stdout: judged.stdout }).toEqual({ rc: 0, stdout: "adversarial-review\tpass\tPASS\n@remediate\tok\tround 1/2\n" });

    // Without reviews (public default), the review gate still fails closed as blocking while @remediate reports ok.
    const defaultClosed = await runGate(["check", "--issue", ISSUE, "--gates", "adversarial-review"], { cwd: hostedDir });
    expect({ rc: defaultClosed.rc, stdout: defaultClosed.stdout }).toEqual({ rc: 3, stdout: "adversarial-review\tblocking\tPASS\n@remediate\tok\tround 1/2\n" });
  });

  // admits: integration: checkGates must pass requireMandate: mandateActive into stateOf so mandate_active: true (even with prose_cutover_at unset) refuses prose remediate PASS hand-off clears and requires a direct-root v3 door:signoff (door=remediate) stamp.
  it("enforces mandate_active: true without prose_cutover_at in checkGates @remediate hand-off clearance", async () => {
    const sha0 = git(repoDir, ["rev-parse", "HEAD"]);
    const sha1 = commitFile(repoDir, "src/fix.ts", "export const ok = true;\n", "fix");
    const planPass = baseReceipt("plan-review", "PASS", [], { artifact: { _tag: "file", path: join(repoDir, "plan.md"), sha256: sha256Hex("# plan\n") } });
    put(planPass);
    put(reviewPayload(report(sha0, "session:rev1", "session:author", true)));
    put(launchPayload(roundRec(1, sha0, "ses_rem1")));
    put(reviewPayload(report(sha1, "session:rev2", "session:ses_rem1", false)));
    put(baseReceipt(REMEDIATE_GATE, "BLOCKING", []));
    put(baseReceipt(REMEDIATE_GATE, "PASS", [], { authorized: "alice asked: clear hand-off" }));

    // Without mandate_active, pre-cutover prose clears hand-off.
    mandateActive = false;
    expect(await runCheck()).toEqual({ rc: 0, stdout: "plan-review\tpass\tPASS\n@remediate\tok\tround 1/2\n", stderr: "" });

    // With mandate_active: true and NO prose_cutover_at, prose PASS leaves hand-off standing (exit 3).
    mandateActive = true;
    const held = await runCheck();
    expect({ rc: held.rc, stdout: held.stdout }).toEqual({ rc: 3, stdout: "plan-review\tpass\tPASS\n@remediate\thand-off\tround 1/2\n" });

    // Direct-root v3 door:signoff (door=remediate) clears hand-off under mandate_active: true.
    const ROOT = "01JZ8K3M4N5P6Q7R8S9T0V1W3R";
    put({
      ...baseReceipt(REMEDIATE_GATE, "PASS", []),
      schema: GATE_RECEIPT_SCHEMA_V3,
      mandate: {
        id: ROOT,
        use_id: "01JZ8K3M4N5P6Q7R8S9T0V1W01",
        root_id: ROOT,
        scope: doorSignoffScope(REMEDIATE_GATE, ISSUE)!,
        chain_digest: "A".repeat(43),
        attestation: "aa.bb.cc",
      },
    });
    const cleared = await runCheck();
    expect({ rc: cleared.rc, stdout: cleared.stdout }).toEqual({ rc: 0, stdout: "plan-review\tpass\tPASS\n@remediate\tok\tround 1/2\n" });
  });
});
