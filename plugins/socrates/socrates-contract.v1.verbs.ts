/**
 * The Socrates contract v1 beyond submit: classify, policy, evidence, consult,
 * resolve and status. Each route's request (where it takes one) and its response,
 * which decodes as the body or the gateway's problem+json error, nothing else.
 *
 * A vendored copy, like socrates-contract.v1.ts, decoding the same golden file
 * (tests/fixtures/socrates-contract-v1.json, `messages.<route>`).
 *
 * Invariants:
 *  - Every response is a two-member union: body | `SocratesProblem`.
 *  - A failed gate says why. An override link names a hard gate that failed, at
 *    most once, and a `pass` offers none. An override reason is one line.
 *  - Rubric answers map a `snake_case` gate key to the answer as the rubric
 *    spells it (kebab-case): the questions belong to the rubric version, not to
 *    this file.
 *  - IDs are opaque bounded strings. The policy hash names a policy, never an entry.
 */

import * as Schema from "effect/Schema";
import {
  SocratesAnswer as Answer,
  SocratesCandidate,
  SocratesCandidateState,
  SocratesDocKind,
  SocratesHeldReason,
  SocratesHeldUntil,
  SocratesEvidenceContent as EvidenceContent,
  SocratesEvidenceKind,
  SocratesKey as Key,
  SocratesNonNegativeNumber as NonNegativeNumber,
  SocratesOverrides,
  SocratesPolicyHash as PolicyHash,
  SocratesProblem,
  SocratesProvenance as Provenance,
  SocratesRepoPolicy,
  SocratesRubricAnswers,
  SocratesRubricVersion as RubricVersion,
  SocratesVerdict,
  SOCRATES_STATEMENT_MAX_LENGTH,
  SOCRATES_SUBMIT_PATH,
  SOCRATES_KEY_MAX_LENGTH,
  SOCRATES_TITLE_MAX_LENGTH,
  uniqueGates,
  Url,
  Version,
  keyed,
  nonBlank,
  upTo,
} from "./socrates-contract.v1";

export { SocratesDocKind, SocratesOverride } from "./socrates-contract.v1";

/** Every route, so a verb never spells a path or method by hand. */
export const SOCRATES_ROUTES = {
  submit: { method: "POST", path: SOCRATES_SUBMIT_PATH },
  classify: { method: "POST", path: "/v1/socrates/classify" },
  policy: { method: "GET", path: "/v1/socrates/policy" },
  evidence_create: { method: "POST", path: "/v1/socrates/evidence" },
  evidence_get: { method: "GET", path: "/v1/socrates/evidence/{fragment_id}" },
  consult: { method: "GET", path: "/v1/socrates/consult" },
  resolve: { method: "POST", path: "/v1/socrates/resolve" },
  resolve_pending: { method: "POST", path: "/v1/socrates/resolve/pending" },
  status: { method: "GET", path: "/v1/socrates/status" },
  settings_team: { method: "PUT", path: "/v1/socrates/settings/team" },
  settings: { method: "GET", path: "/v1/socrates/settings" },
  settings_policy: { method: "PUT", path: "/v1/socrates/settings/policy" },
  settings_canon: { method: "PUT", path: "/v1/socrates/settings/canon" },
  settings_doc: { method: "PUT", path: "/v1/socrates/settings/doc" },
  settings_enrolment: { method: "PUT", path: "/v1/socrates/settings/enrolment" },
  settings_projects: { method: "GET", path: "/v1/socrates/settings/projects" },
  dream: { method: "POST", path: "/v1/socrates/dream" },
  dream_get: { method: "GET", path: "/v1/socrates/dream/{run_id}" },
} as const;

export const SOCRATES_GATE_REASON_MAX_LENGTH = 500;
export const SOCRATES_DOC_TITLE_MAX_LENGTH = 500;
export const SOCRATES_DOC_MAX_LENGTH = 1_000_000;
export const SOCRATES_ID_MAX_LENGTH = 200;
export const SOCRATES_PROJECT_MAX_LENGTH = 255;

export const SocratesGateKind = Schema.Literals(["hard", "soft"]);
export const SocratesGateOutcome = Schema.Literals(["pass", "fail", "off", "overridden"]);
export const SocratesVerbosity = Schema.Literals(["spine", "load_bearing", "considered", "chatty", "everything"]);
export const SocratesEscalation = Schema.Literals(["off", "evidence", "connected_repos"]);
export const SocratesReporting = Schema.Literals(["pulse", "epic_comment", "none"]);
export const SocratesResolveOutcome = Schema.Literals(["resolved", "queued"]);

export const IsoDatetime = Schema.String.check(Schema.isPattern(/^\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/u, { expected: "must be an ISO 8601 datetime with an offset" }));
const Id = nonBlank(SOCRATES_ID_MAX_LENGTH);
export const ProjectHint = nonBlank(SOCRATES_PROJECT_MAX_LENGTH);
const LinearScope = nonBlank(SOCRATES_KEY_MAX_LENGTH);
const NonNegativeInt = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

// --- classify ---------------------------------------------------------------

export const SocratesClassifyRequest = Schema.Struct({
  schema_version: Version,
  rubric_version: RubricVersion,
  candidate: SocratesCandidate,
  answers: SocratesRubricAnswers,
  overrides: Schema.optional(SocratesOverrides),
  repo_policy: Schema.optional(SocratesRepoPolicy),
});
export type SocratesClassifyRequest = typeof SocratesClassifyRequest.Type;

export const SocratesGateResult = Schema.Struct({ gate: Key, kind: SocratesGateKind, outcome: SocratesGateOutcome, reason: Schema.optional(nonBlank(SOCRATES_GATE_REASON_MAX_LENGTH)) }).check(Schema.makeFilter((g) => g.outcome !== "fail" || g.reason !== undefined, { expected: "a failed gate carries a reason" }));

export const SocratesOverrideLink = Schema.Struct({ href: Url, method: Schema.Literal("POST"), gate: Key, title: Schema.optional(Schema.String) });

export const SocratesClassifyResult = Schema.Struct({
  verdict: SocratesVerdict,
  rubric_version: RubricVersion,
  policy_hash: PolicyHash,
  score: NonNegativeNumber,
  threshold: NonNegativeNumber,
  gates: Schema.Array(SocratesGateResult).check(Schema.isMinLength(1, { expected: "at least 1 entry" })),
  meta: Schema.Struct({ _links: Schema.Struct({ override: Schema.optional(Schema.Array(SocratesOverrideLink)) }) }),
  contract_version: Version,
}).check(Schema.makeFilter((r) => {
    const links = r.meta._links.override ?? [];
    if (r.verdict === "pass") return links.length === 0;
    const failedHard = new Set(r.gates.filter((g) => g.kind === "hard" && g.outcome === "fail").map((g) => g.gate));
    return links.every((l) => failedHard.has(l.gate)) && uniqueGates(links);
  }, { expected: "override links name failed hard gates, and a pass offers none" }));
export type SocratesClassifyResult = typeof SocratesClassifyResult.Type;

export const SocratesClassifyResponse = Schema.Union([SocratesClassifyResult, SocratesProblem]);

// --- policy -----------------------------------------------------------------

export const SocratesPolicy = Schema.Struct({
  gates: keyed(Schema.Struct({ enabled: Schema.Boolean, weight: NonNegativeNumber })),
  threshold: NonNegativeNumber,
  verbosity: SocratesVerbosity,
  escalation: SocratesEscalation,
  auto_resolve: Schema.Boolean,
  reporting: SocratesReporting,
});

export const SocratesPolicyResult = Schema.Struct({ rubric_version: RubricVersion, policy_hash: PolicyHash, policy: SocratesPolicy, contract_version: Version });
export type SocratesPolicyResult = typeof SocratesPolicyResult.Type;

export const SocratesPolicyResponse = Schema.Union([SocratesPolicyResult, SocratesProblem]);

// --- evidence ---------------------------------------------------------------

export const SocratesEvidenceCreateRequest = Schema.Struct({
  schema_version: Version,
  candidate_id: Schema.optional(Id),
  kind: SocratesEvidenceKind,
  provenance: Provenance,
  content: EvidenceContent,
});
export type SocratesEvidenceCreateRequest = typeof SocratesEvidenceCreateRequest.Type;

export const SocratesEvidenceReceipt = Schema.Struct({ fragment_id: Id, candidate_id: Schema.optional(Id), expires_at: IsoDatetime, contract_version: Version });
export const SocratesEvidenceCreateResponse = Schema.Union([SocratesEvidenceReceipt, SocratesProblem]);

export const SocratesEvidenceGetRequest = Schema.Struct({ fragment_id: Id });

export const SocratesEvidenceFragment = Schema.Struct({
  fragment_id: Id,
  candidate_id: Schema.optional(Id),
  kind: SocratesEvidenceKind,
  provenance: Provenance,
  content: EvidenceContent,
  created_at: IsoDatetime,
  expires_at: IsoDatetime,
  contract_version: Version,
});
export const SocratesEvidenceGetResponse = Schema.Union([SocratesEvidenceFragment, SocratesProblem]);

// --- consult ----------------------------------------------------------------

/** Canon only: `effective` is the project's (or named team's) Canon then the org Canon; `team` or `org` reads one tier. */
export const SocratesCanonScope = Schema.Literals(["effective", "team", "org"]);
export type SocratesCanonScope = typeof SocratesCanonScope.Type;

export const SocratesCanonTier = Schema.Literals(["team", "org"]);

/** A Linear team's key or id, sent as typed. */
const TeamHint = nonBlank(SOCRATES_ID_MAX_LENGTH);

export const SocratesConsultRequest = Schema.Struct({
  doc: SocratesDocKind,
  project: Schema.optional(ProjectHint),
  scope: Schema.optional(SocratesCanonScope),
  team: Schema.optional(TeamHint),
});

/** One Canon a tiered consult served, in the order its markdown holds them. */
export const SocratesConsultSource = Schema.Struct({ tier: SocratesCanonTier, team_key: Schema.optional(Id), title: nonBlank(SOCRATES_DOC_TITLE_MAX_LENGTH), url: Url });
export type SocratesConsultSource = typeof SocratesConsultSource.Type;

export const SocratesConsultResult = Schema.Struct({
  doc: SocratesDocKind,
  title: nonBlank(SOCRATES_DOC_TITLE_MAX_LENGTH),
  url: Url,
  markdown: upTo(SOCRATES_DOC_MAX_LENGTH),
  fetched_at: IsoDatetime,
  sources: Schema.optional(Schema.Array(SocratesConsultSource)),
  contract_version: Version,
});
export type SocratesConsultResult = typeof SocratesConsultResult.Type;
export const SocratesConsultResponse = Schema.Union([SocratesConsultResult, SocratesProblem]);

// --- resolve and status -----------------------------------------------------

/** The living docs an amendment may route a Done decision to. */
export const SOCRATES_AMEND_TARGETS = ["lbd", "ka", "practices"] as const;
/** At most one amendment per child one resolve reads (one page of an Epic's children). */
export const SOCRATES_RESOLVE_AMENDMENTS_MAX = 250;

/** What an amendment may change on a Done child: at least one of its title, statement or target. */
export const SocratesAmendmentFields = Schema.Struct({
  title: Schema.optional(nonBlank(SOCRATES_TITLE_MAX_LENGTH)),
  statement: Schema.optional(nonBlank(SOCRATES_STATEMENT_MAX_LENGTH)),
  target: Schema.optional(Schema.Literals(SOCRATES_AMEND_TARGETS)),
  source_comment: Schema.optional(Id),
});

/** An edit to one Done child before resolve writes it. It carries no verdict: the child's Linear
 *  state, set by a person, stays the only one. */
export const SocratesResolveAmendment = Schema.Struct({ ...SocratesAmendmentFields.fields, child: Id }).check(Schema.makeFilter((a) => a.title !== undefined || a.statement !== undefined || a.target !== undefined, { expected: "an amendment changes the title, the statement or the target" }));
export type SocratesResolveAmendment = typeof SocratesResolveAmendment.Type;

export const SocratesResolveRequest = Schema.Struct({
  schema_version: Version,
  epic: Id,
  amendments: Schema.optional(Schema.Array(SocratesResolveAmendment).check(Schema.isMaxLength(SOCRATES_RESOLVE_AMENDMENTS_MAX, { expected: `at most ${SOCRATES_RESOLVE_AMENDMENTS_MAX} entries` }))),
});

export const SocratesResolveReceipt = Schema.Struct({
  epic: Id,
  outcome: SocratesResolveOutcome,
  applied: Schema.Array(Id),
  carried_over: Schema.Array(Id),
  carry_over_epic: Schema.optional(Id),
  /** The applied children whose entry was written as amended. */
  amended: Schema.optional(Schema.Array(Id)),
  reporting: SocratesReporting,
  contract_version: Version,
});
export type SocratesResolveReceipt = typeof SocratesResolveReceipt.Type;
export const SocratesResolveResponse = Schema.Union([SocratesResolveReceipt, SocratesProblem]);

/** The bare resolve names no Epic: the server finds every closed one with no receipt. */
export const SocratesResolvePendingRequest = Schema.Struct({ schema_version: Version });

/** Why the server left an Epic alone; only `failed` is a failure the command exits non-zero on. */
export const SOCRATES_RESOLVE_SKIP_REASONS = ["open", "too_large", "settling", "not_found", "failed"] as const;
export const SocratesResolveSkipReason = Schema.Literals(SOCRATES_RESOLVE_SKIP_REASONS);
export type SocratesResolveSkipReason = typeof SocratesResolveSkipReason.Type;

export const SocratesResolveSkipped = Schema.Struct({ epic: Id, reason: SocratesResolveSkipReason });
export type SocratesResolveSkipped = typeof SocratesResolveSkipped.Type;

/** What one sweep did; `more` is true while closed Epics remain unexamined. */
export const SocratesResolvePendingResult = Schema.Struct({
  resolved: Schema.Array(SocratesResolveReceipt),
  skipped: Schema.Array(SocratesResolveSkipped),
  more: Schema.Boolean,
  contract_version: Version,
});
export const SocratesResolvePendingResponse = Schema.Union([SocratesResolvePendingResult, SocratesProblem]);

export const SocratesStatusRequest = Schema.Struct({ candidate_id: Schema.optional(Id) });

export const SocratesStatusResult = Schema.Struct({
  rubric_version: RubricVersion,
  policy_hash: PolicyHash,
  pending_candidates: NonNegativeInt,
  open_epics: Schema.Array(Schema.Struct({ epic: Id, project: ProjectHint, url: Url, open_children: NonNegativeInt })),
  candidate: Schema.optional(Schema.Struct({ candidate_id: Id, state: SocratesCandidateState, issue_url: Schema.optional(Url), held_until: Schema.optional(SocratesHeldUntil), held_reason: Schema.optional(SocratesHeldReason), doc_url: Schema.optional(Url), entry_id: Schema.optional(Id) })),
  contract_version: Version,
});
export type SocratesStatusResult = typeof SocratesStatusResult.Type;
export const SocratesStatusResponse = Schema.Union([SocratesStatusResult, SocratesProblem]);

// --- settings team ----------------------------------------------------------

/** `team` is a Linear team key, name or id, sent as typed and resolved by the server; `null` clears the override. */
export const SocratesSettingsTeamRequest = Schema.Struct({ schema_version: Version, project: Schema.optional(ProjectHint), team: Schema.NullOr(Id) });

const TeamRef = Schema.Struct({ id: Id, key: Id });
export const SocratesSettingsTeamReceipt = Schema.Struct({
  project: Id,
  override: Schema.NullOr(TeamRef),
  filing_team: Schema.Struct({ id: Id, key: Id, source: Schema.Literals(["override", "lead", "first"]) }),
  contract_version: Version,
});
export type SocratesSettingsTeamReceipt = typeof SocratesSettingsTeamReceipt.Type;
export const SocratesSettingsTeamResponse = Schema.Union([SocratesSettingsTeamReceipt, SocratesProblem]);

// --- settings read model and the policy and Canon writes -------------------

/** `rubric_version` must be the rubric the server scores with; `expected_version`, when sent, is the policy version the editor read. */
export const SocratesSettingsPolicyRequest = Schema.Struct({
  schema_version: Version,
  rubric_version: RubricVersion,
  policy: SocratesPolicy,
  expected_version: Schema.optional(NonNegativeInt),
});
export type SocratesSettingsPolicyRequest = typeof SocratesSettingsPolicyRequest.Type;

/** `doc` is a Linear document id; `null` clears the Canon doc. */
export const SocratesSettingsCanonRequest = Schema.Struct({ schema_version: Version, doc: Schema.NullOr(Id), expected_version: Schema.optional(NonNegativeInt), team: Schema.optional(TeamHint) });
export type SocratesSettingsCanonRequest = typeof SocratesSettingsCanonRequest.Type;

/** The per-project living-doc slots an admin can bind; Canon is the org's, bound by `settings canon`. */
export const SOCRATES_DOC_SLOTS = ["one_pager", "lbd", "ka", "retro", "practices"] as const;
export const SocratesDocSlot = Schema.Literals(SOCRATES_DOC_SLOTS);
export type SocratesDocSlot = typeof SocratesDocSlot.Type;

/** The `<KEY>` half of an entry ID, such as `PLAT`: upper-case letters and digits, at most 12, starting with a letter. */
export const SocratesEntryPrefix = Schema.String.check(Schema.isPattern(/^[A-Z][A-Z0-9]{0,11}$/u, { expected: "an entry-id key such as M or PLAT" }));

/** `doc_id` is a Linear document id; `null` clears the slot's binding. `project` is a project id or name, as `settings team` takes it. */
export const SocratesSettingsDocRequest = Schema.Struct({
  schema_version: Version,
  project: Schema.optional(ProjectHint),
  slot: SocratesDocSlot,
  doc_id: Schema.NullOr(Id),
  entry_prefix: Schema.optional(Schema.NullOr(SocratesEntryPrefix)),
});
export type SocratesSettingsDocRequest = typeof SocratesSettingsDocRequest.Type;

/** One project's living-doc binding as the server stores it. */
export const SocratesDocBinding = Schema.Struct({ project: Id, slot: SocratesDocSlot, doc_id: Id, entry_prefix: Schema.NullOr(SocratesEntryPrefix) });
export const SocratesSettingsDocReceipt = Schema.Struct({ project: Id, slot: SocratesDocSlot, binding: Schema.NullOr(SocratesDocBinding), contract_version: Version });
export type SocratesSettingsDocReceipt = typeof SocratesSettingsDocReceipt.Type;
export const SocratesSettingsDocResponse = Schema.Union([SocratesSettingsDocReceipt, SocratesProblem]);

/** `project` is a Linear project id or name, sent as typed and resolved by the server; `enrolled: false` removes it. */
export const SocratesSettingsEnrolmentRequest = Schema.Struct({ schema_version: Version, project: ProjectHint, enrolled: Schema.Boolean });
export type SocratesSettingsEnrolmentRequest = typeof SocratesSettingsEnrolmentRequest.Type;

/** The Linear id the project resolved to, and its enrolment state after the write. */
export const SocratesSettingsEnrolmentReceipt = Schema.Struct({
  project: Id,
  enrolled: Schema.Boolean,
  source: Schema.NullOr(Schema.Literals(["label", "stub"])),
  contract_version: Version,
});
export type SocratesSettingsEnrolmentReceipt = typeof SocratesSettingsEnrolmentReceipt.Type;
export const SocratesSettingsEnrolmentResponse = Schema.Union([SocratesSettingsEnrolmentReceipt, SocratesProblem]);

/** Every Linear project the app can read, and whether each is enrolled now and how (`null` when it is not). */
export const SocratesSettingsProjectsResult = Schema.Struct({
  projects: Schema.Array(Schema.Struct({
      id: Id,
      name: ProjectHint,
      url: Schema.NullOr(Url),
      enrolled: Schema.Boolean,
      source: Schema.NullOr(Schema.Literals(["label", "stub"])),
      readable: Schema.Boolean,
    })),
  contract_version: Version,
});
export type SocratesSettingsProjectsResult = typeof SocratesSettingsProjectsResult.Type;
export const SocratesSettingsProjectsResponse = Schema.Union([SocratesSettingsProjectsResult, SocratesProblem]);

/** What every settings write answers: the version it stored and the hash that version carries. */
export const SocratesSettingsReceipt = Schema.Struct({
  rubric_version: RubricVersion,
  policy_version: NonNegativeInt,
  policy_hash: PolicyHash,
  policy: SocratesPolicy,
  canon_doc_id: Schema.NullOr(Id),
  team_canon: Schema.optional(Schema.Struct({
    team: Schema.Struct({ id: Id, key: Id }),
    doc_id: Schema.NullOr(Id),
    url: Schema.optional(Url),
    pinned: Schema.optional(Schema.NullOr(Schema.Boolean)),
  })),
  contract_version: Version,
});
export type SocratesSettingsReceipt = typeof SocratesSettingsReceipt.Type;
export const SocratesSettingsWriteResponse = Schema.Union([SocratesSettingsReceipt, SocratesProblem]);

// --- settings detail and project teams --------------------------------------

/**
 * Two reads the gateway serves beside the v1 contract: their replies carry no `contract_version`, so
 * they are in neither `SOCRATES_ROUTES` nor the golden file.
 */
export const SOCRATES_READ_ROUTES = {
  settings_detail: { method: "GET", path: "/v1/socrates/settings/detail" },
  project_teams: { method: "GET", path: "/v1/socrates/projects/{project_id}/teams" },
} as const;

/** One open review Epic returned on `GET /v1/socrates/settings/detail` when the server supports auto-harmonize overview. */
export const SocratesOpenEpicItem = Schema.Struct({
  id: Id,
  identifier: nonBlank(64),
  url: Schema.NullOr(Url),
  project_id: Id,
  project_name: Schema.NullOr(nonBlank(200)),
  day: Schema.NullOr(nonBlank(32)),
  open_children: NonNegativeInt,
});
export type SocratesOpenEpicItem = typeof SocratesOpenEpicItem.Type;

/** One recently auto-harmonized entry returned on `GET /v1/socrates/settings/detail` for revert workflows. */
export const SocratesRecentAutoHarmonized = Schema.Struct({
  candidate_id: Id,
  entry_id: nonBlank(64),
  title: nonBlank(160),
  doc_url: Schema.NullOr(Url),
  project_id: Id,
  project_name: Schema.NullOr(nonBlank(200)),
  auto_harmonized_at: IsoDatetime,
});
export type SocratesRecentAutoHarmonized = typeof SocratesRecentAutoHarmonized.Type;

/** `labels.missing` is each `<team id>/<slot>` the last label run could not create; `policy_reset` is
 *  set while the stored policy does not fit the current rubric and defaults apply in its place. */
export const SocratesSettingsDetailResult = Schema.Struct({
  open_epics: NonNegativeInt,
  labels: Schema.Struct({ state: Schema.NullOr(Schema.Literals(["installed", "provisioned", "needs_labels", "uninstalled"])), missing: Schema.Array(Schema.String) }),
  projects: Schema.Array(Schema.Struct({ id: Id, override: Schema.NullOr(Schema.Struct({ id: Id })) })),
  unreadable_projects: Schema.Array(Id),
  policy_reset: Schema.NullOr(Schema.Struct({ stored_rubric_version: RubricVersion, current_rubric_version: RubricVersion })),
  open_epic_items: Schema.optionalKey(Schema.Array(SocratesOpenEpicItem)),
  recent_auto_harmonized: Schema.optionalKey(Schema.Array(SocratesRecentAutoHarmonized)),
});
export type SocratesSettingsDetailResult = typeof SocratesSettingsDetailResult.Type;
export const SocratesSettingsDetailResponse = Schema.Union([SocratesSettingsDetailResult, SocratesProblem]);

/** `project_id` is a Linear project's id or slug id, never its name. */
export const SocratesProjectTeamsRequest = Schema.Struct({ project_id: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{1,128}$/, { expected: "a Linear project id" })) });

export const SocratesProjectTeamsResult = Schema.Struct({
  teams: Schema.Array(TeamRef),
  filing_team: SocratesSettingsTeamReceipt.fields.filing_team,
});
export type SocratesProjectTeamsResult = typeof SocratesProjectTeamsResult.Type;
export const SocratesProjectTeamsResponse = Schema.Union([SocratesProjectTeamsResult, SocratesProblem]);

// --- project assets and the estate scope -------------------------------------

/** Two routes the gateway serves beside the v1 contract, so neither is in `SOCRATES_ROUTES` nor the golden file. */
export const SOCRATES_SCOPE_ROUTES = {
  settings_assets: { method: "PUT", path: "/v1/socrates/settings/assets" },
  scope: { method: "GET", path: "/v1/socrates/scope" },
} as const;

/** The most entries one asset list holds. */
export const SOCRATES_ASSETS_MAX = 50;

const isPublicUrl = (value: string): boolean => {
  if (!/^https:\/\/[\x21-\x7e]+$/.test(value) || !URL.canParse(value)) return false;
  const { username, password } = new URL(value);
  return username === "" && password === "";
};
const assetList = <S extends Schema.Codec<string, string>>(item: S) => Schema.Array(item).check(Schema.isMaxLength(SOCRATES_ASSETS_MAX, { expected: `must hold at most ${SOCRATES_ASSETS_MAX} entries` }));

const RepoSlug = upTo(140).check(Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/(?!\.{1,2}$)[\w.-]{1,100}$/, { expected: "must be a repo as owner/name, not a URL" }));
const PackageName = upTo(214).check(Schema.isPattern(/^(?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/, { expected: "must be a published package name" }));
const PublicUrl = upTo(500).check(Schema.makeFilter(isPublicUrl, { expected: "must be an https URL without credentials" }));
const SurfaceKind = Schema.String.check(Schema.isPattern(/^[a-z0-9][a-z0-9-]{0,63}$/, { expected: "must be a surface kind: lowercase letters, digits and hyphens, such as docs or mcp" }));

/** What an enrolled project owns outside Linear. */
export const SocratesProjectAssets = Schema.Struct({
  repos: assetList(RepoSlug),
  packages: assetList(PackageName),
  urls: assetList(PublicUrl),
  surfaces: assetList(SurfaceKind),
});
export type SocratesProjectAssets = typeof SocratesProjectAssets.Type;

/** A list left out keeps its stored value; one sent replaces it. `optionalKey`, not `optional`, so a refusal names the entry at fault. */
export const SocratesSettingsAssetsRequest = Schema.Struct({
  schema_version: Version,
  project: ProjectHint,
  repos: Schema.optionalKey(SocratesProjectAssets.fields.repos),
  packages: Schema.optionalKey(SocratesProjectAssets.fields.packages),
  urls: Schema.optionalKey(SocratesProjectAssets.fields.urls),
  surfaces: Schema.optionalKey(SocratesProjectAssets.fields.surfaces),
});

/** All four lists as stored after the write. */
export const SocratesSettingsAssetsReceipt = Schema.Struct({ project: Id, ...SocratesProjectAssets.fields, contract_version: Version });
export type SocratesSettingsAssetsReceipt = typeof SocratesSettingsAssetsReceipt.Type;
export const SocratesSettingsAssetsResponse = Schema.Union([SocratesSettingsAssetsReceipt, SocratesProblem]);

/** Over the Canon docs in force; absent when none is chosen. */
const CanonHash = Schema.optionalKey(Schema.String.check(Schema.isPattern(/^sha256:[0-9a-f]{64}$/, { expected: "must be a sha256 Canon hash" })));

/** Every actively enrolled project. `team_id` is absent until the server has read the project from Linear. */
export const SocratesScopeResult = Schema.Struct({
  canon_hash: CanonHash,
  projects: Schema.Array(Schema.Struct({ id: Id, name: ProjectHint, team_id: Schema.optionalKey(Id), ...SocratesProjectAssets.fields, canon_hash: CanonHash })),
  contract_version: Version,
});
export type SocratesScopeResult = typeof SocratesScopeResult.Type;
export const SocratesScopeResponse = Schema.Union([SocratesScopeResult, SocratesProblem]);

// --- auto-harmonize and revert ----------------------------------------------

/**
 * Three routes the gateway serves beside the v1 contract for opt-in exception-only auto-harmonize
 * and entry revert, so none is in `SOCRATES_ROUTES` nor the golden file. Owned by the hosted
 * Socrates service contract; this vendored copy mirrors its wire shapes and bounds.
 */
export const SOCRATES_HARMONIZE_ROUTES = {
  settings_harmonize: { method: "PUT", path: "/v1/socrates/settings/harmonize" },
  harmonize: { method: "POST", path: "/v1/socrates/harmonize" },
  revert: { method: "POST", path: "/v1/socrates/revert" },
} as const;

export const HARMONIZE_VETO_HOURS_MIN = 1;
export const HARMONIZE_VETO_HOURS_MAX = 168;
export const HARMONIZE_VETO_HOURS_DEFAULT = 24;
export const HARMONIZE_LIMIT_MAX = 50;
export const HARMONIZE_EPIC_MAX_LENGTH = 128;
export const HARMONIZE_ENTRY_ID_MAX_LENGTH = 64;
export const HARMONIZE_REVERT_REASON_MAX_LENGTH = 500;

const VetoWindowHours = Schema.Int.check(
  Schema.isBetween(
    { minimum: HARMONIZE_VETO_HOURS_MIN, maximum: HARMONIZE_VETO_HOURS_MAX },
    { expected: `must be an integer between ${HARMONIZE_VETO_HOURS_MIN} and ${HARMONIZE_VETO_HOURS_MAX}` },
  ),
);

const HarmonizeLimit = Schema.Int.check(
  Schema.isBetween(
    { minimum: 1, maximum: HARMONIZE_LIMIT_MAX },
    { expected: `must be an integer between 1 and ${HARMONIZE_LIMIT_MAX}` },
  ),
);

/** Per-org switches for end-condition durability rejection escalation channels. */
export const SocratesEndConditionEscalation = Schema.Struct({
  source_comment: Schema.Boolean,
  exception_card: Schema.Boolean,
  operator_ask: Schema.Boolean,
});
export type SocratesEndConditionEscalation = typeof SocratesEndConditionEscalation.Type;

/** Per-org auto-harmonize and end-condition escalation settings. */
export const SocratesHarmonizeSettings = Schema.Struct({
  auto_harmonize: Schema.Boolean,
  veto_window_hours: VetoWindowHours,
  end_condition_escalation: SocratesEndConditionEscalation,
});
export type SocratesHarmonizeSettings = typeof SocratesHarmonizeSettings.Type;

/** `PUT /v1/socrates/settings/harmonize` partial patch request; omitted keys keep stored values. */
export const SocratesSettingsHarmonizeRequest = Schema.Struct({
  schema_version: Version,
  auto_harmonize: Schema.optionalKey(Schema.Boolean),
  veto_window_hours: Schema.optionalKey(VetoWindowHours),
  end_condition_escalation: Schema.optionalKey(
    Schema.Struct({
      source_comment: Schema.optionalKey(Schema.Boolean),
      exception_card: Schema.optionalKey(Schema.Boolean),
      operator_ask: Schema.optionalKey(Schema.Boolean),
    }),
  ),
});
export type SocratesSettingsHarmonizeRequest = typeof SocratesSettingsHarmonizeRequest.Type;

/** `PUT /v1/socrates/settings/harmonize` response receipt. */
export const SocratesSettingsHarmonizeReceipt = Schema.Struct({
  harmonize: SocratesHarmonizeSettings,
  contract_version: Version,
});
export type SocratesSettingsHarmonizeReceipt = typeof SocratesSettingsHarmonizeReceipt.Type;
export const SocratesSettingsHarmonizeResponse = Schema.Union([SocratesSettingsHarmonizeReceipt, SocratesProblem]);

/** `POST /v1/socrates/harmonize` request body. */
export const SocratesHarmonizeRequest = Schema.Struct({
  schema_version: Version,
  epic: Schema.optionalKey(nonBlank(HARMONIZE_EPIC_MAX_LENGTH)),
  force: Schema.optionalKey(Schema.Boolean),
  filter_nfr_conflicts: Schema.optionalKey(Schema.Boolean),
  limit: Schema.optionalKey(HarmonizeLimit),
});
export type SocratesHarmonizeRequest = typeof SocratesHarmonizeRequest.Type;

/** One entry auto-applied during a harmonize run. */
export const SocratesHarmonizedEntry = Schema.Struct({
  candidate_id: Id,
  entry_id: nonBlank(HARMONIZE_ENTRY_ID_MAX_LENGTH),
  issue_identifier: Schema.NullOr(nonBlank(64)),
  doc_url: Schema.NullOr(Url),
});
export type SocratesHarmonizedEntry = typeof SocratesHarmonizedEntry.Type;

/** `POST /v1/socrates/harmonize` response body. */
export const SocratesHarmonizeResult = Schema.Struct({
  epics_scanned: NonNegativeInt,
  epics_closed: NonNegativeInt,
  zombie_epics_reconciled: NonNegativeInt,
  auto_applied: NonNegativeInt,
  human_applied: NonNegativeInt,
  human_rejected: NonNegativeInt,
  exceptions_carried: NonNegativeInt,
  judgements_queued: NonNegativeInt,
  nfr_checks_queued: NonNegativeInt,
  entries: Schema.Array(SocratesHarmonizedEntry),
  contract_version: Version,
});
export type SocratesHarmonizeResult = typeof SocratesHarmonizeResult.Type;
export const SocratesHarmonizeResponse = Schema.Union([SocratesHarmonizeResult, SocratesProblem]);

/** `POST /v1/socrates/revert` request body: requires either `candidate_id` or `entry_id`. */
export const SocratesRevertRequest = Schema.Struct({
  schema_version: Version,
  candidate_id: Schema.optionalKey(Id),
  entry_id: Schema.optionalKey(nonBlank(HARMONIZE_ENTRY_ID_MAX_LENGTH)),
  reason: Schema.optionalKey(nonBlank(HARMONIZE_REVERT_REASON_MAX_LENGTH)),
}).check(
  Schema.makeFilter((r) => r.candidate_id !== undefined || r.entry_id !== undefined, {
    expected: "either candidate_id or entry_id",
  }),
);
export type SocratesRevertRequest = typeof SocratesRevertRequest.Type;

export const SocratesRevertStatus = Schema.Literals(["reverted", "already_reverted"]);

/** `POST /v1/socrates/revert` response body. */
export const SocratesRevertResult = Schema.Struct({
  candidate_id: Id,
  entry_id: nonBlank(HARMONIZE_ENTRY_ID_MAX_LENGTH),
  doc_id: Id,
  doc_url: Schema.NullOr(Url),
  status: SocratesRevertStatus,
  contract_version: Version,
});
export type SocratesRevertResult = typeof SocratesRevertResult.Type;
export const SocratesRevertResponse = Schema.Union([SocratesRevertResult, SocratesProblem]);

const Rate = Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0)).check(Schema.isLessThanOrEqualTo(1));

export const SocratesSettingsResult = Schema.Struct({
  policy: Schema.Struct({
    rubric_version: RubricVersion,
    version: NonNegativeInt,
    source: Schema.Literals(["default", "org"]),
    policy_hash: PolicyHash,
    policy: SocratesPolicy,
    updated_at: Schema.NullOr(IsoDatetime),
  }),
  canon: Schema.Struct({
    doc_id: Schema.NullOr(Id),
    pinned: Schema.optional(Schema.NullOr(Schema.Boolean)),
    teams: Schema.optional(Schema.Array(Schema.Struct({ team: Schema.Struct({ id: Id, key: Id }), doc_id: Id, pinned: Schema.NullOr(Schema.Boolean), updated_at: IsoDatetime }))),
  }),
  enrolment: Schema.Struct({ projects: Schema.Array(Schema.Struct({ id: Id, name: Schema.NullOr(ProjectHint), source: Schema.Literals(["label", "stub"]), url: Schema.NullOr(Url) })) }),
  /** Every project living-doc binding an admin set; absent from a server that predates them. */
  docs: Schema.optional(Schema.Array(SocratesDocBinding)),
  health: Schema.Struct({
    install: Schema.Struct({ state: Schema.NullOr(Schema.Literals(["installed", "provisioned", "needs_labels", "uninstalled"])), missing_labels: Schema.Array(ProjectHint), checked_at: Schema.NullOr(IsoDatetime), scopes: Schema.optional(Schema.NullOr(Schema.Struct({ granted: Schema.Array(LinearScope), missing: Schema.Array(LinearScope) }))) }),
    webhook: Schema.Struct({ last_delivery_at: Schema.NullOr(IsoDatetime) }),
    reconcile: Schema.Struct({ last_at: Schema.NullOr(IsoDatetime), watermark: Schema.NullOr(IsoDatetime) }),
    stuck: Schema.Struct({ retrying_writes: NonNegativeInt, oldest_retrying_at: Schema.NullOr(IsoDatetime), refused_entries: NonNegativeInt }),
  }),
  usage: Schema.Struct({
    window_days: NonNegativeInt,
    entries: Schema.Struct({ total: NonNegativeInt, pending: NonNegativeInt, filed: NonNegativeInt, resolved: NonNegativeInt, rejected: NonNegativeInt, needs_input: NonNegativeInt }),
    accept_rate: Schema.NullOr(Rate),
    reject_rate: Schema.NullOr(Rate),
    classifications: Schema.Struct({ total: NonNegativeInt, passed: NonNegativeInt, failed: NonNegativeInt, overridden: NonNegativeInt, overrides: NonNegativeInt }),
  }),
  harmonize: Schema.optionalKey(SocratesHarmonizeSettings),
  contract_version: Version,
});
export type SocratesSettingsResult = typeof SocratesSettingsResult.Type;
export const SocratesSettingsResponse = Schema.Union([SocratesSettingsResult, SocratesProblem]);

// --- dream ------------------------------------------------------------------

const EntryHash = Schema.String.check(Schema.isPattern(/^[0-9a-f]{8}$/u, { expected: "8 lowercase hex characters" }));
export const SocratesDreamAction = Schema.Literals(["retire", "demote", "fold"]);

/** `dry_run` is required, so leaving it out never files. With `reset_tombstones` no audit runs. */
export const SocratesDreamRequest = Schema.Struct({
  schema_version: Version,
  dry_run: Schema.Boolean,
  team: Schema.optional(nonBlank(200)),
  reset_tombstones: Schema.optional(Schema.Boolean),
  hash: Schema.optional(EntryHash),
}).check(Schema.makeFilter((r) => r.hash === undefined || r.reset_tombstones === true, { expected: "reset_tombstones with hash" }));
export type SocratesDreamRequest = typeof SocratesDreamRequest.Type;

export const SocratesDreamGetRequest = Schema.Struct({ run_id: Id });

export const SocratesDreamProposal = Schema.Struct({
  action: SocratesDreamAction,
  entry: Id,
  entry_hash: EntryHash,
  doc: Schema.Struct({ tier: SocratesCanonTier, team_key: Schema.optional(Id), title: nonBlank(SOCRATES_DOC_TITLE_MAX_LENGTH), url: Url }),
  to: Schema.optional(Schema.Struct({ kind: Schema.Literals(["canon", "lbd"]), name: nonBlank(SOCRATES_DOC_TITLE_MAX_LENGTH) })),
  title: nonBlank(SOCRATES_TITLE_MAX_LENGTH),
  statement: nonBlank(SOCRATES_STATEMENT_MAX_LENGTH),
  reason: nonBlank(SOCRATES_STATEMENT_MAX_LENGTH),
  evidence: Schema.Array(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(500))).check(Schema.isMaxLength(10)),
  dormant: Schema.Boolean,
  candidate_id: Schema.optional(Id),
});

export const SocratesDreamResult = Schema.Struct({
  run_id: Schema.NullOr(Id),
  status: Schema.Literals(["running", "done", "failed", "reset"]),
  dry_run: Schema.Boolean,
  code: Schema.optional(Key),
  proposals: Schema.Array(SocratesDreamProposal).check(Schema.isMaxLength(100)),
  suppressed: Schema.Array(Schema.Struct({ action: SocratesDreamAction, entry: Id, entry_hash: EntryHash, cooldown_until: IsoDatetime })).check(Schema.isMaxLength(500)),
  tombstones_cleared: Schema.optional(NonNegativeInt),
  contract_version: Version,
});
export type SocratesDreamResult = typeof SocratesDreamResult.Type;
export const SocratesDreamResponse = Schema.Union([SocratesDreamResult, SocratesProblem]);
