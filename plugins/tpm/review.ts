/**
 * review.ts — the review family: each repo in scope against the review mechanism its doctrine routes it to.
 *
 *   review-gitattributes-missing        a reviewed repo (mechanism not `none`) with no `review-*` rule in .gitattributes
 *   review-md-missing                   a reviewed repo with no REVIEW.md
 *   review-md-drifted                   REVIEW.md out of step with `eris socrates export-review --check`
 *   review-policy-visibility-mismatch   a public repo routed to `linear-review` alone
 *   review-criteria-gap                 with `--review-criteria`: a private repo under `linear-review` / `both` with no
 *                                       enabled workspace criterion naming it (or only disabled ones)
 *   repo-bootstrap-incomplete           a repo, whatever its mechanism, lacking a part of the bootstrap loops rely on
 *
 * Invariant: a public repo is never asked for workspace criteria (Linear's review agent does not read it),
 * and a repo with no hosted origin is never matched against criteria.
 */

import type { TpmRepo, TpmReviewCriterion } from "./contract";
import { type CheckResult, found, lower } from "./shared";

export function reviewChecks(input: { readonly repos: readonly TpmRepo[]; readonly criteria: readonly TpmReviewCriterion[] | null }): CheckResult {
  const out: CheckResult = { findings: [], unresolved: [] };
  for (const r of input.repos) {
    const ref = r.origin ?? r.path;
    const reviewed = r.review_mechanism !== "none";
    if (reviewed && !r.gitattributes_review) {
      out.findings.push(found("review-gitattributes-missing", ref, `${r.review_mechanism} repo with no review-* rule in .gitattributes`, "add review-* categories to .gitattributes (see docs/SOCRATES-REVIEW.md)"));
    }
    const exportCmd = r.visibility === "public" ? "eris socrates export-review --public --out REVIEW.md" : "eris socrates export-review --out REVIEW.md";
    if (reviewed && !r.review_md) out.findings.push(found("review-md-missing", ref, `${r.review_mechanism} repo with no REVIEW.md`, `run \`${exportCmd}\` and commit it`));
    if (r.review_md && r.review_md_in_sync === false) out.findings.push(found("review-md-drifted", ref, "REVIEW.md differs from `eris socrates export-review --check`", `run \`${exportCmd}\` and commit the change`));
    if (r.visibility === "public" && r.review_mechanism === "linear-review") {
      out.findings.push(found("review-policy-visibility-mismatch", ref, "public repo routed to linear-review alone; Linear's review agent does not read public repos", "route it to adversarial-review or both in doctrine policy.review"));
    }
    const missing = r.bootstrap_missing ?? [];
    if (missing.length > 0) {
      out.findings.push(found("repo-bootstrap-incomplete", ref, `missing ${missing.join(", ")}`, "add the missing parts before launching feature loops in this repo (docs/LOOP.md#repo-bootstrap); `eris gates init` writes a starter .claude/surfaces.yml"));
    }
    if (input.criteria === null || r.visibility !== "private" || r.origin === null || (r.review_mechanism !== "linear-review" && r.review_mechanism !== "both")) continue;
    const origin = lower(r.origin);
    const naming = input.criteria.filter((c) => c.repos.some((x) => lower(x) === origin || lower(x).endsWith(`/${origin}`)));
    if (naming.some((c) => c.enabled)) continue;
    const why = naming.length === 0 ? "no workspace Review Criterion names it" : `its criteria are disabled (${naming.map((c) => c.name).join(", ")})`;
    out.findings.push(found("review-criteria-gap", ref, `${r.review_mechanism} repo: ${why}`, "add or enable a Review Criterion for the repo (Linear MCP save_review_criterion)"));
  }
  return out;
}
