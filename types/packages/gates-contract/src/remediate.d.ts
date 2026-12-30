/**
 * remediate.ts — pure remediation-loop state machine: round partitioning, actor independence, span
 * calculation, and `@remediate` row grading over `ListedReceipt[]`. Zero git or CLI runtime dependency.
 */
import * as Schema from "effect/Schema";
import type { ListedReceipt } from "./client";
import { type GateReceipt } from "./receipt";
export declare const REMEDIATE_GATE = "remediate";
/** The name of the inline text evidence item a launch receipt carries its round in. */
export declare const ROUND_EVIDENCE = "remediate-round";
/** The `review-report@1` fields remediation reads structurally. */
export declare const ReviewReportLike: Schema.Struct<{
    readonly target: Schema.Struct<{
        readonly head_sha: Schema.String;
    }>;
    readonly reviewer: Schema.Struct<{
        readonly actor: Schema.String;
    }>;
    readonly author: Schema.Struct<{
        readonly actor: Schema.String;
    }>;
    readonly findings: Schema.$Array<Schema.Struct<{
        readonly id: Schema.String;
        readonly severity: Schema.String;
        readonly class: Schema.String;
        readonly file: Schema.String;
        readonly line: Schema.Number;
        readonly status: Schema.String;
    }>>;
}>;
export type ReviewReportLike = typeof ReviewReportLike.Type;
export type Finding = ReviewReportLike["findings"][number];
/** What a launch receipt records about its round, as JSON in its `remediate-round` text evidence. */
export declare const RoundRecord: Schema.Struct<{
    readonly round: Schema.Number;
    readonly max_rounds: Schema.Number;
    readonly loop: Schema.String;
    readonly runtime: Schema.String;
    readonly session: Schema.String;
    readonly head: Schema.String;
    readonly findings: Schema.$Array<Schema.String>;
    readonly report: Schema.String;
}>;
export type RoundRecord = typeof RoundRecord.Type;
/** One review report and the receipt comment that carries it. */
export interface DatedReport {
    readonly report: ReviewReportLike;
    readonly comment: string;
    readonly at: string;
}
export interface Round {
    /** 0 for the reviews before the first launch. */
    readonly n: number;
    /** The launch that opened this round (absent for round 0). */
    readonly launch?: {
        readonly record: RoundRecord;
        readonly comment: string;
        readonly at: string;
    } | undefined;
    readonly reports: readonly DatedReport[];
}
/** The `BLOCKING` `adversarial-review` receipts since the last human clear, oldest first, by sanitized comment id: what bounds a review launch. */
export interface ReviewCount {
    readonly blocking: readonly string[];
    /** The receipt that last cleared the count, if any. */
    readonly clearedBy?: string | undefined;
}
export interface RemediationState {
    readonly rounds: readonly Round[];
    /** The active (or most recently cleared) `max_rounds` hand-off (a `remediate` BLOCKING), and the human-granted PASS that cleared it, if any. */
    readonly handOff?: {
        readonly comment: string;
        readonly cleared?: string | undefined;
    } | undefined;
    /** The review rounds since the last human clear; `stateOf` always sets it. */
    readonly reviews?: ReviewCount | undefined;
    /** Whether any `remediate` receipt exists (a launch, hand-off or clear), or an unparseable timestamp was observed. */
    readonly any: boolean;
    /** Sanitized comment ids of records whose `createdAt` failed strict ISO-8601 parsing (fail closed in `remediateRow`). */
    readonly invalidTimestamps?: readonly string[] | undefined;
    /** Sanitized comment ids of `remediate` AMENDED receipts whose `remediate-round` text evidence failed validation, or any undecodable receipt payload in the listing (fail closed in `remediateRow` and `planRound`). */
    readonly invalidRounds?: readonly string[] | undefined;
}
/** The review reports a record's evidence carries, read structurally (works on any receipt version). */
export declare function reportsOf(payload: unknown): ReviewReportLike[];
/** A launch receipt's round, or undefined when the receipt is not a valid single-round launch. */
export declare function roundOf(receipt: GateReceipt): RoundRecord | undefined;
export interface RemediationStateOptions {
    /** The org's prose cutover instant (`prose_cutover_at`): at or after it, un-stamped prose `PASS` receipts cannot clear a hand-off. */
    readonly proseCutoverAt?: string | undefined;
    /** Require a matching direct-root v3 `door:signoff` (`door=remediate`) `MandateStamp` regardless of `proseCutoverAt`. */
    readonly requireMandate?: boolean | undefined;
    /** Require a direct human passkey root (`id === root_id`) on a v3 `door:signoff` stamp (default: `true`). */
    readonly directRootOnly?: boolean | undefined;
}
/** Partitions an issue's receipt records (any order) into rounds, oldest first by UTC epoch ns (ties keep listing order); records with unparseable `createdAt` never fold and are flagged fail-closed. */
export declare function stateOf(issue: string, records: ReadonlyArray<ListedReceipt>, opts?: RemediationStateOptions): RemediationState;
export declare function latestReport(state: RemediationState): DatedReport | undefined;
/** A hand-off stands until a later human-granted `remediate` PASS clears it. */
export declare function handOffStands(state: RemediationState): boolean;
/**
 * Separation and freshness across rounds: each violation as one line. Round k >= 1's reviewer is
 * none of the authors of rounds 0..k (the remediators, including each launched remediation session,
 * and the original author) and none of the earlier reviewers; its author (and launched session) is
 * not round 0's author (the remediator is a different actor); all actor comparisons normalize via
 * `normActor` / `sameActorOrSession` (NFKC, format/control stripped, trimmed, case-insensitive,
 * `session:<id>` equivalent to `<id>`); and its report is bound to a valid head other than the
 * round's launch head (case-, whitespace-, and abbreviation-normalized).
 */
export declare function independence(state: RemediationState): string[];
/** The base and head of the remediation diff: round 1's launch head and the latest report's head (normalized when valid hex). */
export declare function remediationSpan(state: RemediationState): {
    readonly base: string;
    readonly head: string;
} | undefined;
/** The surface bar a remediation diff is held to: `wider` names each path that widens a surface or edits a review skill. */
export interface SurfaceBar {
    readonly wider: (span: {
        readonly base: string;
        readonly head: string;
    }) => Promise<readonly string[]>;
}
/** A path the conservative bar reads as wider: a surface/gates policy registry, surface vocabulary, JWKS trust anchor, or review/audit skill file. */
export declare const WIDER_PATH: RegExp;
export interface RemediateRow {
    readonly status: "ok" | "pending" | "violated" | "hand-off";
    readonly round: string;
    readonly why: readonly string[];
}
/** The `@remediate` row `gate check` prints, or undefined when the issue has no `remediate` receipt. */
export declare function remediateRow(state: RemediationState, bar: SurfaceBar): Promise<RemediateRow | undefined>;
