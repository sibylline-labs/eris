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
import { type CheckResult } from "./shared";
export declare function reviewChecks(input: {
    readonly repos: readonly TpmRepo[];
    readonly criteria: readonly TpmReviewCriterion[] | null;
}): CheckResult;
