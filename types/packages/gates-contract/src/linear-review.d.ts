/**
 * linear-review.ts — the `linear-review` gate: an external review whose evidence is a Linear Review
 * comment on the pull request, not a review-report@1. Pure: it reads comment bodies and receipts and
 * performs no I/O.
 *
 * A completed Linear Review comment ends in `<!-- linear:sourceMetadata:<base64 JSON> -->` whose
 * `pullRequestReviewMetadata` names the reviewed `headSha` and its `findings[]`; a stopped one carries
 * `runState: "stopped"` and the `review-stopped.svg` badge, with no head. Linear edits one comment in
 * place, so its `updatedAt` says when it last changed.
 *
 * Invariants:
 *  - `completed` is returned only for a decoded, validated payload whose `headSha` is the target head,
 *    whose `runState` is absent or `"completed"`, and whose comment body carries no `review-stopped.svg`
 *    badge; a review of another head is never a pass (`not-requested`, or `in-progress` while a trigger waits).
 *  - The visible `**Linear Review** · N open` header, when present, must equal `findings.length`.
 *  - A sourceMetadata payload without a `pullRequestReviewMetadata` key belongs to some other Linear
 *    Agent comment and is skipped, as a comment with no payload is.
 *  - Anything this module cannot read (malformed base64 or JSON, a payload `ReviewMetadata` does not
 *    decode, a payload past `METADATA_MAX_CHARS`, an unrecognised state) is `unknown`, never a pass.
 *  - A receipt binds to a head only through exactly one `pr: <N> @ <40-hex>` evidence line.
 */
import * as Schema from "effect/Schema";
import { type GateReceipt } from "./receipt";
/** The gate a Linear Review receipt is recorded under. */
export declare const LINEAR_REVIEW_GATE = "linear-review";
/** Review gates whose evidence comes from an external reviewer: no review-report@1, bound by `pr: <N> @ <sha>`. */
export declare const EXTERNAL_REVIEW_GATES: ReadonlySet<string>;
/** The comment a Linear Review run is requested with (Manual mode). */
export declare const LINEAR_REVIEW_TRIGGER = "@linear review";
/** The GitHub App bot login Linear Review comments under (REST API always appends `[bot]`; plain usernames are never trusted). */
export declare const LINEAR_REVIEW_AUTHORS: ReadonlySet<string>;
/** The most base64 characters a metadata payload may carry before it reads `unknown`. */
export declare const METADATA_MAX_CHARS = 262144;
/** One pull request comment, as `gh api repos/<r>/issues/<n>/comments` lists it. */
export interface LinearReviewComment {
    readonly id: string;
    readonly author: string;
    /** GitHub REST `.user.type` (for example `"Bot"` or `"User"`); when supplied, review comments must carry `"Bot"`. */
    readonly authorType?: string | undefined;
    readonly body: string;
    readonly createdAt: string;
    readonly updatedAt: string;
}
export interface LinearReviewFinding {
    readonly id: string;
    readonly title: string;
    readonly severity: string;
}
/** What a PR's comments say about a Linear Review of one head. */
export type LinearReviewState = {
    readonly state: "completed";
    readonly headSha: string;
    readonly reviewUrl: string | null;
    readonly openCount: number;
    readonly findings: ReadonlyArray<LinearReviewFinding>;
    readonly commentId: string;
} | {
    readonly state: "in-progress";
    readonly why: string;
} | {
    readonly state: "stopped";
    readonly reviewUrl: string | null;
    readonly commentId: string;
} | {
    readonly state: "credits-exhausted";
    readonly commentId: string;
} | {
    readonly state: "not-requested";
    readonly staleHead: string | null;
} | {
    readonly state: "unknown";
    readonly why: string;
    readonly commentId?: string | undefined;
};
/** A decoded payload's review fields. */
export type DecodedMetadata = {
    readonly kind: "none";
} | {
    readonly kind: "invalid";
    readonly why: string;
} | {
    readonly kind: "ok";
    readonly runState: string | null;
    readonly headSha: string | null;
    readonly findings: ReadonlyArray<LinearReviewFinding> | null;
};
/** The `linear:sourceMetadata` payload: version 1 of `pullRequestReviewMetadata`; other keys are stripped. */
export declare const ReviewMetadata: Schema.Struct<{
    readonly pullRequestReviewMetadata: Schema.Struct<{
        readonly version: Schema.Literal<1>;
        readonly runState: Schema.optionalKey<Schema.String>;
        readonly headSha: Schema.optionalKey<Schema.String>;
        readonly findings: Schema.optionalKey<Schema.$Array<Schema.Struct<{
            readonly id: Schema.String;
            readonly title: Schema.optionalKey<Schema.String>;
            readonly severity: Schema.optionalKey<Schema.String>;
        }>>>;
    }>;
}>;
/** The `linear:sourceMetadata` payload of a comment body: none, invalid (why), or its review fields. */
export declare function decodeSourceMetadata(body: string): DecodedMetadata;
/** The Linear review link a comment body names, or null. */
export declare function reviewUrlOf(body: string): string | null;
/** Whether `c` was posted by the Linear Review GitHub App bot (`linear-code[bot]`, and `authorType === "Bot"` whenever supplied). */
export declare function isLinearReviewAuthor(c: Pick<LinearReviewComment, "author" | "authorType">): boolean;
/** Whether a comment is a request for a Linear Review run (a non-bot comment starting `@linear review`). */
export declare function isLinearReviewTrigger(c: LinearReviewComment): boolean;
/**
 * Classify a pull request's comments for a Linear Review of `headSha` (40-hex). A completed review
 * of this head wins; otherwise the latest review comment and any trigger newer than it decide.
 */
export declare function classifyLinearReview(input: {
    readonly comments: ReadonlyArray<LinearReviewComment>;
    readonly headSha: string;
    /** When the head commit was made: a request older than it asked for an earlier head, so it never waits on this one. */
    readonly headCommittedAt?: string | undefined;
}): LinearReviewState;
/** The `{ pr, headSha }` a receipt names in its one `pr: <N> @ <sha>` evidence line, or null (none, or several that differ). */
export declare function linearReviewHead(receipt: Pick<GateReceipt, "evidence">): {
    readonly pr: number;
    readonly headSha: string;
} | null;
/** The evidence lines a `linear-review` receipt carries for a completed review (the first binds it to the head). */
export declare function linearReviewEvidence(pr: number, review: Extract<LinearReviewState, {
    state: "completed";
}>): string[];
