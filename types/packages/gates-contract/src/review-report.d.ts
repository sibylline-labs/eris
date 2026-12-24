/**
 * review-report.ts — the `review-report@1` evidence a gate receipt may carry: the machine-readable
 * frontmatter of a code review, its prose body, the canonical digest, strict YAML frontmatter
 * parsing, and the pure pass/staleness derivations `eris gate check` and `eris gate record` share.
 *
 * Invariants:
 *  - A report never declares its own verdict: any `verdict` key, whatever its value, fails decode
 *    under the stripped and strict decoders alike. Pass is derived (`deriveReviewPass`).
 *  - The digest is sha256 over the canonical document `formatReviewReport` writes (YAML frontmatter
 *    with `schema` first, then the trimmed body), so any build that recorded the report reproduces it.
 *  - `deriveReviewPass` checks in fixed order: open blocking/major findings, unendorsed refutations,
 *    reviewer independence and fresh context, vocabulary class coverage, minimum effort, head drift,
 *    and diff drift. Skill and vocabulary staleness (`staleness`) run after it in `gate check`.
 */
import { type HeraSchemaError } from "@sibylline-labs/hera/schema";
import type * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { type Outcome } from "./failure";
import type { GateActor, GateMandateStamp } from "./receipt";
export declare const GATE_REVIEW_REPORT_SCHEMA = "review-report@1";
/** The evidence `kind` a review report rides under. */
export declare const GATE_REVIEW_REPORT_KIND = "review-report";
/** The authority verb for direct-root passkey endorsement of a refuted blocking/major finding. */
export declare const REVIEW_ENDORSE_VERB = "review:endorse";
export declare const GATE_REVIEW_EFFORTS: readonly ["low", "medium", "high", "xhigh", "max"];
export declare const GateReviewEffort: Schema.Literals<readonly ["low", "medium", "high", "xhigh", "max"]>;
export type GateReviewEffort = typeof GateReviewEffort.Type;
export declare const GATE_FINDING_SEVERITIES: readonly ["blocking", "major", "minor", "nit"];
export declare const GateFindingSeverity: Schema.Literals<readonly ["blocking", "major", "minor", "nit"]>;
export type GateFindingSeverity = typeof GateFindingSeverity.Type;
/** The severities an `open` or unendorsed-`refuted` finding fails the derived pass at. */
export declare const GATE_BLOCKING_SEVERITIES: readonly ["blocking", "major"];
export declare const GATE_FINDING_STATUSES: readonly ["open", "fixed", "refuted"];
export declare const GateFindingStatus: Schema.Literals<readonly ["open", "fixed", "refuted"]>;
export type GateFindingStatus = typeof GateFindingStatus.Type;
/** A hosted `<owner>/<repo>` slug: two non-empty segments, no path traversal, whitespace, or leading `-`. */
export declare const REVIEW_TARGET_REPO: RegExp;
/** True when `repo` is a valid `<owner>/<repo>` slug (repo segment is not `.`, `..`, or leading `-`). */
export declare function isValidTargetRepo(repo: string): boolean;
export declare const GateReviewFinding: Schema.Struct<{
    readonly id: Schema.String;
    readonly severity: Schema.Literals<readonly ["blocking", "major", "minor", "nit"]>;
    readonly class: Schema.String;
    readonly file: Schema.String;
    readonly line: Schema.Number;
    readonly status: Schema.Literals<readonly ["open", "fixed", "refuted"]>;
    readonly evidence: Schema.String;
    /** Who raised the finding; absent means `reviewer.actor`. */
    readonly raised_by: Schema.optionalKey<Schema.String>;
    /** Who refuted it; a refutation holds only when an endorser is neither raiser nor author. */
    readonly refuted_by: Schema.optionalKey<Schema.String>;
    /** Who agreed with the refutation: a second reviewer or a human. */
    readonly agreed_by: Schema.optionalKey<Schema.$Array<Schema.String>>;
}>;
export type GateReviewFinding = typeof GateReviewFinding.Type;
export declare const GateReviewReportV1: Schema.Struct<{
    readonly schema: Schema.optionalKey<Schema.Literal<"review-report@1">>;
    readonly target: Schema.Struct<{
        readonly repo: Schema.String;
        readonly pr: Schema.Number;
        readonly head_sha: Schema.String;
        readonly diff_sha256: Schema.String;
    }>;
    readonly surface: Schema.String;
    readonly effort: Schema.Literals<readonly ["low", "medium", "high", "xhigh", "max"]>;
    readonly reviewer: Schema.Struct<{
        readonly actor: Schema.String;
        readonly model: Schema.String;
        readonly fresh_context: Schema.Boolean;
        readonly skill: Schema.Struct<{
            readonly name: Schema.String;
            readonly harness_sha: Schema.String;
            readonly sha256: Schema.String;
        }>;
        readonly vocabulary: Schema.Struct<{
            readonly path: Schema.String;
            readonly sha256: Schema.String;
        }>;
    }>;
    readonly author: Schema.Struct<{
        readonly actor: Schema.String;
    }>;
    readonly classes_checked: Schema.$Array<Schema.String>;
    readonly findings: Schema.$Array<Schema.Struct<{
        readonly id: Schema.String;
        readonly severity: Schema.Literals<readonly ["blocking", "major", "minor", "nit"]>;
        readonly class: Schema.String;
        readonly file: Schema.String;
        readonly line: Schema.Number;
        readonly status: Schema.Literals<readonly ["open", "fixed", "refuted"]>;
        readonly evidence: Schema.String;
        /** Who raised the finding; absent means `reviewer.actor`. */
        readonly raised_by: Schema.optionalKey<Schema.String>;
        /** Who refuted it; a refutation holds only when an endorser is neither raiser nor author. */
        readonly refuted_by: Schema.optionalKey<Schema.String>;
        /** Who agreed with the refutation: a second reviewer or a human. */
        readonly agreed_by: Schema.optionalKey<Schema.$Array<Schema.String>>;
    }>>;
    /** Declared only to be refused: any `verdict` key fails decode. */
    readonly verdict: Schema.optionalKey<Schema.Never>;
}>;
/** A decoded report; `verdict` can never be present, so the type has none. */
export type GateReviewReport = Omit<typeof GateReviewReportV1.Type, "verdict">;
/** A review report as gate evidence: frontmatter in the record, prose `body` alongside. */
export declare const GateReviewReportEvidence: Schema.Struct<{
    readonly kind: Schema.Literal<"review-report">;
    readonly name: Schema.optionalKey<Schema.String>;
    readonly report: Schema.Struct<{
        readonly schema: Schema.optionalKey<Schema.Literal<"review-report@1">>;
        readonly target: Schema.Struct<{
            readonly repo: Schema.String;
            readonly pr: Schema.Number;
            readonly head_sha: Schema.String;
            readonly diff_sha256: Schema.String;
        }>;
        readonly surface: Schema.String;
        readonly effort: Schema.Literals<readonly ["low", "medium", "high", "xhigh", "max"]>;
        readonly reviewer: Schema.Struct<{
            readonly actor: Schema.String;
            readonly model: Schema.String;
            readonly fresh_context: Schema.Boolean;
            readonly skill: Schema.Struct<{
                readonly name: Schema.String;
                readonly harness_sha: Schema.String;
                readonly sha256: Schema.String;
            }>;
            readonly vocabulary: Schema.Struct<{
                readonly path: Schema.String;
                readonly sha256: Schema.String;
            }>;
        }>;
        readonly author: Schema.Struct<{
            readonly actor: Schema.String;
        }>;
        readonly classes_checked: Schema.$Array<Schema.String>;
        readonly findings: Schema.$Array<Schema.Struct<{
            readonly id: Schema.String;
            readonly severity: Schema.Literals<readonly ["blocking", "major", "minor", "nit"]>;
            readonly class: Schema.String;
            readonly file: Schema.String;
            readonly line: Schema.Number;
            readonly status: Schema.Literals<readonly ["open", "fixed", "refuted"]>;
            readonly evidence: Schema.String;
            /** Who raised the finding; absent means `reviewer.actor`. */
            readonly raised_by: Schema.optionalKey<Schema.String>;
            /** Who refuted it; a refutation holds only when an endorser is neither raiser nor author. */
            readonly refuted_by: Schema.optionalKey<Schema.String>;
            /** Who agreed with the refutation: a second reviewer or a human. */
            readonly agreed_by: Schema.optionalKey<Schema.$Array<Schema.String>>;
        }>>;
        /** Declared only to be refused: any `verdict` key fails decode. */
        readonly verdict: Schema.optionalKey<Schema.Never>;
    }>;
    readonly body: Schema.optionalKey<Schema.String>;
    readonly sha256: Schema.String;
}>;
export type GateReviewReportEvidence = typeof GateReviewReportEvidence.Type;
export declare const isGateReviewReportEvidence: (e: {
    readonly kind: string;
}) => e is GateReviewReportEvidence;
export interface ParsedGateReviewReport {
    readonly report: GateReviewReport;
    readonly body: string;
}
/** Synchronously validates `input` against `GateReviewReportV1`, strictly refusing unknown keys and any `verdict` key. */
export declare function decodeReviewReport(input: unknown): Result.Result<GateReviewReport, HeraSchemaError>;
/** Splits `---\n<yaml>\n---\n<body>` frontmatter, or treats bare YAML/JSON as frontmatter with an empty body. */
export declare function splitFrontmatter(text: string): {
    readonly frontmatter: string;
    readonly body: string;
} | {
    readonly error: string;
};
/** Parses and validates a `review-report@1` markdown (or YAML/JSON) document into `{ report, body }`. */
export declare function parseReviewReport(text: string, source?: string): Outcome<ParsedGateReviewReport>;
/** A report and its prose as the canonical `review-report@1` document. */
export declare function formatReviewReport(report: GateReviewReport, body?: string): string;
/** The sha256 a receipt holds for a report and its prose body. */
export declare function reviewReportDigest(report: GateReviewReport, body?: string): string;
export declare const effortRank: (effort: GateReviewEffort) => number;
export declare const effortMeets: (actual: GateReviewEffort, required: GateReviewEffort) => boolean;
/** Either sha may be an abbreviation (7–64 hex chars) of the other. */
export declare function headMatches(reportHead: string, prHead: string): boolean;
/** NFKC, all format/control characters dropped, trimmed, lower-cased, and `session:` whitespace canonicalised. */
export declare const normActor: (actor: string) => string;
/** Two report actors name the same actor (NFKC-normalised, format/control stripped, trimmed, case-insensitive). */
export declare const sameActor: (a: string, b: string) => boolean;
/** Strip all leading `session:` prefixes (including repeated `session:session:`, `session::`, and spaced-colon variants) after `normActor`. */
export declare function stripSessionPrefixes(clean: string): string;
/** True when `actor` has no visible identity after normalization (blank, format-only, punctuation-only, or bare/nested `session:` with no id). */
export declare function isBlankActor(actor: string): boolean;
/** Symmetric, transitive actor equality that treats `session:<id>` (including nested, repeated-colon, or punctuation-wrapped variants) and bare `<id>` as the same session identity. */
export declare const sameActorOrSession: (a: string, b: string) => boolean;
/** Whether an actor names a subagent (`subagent:...`, `sub-agent:...`, `sub_agent:...`, `session:subagent:...`, including nested `session:session:subagent:...`, in any case, wrapper or separator). */
export declare function isSubagentActor(actor: string): boolean;
/** Whether an actor names a valid runtime session (`session:<non-empty>`, excluding nested/malformed, punctuation-only, subagent, or machine-grant sessions). */
export declare function isSessionActor(actor: string): boolean;
/** Whether an actor names a non-reviewer identity (blank/punctuation-only, `subagent:`, `doctrine:`, `repo:`, bare/nested/wrapped `session:`, or `session:doctrine:` / `session:repo:`). */
export declare function isNonReviewerActor(actor: string): boolean;
export type IndependenceFailure = {
    readonly reason: "not-independent" | "not-fresh";
    readonly why: string;
};
/** Why the reviewer is not independent of the author, or null. */
export declare function independenceFailure(report: GateReviewReport): IndependenceFailure | null;
/**
 * Why a `review-report@1` on `receipt` is not bound to an independent recording actor, or null:
 *  - neither the recording actor nor `report.reviewer.actor` may be a subagent or machine actor;
 *  - `report.reviewer.actor` must equal `receipt.actor`;
 *  - when `receipt.actor_info` is present, its `kind` must match `receipt.actor` (`session:` iff
 *    `kind === "session"`) and `launched_by` must not name `report.author.actor`.
 */
export declare function reviewReceiptBindingFailure(report: GateReviewReport, receipt: {
    readonly actor: string;
    readonly actor_info?: GateActor | undefined;
}): string | null;
/**
 * A server-stamped `review:endorse` endorsement extracted from a `gate-receipt@v3` on `(issue, gate)`:
 * pairs the exact finding row carried on that stamped receipt with the receipt's issue and `MandateStamp`.
 */
export interface EndorsedFinding {
    readonly finding: GateReviewFinding;
    readonly issue: string;
    readonly stamp: GateMandateStamp;
}
/**
 * The actors an issue's receipts vouch for: `reviewed`, for every review-report on the judged gate
 * whose receipt its reviewer recorded, that reviewer and its findings; `humans`, the actor of every
 * receipt carrying a human grant; `endorsed`, every refuted blocking/major finding backed by a
 * server-stamped direct-root `review:endorse` `MandateStamp` on `(issue, gate)`. A report's own
 * text never adds to any of them.
 */
export interface KnownActors {
    readonly reviewed: ReadonlyArray<{
        readonly actor: string;
        readonly findings: ReadonlyArray<GateReviewFinding>;
    }>;
    readonly humans: ReadonlyArray<string>;
    readonly endorsed?: ReadonlyArray<EndorsedFinding> | undefined;
}
/**
 * Canonical `review:endorse` mandate scope for `(findingId, issue)`, or `null` when either value
 * fails shape validation, carries a bearer prefix (`mnd_`/`mct_`), or exceeds the scope length cap.
 * Rejects delimiter smuggling (`&`, `=`, `?`, whitespace, `,`) before composing the query string.
 */
export declare function reviewEndorseScope(findingId: string, issue: string): string | null;
export type ReviewEndorseFailureReason = "no_review_report" | "open_findings" | "no_refuted_high_finding" | "multiple_refuted_high_findings" | "invalid_scope";
export type ReviewEndorseExtraction = {
    readonly ok: true;
    readonly finding: GateReviewFinding;
    readonly findingId: string;
    readonly scope: string;
} | {
    readonly ok: false;
    readonly reason: ReviewEndorseFailureReason;
    readonly detail: string;
};
/**
 * Extracts the single refuted blocking/major finding from `reports` and builds its canonical
 * `review:endorse` scope, failing closed on empty reports, open blocking/major findings, 0 or >1
 * refuted blocking/major findings, or a finding/issue pair that cannot form a canonical scope.
 */
export declare function extractReviewEndorseFinding(reports: ReadonlyArray<GateReviewReport>, issue: string): ReviewEndorseExtraction;
/**
 * Whether `f` on `issue` is backed by a server-stamped direct passkey root (`id === root_id`)
 * `review:endorse` `MandateStamp` matching both the canonical `(f.id, issue)` scope and the exact
 * finding row (`sameFinding`). Delegated children, wrong finding/issue, and row swaps return false.
 */
export declare function hasDirectReviewEndorsement(f: GateReviewFinding, issue: string | undefined, known?: KnownActors): boolean;
/**
 * The finding's raiser: its `raised_by` when that reviewer's own recorded report on the gate carries
 * the same finding row, else the report's reviewer.
 */
export declare const raiserOf: (f: GateReviewFinding, report: GateReviewReport, known?: KnownActors) => string;
export interface RefutationOptions {
    /** Issue key the report is being judged on, required to match `review:endorse` `MandateStamp` scopes. */
    readonly issue?: string | undefined;
    /** When true (Mandate-active org), prose `known.humans` grants never vouch a refutation. */
    readonly mandateActive?: boolean | undefined;
}
/**
 * A `refuted` finding's refutation holds when:
 *  - a server-stamped direct-root (`id === root_id`) `review:endorse` `MandateStamp` in `known.endorsed`
 *    endorses `(f, opts.issue)` over the same finding row; OR
 *  - an endorser (`refuted_by` or an `agreed_by` actor) is neither its raiser nor the author, and is
 *    vouched for: the report's reviewer, a reviewer whose own recorded report on the gate marks the
 *    finding refuted, or (only when `opts.mandateActive !== true`) a human-grant receipt's actor.
 */
export declare function refutationHolds(f: GateReviewFinding, report: GateReviewReport, known?: KnownActors, opts?: RefutationOptions): boolean;
/** The blocking/major findings marked `refuted` whose refutation does not hold. */
export declare const unendorsedRefutations: (report: GateReviewReport, known?: KnownActors, opts?: RefutationOptions) => GateReviewFinding[];
/** A finding that still counts against the pass: `open`, or `refuted` without an endorser. */
export declare const countsOpen: (f: GateReviewFinding, report: GateReviewReport, known?: KnownActors, opts?: RefutationOptions) => boolean;
/** Heading pattern for a surface vocabulary (`## <PREFIX><n> — <name>`, `## <PREFIX><n>: <name>`) or reviewer checklist (`## Class <PREFIX><n> — <name>`). */
export declare const CLASS_HEADING: RegExp;
export interface FenceScan {
    /** Lines outside CommonMark fenced code blocks, in document order. */
    readonly outside: readonly string[];
    /** Paragraph lines outside fences immediately underlined by a CommonMark §4.3 Setext H1/H2 (`===` / `---`). */
    readonly setextHeadings: readonly string[];
    /** True when the document ended while a fenced code block was still open. */
    readonly unclosed: boolean;
}
/**
 * Scans markdown lines outside CommonMark §4.5 fenced code blocks, tracking fence character
 * (`` ` `` vs `~`), opening length (`>= 3`), 0–3 space indent, backtick info-string rules,
 * closing-fence rules (`>=` opening length with no trailing non-whitespace), and CommonMark §4.3
 * Setext H1/H2 headings.
 */
export declare function scanOutsideFences(markdown: string): FenceScan;
/** The class IDs of a vocabulary or checklist, in order, duplicates kept; headings inside fenced blocks do not count. */
export declare function classIds(markdown: string): string[];
/** The vocabulary's distinct class ids, in order, outside fenced blocks. */
export declare function vocabularyClasses(markdown: string): string[];
/** The vocabulary classes `classes_checked` misses. */
export declare const missingClasses: (report: GateReviewReport, classes: readonly string[]) => string[];
export interface SkillFile {
    /** The path relative to the skill directory, `/`-separated. */
    readonly path: string;
    readonly bytes: Uint8Array;
}
/**
 * The canonical skill-directory digest `reviewer.skill.sha256` carries: sha256 over the sorted
 * lines `<path>\0<sha256(bytes)>\n` for every tracked file of `skills/<name>/`.
 */
export declare function skillDigest(files: readonly SkillFile[]): string;
/** What `main` holds for a report's skill and vocabulary; `why` when a side cannot be read. */
export interface ReviewMainState {
    readonly skill: {
        readonly sha256: string;
        readonly mainSha: string;
    } | {
        readonly why: string;
    };
    readonly vocabulary: {
        readonly sha256: string;
    } | {
        readonly why: string;
    };
}
/**
 * The staleness reasons, empty when the report's skill and vocabulary match `main`. A side that
 * cannot be read is a reason too: an unverifiable report never passes without a human grant.
 */
export declare function staleness(report: GateReviewReport, main: ReviewMainState): string[];
export type ReviewHeadSource = "--head-sha" | "checkout HEAD";
export type ReviewDiffSource = "--diff-sha256" | "--head-sha" | "checkout HEAD";
export interface ReviewCheckContext {
    readonly requiredEffort?: GateReviewEffort | undefined;
    /** Expected `<owner>/<repo>` slug for `report.target.repo` (case-insensitive); mismatches fail closed as `repo-mismatch`. */
    readonly expectedRepo?: string | undefined;
    readonly headSha?: string | undefined;
    readonly diffSha256?: string | undefined;
    /** The issue's known actors; absent, a raiser or endorser other than the report's reviewer counts for nothing. */
    readonly known?: KnownActors | undefined;
    /** Issue key the report is being judged on, for verifying `review:endorse` `MandateStamp` scopes. */
    readonly issue?: string | undefined;
    /** When true (Mandate-active org), prose human grants cannot vouch a refutation. */
    readonly mandateActive?: boolean | undefined;
    /** The surface vocabulary's class ids at `main`; `classes_checked` must cover them. */
    readonly vocabularyClasses?: readonly string[] | undefined;
    /** Which head `headSha` came from (`--head-sha` vs `checkout HEAD`), named on `head-mismatch`. */
    readonly headSource?: ReviewHeadSource | undefined;
    /** Which diff `diffSha256` came from (`--diff-sha256`, `--head-sha` or `checkout HEAD`), named on `diff-mismatch`. */
    readonly diffSource?: ReviewDiffSource | undefined;
}
export type ReviewFailReason = "open-findings" | "self-refuted" | "not-independent" | "not-fresh" | "missing-classes" | "insufficient-effort" | "repo-mismatch" | "head-mismatch" | "diff-mismatch";
export type DerivedReviewPass = {
    readonly pass: true;
    readonly verdict: "PASS";
} | {
    readonly pass: false;
    readonly verdict: "BLOCKING";
    readonly status: "blocking" | "drift";
    readonly reason: ReviewFailReason;
    readonly why: string;
};
/**
 * Derives whether a `review-report@1` passes:
 *   1. no `open` finding at `blocking` or `major`;
 *   2. no `refuted` blocking/major finding without an endorser other than raiser and author;
 *   3. reviewer actor ≠ author actor, and `fresh_context`;
 *   4. `classes_checked` ⊇ the vocabulary's classes (when resolved);
 *   5. `effort >= requiredEffort` (when specified);
 *   6. `target.head_sha` and `target.diff_sha256` match the PR head (when resolved).
 * Skill and vocabulary staleness need git, so `gate check` judges them after this (`staleness`).
 */
export declare function deriveReviewPass(report: GateReviewReport, ctx?: ReviewCheckContext): DerivedReviewPass;
