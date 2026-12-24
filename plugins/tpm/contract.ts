/**
 * contract.ts — the TPM hygiene audit's typed seam: the snapshot a read adapter fills (Linear
 * containers, Socrates state, local repos), the finding a pure check returns, and the report the
 * audit prints. Every adapter (a signed-in gateway read, a local repo walk, an offline `--snapshot`
 * file) produces a `TpmAuditSnapshot`; every check reads only that.
 *
 * Invariants:
 *  - Input is `unknown` until `decodeTpmAuditSnapshot` accepts it. A snapshot that does not decode is
 *    never audited, so unreadable input can never print as "no findings".
 *  - Every array is bounded (`TPM_LIMITS`): a snapshot over a bound is refused, not truncated.
 *  - A catalogued check (`TPM_CHECKS`) carries exactly its family and bucket; any other id is a
 *    `starvation-<name>` execution finding in `tpm-apply`, or refused.
 *  - A report's `exit` is `tpmAuditExit` of its own findings, skipped legs and strictness.
 *  - Undeclared keys are dropped on decode, so a newer adapter's extra fields never break an older audit.
 */

import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { type DecodeFailure, decodeResult, ReviewMechanismSchema } from "eris/gates-contract";

/** The snapshot and report format this contract reads and writes. */
export const TPM_AUDIT_VERSION = "tpm-audit/v1";

/** Where a finding goes: fixed by the TPM, a harmonize nudge, or a decision for the operator. */
export const TPM_BUCKETS = ["tpm-apply", "operator-harmonize", "operator-decision"] as const;
export type TpmBucket = (typeof TPM_BUCKETS)[number];

export const TPM_FAMILIES = ["container", "pulse", "socrates", "review", "execution"] as const;
export type TpmFamily = (typeof TPM_FAMILIES)[number];

/** Each catalogued check, with the family and bucket its findings always carry. */
export const TPM_CHECKS = {
  "container-complete-unclosed": { family: "container", bucket: "operator-decision" },
  "container-status-work-mismatch": { family: "container", bucket: "tpm-apply" },
  "container-no-priority": { family: "container", bucket: "operator-decision" },
  "container-missing-metadata": { family: "container", bucket: "operator-decision" },
  "pulse-missing": { family: "pulse", bucket: "tpm-apply" },
  "pulse-stale": { family: "pulse", bucket: "tpm-apply" },
  "pulse-missing-after-transition": { family: "pulse", bucket: "tpm-apply" },
  "socrates-not-enrolled": { family: "socrates", bucket: "operator-decision" },
  "socrates-capture-missing": { family: "socrates", bucket: "tpm-apply" },
  "socrates-capture-silent": { family: "socrates", bucket: "tpm-apply" },
  "socrates-capture-suspect": { family: "socrates", bucket: "tpm-apply" },
  "socrates-capture-overfiled": { family: "socrates", bucket: "operator-harmonize" },
  "socrates-prd-unregistered": { family: "socrates", bucket: "tpm-apply" },
  "socrates-harmonize-owed": { family: "socrates", bucket: "operator-harmonize" },
  "socrates-epic-ready-to-resolve": { family: "socrates", bucket: "tpm-apply" },
  "socrates-candidates-stuck": { family: "socrates", bucket: "tpm-apply" },
  "socrates-graduation-pending": { family: "socrates", bucket: "operator-decision" },
  "review-gitattributes-missing": { family: "review", bucket: "tpm-apply" },
  "review-md-missing": { family: "review", bucket: "tpm-apply" },
  "review-md-drifted": { family: "review", bucket: "tpm-apply" },
  "review-criteria-gap": { family: "review", bucket: "tpm-apply" },
  "review-policy-visibility-mismatch": { family: "review", bucket: "operator-decision" },
  "repo-bootstrap-incomplete": { family: "review", bucket: "tpm-apply" },
  "parent-has-estimate": { family: "execution", bucket: "tpm-apply" },
  "epic-straggler-held": { family: "execution", bucket: "tpm-apply" },
  "stale-wip": { family: "execution", bucket: "tpm-apply" },
  "stale-pr": { family: "execution", bucket: "tpm-apply" },
  "stale-session": { family: "execution", bucket: "tpm-apply" },
  "triage-inbox-nonzero": { family: "execution", bucket: "tpm-apply" },
} as const satisfies Record<string, { readonly family: TpmFamily; readonly bucket: TpmBucket }>;
export type TpmCatalogedCheck = keyof typeof TPM_CHECKS;

/** The starvation checks share one family and bucket under a `starvation-` prefix. */
const STARVATION_ID = /^starvation-[a-z0-9]+(-[a-z0-9]+)*$/;

/** Read legs an audit may skip, each reported by name in `skipped_legs`. */
export const TPM_LEGS = ["linear", "socrates", "review-criteria", "github", "sessions"] as const;
export type TpmLeg = (typeof TPM_LEGS)[number];

/** The bounds every snapshot and report keeps; past one, input is refused. */
export const TPM_LIMITS = {
  initiatives: 200,
  projects: 100,
  repos: 30,
  epics: 500,
  ids: 500,
  labels: 50,
  findings: 1000,
  text: 2000,
  transitions: 100,
  issues: 5000,
  comments: 250,
  relations: 250,
  body: 65_536,
  prs: 500,
  sessions: 200,
  criteria: 200,
  unresolved: 1000,
} as const;

/** Linear's project states, by state type. */
export const TPM_PROJECT_STATES = ["backlog", "planned", "started", "paused", "completed", "canceled"] as const;
export const TPM_INITIATIVE_STATUSES = ["Planned", "Active", "Completed"] as const;

const Text = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(TPM_LIMITS.text));
const ISO_DATETIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;
const Instant = Schema.String.check(
  Schema.makeFilter((s) => ISO_DATETIME.test(s) && !Number.isNaN(Date.parse(s)), { expected: "a UTC ISO-8601 instant (2026-12-01T09:00:00.000Z)" }),
);
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const Day = Schema.String.check(Schema.makeFilter((s) => ISO_DATE.test(s) && !Number.isNaN(Date.parse(s)), { expected: "a date (2026-12-01)" }));
const Count = Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0));
const Priority = Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0), Schema.isLessThanOrEqualTo(4));
const bounded = <S extends Schema.Top>(item: S, max: number) => Schema.Array(item).check(Schema.isMaxLength(max));
const Ids = bounded(Text, TPM_LIMITS.ids);
/** Free text a person wrote (an issue description, a comment): longer than `Text`, still bounded. */
const Body = Schema.String.check(Schema.isMaxLength(TPM_LIMITS.body));
const Labels = bounded(Text, TPM_LIMITS.labels);

export const TpmProjectState = Schema.Literals(TPM_PROJECT_STATES);
export type TpmProjectState = typeof TpmProjectState.Type;

/** One status change, from Linear's history when it is readable; empty when it is not. */
export const TpmTransition = Schema.Struct({ to: TpmProjectState, at: Instant });
export type TpmTransition = typeof TpmTransition.Type;

/** Issue counts by state type; `done` counts completed issues. */
export const TpmIssueCounts = Schema.Struct({
  triage: Count,
  backlog: Count,
  unstarted: Count,
  started: Count,
  done: Count,
  canceled: Count,
});
export type TpmIssueCounts = typeof TpmIssueCounts.Type;

export const TpmInitiative = Schema.Struct({
  id: Text,
  name: Text,
  url: Text,
  status: Schema.Literals(TPM_INITIATIVE_STATUSES),
  priority: Priority,
  health: Schema.NullOr(Text),
  target_date: Schema.NullOr(Day),
  started_at: Schema.NullOr(Instant),
  completed_at: Schema.NullOr(Instant),
  health_updated_at: Schema.NullOr(Instant),
  last_update_at: Schema.NullOr(Instant),
  updates: Count,
  project_ids: Ids,
  sub_initiative_ids: Ids,
  labels: Labels,
});
export type TpmInitiative = typeof TpmInitiative.Type;

export const TpmProject = Schema.Struct({
  id: Text,
  name: Text,
  url: Text,
  state: TpmProjectState,
  priority: Priority,
  progress: Schema.Number.check(Schema.isGreaterThanOrEqualTo(0), Schema.isLessThanOrEqualTo(1)),
  lead_id: Schema.NullOr(Text),
  has_summary: Schema.Boolean,
  target_date: Schema.NullOr(Day),
  started_at: Schema.NullOr(Instant),
  completed_at: Schema.NullOr(Instant),
  canceled_at: Schema.NullOr(Instant),
  health_updated_at: Schema.NullOr(Instant),
  last_update_at: Schema.NullOr(Instant),
  updates: Count,
  transitions: bounded(TpmTransition, TPM_LIMITS.transitions),
  initiative_ids: Ids,
  labels: Labels,
  issues: TpmIssueCounts,
});
export type TpmProject = typeof TpmProject.Type;

export const TPM_REPO_VISIBILITIES = ["private", "public", "no-remote"] as const;

/** A local repo in scope; `review_md_in_sync` is null when the drift check was not run. */
export const TpmRepo = Schema.Struct({
  path: Text,
  origin: Schema.NullOr(Text),
  visibility: Schema.Literals(TPM_REPO_VISIBILITIES),
  review_mechanism: ReviewMechanismSchema,
  gitattributes_review: Schema.Boolean,
  review_md: Schema.Boolean,
  review_md_in_sync: Schema.NullOr(Schema.Boolean),
  /** The bootstrap parts the repo lacks, as a reader names them; absent when the reader did not look. */
  bootstrap_missing: Schema.optionalKey(Labels),
});
export type TpmRepo = typeof TpmRepo.Type;

/** One open review Epic: the project it reviews (null when unknown), the day it opened, its open children. */
export const TpmReviewEpic = Schema.Struct({
  issue: Text,
  project_id: Schema.NullOr(Text),
  /** The project's name as the endpoint reports it, when it reports one. */
  project: Schema.optionalKey(Schema.NullOr(Text)),
  /** The day the Epic opened; null when the endpoint does not say (a carried-over or detached Epic). */
  day: Schema.NullOr(Day),
  open_children: Count,
});
export type TpmReviewEpic = typeof TpmReviewEpic.Type;

/** An Approved PRD document in an enrolled project, as a reader that can open documents reports it. */
export const TpmApprovedPrd = Schema.Struct({ project_id: Text, title: Text, url: Schema.optionalKey(Schema.NullOr(Text)) });
export type TpmApprovedPrd = typeof TpmApprovedPrd.Type;

export const TpmSocrates = Schema.Struct({
  enrolled_project_ids: Ids,
  /** The Approved PRDs the reader found; absent when it could not read documents, which keeps the unregistered-PRD check silent. */
  approved_prds: Schema.optionalKey(bounded(TpmApprovedPrd, TPM_LIMITS.ids)),
  epics: bounded(TpmReviewEpic, TPM_LIMITS.epics),
  pending_candidates: Count,
  oldest_pending_at: Schema.NullOr(Instant),
});
export type TpmSocrates = typeof TpmSocrates.Type;

/** A workflow state: its name and Linear's state type (`triage`, `backlog`, `unstarted`, `started`, `completed`, `canceled`, `duplicate`). */
export const TpmState = Schema.Struct({ name: Text, type: Text });

/** One relation edge from an issue to another, by key. */
export const TpmRelation = Schema.Struct({ type: Text, key: Text });

export const TpmComment = Schema.Struct({ created_at: Instant, body: Body });

/** One issue as the execution and capture checks read it. `comments` holds the first page the reader saw. */
export const TpmIssue = Schema.Struct({
  key: Text,
  title: Body,
  url: Schema.NullOr(Text),
  state: TpmState,
  priority: Priority,
  estimate: Schema.NullOr(Schema.Number),
  labels: Labels,
  created_at: Instant,
  updated_at: Instant,
  completed_at: Schema.NullOr(Instant),
  parent: Schema.NullOr(Text),
  project_id: Schema.NullOr(Text),
  project_name: Schema.NullOr(Text),
  milestone: Schema.NullOr(Text),
  description: Schema.NullOr(Body),
  relations: bounded(TpmRelation, TPM_LIMITS.relations),
  inverse_relations: bounded(TpmRelation, TPM_LIMITS.relations),
  comments: bounded(TpmComment, TPM_LIMITS.comments),
});
export type TpmIssue = typeof TpmIssue.Type;

/** An open pull request in a repo in scope. `mergeable` is GitHub's word (`MERGEABLE`, `CONFLICTING`, `UNKNOWN`). */
export const TpmPullRequest = Schema.Struct({
  repo: Text,
  number: Count,
  url: Schema.NullOr(Text),
  created_at: Instant,
  draft: Schema.Boolean,
  mergeable: Schema.NullOr(Text),
  labels: Labels,
});
export type TpmPullRequest = typeof TpmPullRequest.Type;

/** A local Workbench session record, by the time it was last touched. */
export const TpmSession = Schema.Struct({ id: Text, role: Text, issue: Schema.NullOr(Text), cwd: Text, updated_at: Instant });
export type TpmSession = typeof TpmSession.Type;

/** A workspace Review Criterion as Linear MCP `list_review_criteria` lists it, reduced to what the gap check reads. */
export const TpmReviewCriterion = Schema.Struct({ name: Text, enabled: Schema.Boolean, repos: Labels, body: Schema.optionalKey(Body) });
export type TpmReviewCriterion = typeof TpmReviewCriterion.Type;

export const TpmSkippedLeg = Schema.Struct({ leg: Schema.Literals(TPM_LEGS), reason: Text });
export type TpmSkippedLeg = typeof TpmSkippedLeg.Type;

export const TpmScope = Schema.Struct({ kind: Schema.Literals(["initiative", "project", "repo"]), ref: Text });
export type TpmScope = typeof TpmScope.Type;

/** Everything a check reads, as one adapter-independent value. `socrates` is null when that leg was skipped. */
export const TpmAuditSnapshot = Schema.Struct({
  version: Schema.Literal(TPM_AUDIT_VERSION),
  taken_at: Instant,
  scope: TpmScope,
  initiatives: bounded(TpmInitiative, TPM_LIMITS.initiatives),
  projects: bounded(TpmProject, TPM_LIMITS.projects),
  repos: bounded(TpmRepo, TPM_LIMITS.repos),
  socrates: Schema.NullOr(TpmSocrates),
  skipped_legs: bounded(TpmSkippedLeg, TPM_LEGS.length),
  /** Issue rows of the projects in scope; absent when the reader loaded none. */
  issues: Schema.optionalKey(bounded(TpmIssue, TPM_LIMITS.issues)),
  prs: Schema.optionalKey(bounded(TpmPullRequest, TPM_LIMITS.prs)),
  sessions: Schema.optionalKey(bounded(TpmSession, TPM_LIMITS.sessions)),
  /** The workspace's Review Criteria; null or absent when `--review-criteria` was not given. */
  review_criteria: Schema.optionalKey(Schema.NullOr(bounded(TpmReviewCriterion, TPM_LIMITS.criteria))),
});
export type TpmAuditSnapshot = typeof TpmAuditSnapshot.Type;

const catalogued = (id: string): id is TpmCatalogedCheck => Object.hasOwn(TPM_CHECKS, id);

/** One finding: which check, where it belongs, what it is about, the evidence and the fix. */
export const TpmFinding = Schema.Struct({
  id: Text,
  family: Schema.Literals(TPM_FAMILIES),
  bucket: Schema.Literals(TPM_BUCKETS),
  ref: Text,
  evidence: Text,
  fix: Text,
  url: Schema.optionalKey(Text),
}).check(
  Schema.makeFilter(
    (f) => (catalogued(f.id) ? TPM_CHECKS[f.id].family === f.family && TPM_CHECKS[f.id].bucket === f.bucket : STARVATION_ID.test(f.id) && f.family === "execution" && f.bucket === "tpm-apply"),
    { expected: "a catalogued check id with its own family and bucket, or starvation-<name> in execution / tpm-apply" },
  ),
);
export type TpmFinding = typeof TpmFinding.Type;

/** 0 clean, 1 findings, 2 a skipped leg under --strict. */
export const TPM_AUDIT_EXITS = [0, 1, 2] as const;
export type TpmAuditExit = (typeof TPM_AUDIT_EXITS)[number];

/** The exit an audit owes: a skipped leg under `strict` is 2, any finding 1, else 0. */
export function tpmAuditExit(r: { readonly findings: readonly unknown[]; readonly skipped_legs: readonly unknown[]; readonly strict: boolean }): TpmAuditExit {
  if (r.strict && r.skipped_legs.length > 0) return 2;
  return r.findings.length > 0 ? 1 : 0;
}

/** A reference a check could not follow because its target was not in the snapshot; listed, never counted as a finding. */
export const TpmUnresolved = Schema.Struct({ ref: Text, missing: Text, why: Text });
export type TpmUnresolved = typeof TpmUnresolved.Type;

export const TpmAuditReport = Schema.Struct({
  version: Schema.Literal(TPM_AUDIT_VERSION),
  taken_at: Instant,
  scope: TpmScope,
  findings: bounded(TpmFinding, TPM_LIMITS.findings),
  unresolved: Schema.optionalKey(bounded(TpmUnresolved, TPM_LIMITS.unresolved)),
  skipped_legs: bounded(TpmSkippedLeg, TPM_LEGS.length),
  strict: Schema.Boolean,
  exit: Schema.Literals(TPM_AUDIT_EXITS),
}).check(Schema.makeFilter((r) => r.exit === tpmAuditExit(r), { expected: "an exit matching the findings, the skipped legs and strict" }));
export type TpmAuditReport = typeof TpmAuditReport.Type;

const isRecord = (input: unknown): boolean => typeof input === "object" && input !== null && !Array.isArray(input);
const notAnObject: DecodeFailure = { message: "expected a JSON object", issues: [] };

const decodeObject =
  <S extends Schema.Top>(schema: S) =>
  (input: unknown): Result.Result<S["Type"], DecodeFailure> =>
    isRecord(input) ? decodeResult(schema, input) : Result.fail(notAnObject);

/** A snapshot from any adapter or `--snapshot` file, or every reason it is not one. */
export const decodeTpmAuditSnapshot = decodeObject(TpmAuditSnapshot);
export const decodeTpmFinding = decodeObject(TpmFinding);
export const decodeTpmAuditReport = decodeObject(TpmAuditReport);
