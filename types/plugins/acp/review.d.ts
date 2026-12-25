/**
 * review.ts — what `eris acp review` does with the findings its agent names: one GitHub review on the
 * pull request, with the risk score and attribution Linear reads, and an `eris-review` receipt.
 *
 * The agent writes each finding as an `eris-finding: {json}` line and ends with `eris-review: done`
 * (stages.ts takes both out of the message). It never posts anything itself.
 *
 * Invariants:
 *  - every text bound for GitHub passes `AcpSanitizer.outbound` first; a credential in any of them posts
 *    nothing, and the refusal names the field and rule only;
 *  - a finding that does not read posts nothing: a review missing a finding would look clean;
 *  - the review is a comment, never an approval or a request for changes, and is bound to the commit that
 *    was reviewed, whatever the branch's head is by then;
 *  - text from the agent cannot mention an account, ask Linear for a paid review, or carry a
 *    `linear:extension` block of its own;
 *  - the receipt is its own gate, `eris-review`. It has no review-report@1, so it never stands in for
 *    `adversarial-review` on an unlock bar, nor replaces a receipt that does.
 */
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { type Risk } from "./linear-extension";
import type { PullInput, PullRequest, ReviewScope } from "./pull-request";
/** The gate a session's own review is recorded under. */
export declare const ERIS_REVIEW_GATE = "eris-review";
/** The most findings one review carries. */
export declare const FINDINGS_MAX = 50;
declare const Finding: Schema.Struct<{
    readonly severity: Schema.Literals<readonly ["blocking", "major", "minor", "nit"]>;
    readonly path: Schema.String;
    readonly line: Schema.optionalKey<Schema.Number>;
    readonly title: Schema.String;
    readonly body: Schema.optionalKey<Schema.String>;
}>;
export type Finding = typeof Finding.Type;
/** The findings the agent's lines name, or why they cannot be posted. */
export declare function readFindings(lines: ReadonlyArray<string>): Result.Result<ReadonlyArray<Finding>, string>;
/** The risk of a change: an area per crossed surface, one for findings elsewhere, and the highest of them overall. */
export declare function riskOf(scope: Pick<ReviewScope, "door" | "surfaces" | "why">, findings: ReadonlyArray<Finding>): Risk;
export interface ReviewRun {
    readonly scope: ReviewScope;
    readonly findings: ReadonlyArray<Finding>;
    readonly agent: string;
    readonly model: string | undefined;
}
export interface ReviewPayload {
    /** One line per finding for the operator, from the scanned text. Not sent to GitHub. */
    readonly summary: ReadonlyArray<string>;
    readonly commit_id: string;
    readonly event: "COMMENT";
    readonly body: string;
    readonly comments: ReadonlyArray<{
        readonly path: string;
        readonly line: number;
        readonly side: "RIGHT";
        readonly body: string;
    }>;
}
/** The review to post, its findings on their lines where `inline` and they name a changed file; or why nothing may be posted. */
export declare function reviewPayload(pr: PullRequest, run: ReviewRun, inline: boolean): Result.Result<ReviewPayload, string>;
/** HEAD and the uncommitted paths of `cwd`: what a review must leave as it found them. */
export declare const treeState: (i: Pick<PullInput, "cwd" | "git">) => Effect.Effect<string, never, never>;
export interface PublishInput {
    readonly scope: ReviewScope;
    readonly lines: ReadonlyArray<string>;
    readonly agent: string;
    readonly model: string | undefined;
    /** The issue to record the receipt on: the one the operator named, when someone is signed in. */
    readonly issue: string | undefined;
    /** `treeState` as the prompt began. */
    readonly before: string;
}
/** Post the review the agent finished, then record it; the message the operator sees. */
export declare const publishReview: (i: PullInput, p: PublishInput) => Effect.Effect<string, never, never>;
export {};
