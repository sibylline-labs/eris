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
import { type DecodeFailure } from "../../packages/gates-contract/src/index";
/** The snapshot and report format this contract reads and writes. */
export declare const TPM_AUDIT_VERSION = "tpm-audit/v1";
/** Where a finding goes: fixed by the TPM, a harmonize nudge, or a decision for the operator. */
export declare const TPM_BUCKETS: readonly ["tpm-apply", "operator-harmonize", "operator-decision"];
export type TpmBucket = (typeof TPM_BUCKETS)[number];
export declare const TPM_FAMILIES: readonly ["container", "pulse", "socrates", "review", "execution"];
export type TpmFamily = (typeof TPM_FAMILIES)[number];
/** Each catalogued check, with the family and bucket its findings always carry. */
export declare const TPM_CHECKS: {
    readonly "container-complete-unclosed": {
        readonly family: "container";
        readonly bucket: "operator-decision";
    };
    readonly "container-status-work-mismatch": {
        readonly family: "container";
        readonly bucket: "tpm-apply";
    };
    readonly "container-no-priority": {
        readonly family: "container";
        readonly bucket: "operator-decision";
    };
    readonly "container-missing-metadata": {
        readonly family: "container";
        readonly bucket: "operator-decision";
    };
    readonly "pulse-missing": {
        readonly family: "pulse";
        readonly bucket: "tpm-apply";
    };
    readonly "pulse-stale": {
        readonly family: "pulse";
        readonly bucket: "tpm-apply";
    };
    readonly "pulse-missing-after-transition": {
        readonly family: "pulse";
        readonly bucket: "tpm-apply";
    };
    readonly "socrates-not-enrolled": {
        readonly family: "socrates";
        readonly bucket: "operator-decision";
    };
    readonly "socrates-capture-missing": {
        readonly family: "socrates";
        readonly bucket: "tpm-apply";
    };
    readonly "socrates-capture-silent": {
        readonly family: "socrates";
        readonly bucket: "tpm-apply";
    };
    readonly "socrates-capture-suspect": {
        readonly family: "socrates";
        readonly bucket: "tpm-apply";
    };
    readonly "socrates-capture-overfiled": {
        readonly family: "socrates";
        readonly bucket: "operator-harmonize";
    };
    readonly "socrates-prd-unregistered": {
        readonly family: "socrates";
        readonly bucket: "tpm-apply";
    };
    readonly "socrates-harmonize-owed": {
        readonly family: "socrates";
        readonly bucket: "operator-harmonize";
    };
    readonly "socrates-epic-ready-to-resolve": {
        readonly family: "socrates";
        readonly bucket: "tpm-apply";
    };
    readonly "socrates-candidates-stuck": {
        readonly family: "socrates";
        readonly bucket: "tpm-apply";
    };
    readonly "socrates-graduation-pending": {
        readonly family: "socrates";
        readonly bucket: "operator-decision";
    };
    readonly "review-gitattributes-missing": {
        readonly family: "review";
        readonly bucket: "tpm-apply";
    };
    readonly "review-md-missing": {
        readonly family: "review";
        readonly bucket: "tpm-apply";
    };
    readonly "review-md-drifted": {
        readonly family: "review";
        readonly bucket: "tpm-apply";
    };
    readonly "review-criteria-gap": {
        readonly family: "review";
        readonly bucket: "tpm-apply";
    };
    readonly "review-policy-visibility-mismatch": {
        readonly family: "review";
        readonly bucket: "operator-decision";
    };
    readonly "repo-bootstrap-incomplete": {
        readonly family: "review";
        readonly bucket: "tpm-apply";
    };
    readonly "parent-has-estimate": {
        readonly family: "execution";
        readonly bucket: "tpm-apply";
    };
    readonly "epic-straggler-held": {
        readonly family: "execution";
        readonly bucket: "tpm-apply";
    };
    readonly "stale-wip": {
        readonly family: "execution";
        readonly bucket: "tpm-apply";
    };
    readonly "stale-pr": {
        readonly family: "execution";
        readonly bucket: "tpm-apply";
    };
    readonly "stale-session": {
        readonly family: "execution";
        readonly bucket: "tpm-apply";
    };
    readonly "triage-inbox-nonzero": {
        readonly family: "execution";
        readonly bucket: "tpm-apply";
    };
};
export type TpmCatalogedCheck = keyof typeof TPM_CHECKS;
/** Read legs an audit may skip, each reported by name in `skipped_legs`. */
export declare const TPM_LEGS: readonly ["linear", "socrates", "review-criteria", "github", "sessions"];
export type TpmLeg = (typeof TPM_LEGS)[number];
/** The bounds every snapshot and report keeps; past one, input is refused. */
export declare const TPM_LIMITS: {
    readonly initiatives: 200;
    readonly projects: 100;
    readonly repos: 30;
    readonly epics: 500;
    readonly ids: 500;
    readonly labels: 50;
    readonly findings: 1000;
    readonly text: 2000;
    readonly transitions: 100;
    readonly issues: 5000;
    readonly comments: 250;
    readonly relations: 250;
    readonly body: 65536;
    readonly prs: 500;
    readonly sessions: 200;
    readonly criteria: 200;
    readonly unresolved: 1000;
};
/** Linear's project states, by state type. */
export declare const TPM_PROJECT_STATES: readonly ["backlog", "planned", "started", "paused", "completed", "canceled"];
export declare const TPM_INITIATIVE_STATUSES: readonly ["Planned", "Active", "Completed"];
export declare const TpmProjectState: Schema.Literals<readonly ["backlog", "planned", "started", "paused", "completed", "canceled"]>;
export type TpmProjectState = typeof TpmProjectState.Type;
/** One status change, from Linear's history when it is readable; empty when it is not. */
export declare const TpmTransition: Schema.Struct<{
    readonly to: Schema.Literals<readonly ["backlog", "planned", "started", "paused", "completed", "canceled"]>;
    readonly at: Schema.String;
}>;
export type TpmTransition = typeof TpmTransition.Type;
/** Issue counts by state type; `done` counts completed issues. */
export declare const TpmIssueCounts: Schema.Struct<{
    readonly triage: Schema.Number;
    readonly backlog: Schema.Number;
    readonly unstarted: Schema.Number;
    readonly started: Schema.Number;
    readonly done: Schema.Number;
    readonly canceled: Schema.Number;
}>;
export type TpmIssueCounts = typeof TpmIssueCounts.Type;
export declare const TpmInitiative: Schema.Struct<{
    readonly id: Schema.String;
    readonly name: Schema.String;
    readonly url: Schema.String;
    readonly status: Schema.Literals<readonly ["Planned", "Active", "Completed"]>;
    readonly priority: Schema.Number;
    readonly health: Schema.NullOr<Schema.String>;
    readonly target_date: Schema.NullOr<Schema.String>;
    readonly started_at: Schema.NullOr<Schema.String>;
    readonly completed_at: Schema.NullOr<Schema.String>;
    readonly health_updated_at: Schema.NullOr<Schema.String>;
    readonly last_update_at: Schema.NullOr<Schema.String>;
    readonly updates: Schema.Number;
    readonly project_ids: Schema.$Array<Schema.String>;
    readonly sub_initiative_ids: Schema.$Array<Schema.String>;
    readonly labels: Schema.$Array<Schema.String>;
}>;
export type TpmInitiative = typeof TpmInitiative.Type;
export declare const TpmProject: Schema.Struct<{
    readonly id: Schema.String;
    readonly name: Schema.String;
    readonly url: Schema.String;
    readonly state: Schema.Literals<readonly ["backlog", "planned", "started", "paused", "completed", "canceled"]>;
    readonly priority: Schema.Number;
    readonly progress: Schema.Number;
    readonly lead_id: Schema.NullOr<Schema.String>;
    readonly has_summary: Schema.Boolean;
    readonly target_date: Schema.NullOr<Schema.String>;
    readonly started_at: Schema.NullOr<Schema.String>;
    readonly completed_at: Schema.NullOr<Schema.String>;
    readonly canceled_at: Schema.NullOr<Schema.String>;
    readonly health_updated_at: Schema.NullOr<Schema.String>;
    readonly last_update_at: Schema.NullOr<Schema.String>;
    readonly updates: Schema.Number;
    readonly transitions: Schema.$Array<Schema.Struct<{
        readonly to: Schema.Literals<readonly ["backlog", "planned", "started", "paused", "completed", "canceled"]>;
        readonly at: Schema.String;
    }>>;
    readonly initiative_ids: Schema.$Array<Schema.String>;
    readonly labels: Schema.$Array<Schema.String>;
    readonly issues: Schema.Struct<{
        readonly triage: Schema.Number;
        readonly backlog: Schema.Number;
        readonly unstarted: Schema.Number;
        readonly started: Schema.Number;
        readonly done: Schema.Number;
        readonly canceled: Schema.Number;
    }>;
}>;
export type TpmProject = typeof TpmProject.Type;
export declare const TPM_REPO_VISIBILITIES: readonly ["private", "public", "no-remote"];
/** A local repo in scope; `review_md_in_sync` is null when the drift check was not run. */
export declare const TpmRepo: Schema.Struct<{
    readonly path: Schema.String;
    readonly origin: Schema.NullOr<Schema.String>;
    readonly visibility: Schema.Literals<readonly ["private", "public", "no-remote"]>;
    readonly review_mechanism: Schema.Literals<readonly ["adversarial-review", "linear-review", "both", "none"]>;
    readonly gitattributes_review: Schema.Boolean;
    readonly review_md: Schema.Boolean;
    readonly review_md_in_sync: Schema.NullOr<Schema.Boolean>;
    /** The bootstrap parts the repo lacks, as a reader names them; absent when the reader did not look. */
    readonly bootstrap_missing: Schema.optionalKey<Schema.$Array<Schema.String>>;
}>;
export type TpmRepo = typeof TpmRepo.Type;
/** One open review Epic: the project it reviews (null when unknown), the day it opened, its open children. */
export declare const TpmReviewEpic: Schema.Struct<{
    readonly issue: Schema.String;
    readonly project_id: Schema.NullOr<Schema.String>;
    /** The project's name as the endpoint reports it, when it reports one. */
    readonly project: Schema.optionalKey<Schema.NullOr<Schema.String>>;
    /** The day the Epic opened; null when the endpoint does not say (a carried-over or detached Epic). */
    readonly day: Schema.NullOr<Schema.String>;
    readonly open_children: Schema.Number;
}>;
export type TpmReviewEpic = typeof TpmReviewEpic.Type;
/** An Approved PRD document in an enrolled project, as a reader that can open documents reports it. */
export declare const TpmApprovedPrd: Schema.Struct<{
    readonly project_id: Schema.String;
    readonly title: Schema.String;
    readonly url: Schema.optionalKey<Schema.NullOr<Schema.String>>;
}>;
export type TpmApprovedPrd = typeof TpmApprovedPrd.Type;
export declare const TpmSocrates: Schema.Struct<{
    readonly enrolled_project_ids: Schema.$Array<Schema.String>;
    /** The Approved PRDs the reader found; absent when it could not read documents, which keeps the unregistered-PRD check silent. */
    readonly approved_prds: Schema.optionalKey<Schema.$Array<Schema.Struct<{
        readonly project_id: Schema.String;
        readonly title: Schema.String;
        readonly url: Schema.optionalKey<Schema.NullOr<Schema.String>>;
    }>>>;
    readonly epics: Schema.$Array<Schema.Struct<{
        readonly issue: Schema.String;
        readonly project_id: Schema.NullOr<Schema.String>;
        /** The project's name as the endpoint reports it, when it reports one. */
        readonly project: Schema.optionalKey<Schema.NullOr<Schema.String>>;
        /** The day the Epic opened; null when the endpoint does not say (a carried-over or detached Epic). */
        readonly day: Schema.NullOr<Schema.String>;
        readonly open_children: Schema.Number;
    }>>;
    readonly pending_candidates: Schema.Number;
    readonly oldest_pending_at: Schema.NullOr<Schema.String>;
}>;
export type TpmSocrates = typeof TpmSocrates.Type;
/** A workflow state: its name and Linear's state type (`triage`, `backlog`, `unstarted`, `started`, `completed`, `canceled`, `duplicate`). */
export declare const TpmState: Schema.Struct<{
    readonly name: Schema.String;
    readonly type: Schema.String;
}>;
/** One relation edge from an issue to another, by key. */
export declare const TpmRelation: Schema.Struct<{
    readonly type: Schema.String;
    readonly key: Schema.String;
}>;
export declare const TpmComment: Schema.Struct<{
    readonly created_at: Schema.String;
    readonly body: Schema.String;
}>;
/** One issue as the execution and capture checks read it. `comments` holds the first page the reader saw. */
export declare const TpmIssue: Schema.Struct<{
    readonly key: Schema.String;
    readonly title: Schema.String;
    readonly url: Schema.NullOr<Schema.String>;
    readonly state: Schema.Struct<{
        readonly name: Schema.String;
        readonly type: Schema.String;
    }>;
    readonly priority: Schema.Number;
    readonly estimate: Schema.NullOr<Schema.Number>;
    readonly labels: Schema.$Array<Schema.String>;
    readonly created_at: Schema.String;
    readonly updated_at: Schema.String;
    readonly completed_at: Schema.NullOr<Schema.String>;
    readonly parent: Schema.NullOr<Schema.String>;
    readonly project_id: Schema.NullOr<Schema.String>;
    readonly project_name: Schema.NullOr<Schema.String>;
    readonly milestone: Schema.NullOr<Schema.String>;
    readonly description: Schema.NullOr<Schema.String>;
    readonly relations: Schema.$Array<Schema.Struct<{
        readonly type: Schema.String;
        readonly key: Schema.String;
    }>>;
    readonly inverse_relations: Schema.$Array<Schema.Struct<{
        readonly type: Schema.String;
        readonly key: Schema.String;
    }>>;
    readonly comments: Schema.$Array<Schema.Struct<{
        readonly created_at: Schema.String;
        readonly body: Schema.String;
    }>>;
}>;
export type TpmIssue = typeof TpmIssue.Type;
/** An open pull request in a repo in scope. `mergeable` is GitHub's word (`MERGEABLE`, `CONFLICTING`, `UNKNOWN`). */
export declare const TpmPullRequest: Schema.Struct<{
    readonly repo: Schema.String;
    readonly number: Schema.Number;
    readonly url: Schema.NullOr<Schema.String>;
    readonly created_at: Schema.String;
    readonly draft: Schema.Boolean;
    readonly mergeable: Schema.NullOr<Schema.String>;
    readonly labels: Schema.$Array<Schema.String>;
}>;
export type TpmPullRequest = typeof TpmPullRequest.Type;
/** A local Workbench session record, by the time it was last touched. */
export declare const TpmSession: Schema.Struct<{
    readonly id: Schema.String;
    readonly role: Schema.String;
    readonly issue: Schema.NullOr<Schema.String>;
    readonly cwd: Schema.String;
    readonly updated_at: Schema.String;
}>;
export type TpmSession = typeof TpmSession.Type;
/** A workspace Review Criterion as Linear MCP `list_review_criteria` lists it, reduced to what the gap check reads. */
export declare const TpmReviewCriterion: Schema.Struct<{
    readonly name: Schema.String;
    readonly enabled: Schema.Boolean;
    readonly repos: Schema.$Array<Schema.String>;
    readonly body: Schema.optionalKey<Schema.String>;
}>;
export type TpmReviewCriterion = typeof TpmReviewCriterion.Type;
export declare const TpmSkippedLeg: Schema.Struct<{
    readonly leg: Schema.Literals<readonly ["linear", "socrates", "review-criteria", "github", "sessions"]>;
    readonly reason: Schema.String;
}>;
export type TpmSkippedLeg = typeof TpmSkippedLeg.Type;
export declare const TpmScope: Schema.Struct<{
    readonly kind: Schema.Literals<readonly ["initiative", "project", "repo"]>;
    readonly ref: Schema.String;
}>;
export type TpmScope = typeof TpmScope.Type;
/** Everything a check reads, as one adapter-independent value. `socrates` is null when that leg was skipped. */
export declare const TpmAuditSnapshot: Schema.Struct<{
    readonly version: Schema.Literal<"tpm-audit/v1">;
    readonly taken_at: Schema.String;
    readonly scope: Schema.Struct<{
        readonly kind: Schema.Literals<readonly ["initiative", "project", "repo"]>;
        readonly ref: Schema.String;
    }>;
    readonly initiatives: Schema.$Array<Schema.Struct<{
        readonly id: Schema.String;
        readonly name: Schema.String;
        readonly url: Schema.String;
        readonly status: Schema.Literals<readonly ["Planned", "Active", "Completed"]>;
        readonly priority: Schema.Number;
        readonly health: Schema.NullOr<Schema.String>;
        readonly target_date: Schema.NullOr<Schema.String>;
        readonly started_at: Schema.NullOr<Schema.String>;
        readonly completed_at: Schema.NullOr<Schema.String>;
        readonly health_updated_at: Schema.NullOr<Schema.String>;
        readonly last_update_at: Schema.NullOr<Schema.String>;
        readonly updates: Schema.Number;
        readonly project_ids: Schema.$Array<Schema.String>;
        readonly sub_initiative_ids: Schema.$Array<Schema.String>;
        readonly labels: Schema.$Array<Schema.String>;
    }>>;
    readonly projects: Schema.$Array<Schema.Struct<{
        readonly id: Schema.String;
        readonly name: Schema.String;
        readonly url: Schema.String;
        readonly state: Schema.Literals<readonly ["backlog", "planned", "started", "paused", "completed", "canceled"]>;
        readonly priority: Schema.Number;
        readonly progress: Schema.Number;
        readonly lead_id: Schema.NullOr<Schema.String>;
        readonly has_summary: Schema.Boolean;
        readonly target_date: Schema.NullOr<Schema.String>;
        readonly started_at: Schema.NullOr<Schema.String>;
        readonly completed_at: Schema.NullOr<Schema.String>;
        readonly canceled_at: Schema.NullOr<Schema.String>;
        readonly health_updated_at: Schema.NullOr<Schema.String>;
        readonly last_update_at: Schema.NullOr<Schema.String>;
        readonly updates: Schema.Number;
        readonly transitions: Schema.$Array<Schema.Struct<{
            readonly to: Schema.Literals<readonly ["backlog", "planned", "started", "paused", "completed", "canceled"]>;
            readonly at: Schema.String;
        }>>;
        readonly initiative_ids: Schema.$Array<Schema.String>;
        readonly labels: Schema.$Array<Schema.String>;
        readonly issues: Schema.Struct<{
            readonly triage: Schema.Number;
            readonly backlog: Schema.Number;
            readonly unstarted: Schema.Number;
            readonly started: Schema.Number;
            readonly done: Schema.Number;
            readonly canceled: Schema.Number;
        }>;
    }>>;
    readonly repos: Schema.$Array<Schema.Struct<{
        readonly path: Schema.String;
        readonly origin: Schema.NullOr<Schema.String>;
        readonly visibility: Schema.Literals<readonly ["private", "public", "no-remote"]>;
        readonly review_mechanism: Schema.Literals<readonly ["adversarial-review", "linear-review", "both", "none"]>;
        readonly gitattributes_review: Schema.Boolean;
        readonly review_md: Schema.Boolean;
        readonly review_md_in_sync: Schema.NullOr<Schema.Boolean>;
        /** The bootstrap parts the repo lacks, as a reader names them; absent when the reader did not look. */
        readonly bootstrap_missing: Schema.optionalKey<Schema.$Array<Schema.String>>;
    }>>;
    readonly socrates: Schema.NullOr<Schema.Struct<{
        readonly enrolled_project_ids: Schema.$Array<Schema.String>;
        /** The Approved PRDs the reader found; absent when it could not read documents, which keeps the unregistered-PRD check silent. */
        readonly approved_prds: Schema.optionalKey<Schema.$Array<Schema.Struct<{
            readonly project_id: Schema.String;
            readonly title: Schema.String;
            readonly url: Schema.optionalKey<Schema.NullOr<Schema.String>>;
        }>>>;
        readonly epics: Schema.$Array<Schema.Struct<{
            readonly issue: Schema.String;
            readonly project_id: Schema.NullOr<Schema.String>;
            /** The project's name as the endpoint reports it, when it reports one. */
            readonly project: Schema.optionalKey<Schema.NullOr<Schema.String>>;
            /** The day the Epic opened; null when the endpoint does not say (a carried-over or detached Epic). */
            readonly day: Schema.NullOr<Schema.String>;
            readonly open_children: Schema.Number;
        }>>;
        readonly pending_candidates: Schema.Number;
        readonly oldest_pending_at: Schema.NullOr<Schema.String>;
    }>>;
    readonly skipped_legs: Schema.$Array<Schema.Struct<{
        readonly leg: Schema.Literals<readonly ["linear", "socrates", "review-criteria", "github", "sessions"]>;
        readonly reason: Schema.String;
    }>>;
    /** Issue rows of the projects in scope; absent when the reader loaded none. */
    readonly issues: Schema.optionalKey<Schema.$Array<Schema.Struct<{
        readonly key: Schema.String;
        readonly title: Schema.String;
        readonly url: Schema.NullOr<Schema.String>;
        readonly state: Schema.Struct<{
            readonly name: Schema.String;
            readonly type: Schema.String;
        }>;
        readonly priority: Schema.Number;
        readonly estimate: Schema.NullOr<Schema.Number>;
        readonly labels: Schema.$Array<Schema.String>;
        readonly created_at: Schema.String;
        readonly updated_at: Schema.String;
        readonly completed_at: Schema.NullOr<Schema.String>;
        readonly parent: Schema.NullOr<Schema.String>;
        readonly project_id: Schema.NullOr<Schema.String>;
        readonly project_name: Schema.NullOr<Schema.String>;
        readonly milestone: Schema.NullOr<Schema.String>;
        readonly description: Schema.NullOr<Schema.String>;
        readonly relations: Schema.$Array<Schema.Struct<{
            readonly type: Schema.String;
            readonly key: Schema.String;
        }>>;
        readonly inverse_relations: Schema.$Array<Schema.Struct<{
            readonly type: Schema.String;
            readonly key: Schema.String;
        }>>;
        readonly comments: Schema.$Array<Schema.Struct<{
            readonly created_at: Schema.String;
            readonly body: Schema.String;
        }>>;
    }>>>;
    readonly prs: Schema.optionalKey<Schema.$Array<Schema.Struct<{
        readonly repo: Schema.String;
        readonly number: Schema.Number;
        readonly url: Schema.NullOr<Schema.String>;
        readonly created_at: Schema.String;
        readonly draft: Schema.Boolean;
        readonly mergeable: Schema.NullOr<Schema.String>;
        readonly labels: Schema.$Array<Schema.String>;
    }>>>;
    readonly sessions: Schema.optionalKey<Schema.$Array<Schema.Struct<{
        readonly id: Schema.String;
        readonly role: Schema.String;
        readonly issue: Schema.NullOr<Schema.String>;
        readonly cwd: Schema.String;
        readonly updated_at: Schema.String;
    }>>>;
    /** The workspace's Review Criteria; null or absent when `--review-criteria` was not given. */
    readonly review_criteria: Schema.optionalKey<Schema.NullOr<Schema.$Array<Schema.Struct<{
        readonly name: Schema.String;
        readonly enabled: Schema.Boolean;
        readonly repos: Schema.$Array<Schema.String>;
        readonly body: Schema.optionalKey<Schema.String>;
    }>>>>;
}>;
export type TpmAuditSnapshot = typeof TpmAuditSnapshot.Type;
/** One finding: which check, where it belongs, what it is about, the evidence and the fix. */
export declare const TpmFinding: Schema.Struct<{
    readonly id: Schema.String;
    readonly family: Schema.Literals<readonly ["container", "pulse", "socrates", "review", "execution"]>;
    readonly bucket: Schema.Literals<readonly ["tpm-apply", "operator-harmonize", "operator-decision"]>;
    readonly ref: Schema.String;
    readonly evidence: Schema.String;
    readonly fix: Schema.String;
    readonly url: Schema.optionalKey<Schema.String>;
}>;
export type TpmFinding = typeof TpmFinding.Type;
/** 0 clean, 1 findings, 2 a skipped leg under --strict. */
export declare const TPM_AUDIT_EXITS: readonly [0, 1, 2];
export type TpmAuditExit = (typeof TPM_AUDIT_EXITS)[number];
/** The exit an audit owes: a skipped leg under `strict` is 2, any finding 1, else 0. */
export declare function tpmAuditExit(r: {
    readonly findings: readonly unknown[];
    readonly skipped_legs: readonly unknown[];
    readonly strict: boolean;
}): TpmAuditExit;
/** A reference a check could not follow because its target was not in the snapshot; listed, never counted as a finding. */
export declare const TpmUnresolved: Schema.Struct<{
    readonly ref: Schema.String;
    readonly missing: Schema.String;
    readonly why: Schema.String;
}>;
export type TpmUnresolved = typeof TpmUnresolved.Type;
export declare const TpmAuditReport: Schema.Struct<{
    readonly version: Schema.Literal<"tpm-audit/v1">;
    readonly taken_at: Schema.String;
    readonly scope: Schema.Struct<{
        readonly kind: Schema.Literals<readonly ["initiative", "project", "repo"]>;
        readonly ref: Schema.String;
    }>;
    readonly findings: Schema.$Array<Schema.Struct<{
        readonly id: Schema.String;
        readonly family: Schema.Literals<readonly ["container", "pulse", "socrates", "review", "execution"]>;
        readonly bucket: Schema.Literals<readonly ["tpm-apply", "operator-harmonize", "operator-decision"]>;
        readonly ref: Schema.String;
        readonly evidence: Schema.String;
        readonly fix: Schema.String;
        readonly url: Schema.optionalKey<Schema.String>;
    }>>;
    readonly unresolved: Schema.optionalKey<Schema.$Array<Schema.Struct<{
        readonly ref: Schema.String;
        readonly missing: Schema.String;
        readonly why: Schema.String;
    }>>>;
    readonly skipped_legs: Schema.$Array<Schema.Struct<{
        readonly leg: Schema.Literals<readonly ["linear", "socrates", "review-criteria", "github", "sessions"]>;
        readonly reason: Schema.String;
    }>>;
    readonly strict: Schema.Boolean;
    readonly exit: Schema.Literals<readonly [0, 1, 2]>;
}>;
export type TpmAuditReport = typeof TpmAuditReport.Type;
/** A snapshot from any adapter or `--snapshot` file, or every reason it is not one. */
export declare const decodeTpmAuditSnapshot: (input: unknown) => Result.Result<{
    readonly version: "tpm-audit/v1";
    readonly scope: {
        readonly kind: "repo" | "project" | "initiative";
        readonly ref: string;
    };
    readonly initiatives: readonly {
        readonly id: string;
        readonly name: string;
        readonly url: string;
        readonly status: "Planned" | "Active" | "Completed";
        readonly priority: number;
        readonly health: string | null;
        readonly target_date: string | null;
        readonly started_at: string | null;
        readonly completed_at: string | null;
        readonly health_updated_at: string | null;
        readonly last_update_at: string | null;
        readonly updates: number;
        readonly project_ids: readonly string[];
        readonly sub_initiative_ids: readonly string[];
        readonly labels: readonly string[];
    }[];
    readonly projects: readonly {
        readonly id: string;
        readonly name: string;
        readonly url: string;
        readonly state: "backlog" | "started" | "completed" | "canceled" | "paused" | "planned";
        readonly priority: number;
        readonly progress: number;
        readonly lead_id: string | null;
        readonly has_summary: boolean;
        readonly target_date: string | null;
        readonly started_at: string | null;
        readonly completed_at: string | null;
        readonly canceled_at: string | null;
        readonly health_updated_at: string | null;
        readonly last_update_at: string | null;
        readonly updates: number;
        readonly transitions: readonly {
            readonly to: "backlog" | "started" | "completed" | "canceled" | "paused" | "planned";
            readonly at: string;
        }[];
        readonly initiative_ids: readonly string[];
        readonly labels: readonly string[];
        readonly issues: {
            readonly triage: number;
            readonly backlog: number;
            readonly unstarted: number;
            readonly started: number;
            readonly done: number;
            readonly canceled: number;
        };
    }[];
    readonly repos: readonly {
        readonly path: string;
        readonly origin: string | null;
        readonly visibility: "public" | "private" | "no-remote";
        readonly review_md_in_sync: boolean | null;
        readonly review_mechanism: "both" | "none" | "adversarial-review" | "linear-review";
        readonly gitattributes_review: boolean;
        readonly review_md: boolean;
        readonly bootstrap_missing?: readonly string[] | undefined;
    }[];
    readonly socrates: {
        readonly pending_candidates: number;
        readonly epics: readonly {
            readonly issue: string;
            readonly day: string | null;
            readonly open_children: number;
            readonly project_id: string | null;
            readonly project?: string | null | undefined;
        }[];
        readonly oldest_pending_at: string | null;
        readonly enrolled_project_ids: readonly string[];
        readonly approved_prds?: readonly {
            readonly title: string;
            readonly project_id: string;
            readonly url?: string | null | undefined;
        }[] | undefined;
    } | null;
    readonly skipped_legs: readonly {
        readonly leg: "linear" | "sessions" | "github" | "socrates" | "review-criteria";
        readonly reason: string;
    }[];
    readonly taken_at: string;
    readonly issues?: readonly {
        readonly key: string;
        readonly title: string;
        readonly url: string | null;
        readonly state: {
            readonly name: string;
            readonly type: string;
        };
        readonly priority: number;
        readonly estimate: number | null;
        readonly labels: readonly string[];
        readonly created_at: string;
        readonly updated_at: string;
        readonly completed_at: string | null;
        readonly parent: string | null;
        readonly project_id: string | null;
        readonly project_name: string | null;
        readonly milestone: string | null;
        readonly description: string | null;
        readonly relations: readonly {
            readonly type: string;
            readonly key: string;
        }[];
        readonly inverse_relations: readonly {
            readonly type: string;
            readonly key: string;
        }[];
        readonly comments: readonly {
            readonly created_at: string;
            readonly body: string;
        }[];
    }[] | undefined;
    readonly sessions?: readonly {
        readonly id: string;
        readonly role: string;
        readonly issue: string | null;
        readonly cwd: string;
        readonly updated_at: string;
    }[] | undefined;
    readonly prs?: readonly {
        readonly repo: string;
        readonly number: number;
        readonly url: string | null;
        readonly created_at: string;
        readonly draft: boolean;
        readonly mergeable: string | null;
        readonly labels: readonly string[];
    }[] | undefined;
    readonly review_criteria?: readonly {
        readonly name: string;
        readonly repos: readonly string[];
        readonly enabled: boolean;
        readonly body?: string | undefined;
    }[] | null | undefined;
}, DecodeFailure>;
export declare const decodeTpmFinding: (input: unknown) => Result.Result<{
    readonly bucket: "tpm-apply" | "operator-harmonize" | "operator-decision";
    readonly fix: string;
    readonly id: string;
    readonly evidence: string;
    readonly ref: string;
    readonly family: "review" | "pulse" | "socrates" | "container" | "execution";
    readonly url?: string | undefined;
}, DecodeFailure>;
export declare const decodeTpmAuditReport: (input: unknown) => Result.Result<{
    readonly version: "tpm-audit/v1";
    readonly scope: {
        readonly kind: "repo" | "project" | "initiative";
        readonly ref: string;
    };
    readonly exit: 0 | 1 | 2;
    readonly findings: readonly {
        readonly bucket: "tpm-apply" | "operator-harmonize" | "operator-decision";
        readonly fix: string;
        readonly id: string;
        readonly evidence: string;
        readonly ref: string;
        readonly family: "review" | "pulse" | "socrates" | "container" | "execution";
        readonly url?: string | undefined;
    }[];
    readonly strict: boolean;
    readonly skipped_legs: readonly {
        readonly leg: "linear" | "sessions" | "github" | "socrates" | "review-criteria";
        readonly reason: string;
    }[];
    readonly taken_at: string;
    readonly unresolved?: readonly {
        readonly ref: string;
        readonly missing: string;
        readonly why: string;
    }[] | undefined;
}, DecodeFailure>;
