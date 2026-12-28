/**
 * The Socrates submit contract, v1: what `eris socrates submit` posts to
 * `POST /v1/socrates/submit` and the two shapes it accepts back.
 *
 * A vendored copy. The source of truth is the service's own contract, which this
 * public tree does not depend on; this copy mirrors it field for field. tests/fixtures/socrates-contract-v1.json
 * is the same golden file the source decodes, so a drift on either side fails
 * a suite until both agree.
 *
 * Invariants:
 *  - A response is a receipt or the gateway's problem+json error, nothing else:
 *    `SocratesSubmitResponse` is the only decoder the client reads a body with.
 *  - The tenant and the submitting actor come from the bearer token, never the
 *    payload. Unknown keys are stripped, except in a repo policy layer, which
 *    refuses one: a key a repo meant must never be dropped silently.
 *  - `kind` is a closed vocabulary; extending it is a change to this file and
 *    to the source contract.
 *  - Free text is bounded at the door: over-length is a validation failure,
 *    never a truncation.
 *  - A submit carries `classification` or `unfit`, never both, and an `unfit`
 *    holds at most `SOCRATES_UNFIT_EVIDENCE_MAX_ENTRIES` evidence entries. A
 *    receipt echoes `unfit` exactly when the server read it, so a client can
 *    tell a server that understood the field from one that stripped it.
 */
import * as Schema from "effect/Schema";
export declare const SOCRATES_CONTRACT_VERSION: "1.0.0";
export declare const SOCRATES_SUBMIT_PATH: "/v1/socrates/submit";
export declare const SOCRATES_TITLE_MAX_LENGTH = 200;
export declare const SOCRATES_STATEMENT_MAX_LENGTH = 4000;
export declare const SOCRATES_SOURCE_MAX_LENGTH = 2048;
export declare const SOCRATES_PROJECT_MAX_LENGTH = 255;
export declare const SOCRATES_SCOPE_MAX_LENGTH = 200;
export declare const SOCRATES_SECTION_MAX_LENGTH = 200;
export declare const SOCRATES_EVIDENCE_SUMMARY_MAX_LENGTH = 2048;
export declare const SOCRATES_ID_MAX_LENGTH = 200;
export declare const SOCRATES_KEY_MAX_LENGTH = 64;
export declare const SOCRATES_OVERRIDE_REASON_MAX_LENGTH = 200;
export declare const SOCRATES_HYPOTHESIS_MAX_LENGTH = 1000;
export declare const SOCRATES_EVIDENCE_MAX_LENGTH = 20000;
/** The evidence entries one unfit submit carries. */
export declare const SOCRATES_UNFIT_EVIDENCE_MAX_ENTRIES = 5;
export declare const SOCRATES_CANDIDATE_KINDS: readonly ["decision", "practice", "prd", "conflict"];
export declare const SocratesCandidateKind: Schema.Literals<readonly ["decision", "practice", "prd", "conflict"]>;
export declare const SOCRATES_DOC_KINDS: readonly ["one_pager", "lbd", "ka", "retro", "canon", "practices"];
export declare const SocratesDocKind: Schema.Literals<readonly ["one_pager", "lbd", "ka", "retro", "canon", "practices"]>;
export type SocratesDocKind = typeof SocratesDocKind.Type;
/** The problem+json `type` prefix the gateway's errors carry. */
export declare const PROBLEM_TYPE_PREFIX = "urn:hera:error:";
/** A string of at most `max` characters. */
export declare const upTo: (max: number) => Schema.String;
/** An object that refuses a key it does not name, wherever it is nested. `Schema.Struct` drops one, and the strict decoders are strict about the whole document. */
export declare function closedStruct<const F extends Schema.Struct.Fields>(fields: F): Schema.Struct<F>;
/** A map whose every key is a `SocratesKey`. The rule is a filter on the whole map: `Schema.Record` drops an entry whose key fails its key schema. */
export declare const keyed: <S extends Schema.Top>(value: S) => Schema.$Record<Schema.String, S>;
export declare const nonBlank: (max: number) => Schema.String;
export declare const oneLine: (max: number) => Schema.String;
export declare const Url: Schema.String;
/** The version a team Canon write sends, so a server that predates team Canons refuses it instead of storing it as the org Canon. */
export declare const SOCRATES_TEAM_CANON_VERSION: "1.1.0";
/** A request or reply carries either version; only a team Canon write sends the newer one. */
export declare const Version: Schema.Literals<readonly ["1.0.0", "1.1.0"]>;
export declare const SocratesEvidenceKind: Schema.Literals<readonly ["code", "doc", "session_utterance"]>;
export declare const SocratesCandidateState: Schema.Literals<readonly ["pending", "filed", "needs_input", "resolved", "rejected"]>;
export declare const SocratesEvidenceContent: Schema.String;
/** Where a fragment came from: an absolute http(s) URL, or `repo@sha:path#L<n>[-L<m>]`. */
export declare const SocratesProvenance: Schema.String;
export declare const SocratesCandidate: Schema.Struct<{
    readonly kind: Schema.Literals<readonly ["decision", "practice", "prd", "conflict"]>;
    readonly title: Schema.String;
    readonly statement: Schema.String;
    readonly source: Schema.String;
    readonly project: Schema.optional<Schema.String>;
    readonly scope: Schema.optional<Schema.String>;
    readonly section: Schema.optional<Schema.String>;
    readonly evidence: Schema.optional<Schema.String>;
    readonly target: Schema.optional<Schema.Literals<readonly ["one_pager", "lbd", "ka", "retro", "canon", "practices"]>>;
}>;
export type SocratesCandidate = typeof SocratesCandidate.Type;
export declare const SocratesKey: Schema.String;
/** Published answers are kebab-case; `_` stays legal so every value `SocratesKey` accepted still decodes. */
export declare const SocratesAnswer: Schema.String;
export declare const SocratesRubricVersion: Schema.String;
export declare const SocratesPolicyHash: Schema.String;
export declare const SocratesNonNegativeNumber: Schema.Finite;
export declare const SocratesVerdict: Schema.Literals<readonly ["pass", "fail", "escalate"]>;
export declare const SocratesOneLine: Schema.String;
export declare const uniqueGates: (items: readonly {
    gate: string;
}[]) => boolean;
export declare const SocratesOverride: Schema.Struct<{
    readonly gate: Schema.String;
    readonly reason: Schema.String;
}>;
/** Each rubric gate key mapped to its answer; the question set belongs to the rubric version. */
export declare const SocratesRubricAnswers: Schema.$Record<Schema.String, Schema.String>;
/** At least one override, one per gate. */
export declare const SocratesOverrides: Schema.$Array<Schema.Struct<{
    readonly gate: Schema.String;
    readonly reason: Schema.String;
}>>;
/**
 * A repo's stricter-only layer over the org policy, from its `eris.yaml`
 * `socrates.policy`: turn a hard gate on, raise the threshold, pin auto-resolve
 * off. Any other key, at either level, is refused. Whether the threshold is at
 * least the org's, and whether a named question is a hard gate, needs the org
 * policy and the rubric: the merge decides those.
 */
export declare const SocratesRepoPolicy: Schema.Struct<{
    readonly gates: Schema.optional<Schema.$Record<Schema.String, Schema.Struct<{
        readonly enabled: Schema.Literal<true>;
    }>>>;
    readonly threshold: Schema.optional<Schema.Finite>;
    readonly auto_resolve: Schema.optional<Schema.Literal<false>>;
}>;
export type SocratesRepoPolicy = typeof SocratesRepoPolicy.Type;
/**
 * The stamp of a candidate eris scored: the inputs, never a verdict. The server
 * scores it again under the org's current policy.
 */
export declare const SocratesClassificationStamp: Schema.Struct<{
    readonly rubric_version: Schema.String;
    readonly policy_hash: Schema.String;
    readonly answers: Schema.$Record<Schema.String, Schema.String>;
    readonly overrides: Schema.optional<Schema.$Array<Schema.Struct<{
        readonly gate: Schema.String;
        readonly reason: Schema.String;
    }>>>;
    readonly repo_policy: Schema.optional<Schema.Struct<{
        readonly gates: Schema.optional<Schema.$Record<Schema.String, Schema.Struct<{
            readonly enabled: Schema.Literal<true>;
        }>>>;
        readonly threshold: Schema.optional<Schema.Finite>;
        readonly auto_resolve: Schema.optional<Schema.Literal<false>>;
    }>>;
}>;
export type SocratesClassificationStamp = typeof SocratesClassificationStamp.Type;
/**
 * The server's verdict on a stamped submit, under the org policy `policy_hash`
 * names now. `stamped_policy_hash` is present exactly when `reclassified` is:
 * the hash the client stamped.
 */
export declare const SocratesSubmitClassification: Schema.Struct<{
    readonly verdict: Schema.Literals<readonly ["pass", "fail", "escalate"]>;
    readonly rubric_version: Schema.String;
    readonly policy_hash: Schema.String;
    readonly reclassified: Schema.Boolean;
    readonly stamped_policy_hash: Schema.optional<Schema.String>;
}>;
export type SocratesSubmitClassification = typeof SocratesSubmitClassification.Type;
/** One evidence fragment sent inline with an unfit submit: the fields of an evidence create request. */
export declare const SocratesUnfitEvidence: Schema.Struct<{
    readonly kind: Schema.Literals<readonly ["code", "doc", "session_utterance"]>;
    readonly provenance: Schema.String;
    readonly content: Schema.String;
}>;
export type SocratesUnfitEvidence = typeof SocratesUnfitEvidence.Type;
/** The evidence an unfit submit carries: at most five entries, possibly none. */
export declare const SocratesUnfitEvidenceList: Schema.$Array<Schema.Struct<{
    readonly kind: Schema.Literals<readonly ["code", "doc", "session_utterance"]>;
    readonly provenance: Schema.String;
    readonly content: Schema.String;
}>>;
/**
 * The other stamp of a decision or practice: the rubric's answers cannot express it, so it goes up
 * as a hypothesis plus evidence. It names the rubric version and the org policy hash eris measured
 * against, and carries no answers.
 */
export declare const SocratesUnfit: Schema.Struct<{
    readonly rubric_version: Schema.String;
    readonly policy_hash: Schema.String;
    readonly hypothesis: Schema.String;
    readonly evidence: Schema.$Array<Schema.Struct<{
        readonly kind: Schema.Literals<readonly ["code", "doc", "session_utterance"]>;
        readonly provenance: Schema.String;
        readonly content: Schema.String;
    }>>;
}>;
export type SocratesUnfit = typeof SocratesUnfit.Type;
/**
 * `now`: file under today's review Epic straight away, which the server does for every submit.
 * `classification`: the stamp of a scored candidate; a `prd` or `conflict` is never scored, so it carries none.
 * `unfit`: the stamp of a candidate the rubric cannot express; `classification` and `unfit` are exclusive.
 */
export declare const SocratesSubmitRequest: Schema.Struct<{
    readonly schema_version: Schema.Literals<readonly ["1.0.0", "1.1.0"]>;
    readonly candidate: Schema.Struct<{
        readonly kind: Schema.Literals<readonly ["decision", "practice", "prd", "conflict"]>;
        readonly title: Schema.String;
        readonly statement: Schema.String;
        readonly source: Schema.String;
        readonly project: Schema.optional<Schema.String>;
        readonly scope: Schema.optional<Schema.String>;
        readonly section: Schema.optional<Schema.String>;
        readonly evidence: Schema.optional<Schema.String>;
        readonly target: Schema.optional<Schema.Literals<readonly ["one_pager", "lbd", "ka", "retro", "canon", "practices"]>>;
    }>;
    readonly now: Schema.optional<Schema.Boolean>;
    readonly classification: Schema.optional<Schema.Struct<{
        readonly rubric_version: Schema.String;
        readonly policy_hash: Schema.String;
        readonly answers: Schema.$Record<Schema.String, Schema.String>;
        readonly overrides: Schema.optional<Schema.$Array<Schema.Struct<{
            readonly gate: Schema.String;
            readonly reason: Schema.String;
        }>>>;
        readonly repo_policy: Schema.optional<Schema.Struct<{
            readonly gates: Schema.optional<Schema.$Record<Schema.String, Schema.Struct<{
                readonly enabled: Schema.Literal<true>;
            }>>>;
            readonly threshold: Schema.optional<Schema.Finite>;
            readonly auto_resolve: Schema.optional<Schema.Literal<false>>;
        }>>;
    }>>;
    readonly unfit: Schema.optional<Schema.Struct<{
        readonly rubric_version: Schema.String;
        readonly policy_hash: Schema.String;
        readonly hypothesis: Schema.String;
        readonly evidence: Schema.$Array<Schema.Struct<{
            readonly kind: Schema.Literals<readonly ["code", "doc", "session_utterance"]>;
            readonly provenance: Schema.String;
            readonly content: Schema.String;
        }>>;
    }>>;
}>;
export type SocratesSubmitRequest = typeof SocratesSubmitRequest.Type;
/** When the review Epic's verbosity cap releases a held candidate, and why it is held; they ride together. */
export declare const SocratesHeldUntil: Schema.String;
export declare const SocratesHeldReason: Schema.Literal<"verbosity_cap">;
/**
 * `deduped` is true when the server already held this candidate and wrote nothing.
 * `held_until` and `held_reason` say the review Epic's verbosity cap holds the candidate until then.
 * `classification` answers a stamped submit with the server's verdict under the current policy.
 * `unfit` answers an unfit submit with the candidate's state; a receipt without it means the server did not read the field.
 */
export declare const SocratesSubmitReceipt: Schema.Struct<{
    readonly candidate_id: Schema.String;
    readonly deduped: Schema.Boolean;
    readonly classification: Schema.optional<Schema.Struct<{
        readonly verdict: Schema.Literals<readonly ["pass", "fail", "escalate"]>;
        readonly rubric_version: Schema.String;
        readonly policy_hash: Schema.String;
        readonly reclassified: Schema.Boolean;
        readonly stamped_policy_hash: Schema.optional<Schema.String>;
    }>>;
    readonly unfit: Schema.optional<Schema.Struct<{
        readonly state: Schema.Literals<readonly ["pending", "filed", "needs_input", "resolved", "rejected"]>;
    }>>;
    readonly held_until: Schema.optional<Schema.String>;
    readonly held_reason: Schema.optional<Schema.Literal<"verbosity_cap">>;
    readonly contract_version: Schema.Literals<readonly ["1.0.0", "1.1.0"]>;
}>;
export type SocratesSubmitReceipt = typeof SocratesSubmitReceipt.Type;
export declare const HalLink: Schema.Struct<{
    readonly href: Schema.String;
    readonly title: Schema.optional<Schema.String>;
}>;
/**
 * The gateway's RFC 7807 error. The not-entitled 402 carries `_links.subscribe`; a
 * fragment refused because the org's evidence setting is off carries `_links.settings`.
 * An ambiguous Linear name (409 `linear_ref_ambiguous`) carries `kind` and `candidates`.
 */
export declare const SocratesProblem: Schema.Struct<{
    readonly type: Schema.String;
    readonly title: Schema.String;
    readonly status: Schema.Int;
    readonly detail: Schema.String;
    readonly code: Schema.String;
    readonly request_id: Schema.optional<Schema.String>;
    readonly retry_after: Schema.optional<Schema.Number>;
    /** A 409 `linear_ref_ambiguous`: the kind of Linear object named and every object the name matched. */
    readonly kind: Schema.optional<Schema.String>;
    readonly candidates: Schema.optional<Schema.$Array<Schema.Struct<{
        readonly id: Schema.String;
        readonly name: Schema.String;
    }>>>;
    readonly _links: Schema.optional<Schema.Struct<{
        readonly subscribe: Schema.optional<Schema.Struct<{
            readonly href: Schema.String;
            readonly title: Schema.optional<Schema.String>;
        }>>;
        readonly settings: Schema.optional<Schema.Struct<{
            readonly href: Schema.String;
            readonly title: Schema.optional<Schema.String>;
        }>>;
    }>>;
}>;
export type SocratesProblem = typeof SocratesProblem.Type;
export declare const SocratesSubmitResponse: Schema.Union<readonly [Schema.Struct<{
    readonly candidate_id: Schema.String;
    readonly deduped: Schema.Boolean;
    readonly classification: Schema.optional<Schema.Struct<{
        readonly verdict: Schema.Literals<readonly ["pass", "fail", "escalate"]>;
        readonly rubric_version: Schema.String;
        readonly policy_hash: Schema.String;
        readonly reclassified: Schema.Boolean;
        readonly stamped_policy_hash: Schema.optional<Schema.String>;
    }>>;
    readonly unfit: Schema.optional<Schema.Struct<{
        readonly state: Schema.Literals<readonly ["pending", "filed", "needs_input", "resolved", "rejected"]>;
    }>>;
    readonly held_until: Schema.optional<Schema.String>;
    readonly held_reason: Schema.optional<Schema.Literal<"verbosity_cap">>;
    readonly contract_version: Schema.Literals<readonly ["1.0.0", "1.1.0"]>;
}>, Schema.Struct<{
    readonly type: Schema.String;
    readonly title: Schema.String;
    readonly status: Schema.Int;
    readonly detail: Schema.String;
    readonly code: Schema.String;
    readonly request_id: Schema.optional<Schema.String>;
    readonly retry_after: Schema.optional<Schema.Number>;
    /** A 409 `linear_ref_ambiguous`: the kind of Linear object named and every object the name matched. */
    readonly kind: Schema.optional<Schema.String>;
    readonly candidates: Schema.optional<Schema.$Array<Schema.Struct<{
        readonly id: Schema.String;
        readonly name: Schema.String;
    }>>>;
    readonly _links: Schema.optional<Schema.Struct<{
        readonly subscribe: Schema.optional<Schema.Struct<{
            readonly href: Schema.String;
            readonly title: Schema.optional<Schema.String>;
        }>>;
        readonly settings: Schema.optional<Schema.Struct<{
            readonly href: Schema.String;
            readonly title: Schema.optional<Schema.String>;
        }>>;
    }>>;
}>]>;
export type SocratesSubmitResponse = typeof SocratesSubmitResponse.Type;
