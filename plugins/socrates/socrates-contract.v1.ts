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

export const SOCRATES_CONTRACT_VERSION = "1.0.0" as const;
export const SOCRATES_SUBMIT_PATH = "/v1/socrates/submit" as const;

export const SOCRATES_TITLE_MAX_LENGTH = 200;
export const SOCRATES_STATEMENT_MAX_LENGTH = 4_000;
export const SOCRATES_SOURCE_MAX_LENGTH = 2_048;
export const SOCRATES_PROJECT_MAX_LENGTH = 255;
export const SOCRATES_SCOPE_MAX_LENGTH = 200;
export const SOCRATES_SECTION_MAX_LENGTH = 200;
export const SOCRATES_EVIDENCE_SUMMARY_MAX_LENGTH = 2_048;
export const SOCRATES_ID_MAX_LENGTH = 200;
export const SOCRATES_KEY_MAX_LENGTH = 64;
export const SOCRATES_OVERRIDE_REASON_MAX_LENGTH = 200;
export const SOCRATES_HYPOTHESIS_MAX_LENGTH = 1_000;
export const SOCRATES_EVIDENCE_MAX_LENGTH = 20_000;
/** The evidence entries one unfit submit carries. */
export const SOCRATES_UNFIT_EVIDENCE_MAX_ENTRIES = 5;

export const SOCRATES_CANDIDATE_KINDS = ["decision", "practice", "prd", "conflict"] as const;
export const SocratesCandidateKind = Schema.Literals(SOCRATES_CANDIDATE_KINDS);

export const SOCRATES_DOC_KINDS = ["one_pager", "lbd", "ka", "retro", "canon", "practices"] as const;
export const SocratesDocKind = Schema.Literals(SOCRATES_DOC_KINDS);
export type SocratesDocKind = typeof SocratesDocKind.Type;

/** The problem+json `type` prefix the gateway's errors carry. */
export const PROBLEM_TYPE_PREFIX = "urn:hera:error:";

/** A string of at most `max` characters. */
export const upTo = (max: number) => Schema.String.check(Schema.isMaxLength(max, { expected: `must be at most ${max} characters` }));
const nonEmpty = (max: number) => Schema.String.check(Schema.isMinLength(1, { expected: "must be at least 1 character" }), Schema.isMaxLength(max, { expected: `must be at most ${max} characters` }));

/** An object that refuses a key it does not name, wherever it is nested. `Schema.Struct` drops one, and the strict decoders are strict about the whole document. */
export function closedStruct<const F extends Schema.Struct.Fields>(fields: F): Schema.Struct<F> {
  const named = new Set(Object.keys(fields));
  return Schema.StructWithRest(Schema.Struct(fields), [Schema.Record(Schema.String, Schema.Unknown)]).check(
    Schema.makeFilter((o: object) => Object.keys(o).every((k) => named.has(k)), { expected: `must hold no key but ${[...named].join(", ")}` }),
  ) as unknown as Schema.Struct<F>;
}

/** A map whose every key is a `SocratesKey`. The rule is a filter on the whole map: `Schema.Record` drops an entry whose key fails its key schema. */
export const keyed = <S extends Schema.Top>(value: S) =>
  Schema.Record(Schema.String, value).check(Schema.makeFilter((o: object) => Object.keys(o).every((k) => isSocratesKey(k)), { expected: "must have snake_case keys" }));

export const nonBlank = (max: number) =>
  nonEmpty(max).check(Schema.makeFilter((s) => s.trim().length > 0, { expected: "must not be blank" }));

/** One line to the renderer too: `renderDecision` refuses the Unicode line separators as well as CR and LF. */
const SINGLE_LINE = /^[^\r\n\u2028\u2029]*$/;

export const oneLine = (max: number) =>
  nonEmpty(max).check(Schema.isPattern(SINGLE_LINE, { expected: "must be a single line" })).check(Schema.makeFilter((s) => s.trim().length > 0, { expected: "must not be blank" }));

export const Url = upTo(SOCRATES_SOURCE_MAX_LENGTH).check(Schema.isPattern(/^https?:\/\/[^\s\u0000-\u001f\u007f-\u009f\\`/?#]+[^\s\u0000-\u001f\u007f-\u009f\\`]*$/u, { expected: "must be an absolute http(s) URL" }));

/** The version a team Canon write sends, so a server that predates team Canons refuses it instead of storing it as the org Canon. */
export const SOCRATES_TEAM_CANON_VERSION = "1.1.0" as const;

/** A request or reply carries either version; only a team Canon write sends the newer one. */
export const Version = Schema.Literals([SOCRATES_CONTRACT_VERSION, SOCRATES_TEAM_CANON_VERSION]);

export const SocratesEvidenceKind = Schema.Literals(["code", "doc", "session_utterance"]);
export const SocratesCandidateState = Schema.Literals(["pending", "filed", "needs_input", "resolved", "rejected"]);
export const SocratesEvidenceContent = nonBlank(SOCRATES_EVIDENCE_MAX_LENGTH);
/** Where a fragment came from: an absolute http(s) URL, or `repo@sha:path#L<n>[-L<m>]`. */
export const SocratesProvenance = upTo(SOCRATES_SOURCE_MAX_LENGTH).check(Schema.isPattern(/^(?:https?:\/\/[^\s\u0000-\u001f\u007f-\u009f\\`/?#]+[^\s\u0000-\u001f\u007f-\u009f\\`]*|[A-Za-z0-9._/-]+@[0-9a-f]{7,40}:[^\s\u0000-\u001f\u007f-\u009f\\`#]+#L[1-9][0-9]*(?:-L?[1-9][0-9]*)?)$/u, { expected: "must be an http(s) URL or repo@sha:path#L<n>" }));

export const SocratesCandidate = Schema.Struct({
  kind: SocratesCandidateKind,
  title: nonBlank(SOCRATES_TITLE_MAX_LENGTH),
  statement: nonBlank(SOCRATES_STATEMENT_MAX_LENGTH),
  source: Url,
  project: Schema.optional(nonBlank(SOCRATES_PROJECT_MAX_LENGTH)),
  scope: Schema.optional(oneLine(SOCRATES_SCOPE_MAX_LENGTH)),
  section: Schema.optional(oneLine(SOCRATES_SECTION_MAX_LENGTH)),
  evidence: Schema.optional(oneLine(SOCRATES_EVIDENCE_SUMMARY_MAX_LENGTH)),
  target: Schema.optional(SocratesDocKind),
});
export type SocratesCandidate = typeof SocratesCandidate.Type;

// --- rubric answers, overrides and the repo policy layer ---------------------
// Shared by classify (socrates-contract.v1.verbs.ts) and the stamp a submit carries.

const SNAKE_CASE = /^[a-z][a-z0-9_]*$/;
const isSocratesKey = (k: string): boolean => k.length <= SOCRATES_KEY_MAX_LENGTH && SNAKE_CASE.test(k);
export const SocratesKey = upTo(SOCRATES_KEY_MAX_LENGTH).check(Schema.isPattern(SNAKE_CASE, { expected: "must be a snake_case key" }));
/** Published answers are kebab-case; `_` stays legal so every value `SocratesKey` accepted still decodes. */
export const SocratesAnswer = upTo(SOCRATES_KEY_MAX_LENGTH).check(Schema.isPattern(/^[a-z][a-z0-9_-]*$/, { expected: "must be a lowercase rubric answer" }));
export const SocratesRubricVersion = Schema.String.check(Schema.isPattern(/^rubric@v[1-9][0-9]*$/, { expected: "must be rubric@v<N>" }));
export const SocratesPolicyHash = Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/, { expected: "must be a lowercase sha256 hex" }));
export const SocratesNonNegativeNumber = Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0));
export const SocratesVerdict = Schema.Literals(["pass", "fail", "escalate"]);
export const SocratesOneLine = oneLine(SOCRATES_OVERRIDE_REASON_MAX_LENGTH);

export const uniqueGates = (items: readonly { gate: string }[]) => new Set(items.map((i) => i.gate)).size === items.length;

export const SocratesOverride = Schema.Struct({ gate: SocratesKey, reason: SocratesOneLine });

/** Each rubric gate key mapped to its answer; the question set belongs to the rubric version. */
export const SocratesRubricAnswers = keyed(SocratesAnswer).check(Schema.makeFilter((a) => Object.keys(a).length > 0, { expected: "needs at least one rubric answer" }));
/** At least one override, one per gate. */
export const SocratesOverrides = Schema.Array(SocratesOverride).check(Schema.isMinLength(1, { expected: "at least 1 entry" })).check(Schema.makeFilter(uniqueGates, { expected: "one override per gate" }));

/**
 * A repo's stricter-only layer over the org policy, from its `eris.yaml`
 * `socrates.policy`: turn a hard gate on, raise the threshold, pin auto-resolve
 * off. Any other key, at either level, is refused. Whether the threshold is at
 * least the org's, and whether a named question is a hard gate, needs the org
 * policy and the rubric: the merge decides those.
 */
export const SocratesRepoPolicy = closedStruct({
  gates: Schema.optional(keyed(closedStruct({ enabled: Schema.Literal(true) }))),
  threshold: Schema.optional(SocratesNonNegativeNumber),
  auto_resolve: Schema.optional(Schema.Literal(false)),
});
export type SocratesRepoPolicy = typeof SocratesRepoPolicy.Type;

/**
 * The stamp of a candidate eris scored: the inputs, never a verdict. The server
 * scores it again under the org's current policy.
 */
export const SocratesClassificationStamp = Schema.Struct({
  rubric_version: SocratesRubricVersion,
  policy_hash: SocratesPolicyHash,
  answers: SocratesRubricAnswers,
  overrides: Schema.optional(SocratesOverrides),
  repo_policy: Schema.optional(SocratesRepoPolicy),
});
export type SocratesClassificationStamp = typeof SocratesClassificationStamp.Type;

/**
 * The server's verdict on a stamped submit, under the org policy `policy_hash`
 * names now. `stamped_policy_hash` is present exactly when `reclassified` is:
 * the hash the client stamped.
 */
export const SocratesSubmitClassification = Schema.Struct({
  verdict: SocratesVerdict,
  rubric_version: SocratesRubricVersion,
  policy_hash: SocratesPolicyHash,
  reclassified: Schema.Boolean,
  stamped_policy_hash: Schema.optional(SocratesPolicyHash),
}).check(Schema.makeFilter((c) => c.reclassified === (c.stamped_policy_hash !== undefined) && c.stamped_policy_hash !== c.policy_hash, { expected: "stamped_policy_hash present exactly when reclassified, and different from policy_hash" }));
export type SocratesSubmitClassification = typeof SocratesSubmitClassification.Type;

/** One evidence fragment sent inline with an unfit submit: the fields of an evidence create request. */
export const SocratesUnfitEvidence = Schema.Struct({
  kind: SocratesEvidenceKind,
  provenance: SocratesProvenance,
  content: SocratesEvidenceContent,
});
export type SocratesUnfitEvidence = typeof SocratesUnfitEvidence.Type;

/** The evidence an unfit submit carries: at most five entries, possibly none. */
export const SocratesUnfitEvidenceList = Schema.Array(SocratesUnfitEvidence).check(Schema.isMaxLength(SOCRATES_UNFIT_EVIDENCE_MAX_ENTRIES, { expected: `at most ${SOCRATES_UNFIT_EVIDENCE_MAX_ENTRIES} entries` }));

/**
 * The other stamp of a decision or practice: the rubric's answers cannot express it, so it goes up
 * as a hypothesis plus evidence. It names the rubric version and the org policy hash eris measured
 * against, and carries no answers.
 */
export const SocratesUnfit = Schema.Struct({
  rubric_version: SocratesRubricVersion,
  policy_hash: SocratesPolicyHash,
  hypothesis: nonBlank(SOCRATES_HYPOTHESIS_MAX_LENGTH),
  evidence: SocratesUnfitEvidenceList,
});
export type SocratesUnfit = typeof SocratesUnfit.Type;

/**
 * `now`: file under today's review Epic straight away, which the server does for every submit.
 * `classification`: the stamp of a scored candidate; a `prd` or `conflict` is never scored, so it carries none.
 * `unfit`: the stamp of a candidate the rubric cannot express; `classification` and `unfit` are exclusive.
 */
export const SocratesSubmitRequest = Schema.Struct({
  schema_version: Version,
  candidate: SocratesCandidate,
  now: Schema.optional(Schema.Boolean),
  classification: Schema.optional(SocratesClassificationStamp),
  unfit: Schema.optional(SocratesUnfit),
}).check(Schema.makeFilter((r) => r.unfit === undefined || r.classification === undefined, { expected: "either unfit or classification, not both" }));
export type SocratesSubmitRequest = typeof SocratesSubmitRequest.Type;

/** When the review Epic's verbosity cap releases a held candidate, and why it is held; they ride together. */
export const SocratesHeldUntil = Schema.String.check(Schema.isPattern(/^\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/, { expected: "must be an ISO 8601 datetime with an offset" }));
export const SocratesHeldReason = Schema.Literal("verbosity_cap");

/**
 * `deduped` is true when the server already held this candidate and wrote nothing.
 * `held_until` and `held_reason` say the review Epic's verbosity cap holds the candidate until then.
 * `classification` answers a stamped submit with the server's verdict under the current policy.
 * `unfit` answers an unfit submit with the candidate's state; a receipt without it means the server did not read the field.
 */
export const SocratesSubmitReceipt = Schema.Struct({
  candidate_id: nonBlank(SOCRATES_ID_MAX_LENGTH),
  deduped: Schema.Boolean,
  classification: Schema.optional(SocratesSubmitClassification),
  unfit: Schema.optional(Schema.Struct({ state: SocratesCandidateState })),
  held_until: Schema.optional(SocratesHeldUntil),
  held_reason: Schema.optional(SocratesHeldReason),
  contract_version: Version,
});
export type SocratesSubmitReceipt = typeof SocratesSubmitReceipt.Type;

export const HalLink = Schema.Struct({ href: Url, title: Schema.optional(Schema.String) });

/**
 * The gateway's RFC 7807 error. The not-entitled 402 carries `_links.subscribe`; a
 * fragment refused because the org's evidence setting is off carries `_links.settings`.
 * An ambiguous Linear name (409 `linear_ref_ambiguous`) carries `kind` and `candidates`.
 */
export const SocratesProblem = Schema.Struct({
  type: Schema.String.check(Schema.isPattern(/^urn:hera:error:[a-z][a-z0-9_]*$/)),
  title: Schema.String,
  status: Schema.Int.check(Schema.isGreaterThanOrEqualTo(400)).check(Schema.isLessThanOrEqualTo(599)),
  detail: Schema.String,
  code: Schema.String,
  request_id: Schema.optional(Schema.String),
  retry_after: Schema.optional(Schema.Number),
  /** A 409 `linear_ref_ambiguous`: the kind of Linear object named and every object the name matched. */
  kind: Schema.optional(Schema.String),
  candidates: Schema.optional(Schema.Array(Schema.Struct({ id: Schema.String, name: Schema.String }))),
  _links: Schema.optional(Schema.Struct({ subscribe: Schema.optional(HalLink), settings: Schema.optional(HalLink) })),
});
export type SocratesProblem = typeof SocratesProblem.Type;

export const SocratesSubmitResponse = Schema.Union([SocratesSubmitReceipt, SocratesProblem]);
export type SocratesSubmitResponse = typeof SocratesSubmitResponse.Type;
