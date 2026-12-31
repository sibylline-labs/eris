/**
 * A passing review-report@1 for a fixture receipt, and a `reviews` that finds it fresh: what a
 * review bar gate needs before it can pass. The judge itself is graded in gate-review-report.test.ts.
 */

import { type GateReviewReport, GATE_REVIEW_REPORT_SCHEMA, reviewReportDigest, sha256Hex } from "eris/gates-contract";
import type { GateReviews } from "../../plugins/gate/index";

const SKILL = "code-quality-review";
const SKILL_SHA = "a".repeat(64);
const VOCAB_SHA = "b".repeat(64);
const HARNESS_SHA = "c".repeat(40);

/** The merge-base registry entry the report's skill needs. */
export const REVIEW_SKILLS = `review_skills:\n  ${SKILL}:\n    checklist: references/classes.md\n`;

export const freshReviews: GateReviews = {
  freshness: () => ({ main: { skill: { sha256: SKILL_SHA, mainSha: HARNESS_SHA }, vocabulary: { sha256: VOCAB_SHA } }, classes: ["S1"], notes: [] }),
};

/** `receipt` carrying a clean report on `surface` over `base..head` in `dir`, reviewed by the recording actor. */
export function reviewed<R extends { readonly actor: string }>(receipt: R, at: { dir: string; base: string; head: string; surface: string; vocabulary?: string; effort?: GateReviewReport["effort"] }) {
  const diff = Bun.spawnSync(["git", "diff", "--no-ext-diff", "--no-color", at.base, at.head], { cwd: at.dir });
  if (diff.exitCode !== 0) throw new Error(diff.stderr.toString());
  const report: GateReviewReport = {
    schema: GATE_REVIEW_REPORT_SCHEMA,
    target: { repo: "acme/shop", pr: 17, head_sha: at.head, diff_sha256: sha256Hex(diff.stdout) },
    surface: at.surface,
    effort: at.effort ?? "high",
    reviewer: {
      actor: receipt.actor,
      model: "model-alpha",
      fresh_context: true,
      skill: { name: SKILL, harness_sha: HARNESS_SHA, sha256: SKILL_SHA },
      vocabulary: { path: at.vocabulary ?? `thoughts/vocabulary/${at.surface}.md`, sha256: VOCAB_SHA },
    },
    author: { actor: "author@example.com" },
    classes_checked: ["S1"],
    findings: [],
  };
  return { ...receipt, evidence: [{ kind: "review-report" as const, report, body: "", sha256: reviewReportDigest(report, "") }] };
}
