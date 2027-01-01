/**
 * receipt.ts — the gate-receipt contract: the record `eris gate record` and `gate skip` write and the
 * gateway stores (`gate-receipt@v2`), the server-stamped `gate-receipt@v3`, and the legacy
 * `gate-receipt@v1` that `eris gate check` still reads and normalises to v2. Data and pure functions
 * only: the receipt routes in client.ts carry it, the gate verbs decide what it means.
 *
 * Invariants:
 *  - Every optional field is `optionalKey`, so a record written before that field existed still
 *    decodes, and no field is ever removed: stored records outlive their writer.
 *  - `artifact` is a tagged union on `_tag` (`git` | `file`), and `evidence` a union on `kind`
 *    (inline | media | review-report). A new kind is a new union member, never a widened string.
 *  - The listing hands back each record's payload as `unknown`; `decodePayload` is the one place a
 *    payload becomes a receipt. It strips keys the contract does not name, so a writer that adds a
 *    field never makes an older reader drop the record.
 *  - v3 spreads v2's fields, so it cannot drift from them. Clients write v2; only the gateway stamps
 *    a `mandate` and writes v3.
 */
import * as Schema from "effect/Schema";
import { type ContractFailure, type Outcome } from "./failure";
import { isGateReviewReportEvidence } from "./review-report";
export declare const GATE_RECEIPT_SCHEMA = "gate-receipt@v2";
export declare const GATE_RECEIPT_SCHEMA_V1 = "gate-receipt@v1";
export declare const GATE_RECEIPT_SCHEMA_V3 = "gate-receipt@v3";
/** The user-impact classes: U0 internal, U1 reversible, U2 availability, U3 loss. */
export declare const GATE_USER_IMPACTS: readonly ["U0", "U1", "U2", "U3"];
export declare const GateUserImpact: Schema.Literals<readonly ["U0", "U1", "U2", "U3"]>;
export type GateUserImpact = typeof GateUserImpact.Type;
export declare const GATE_VERDICTS: readonly ["PASS", "AMENDED", "BLOCKING", "SKIPPED"];
export declare const GateVerdict: Schema.Literals<readonly ["PASS", "AMENDED", "BLOCKING", "SKIPPED"]>;
export type GateVerdict = typeof GateVerdict.Type;
/** Gate names are kebab-case slugs; issue keys are tracker identifiers (`ABC-123`). */
export declare const GATE_NAME: RegExp;
export declare const ISSUE_KEY: RegExp;
/** A lowercase 64-character hexadecimal SHA-256 digest. */
export declare const SHA256_HEX: RegExp;
export declare const RECEIPT_GATE_MAX_LENGTH = 128;
export declare const RECEIPT_ISSUE_MAX_LENGTH = 64;
export declare const RECEIPT_ACTOR_MAX_LENGTH = 256;
/**
 * Parse an ISO-8601 timestamp with an explicit timezone (`Z` or `±HH:MM` / `±HHMM`) into UTC
 * epoch milliseconds, or `null` when malformed, timezone-less, or calendar-invalid (such as
 * Feb 30). Never falls back to host local time or JS engine quirks like `Date.parse("0")`.
 */
export declare function parseTimestampMs(raw: string): number | null;
/**
 * Parse an ISO-8601 timestamp with an explicit timezone (`Z` or `±HH:MM` / `±HHMM`) into UTC
 * epoch nanoseconds (`bigint`), preserving sub-millisecond fractional digits up to 9 places
 * for exact chronological ordering, or `null` when invalid.
 */
export declare function parseTimestampNs(raw: string): bigint | null;
/** True when `actor` is a non-blank single-line visible actor identifier (at most 256 characters, no control, line-separator, or Unicode bidi characters). */
export declare function isValidReceiptActor(actor: string): boolean;
/** Inline evidence is capped so a receipt stays a comment, not a log store. */
export declare const INLINE_MAX_BYTES: number;
/** An encoded artifact copy past this is left out of the receipt (the store caps a decoded copy at 1 MiB). */
export declare const COPY_MAX_BYTES: number;
/** The store's cap on one uploaded media file. */
export declare const ASSET_MAX_BYTES: number;
/** The artifact's (or doctrine's) bytes carried in the record: gzip, then base64. */
export declare const GateArtifactCopy: Schema.Struct<{
    readonly encoding: Schema.Literal<"gzip+base64">;
    readonly content: Schema.String;
    readonly bytes: Schema.Number;
}>;
export type GateArtifactCopy = typeof GateArtifactCopy.Type;
/** The active doctrine posture snapshot; all but `path` and `sha256` postdate v2. */
export declare const GateDoctrine: Schema.Struct<{
    readonly path: Schema.String;
    readonly sha256: Schema.String;
    readonly name: Schema.optionalKey<Schema.String>;
    readonly posture: Schema.optionalKey<Schema.String>;
    readonly policy_hash: Schema.optionalKey<Schema.String>;
    readonly copy: Schema.optionalKey<Schema.Struct<{
        readonly encoding: Schema.Literal<"gzip+base64">;
        readonly content: Schema.String;
        readonly bytes: Schema.Number;
    }>>;
    /** The policy scope that governed: a scope key, or `org` for the org default. */
    readonly scope: Schema.optionalKey<Schema.String>;
    /** How the scope's override applied; absent on the org default. */
    readonly mode: Schema.optionalKey<Schema.Literals<readonly ["complete", "layer"]>>;
    /** How many dials the org's floor held above what the scope chose. */
    readonly clamped_count: Schema.optionalKey<Schema.Number>;
}>;
export type GateDoctrine = typeof GateDoctrine.Type;
/** Actor display metadata frozen at record time; `actor` stays the raw key. */
export declare const GateActor: Schema.Struct<{
    readonly kind: Schema.Literals<readonly ["session", "human"]>;
    readonly name: Schema.String;
    readonly runtime: Schema.optionalKey<Schema.String>;
    readonly url: Schema.optionalKey<Schema.String>;
    readonly launched_by: Schema.optionalKey<Schema.String>;
}>;
export type GateActor = typeof GateActor.Type;
/** A full 40-character hexadecimal git commit SHA (case-insensitive to match stored records and `commitBoundToHead`). */
export declare const GIT_COMMIT_SHA: RegExp;
/** True when `path` is a safe repo-relative POSIX path for a `git` gate artifact (no traversal, backslashes, NUL, drive prefix, `.git` segment in any case, or leading/trailing `/`). */
export declare function isSafeGitArtifactPath(path: string): boolean;
/** What the gate judged: a file in a git repo at a ref, located by the repo's origin slug. */
export declare const GateGitArtifact: Schema.TaggedStruct<"git", {
    readonly repo: Schema.String;
    readonly ref: Schema.String;
    /** The 40-hex commit on `origin` whose tree holds `path` at `sha256`; absent on older records. */
    readonly commit: Schema.optionalKey<Schema.String>;
    readonly path: Schema.String;
    readonly sha256: Schema.String;
    readonly copy: Schema.optionalKey<Schema.Struct<{
        readonly encoding: Schema.Literal<"gzip+base64">;
        readonly content: Schema.String;
        readonly bytes: Schema.Number;
    }>>;
}>;
/** A file outside a checkout with a hosted origin. */
export declare const GateFileArtifact: Schema.TaggedStruct<"file", {
    readonly path: Schema.String;
    readonly sha256: Schema.String;
    readonly copy: Schema.optionalKey<Schema.Struct<{
        readonly encoding: Schema.Literal<"gzip+base64">;
        readonly content: Schema.String;
        readonly bytes: Schema.Number;
    }>>;
}>;
export declare const GateArtifact: Schema.Union<readonly [Schema.TaggedStruct<"git", {
    readonly repo: Schema.String;
    readonly ref: Schema.String;
    /** The 40-hex commit on `origin` whose tree holds `path` at `sha256`; absent on older records. */
    readonly commit: Schema.optionalKey<Schema.String>;
    readonly path: Schema.String;
    readonly sha256: Schema.String;
    readonly copy: Schema.optionalKey<Schema.Struct<{
        readonly encoding: Schema.Literal<"gzip+base64">;
        readonly content: Schema.String;
        readonly bytes: Schema.Number;
    }>>;
}>, Schema.TaggedStruct<"file", {
    readonly path: Schema.String;
    readonly sha256: Schema.String;
    readonly copy: Schema.optionalKey<Schema.Struct<{
        readonly encoding: Schema.Literal<"gzip+base64">;
        readonly content: Schema.String;
        readonly bytes: Schema.Number;
    }>>;
}>]>;
export type GateArtifact = typeof GateArtifact.Type;
/** Evidence whose content rides inline in the record. */
export declare const GATE_INLINE_KINDS: readonly ["text", "log", "test-run", "e2e"];
/** Evidence uploaded to the store's asset storage, cited by URL and digest. */
export declare const GATE_MEDIA_KINDS: readonly ["screenshot", "video"];
export type GateInlineKind = (typeof GATE_INLINE_KINDS)[number];
export type GateMediaKind = (typeof GATE_MEDIA_KINDS)[number];
export declare const GateInlineEvidence: Schema.Struct<{
    readonly kind: Schema.Literals<readonly ["text", "log", "test-run", "e2e"]>;
    readonly name: Schema.optionalKey<Schema.String>;
    readonly content: Schema.String;
    readonly sha256: Schema.String;
}>;
export type GateInlineEvidence = typeof GateInlineEvidence.Type;
/** The host every stored asset URL names; the store refuses any other, and so does this client. */
export declare const GATES_ASSET_HOST: string;
/**
 * Parse and canonicalize a stored media asset URL: strictly `https://` on exact ASCII
 * `GATES_ASSET_HOST`, with no port (including explicit `:443` or empty `:`), no embedded or empty
 * userinfo, no fragment, no IDNA/fullwidth homoglyphs, no raw control/format characters, no
 * whitespace, and no backslashes. Returns canonical `parsed.href`, or `null` when invalid.
 */
export declare function canonicalAssetUrl(raw: string): string | null;
/** True for a validated `https://` URL on exact `GATES_ASSET_HOST`, with no userinfo, port, fragment, backslashes, whitespace, or control/format characters. */
export declare function onAssetHost(raw: string): boolean;
export declare const GateMediaEvidence: Schema.Struct<{
    readonly kind: Schema.Literals<readonly ["screenshot", "video"]>;
    readonly name: Schema.String;
    readonly content_type: Schema.String;
    readonly bytes: Schema.Number;
    readonly sha256: Schema.String;
    readonly asset_url: Schema.String;
}>;
export type GateMediaEvidence = typeof GateMediaEvidence.Type;
export declare const GateEvidence: Schema.Union<readonly [Schema.Struct<{
    readonly kind: Schema.Literals<readonly ["text", "log", "test-run", "e2e"]>;
    readonly name: Schema.optionalKey<Schema.String>;
    readonly content: Schema.String;
    readonly sha256: Schema.String;
}>, Schema.Struct<{
    readonly kind: Schema.Literals<readonly ["screenshot", "video"]>;
    readonly name: Schema.String;
    readonly content_type: Schema.String;
    readonly bytes: Schema.Number;
    readonly sha256: Schema.String;
    readonly asset_url: Schema.String;
}>, Schema.Struct<{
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
            readonly raised_by: Schema.optionalKey<Schema.String>;
            readonly refuted_by: Schema.optionalKey<Schema.String>;
            readonly agreed_by: Schema.optionalKey<Schema.$Array<Schema.String>>;
        }>>;
        readonly verdict: Schema.optionalKey<Schema.Never>;
    }>;
    readonly body: Schema.optionalKey<Schema.String>;
    readonly sha256: Schema.String;
}>]>;
export type GateEvidence = typeof GateEvidence.Type;
export declare const isGateMediaEvidence: (e: GateEvidence) => e is GateMediaEvidence;
export { isGateReviewReportEvidence };
export declare const GateReceiptV2: Schema.Struct<{
    readonly schema: Schema.Literal<"gate-receipt@v2">;
    readonly gate: Schema.String;
    readonly issue: Schema.String;
    readonly verdict: Schema.Literals<readonly ["PASS", "AMENDED", "BLOCKING", "SKIPPED"]>;
    readonly artifact: Schema.Union<readonly [Schema.TaggedStruct<"git", {
        readonly repo: Schema.String;
        readonly ref: Schema.String;
        /** The 40-hex commit on `origin` whose tree holds `path` at `sha256`; absent on older records. */
        readonly commit: Schema.optionalKey<Schema.String>;
        readonly path: Schema.String;
        readonly sha256: Schema.String;
        readonly copy: Schema.optionalKey<Schema.Struct<{
            readonly encoding: Schema.Literal<"gzip+base64">;
            readonly content: Schema.String;
            readonly bytes: Schema.Number;
        }>>;
    }>, Schema.TaggedStruct<"file", {
        readonly path: Schema.String;
        readonly sha256: Schema.String;
        readonly copy: Schema.optionalKey<Schema.Struct<{
            readonly encoding: Schema.Literal<"gzip+base64">;
            readonly content: Schema.String;
            readonly bytes: Schema.Number;
        }>>;
    }>]>;
    /** Absent when no rubric was applied, never `[]`. */
    readonly rubrics: Schema.optionalKey<Schema.NonEmptyArray<Schema.String>>;
    readonly doctrine: Schema.optionalKey<Schema.Struct<{
        readonly path: Schema.String;
        readonly sha256: Schema.String;
        readonly name: Schema.optionalKey<Schema.String>;
        readonly posture: Schema.optionalKey<Schema.String>;
        readonly policy_hash: Schema.optionalKey<Schema.String>;
        readonly copy: Schema.optionalKey<Schema.Struct<{
            readonly encoding: Schema.Literal<"gzip+base64">;
            readonly content: Schema.String;
            readonly bytes: Schema.Number;
        }>>;
        /** The policy scope that governed: a scope key, or `org` for the org default. */
        readonly scope: Schema.optionalKey<Schema.String>;
        /** How the scope's override applied; absent on the org default. */
        readonly mode: Schema.optionalKey<Schema.Literals<readonly ["complete", "layer"]>>;
        /** How many dials the org's floor held above what the scope chose. */
        readonly clamped_count: Schema.optionalKey<Schema.Number>;
    }>>;
    readonly user_impact: Schema.optionalKey<Schema.Literals<readonly ["U0", "U1", "U2", "U3"]>>;
    /** The human grant behind this receipt. */
    readonly authorized: Schema.optionalKey<Schema.String>;
    /** Why a `SKIPPED` gate was not run; absent on other verdicts. */
    readonly reason: Schema.optionalKey<Schema.String>;
    readonly actor: Schema.String;
    readonly actor_info: Schema.optionalKey<Schema.Struct<{
        readonly kind: Schema.Literals<readonly ["session", "human"]>;
        readonly name: Schema.String;
        readonly runtime: Schema.optionalKey<Schema.String>;
        readonly url: Schema.optionalKey<Schema.String>;
        readonly launched_by: Schema.optionalKey<Schema.String>;
    }>>;
    readonly evidence: Schema.$Array<Schema.Union<readonly [Schema.Struct<{
        readonly kind: Schema.Literals<readonly ["text", "log", "test-run", "e2e"]>;
        readonly name: Schema.optionalKey<Schema.String>;
        readonly content: Schema.String;
        readonly sha256: Schema.String;
    }>, Schema.Struct<{
        readonly kind: Schema.Literals<readonly ["screenshot", "video"]>;
        readonly name: Schema.String;
        readonly content_type: Schema.String;
        readonly bytes: Schema.Number;
        readonly sha256: Schema.String;
        readonly asset_url: Schema.String;
    }>, Schema.Struct<{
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
                readonly raised_by: Schema.optionalKey<Schema.String>;
                readonly refuted_by: Schema.optionalKey<Schema.String>;
                readonly agreed_by: Schema.optionalKey<Schema.$Array<Schema.String>>;
            }>>;
            readonly verdict: Schema.optionalKey<Schema.Never>;
        }>;
        readonly body: Schema.optionalKey<Schema.String>;
        readonly sha256: Schema.String;
    }>]>>;
    readonly recorded_at: Schema.String;
}>;
export type GateReceiptV2 = typeof GateReceiptV2.Type;
/** Known versioned role verbs (`role:<name>@<N>`) whose Mandate role grants `gate:skip`. Unregistered or non-skip roles fail closed. */
export declare const GATE_SKIP_COVERING_ROLES: ReadonlySet<string>;
/** The Mandate verb covering `SKIPPED` gate receipts (`gate:skip`). */
export declare const GATE_SKIP_VERB = "gate:skip";
/** The Mandate verb covering user-impact class lowering and floor waivers (`gate:lower_impact`, `role_eligible: true`). */
export declare const GATE_LOWER_IMPACT_VERB = "gate:lower_impact";
/** The Mandate verb covering human door sign-offs, surface widenings, stale-review acceptance, and remediation hand-off clears (`door:signoff`, `role_eligible: false`). */
export declare const DOOR_SIGNOFF_VERB = "door:signoff";
/** The Mandate verb covering lifting a surface kill-switch lock (`surface:unlock`). */
export declare const SURFACE_UNLOCK_VERB = "surface:unlock";
/** A harness session id (`session:<id>` or bare runtime id) a mandate can bind to. */
export declare const MANDATE_SESSION_RE: RegExp;
/** Parse `raw` as a mandate scope and return its canonical form (`sr:us:mandate:<domain>:<action>[?k=v(&k=v)*]`, keys sorted, at most 16, no bearer prefix anywhere in the literal), or null. */
export declare function canonicalMandateScope(raw: unknown): string | null;
/** Canonical `gate:skip` mandate scope for skipping `gate` on `issue`, or `null` when invalid. */
export declare function gateSkipScope(gate: string, issue: string): string | null;
/** Canonical `gate:lower_impact` mandate scope for lowering `issue`'s user-impact class to `impact`, or `null` when invalid. */
export declare function gateLowerImpactScope(impact: string, issue: string): string | null;
/** Canonical `door:signoff` mandate scope for signing off `door` on `issue`, or `null` when invalid. */
export declare function doorSignoffScope(door: string, issue: string): string | null;
/** Canonical `surface:unlock` mandate scope for lifting `surface`'s kill-switch lock on `ledger`, or `null` when invalid. */
export declare function surfaceUnlockScope(surface: string, ledger: string): string | null;
/** The mandate use the gateway stamped a v3 receipt with: public ids, digests and the signed attestation only. */
export declare const GateMandateStamp: Schema.Struct<{
    readonly id: Schema.String;
    readonly use_id: Schema.String;
    readonly root_id: Schema.String;
    readonly scope: Schema.String;
    readonly chain_digest: Schema.String;
    readonly attestation: Schema.String;
}>;
export type GateMandateStamp = typeof GateMandateStamp.Type;
export declare const GateReceiptV3: Schema.Struct<{
    readonly schema: Schema.Literal<"gate-receipt@v3">;
    /** The mandate use that authorised this receipt; absent when no mandate was used. */
    readonly mandate: Schema.optionalKey<Schema.Struct<{
        readonly id: Schema.String;
        readonly use_id: Schema.String;
        readonly root_id: Schema.String;
        readonly scope: Schema.String;
        readonly chain_digest: Schema.String;
        readonly attestation: Schema.String;
    }>>;
    readonly gate: Schema.String;
    readonly issue: Schema.String;
    readonly verdict: Schema.Literals<readonly ["PASS", "AMENDED", "BLOCKING", "SKIPPED"]>;
    readonly artifact: Schema.Union<readonly [Schema.TaggedStruct<"git", {
        readonly repo: Schema.String;
        readonly ref: Schema.String;
        /** The 40-hex commit on `origin` whose tree holds `path` at `sha256`; absent on older records. */
        readonly commit: Schema.optionalKey<Schema.String>;
        readonly path: Schema.String;
        readonly sha256: Schema.String;
        readonly copy: Schema.optionalKey<Schema.Struct<{
            readonly encoding: Schema.Literal<"gzip+base64">;
            readonly content: Schema.String;
            readonly bytes: Schema.Number;
        }>>;
    }>, Schema.TaggedStruct<"file", {
        readonly path: Schema.String;
        readonly sha256: Schema.String;
        readonly copy: Schema.optionalKey<Schema.Struct<{
            readonly encoding: Schema.Literal<"gzip+base64">;
            readonly content: Schema.String;
            readonly bytes: Schema.Number;
        }>>;
    }>]>;
    /** Absent when no rubric was applied, never `[]`. */
    readonly rubrics: Schema.optionalKey<Schema.NonEmptyArray<Schema.String>>;
    readonly doctrine: Schema.optionalKey<Schema.Struct<{
        readonly path: Schema.String;
        readonly sha256: Schema.String;
        readonly name: Schema.optionalKey<Schema.String>;
        readonly posture: Schema.optionalKey<Schema.String>;
        readonly policy_hash: Schema.optionalKey<Schema.String>;
        readonly copy: Schema.optionalKey<Schema.Struct<{
            readonly encoding: Schema.Literal<"gzip+base64">;
            readonly content: Schema.String;
            readonly bytes: Schema.Number;
        }>>;
        /** The policy scope that governed: a scope key, or `org` for the org default. */
        readonly scope: Schema.optionalKey<Schema.String>;
        /** How the scope's override applied; absent on the org default. */
        readonly mode: Schema.optionalKey<Schema.Literals<readonly ["complete", "layer"]>>;
        /** How many dials the org's floor held above what the scope chose. */
        readonly clamped_count: Schema.optionalKey<Schema.Number>;
    }>>;
    readonly user_impact: Schema.optionalKey<Schema.Literals<readonly ["U0", "U1", "U2", "U3"]>>;
    /** The human grant behind this receipt. */
    readonly authorized: Schema.optionalKey<Schema.String>;
    /** Why a `SKIPPED` gate was not run; absent on other verdicts. */
    readonly reason: Schema.optionalKey<Schema.String>;
    readonly actor: Schema.String;
    readonly actor_info: Schema.optionalKey<Schema.Struct<{
        readonly kind: Schema.Literals<readonly ["session", "human"]>;
        readonly name: Schema.String;
        readonly runtime: Schema.optionalKey<Schema.String>;
        readonly url: Schema.optionalKey<Schema.String>;
        readonly launched_by: Schema.optionalKey<Schema.String>;
    }>>;
    readonly evidence: Schema.$Array<Schema.Union<readonly [Schema.Struct<{
        readonly kind: Schema.Literals<readonly ["text", "log", "test-run", "e2e"]>;
        readonly name: Schema.optionalKey<Schema.String>;
        readonly content: Schema.String;
        readonly sha256: Schema.String;
    }>, Schema.Struct<{
        readonly kind: Schema.Literals<readonly ["screenshot", "video"]>;
        readonly name: Schema.String;
        readonly content_type: Schema.String;
        readonly bytes: Schema.Number;
        readonly sha256: Schema.String;
        readonly asset_url: Schema.String;
    }>, Schema.Struct<{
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
                readonly raised_by: Schema.optionalKey<Schema.String>;
                readonly refuted_by: Schema.optionalKey<Schema.String>;
                readonly agreed_by: Schema.optionalKey<Schema.$Array<Schema.String>>;
            }>>;
            readonly verdict: Schema.optionalKey<Schema.Never>;
        }>;
        readonly body: Schema.optionalKey<Schema.String>;
        readonly sha256: Schema.String;
    }>]>>;
    readonly recorded_at: Schema.String;
}>;
export type GateReceiptV3 = typeof GateReceiptV3.Type;
/** The receipt every reader sees: v2 (v1 normalised to it) or a gateway-stamped v3, by `schema`. */
export type GateReceipt = GateReceiptV2 | GateReceiptV3;
export declare const GateReceiptV1: Schema.Struct<{
    readonly schema: Schema.Literal<"gate-receipt@v1">;
    readonly gate: Schema.String;
    readonly issue: Schema.String;
    readonly verdict: Schema.Literals<readonly ["PASS", "AMENDED", "BLOCKING", "SKIPPED"]>;
    readonly artifact: Schema.Struct<{
        readonly path: Schema.String;
        readonly sha256: Schema.String;
    }>;
    readonly rubric_version: Schema.optionalKey<Schema.String>;
    readonly doctrine: Schema.optionalKey<Schema.Struct<{
        readonly path: Schema.String;
        readonly sha256: Schema.String;
    }>>;
    readonly user_impact: Schema.optionalKey<Schema.Literals<readonly ["U0", "U1", "U2", "U3"]>>;
    readonly authorized: Schema.optionalKey<Schema.String>;
    readonly actor: Schema.String;
    readonly evidence: Schema.$Array<Schema.String>;
    readonly recorded_at: Schema.String;
}>;
export type GateReceiptV1 = typeof GateReceiptV1.Type;
export declare const sha256Hex: (data: string | Uint8Array) => string;
/** A v1 receipt in v2's shape: its artifact stays a (cwd-relative) `file`, its strings `text`. */
export declare function fromV1(r: GateReceiptV1): GateReceiptV2;
/** A stored record's payload read as a receipt of its marker version (v1 normalised to v2), or invalid. */
export type DecodedPayload = {
    readonly kind: "receipt";
    readonly receipt: GateReceipt;
    readonly version: "v1" | "v2";
} | {
    readonly kind: "invalid";
};
/** A record's payload as a receipt of `version`, or invalid; the gateway lists a stamped v3 under version "v2". */
export declare function decodePayload(version: "v1" | "v2", json: unknown): DecodedPayload;
/**
 * Whether an instant `at` falls at or after an org's `cutover` instant (strict explicit-timezone
 * ISO-8601 UTC epoch ns). Returns `false` when `cutover` is absent; fails closed (`true`) when
 * `cutover` is set and either `at` or `cutover` does not parse.
 */
export declare function isAtOrAfterCutover(at: string, cutover: string | undefined): boolean;
/**
 * Whether `receipt` is a server-stamped `gate-receipt@v3` carrying a structurally valid
 * `MandateStamp` matching canonical `expected.scope` (and `expected.issue` when supplied, plus
 * direct-root `id === root_id` when `expected.directRootOnly` is true). Fails closed on null/non-object
 * receipts or stamps, non-canonical expected scopes, issue mismatch, non-string or inherited fields,
 * malformed stamp fields, or scope mismatch.
 */
export declare function hasValidMandateStamp(receipt: GateReceipt, expected: {
    readonly scope: string | null;
    readonly issue?: string | undefined;
    readonly directRootOnly?: boolean | undefined;
}): boolean;
/**
 * Whether `raw` is a canonical covering role mandate scope (`sr:us:mandate:role:<name>@<version>?work_ref=linear:<issue>`)
 * for an allowlisted `gate:skip`-granting role (`GATE_SKIP_COVERING_ROLES`, currently `role:tpm@1`) bound to
 * the exact expected `issue`. Fails closed on non-strings, non-canonical scopes, unregistered or non-skip
 * roles, non-`role` domains, unversioned or malformed role actions, missing/wrong/multi-value `work_ref`,
 * legacy `issue=` parameters, or extra unverified query parameters.
 */
export declare function isCoveringRoleScope(raw: unknown, issue: string): raw is string;
/** Whether `receipt` is a `SKIPPED` receipt carrying a server-stamped v3 `gate:skip` `MandateStamp` matching `(receipt.gate, expectedIssue ?? receipt.issue)` or an allowlisted covering role mandate scope (`GATE_SKIP_COVERING_ROLES`, e.g. `sr:us:mandate:role:tpm@1?work_ref=linear:<issue>`) bound to that exact issue. */
export declare function hasValidSkipMandateStamp(receipt: GateReceipt, expectedIssue?: string): boolean;
/** Whether `receipt` is a `PASS`/`AMENDED` receipt carrying `user_impact === impact` and a server-stamped v3 `gate:lower_impact` `MandateStamp` matching `(impact, expectedIssue ?? receipt.issue)`. */
export declare function hasValidLowerImpactStamp(receipt: GateReceipt, impact: GateUserImpact, expectedIssue?: string, opts?: {
    readonly directRootOnly?: boolean | undefined;
}): boolean;
/** Whether `receipt` is a `PASS`/`AMENDED` receipt carrying a server-stamped v3 `door:signoff` `MandateStamp` matching `(door, expectedIssue ?? receipt.issue)` (requiring direct human passkey root `id === root_id` by default). */
export declare function hasValidDoorSignoffStamp(receipt: GateReceipt, door: string, expectedIssue?: string, opts?: {
    readonly directRootOnly?: boolean | undefined;
}): boolean;
/** Whether `receipt` is a `surface-lock` `AMENDED` receipt carrying a server-stamped v3 `surface:unlock` `MandateStamp` matching `(surface, expectedLedger ?? receipt.issue)` (requiring direct human passkey root `id === root_id` by default). */
export declare function hasValidSurfaceUnlockStamp(receipt: GateReceipt, surface: string, expectedLedger?: string, opts?: {
    readonly directRootOnly?: boolean | undefined;
}): boolean;
/** A structured listing row whose `createdAt` parsed to UTC epoch ms/ns and whose payload decoded as a receipt. */
export interface DecodedListedReceipt {
    readonly receipt: GateReceipt;
    readonly version: "v1" | "v2";
    readonly at: string;
    readonly atMs: number;
    readonly atNs: bigint;
    readonly id: string;
}
/** Sanitize an untrusted comment id before embedding it in a diagnostic line (strips control chars, caps at 128 chars). */
export declare const safeCommentId: (id: string) => string;
/**
 * Build the fail-closed `gate-contract-mismatch` failure for an undecodable structured receipt
 * row in a listing, distinguishing unknown `gate-receipt@*` schema versions from malformed
 * records without echoing raw untrusted payload text.
 */
export declare function describeUndecodableReceipt(row: {
    readonly id: string;
    readonly version: "v1" | "v2";
    readonly payload: unknown;
}, issue: string): ContractFailure;
/**
 * Decode one structured receipt listing row, failing closed (`gate-contract-mismatch`) on an
 * unparseable `createdAt` timestamp, an unknown receipt schema version, or a malformed payload.
 */
export declare function decodeListedReceipt(row: {
    readonly id: string;
    readonly createdAt: string;
    readonly version: "v1" | "v2";
    readonly payload: unknown;
}, issue: string): Outcome<DecodedListedReceipt>;
