/**
 * `bus-envelope@1` and the bus subject grammar: the record the gateway
 * and the asks store put on the EVENTS queue for the bus, which the hub archives, the Bus DO
 * logs, and eris delivers to agent sessions. eris-internal vendors this file byte-for-byte and pins it by SHA, so
 * it imports only `effect` and `@sibylline-labs/hera/core` (the Hera root loads
 * `cloudflare:workers`).
 *
 * Design invariants it encodes:
 * - No field carries prose. Every leaf is a literal, a boolean, a bounded integer, or a string
 * checked by an anchored, bounded, whitespace-free pattern. Agents fetch the prose themselves
 * through `gh` or the Linear MCP, so the archive and the daemon's SQLite hold no workspace
 * content.
 * - Emitters decode with `decodeBusEnvelope`, which refuses a key the schema does not declare at
 * any depth; a reader that must survive an added optional fact decodes with
 * `Schema.decodeUnknownResult(BusEnvelope)`, which strips it.
 * - A new required field, a removed field or a removed literal is `bus-envelope@2`, never an edit
 * to `@1`. An added optional fact or an added literal stays `@1`, and is a PR here
 * plus an eris re-vendor.
 * - Closed vocabularies are copied from their source, never guessed: GitHub's from
 * docs.github.com/en/webhooks/webhook-events-and-payloads (read Nov-03-2026), Linear's from the
 * recorded deliveries in `testing/linear-webhooks.ts` and `linear/linear` `schema.graphql`
 * (`DocumentWebhookPayload`), an ask's from `ask@1` (`ask.ts` `AskState`,
 * `Door`, `Via`), which a contract test holds equal because this file imports nothing local,
 * and Logfire's from the alert delivery captured Nov-12-2026: the envelope keeps the
 * alert and run ids and a row count, never the alert's name, description or result rows.
 * - A `linear.issue` event carries the issue's label ids (`label_ids`), never their names:
 * a consumer matching a label holds its id, which a rename does not change.
 * - A `linear.comment` event carries its class as `comment_kind` (and `gate_verdict` for a
 * receipt or review), each a closed literal the gateway derives from the body; the body stays out.
 * - A `gh.issue_comment` or `gh.pull_request` event carries `review_request` only when the ingest Worker
 * admitted a review request from a linked, active org member; the comment's words stay on
 * GitHub, read by the consumer through `url`.
 * - An `ask` event names the ask by id and its enumerated shape only: the question,
 * option labels, free-text answer and names stay in the asks store, read by id.
 * - An `executor.event` names the app, the declared event, the source event id and the
 * subscription id, each a bounded identifier. The payload the app emitted stays in Executor. Its
 * `url` is the one Executor Cloud origin, because a delivery names no host.
 * - A `demeter.run` or `demeter.template` event names the run or template by id and carries
 * booleans and a stable error code: the prompt, the summary and the PR link stay in Demeter. A
 * `linear.agent_session` event carries no fact at all, and a `gates.policy` event only the saved
 * bundle's sha.
 * - A `mandate.request` or `mandate.node` event wakes a waiter on a signature or a revocation:
 * it names the request, the mandate and its root by id, never a handle, claim token, scope or amount,
 * and carries no authority, so its reader asks the mandate Worker again.
 * - A `gh.push` event names the pushed ref and commit: no commit message, author or diff. A
 * `ci.run` event names one run of a repo's CI script, its commit and the gate that failed: no log text.
 * - A subject is one of twenty forms (`yak:observation:<id>` from, the two
 * `executor:` forms from, the two `demeter:` forms and `gates:policy:<slug>` from
 *, `ci:run:<id>` from, the two `mandate:` forms from, and the two
 * `host:` forms `host:notice:<topic>/<host>` and `host:machine:<host>` from ). GitHub `owner/repo` is lowercase, so matching never folds
 * case; the normaliser lowercases. A pattern is a subject, or a prefix plus one trailing `*`
 * rooted at `gh:`, `linear:`, `logfire:`, `yak:`, `executor:`, `demeter:`, `gates:`, `ci:`, `mandate:` or `host:`; the glob is a raw string
 * prefix, not a segment match.
 * - `delivery_id` is the source's own delivery id (Linear `webhookId` delivery, GitHub
 * `X-GitHub-Delivery`, Logfire `logfire:<alertRunId>`), the per-org dedupe key.
 */
import * as Schema from "effect/Schema";
import type * as Result from "effect/Result";
import type { HeraSchemaError } from "@sibylline-labs/hera/core";
export declare const BUS_ENVELOPE_SCHEMA = "bus-envelope@1";
/** An ISO 8601 UTC datetime: a real calendar date (leap years included), `HH:MM` with optional
 * seconds and fraction, and `Z`. Shared with the event catalogue (`events.ts`), whose archived
 * payloads were all accepted under it, so it is neither tightened nor loosened. */
export declare const ISO_UTC_DATETIME: RegExp;
/** Each source type and the actions it emits. */
export declare const BUS_ACTIONS: {
    readonly "linear.issue": readonly ["create", "update", "remove"];
    readonly "linear.comment": readonly ["create", "update", "remove"];
    readonly "linear.document": readonly ["create", "update", "remove"];
    readonly "gh.pull_request": readonly ["assigned", "auto_merge_disabled", "auto_merge_enabled", "closed", "converted_to_draft", "demilestoned", "dequeued", "edited", "enqueued", "labeled", "locked", "milestoned", "opened", "ready_for_review", "reopened", "review_request_removed", "review_requested", "stacked", "synchronize", "unassigned", "unlabeled", "unlocked"];
    readonly "gh.pull_request_review": readonly ["dismissed", "edited", "submitted"];
    readonly "gh.pull_request_review_comment": readonly ["created", "deleted", "edited"];
    readonly "gh.issue_comment": readonly ["created", "deleted", "edited", "pinned", "unpinned"];
    readonly "gh.check_suite": readonly ["completed", "requested", "rerequested"];
    readonly "gh.workflow_run": readonly ["completed", "in_progress", "requested"];
    readonly "gh.push": readonly ["pushed", "deleted"];
    readonly ask: readonly ["created", "answered", "withdrawn", "held"];
    readonly "logfire.alert": readonly ["fired", "cleared", "errored"];
    readonly "executor.event": readonly ["emitted"];
    readonly "yak.checkpoint": readonly ["triaged", "fix-started", "pr-open", "merged", "released", "fixed", "wont-fix"];
    readonly "demeter.run": readonly ["queued", "running", "waiting_human", "succeeded", "failed", "cancelled", "budget_exceeded", "exported"];
    readonly "demeter.template": readonly ["warmed", "failed"];
    readonly "linear.agent_session": readonly ["created", "prompted", "stopped"];
    readonly "gates.policy": readonly ["updated"];
    readonly "ci.run": readonly ["queued", "running", "passed", "failed", "cancelled"];
    readonly "mandate.request": readonly ["signed"];
    readonly "mandate.node": readonly ["revoked"];
    readonly "host.notice": readonly ["emitted", "cleared"];
};
/** The subject forms (`ParsedSubject["kind"]`) an event of each type can carry. A
 * `linear.comment`, `linear.agent_session` or `ask` is emitted without a project; the bus log stamps its project on append
 * (`the hub/src/log.ts`). Emitter tests hold each list equal to what the producers send. */
export declare const BUS_SUBJECTS: {
    readonly "linear.issue": readonly ["linear:issue", "linear:team", "linear:project"];
    readonly "linear.comment": readonly ["linear:issue", "linear:team", "linear:project"];
    readonly "linear.document": readonly ["linear:document"];
    readonly "gh.pull_request": readonly ["gh:pr", "gh:repo", "linear:issue"];
    readonly "gh.pull_request_review": readonly ["gh:pr", "gh:repo", "linear:issue"];
    readonly "gh.pull_request_review_comment": readonly ["gh:pr", "gh:repo", "linear:issue"];
    readonly "gh.issue_comment": readonly ["gh:pr", "gh:repo", "linear:issue"];
    readonly "gh.check_suite": readonly ["gh:check", "gh:pr", "gh:repo"];
    readonly "gh.workflow_run": readonly ["gh:check", "gh:pr", "gh:repo"];
    readonly "gh.push": readonly ["gh:repo", "gh:check"];
    readonly ask: readonly ["linear:issue", "linear:team", "gh:pr", "linear:project"];
    readonly "logfire.alert": readonly ["logfire:alert", "logfire:project"];
    readonly "executor.event": readonly ["executor:event", "executor:app"];
    readonly "yak.checkpoint": readonly ["yak:observation"];
    readonly "demeter.run": readonly ["demeter:run", "gh:repo", "linear:issue"];
    readonly "demeter.template": readonly ["demeter:template", "gh:repo"];
    readonly "linear.agent_session": readonly ["linear:issue", "linear:team", "linear:project"];
    readonly "gates.policy": readonly ["gates:policy"];
    readonly "ci.run": readonly ["ci:run", "gh:repo", "gh:pr", "gh:check", "linear:issue"];
    readonly "mandate.request": readonly ["mandate:request", "mandate:node"];
    readonly "mandate.node": readonly ["mandate:node"];
    readonly "host.notice": readonly ["host:notice", "host:machine"];
};
export type BusType = keyof typeof BUS_ACTIONS;
export type BusAction = (typeof BUS_ACTIONS)[BusType][number];
export declare const BUS_TYPES: readonly BusType[];
/** Who acted, as the gateway classifies them: the operator, one of our own apps or bots, or
 * anyone else. */
export declare const ACTOR_TRUST: readonly ["operator", "ours", "external"];
export type ActorTrust = (typeof ACTOR_TRUST)[number];
/** Whether the source account that acted is a bot (a GitHub App or `[bot]` login) or a person. */
export declare const ACTOR_KINDS: readonly ["human", "bot"];
export type ActorKind = (typeof ACTOR_KINDS)[number];
/** Linear `WorkflowState.type`. */
export declare const LINEAR_STATE_TYPES: readonly ["triage", "backlog", "unstarted", "started", "completed", "canceled"];
/** The Linear issue fields an update can name as changed (from `updatedFrom` key names, mapped);
 * `other` names an update whose `updatedFrom` holds only keys outside the map (`sortOrder`,...). */
export declare const LINEAR_CHANGED_FIELDS: readonly ["assignee", "cycle", "delegate", "description", "due_date", "estimate", "labels", "parent", "priority", "project", "project_milestone", "state", "title", "other"];
/** GitHub check suite and workflow run `status`. */
export declare const GH_STATUSES: readonly ["queued", "in_progress", "completed", "requested", "waiting", "pending"];
/** GitHub check suite and workflow run `conclusion`. */
export declare const GH_CONCLUSIONS: readonly ["success", "failure", "neutral", "cancelled", "skipped", "timed_out", "action_required", "stale", "startup_failure"];
/** `ask@1`'s door (`ask.ts` `Door`). */
export declare const ASK_DOORS: readonly ["one-way", "two-way"];
/** `ask@1`'s answer channel (`ask.ts` `Via`). */
export declare const ASK_VIAS: readonly ["slack", "cli", "dash", "timeout"];
/** GitHub pull request review `state`. */
export declare const GH_REVIEW_STATES: readonly ["approved", "changes_requested", "commented", "dismissed"];
/** How an admitted pull request review request was made: a `@eris review` line
 * in a new PR comment, or the configured reviewer login requested on the PR. Set only by
 * `apps/ingest-github` after it verified a linked, active org member within the caps; never the
 * words that followed, which the consumer reads from the comment `url` names. */
export declare const GH_REVIEW_REQUESTS: readonly ["comment", "reviewer"];
export type GhReviewRequest = (typeof GH_REVIEW_REQUESTS)[number];
/** What a comment is: on Linear, as the gateway classifies its body, an eris gate
 * receipt, a doctrine broadcast, a close-out ledger, a claim notice, a deploy wait marker, an
 * adversarial review, a loop hand-back, a Socrates bot comment, an ask's Linear mirror or an evidence
 * note; on GitHub, as `apps/ingest-github` reads the author alone, a merge-train hold. A comment that
 * is none of them (a person writing) carries no kind. */
export declare const COMMENT_KINDS: readonly ["gate_receipt", "doctrine", "close_ledger", "claim_notice", "deploy_wait", "review_verdict", "handback", "socrates_bot", "ask_mirror", "evidence", "train_hold"];
export type CommentKind = (typeof COMMENT_KINDS)[number];
/** A gate receipt's or review's verdict, folded: `PASS`, `AMENDED` and `SKIPPED` pass. */
export declare const GATE_VERDICTS: readonly ["pass", "fail", "blocking"];
export type GateVerdict = (typeof GATE_VERDICTS)[number];
/** The container kind a Linear Document belongs to: project, team, issue, initiative, or
 * workspace (org). Closed literal enum so no workspace name or title can ride the envelope. */
export declare const LINEAR_DOCUMENT_CONTAINERS: readonly ["project", "team", "initiative", "issue", "workspace"];
export type LinearDocumentContainer = (typeof LINEAR_DOCUMENT_CONTAINERS)[number];
/** Who triggered a Linear entity webhook, normalized from Linear's `EntityActorWebhookPayload.type`
 * into a closed vocabulary: a workspace user, an OAuth client/app, an integration, an
 * external user, or `unknown` when absent or unrecognised. */
export declare const LINEAR_ACTOR_TYPES: readonly ["user", "oauth_client", "integration", "external_user", "unknown"];
export type LinearActorType = (typeof LINEAR_ACTOR_TYPES)[number];
/** The longest subject or pattern. */
export declare const SUBJECT_MAX = 255;
/** The most subjects one envelope carries. */
export declare const SUBJECTS_MAX = 16;
/** A GitHub `owner/name` in lowercase: the repo grammar of the `gh:` subjects, shared with `ask@1` `binds.repo`. */
export declare const GH_REPO_PATTERN = "[a-z0-9][a-z0-9-]{0,38}/[a-z0-9._-]{1,100}";
/** A host notice topic slug (e.g. `change`, `horsemen`) and host slug (e.g. `mini`, `org`). */
export declare const HOST_TOPIC_PATTERN = "[a-z0-9][a-z0-9._-]{0,31}";
export declare const HOST_NAME_PATTERN = "[a-z0-9][a-z0-9._-]{0,63}";
/** An Executor app slug: no dot, so `<app>.<event>` splits at its first one. */
export declare const EXECUTOR_APP_PATTERN = "[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?";
/** A declared Executor event name: dotted lower-case words, at most 64 characters. */
export declare const EXECUTOR_EVENT_PATTERN = "(?=[a-z0-9._-]{1,64}$)[a-z0-9]+(?:[._-][a-z0-9]+)*";
export type ParsedSubject = {
    readonly kind: "gh:check";
    readonly repo: string;
    readonly sha: string;
} | {
    readonly kind: "gh:pr";
    readonly repo: string;
    readonly number: number;
} | {
    readonly kind: "gh:repo";
    readonly repo: string;
} | {
    readonly kind: "linear:issue";
    readonly key: string;
} | {
    readonly kind: "linear:project";
    readonly slug: string;
} | {
    readonly kind: "linear:document";
    readonly slug: string;
} | {
    readonly kind: "linear:team";
    readonly key: string;
} | {
    readonly kind: "logfire:alert";
    readonly id: string;
} | {
    readonly kind: "logfire:project";
    readonly slug: string;
} | {
    readonly kind: "yak:observation";
    readonly id: string;
} | {
    readonly kind: "executor:app";
    readonly app: string;
} | {
    readonly kind: "executor:event";
    readonly app: string;
    readonly event: string;
} | {
    readonly kind: "demeter:run";
    readonly id: string;
} | {
    readonly kind: "demeter:template";
    readonly id: string;
} | {
    readonly kind: "gates:policy";
    readonly slug: string;
} | {
    readonly kind: "ci:run";
    readonly id: string;
} | {
    readonly kind: "mandate:request";
    readonly id: string;
} | {
    readonly kind: "mandate:node";
    readonly id: string;
} | {
    readonly kind: "host:notice";
    readonly topic: string;
    readonly host: string;
} | {
    readonly kind: "host:machine";
    readonly host: string;
};
/** Read a subject into its parts, or `null` when it is not exactly one of the twenty forms. Total over
 * `unknown`. */
export declare function parseSubject(raw: unknown): ParsedSubject | null;
/** The subject string for its parts; `parseSubject(formatSubject(p))` equals `p` for every part
 * set the grammar admits. */
export declare function formatSubject(subject: ParsedSubject): string;
/** A subscription pattern: an exact subject, or a prefix that ends in the only `*`. */
export type SubjectPattern = {
    readonly kind: "exact";
    readonly subject: string;
} | {
    readonly kind: "prefix";
    readonly prefix: string;
};
/** Read a subscription pattern, or `null`. A glob's prefix is printable ASCII with no whitespace
 * and no other `*`, and starts at one of the source roots `PREFIX_RE` lists, so `*` alone and `g*` are refused. */
export declare function parseSubjectPattern(raw: unknown): SubjectPattern | null;
/** Whether a subscription pattern selects a subject: equal, or the glob's prefix starts it. */
export declare function matchSubject(pattern: SubjectPattern, subject: string): boolean;
export declare const BusSubject: Schema.brand<Schema.String, "BusSubject">;
export type BusSubject = typeof BusSubject.Type;
/** A Linear entity UUID (document, project, team, initiative, issue, or organization): lowercase
 * canonical UUID, an opaque pointer, never a title or display name. */
export declare const LinearUuid: Schema.String;
/** A Linear label id: Linear's lowercase UUID, an opaque pointer, never the label's name. */
export declare const LinearLabelId: Schema.String;
/** The most label ids one `linear.issue` envelope carries. */
export declare const LINEAR_LABEL_IDS_MAX = 64;
/** An Executor event or subscription id: bounded and whitespace-free. The emitting app chooses an event
 * id, so it is held to 64 characters. */
export declare const ExecutorId: Schema.String;
/** The enumerated facts. Every key is optional: absent means the source did not state it. */
export declare const BusFacts: Schema.Struct<{
    readonly state_type: Schema.optionalKey<Schema.Literals<readonly ["triage", "backlog", "unstarted", "started", "completed", "canceled"]>>;
    readonly from_state_type: Schema.optionalKey<Schema.Literals<readonly ["triage", "backlog", "unstarted", "started", "completed", "canceled"]>>;
    readonly changed: Schema.optionalKey<Schema.$Array<Schema.Literals<readonly ["assignee", "cycle", "delegate", "description", "due_date", "estimate", "labels", "parent", "priority", "project", "project_milestone", "state", "title", "other"]>>>;
    readonly priority: Schema.optionalKey<Schema.Number>;
    readonly merged: Schema.optionalKey<Schema.Boolean>;
    readonly draft: Schema.optionalKey<Schema.Boolean>;
    readonly head_sha: Schema.optionalKey<Schema.String>;
    readonly status: Schema.optionalKey<Schema.Literals<readonly ["queued", "in_progress", "completed", "requested", "waiting", "pending"]>>;
    readonly conclusion: Schema.optionalKey<Schema.Literals<readonly ["success", "failure", "neutral", "cancelled", "skipped", "timed_out", "action_required", "stale", "startup_failure"]>>;
    readonly review_state: Schema.optionalKey<Schema.Literals<readonly ["approved", "changes_requested", "commented", "dismissed"]>>;
    readonly review_request: Schema.optionalKey<Schema.Literals<readonly ["comment", "reviewer"]>>;
    readonly ask_id: Schema.optionalKey<Schema.String>;
    readonly option: Schema.optionalKey<Schema.String>;
    readonly door: Schema.optionalKey<Schema.Literals<readonly ["one-way", "two-way"]>>;
    readonly blocking: Schema.optionalKey<Schema.Boolean>;
    readonly via: Schema.optionalKey<Schema.Literals<readonly ["slack", "cli", "dash", "timeout"]>>;
    readonly comment_kind: Schema.optionalKey<Schema.Literals<readonly ["gate_receipt", "doctrine", "close_ledger", "claim_notice", "deploy_wait", "review_verdict", "handback", "socrates_bot", "ask_mirror", "evidence", "train_hold"]>>;
    readonly gate_verdict: Schema.optionalKey<Schema.Literals<readonly ["pass", "fail", "blocking"]>>;
    readonly rows: Schema.optionalKey<Schema.Number>;
    readonly app: Schema.optionalKey<Schema.String>;
    readonly event: Schema.optionalKey<Schema.String>;
    readonly event_id: Schema.optionalKey<Schema.String>;
    readonly subscription_id: Schema.optionalKey<Schema.String>;
    readonly label_ids: Schema.optionalKey<Schema.$Array<Schema.String>>;
    readonly run_id: Schema.optionalKey<Schema.String>;
    readonly template_id: Schema.optionalKey<Schema.String>;
    readonly exported: Schema.optionalKey<Schema.Boolean>;
    readonly has_pr: Schema.optionalKey<Schema.Boolean>;
    readonly error_code: Schema.optionalKey<Schema.String>;
    readonly bundle_sha: Schema.optionalKey<Schema.String>;
    readonly ref: Schema.optionalKey<Schema.String>;
    readonly failed_gate: Schema.optionalKey<Schema.String>;
    readonly runner_size: Schema.optionalKey<Schema.String>;
    readonly request_id: Schema.optionalKey<Schema.String>;
    readonly mandate_id: Schema.optionalKey<Schema.String>;
    readonly root_id: Schema.optionalKey<Schema.String>;
    readonly document_id: Schema.optionalKey<Schema.String>;
    readonly container: Schema.optionalKey<Schema.Literals<readonly ["project", "team", "initiative", "issue", "workspace"]>>;
    readonly container_id: Schema.optionalKey<Schema.String>;
    readonly actor_type: Schema.optionalKey<Schema.Literals<readonly ["user", "oauth_client", "integration", "external_user", "unknown"]>>;
    readonly actor_kind: Schema.optionalKey<Schema.Literals<readonly ["human", "bot"]>>;
    readonly source: Schema.optionalKey<Schema.String>;
    readonly tag: Schema.optionalKey<Schema.String>;
}>;
export type BusFacts = typeof BusFacts.Type;
export declare const BusEnvelope: Schema.Struct<{
    readonly envelope: Schema.Literal<"bus-envelope@1">;
    readonly type: Schema.Literals<readonly ("ask" | "linear.issue" | "logfire.alert" | "gh.issue_comment" | "gh.pull_request" | "linear.comment" | "linear.document" | "gh.pull_request_review" | "gh.pull_request_review_comment" | "gh.check_suite" | "gh.workflow_run" | "gh.push" | "executor.event" | "yak.checkpoint" | "demeter.run" | "demeter.template" | "linear.agent_session" | "gates.policy" | "ci.run" | "mandate.request" | "mandate.node" | "host.notice")[]>;
    readonly action: Schema.Literals<readonly ("update" | "fixed" | "edited" | "released" | "revoked" | "answered" | "withdrawn" | "held" | "deleted" | "cleared" | "running" | "in_progress" | "queued" | "completed" | "stopped" | "waiting_human" | "budget_exceeded" | "cancelled" | "succeeded" | "failed" | "create" | "fired" | "passed" | "closed" | "opened" | "updated" | "remove" | "assigned" | "auto_merge_disabled" | "auto_merge_enabled" | "converted_to_draft" | "demilestoned" | "dequeued" | "enqueued" | "labeled" | "locked" | "milestoned" | "ready_for_review" | "reopened" | "review_request_removed" | "review_requested" | "stacked" | "synchronize" | "unassigned" | "unlabeled" | "unlocked" | "dismissed" | "submitted" | "created" | "pinned" | "unpinned" | "requested" | "rerequested" | "pushed" | "errored" | "emitted" | "triaged" | "fix-started" | "pr-open" | "merged" | "wont-fix" | "exported" | "warmed" | "prompted" | "signed")[]>;
    readonly subjects: Schema.$Array<Schema.brand<Schema.String, "BusSubject">>;
    readonly actor: Schema.String;
    readonly actor_trust: Schema.Literals<readonly ["operator", "ours", "external"]>;
    readonly url: Schema.String;
    readonly occurred_at: Schema.String;
    readonly delivery_id: Schema.String;
    readonly facts: Schema.Struct<{
        readonly state_type: Schema.optionalKey<Schema.Literals<readonly ["triage", "backlog", "unstarted", "started", "completed", "canceled"]>>;
        readonly from_state_type: Schema.optionalKey<Schema.Literals<readonly ["triage", "backlog", "unstarted", "started", "completed", "canceled"]>>;
        readonly changed: Schema.optionalKey<Schema.$Array<Schema.Literals<readonly ["assignee", "cycle", "delegate", "description", "due_date", "estimate", "labels", "parent", "priority", "project", "project_milestone", "state", "title", "other"]>>>;
        readonly priority: Schema.optionalKey<Schema.Number>;
        readonly merged: Schema.optionalKey<Schema.Boolean>;
        readonly draft: Schema.optionalKey<Schema.Boolean>;
        readonly head_sha: Schema.optionalKey<Schema.String>;
        readonly status: Schema.optionalKey<Schema.Literals<readonly ["queued", "in_progress", "completed", "requested", "waiting", "pending"]>>;
        readonly conclusion: Schema.optionalKey<Schema.Literals<readonly ["success", "failure", "neutral", "cancelled", "skipped", "timed_out", "action_required", "stale", "startup_failure"]>>;
        readonly review_state: Schema.optionalKey<Schema.Literals<readonly ["approved", "changes_requested", "commented", "dismissed"]>>;
        readonly review_request: Schema.optionalKey<Schema.Literals<readonly ["comment", "reviewer"]>>;
        readonly ask_id: Schema.optionalKey<Schema.String>;
        readonly option: Schema.optionalKey<Schema.String>;
        readonly door: Schema.optionalKey<Schema.Literals<readonly ["one-way", "two-way"]>>;
        readonly blocking: Schema.optionalKey<Schema.Boolean>;
        readonly via: Schema.optionalKey<Schema.Literals<readonly ["slack", "cli", "dash", "timeout"]>>;
        readonly comment_kind: Schema.optionalKey<Schema.Literals<readonly ["gate_receipt", "doctrine", "close_ledger", "claim_notice", "deploy_wait", "review_verdict", "handback", "socrates_bot", "ask_mirror", "evidence", "train_hold"]>>;
        readonly gate_verdict: Schema.optionalKey<Schema.Literals<readonly ["pass", "fail", "blocking"]>>;
        readonly rows: Schema.optionalKey<Schema.Number>;
        readonly app: Schema.optionalKey<Schema.String>;
        readonly event: Schema.optionalKey<Schema.String>;
        readonly event_id: Schema.optionalKey<Schema.String>;
        readonly subscription_id: Schema.optionalKey<Schema.String>;
        readonly label_ids: Schema.optionalKey<Schema.$Array<Schema.String>>;
        readonly run_id: Schema.optionalKey<Schema.String>;
        readonly template_id: Schema.optionalKey<Schema.String>;
        readonly exported: Schema.optionalKey<Schema.Boolean>;
        readonly has_pr: Schema.optionalKey<Schema.Boolean>;
        readonly error_code: Schema.optionalKey<Schema.String>;
        readonly bundle_sha: Schema.optionalKey<Schema.String>;
        readonly ref: Schema.optionalKey<Schema.String>;
        readonly failed_gate: Schema.optionalKey<Schema.String>;
        readonly runner_size: Schema.optionalKey<Schema.String>;
        readonly request_id: Schema.optionalKey<Schema.String>;
        readonly mandate_id: Schema.optionalKey<Schema.String>;
        readonly root_id: Schema.optionalKey<Schema.String>;
        readonly document_id: Schema.optionalKey<Schema.String>;
        readonly container: Schema.optionalKey<Schema.Literals<readonly ["project", "team", "initiative", "issue", "workspace"]>>;
        readonly container_id: Schema.optionalKey<Schema.String>;
        readonly actor_type: Schema.optionalKey<Schema.Literals<readonly ["user", "oauth_client", "integration", "external_user", "unknown"]>>;
        readonly actor_kind: Schema.optionalKey<Schema.Literals<readonly ["human", "bot"]>>;
        readonly source: Schema.optionalKey<Schema.String>;
        readonly tag: Schema.optionalKey<Schema.String>;
    }>;
}>;
export type BusEnvelope = typeof BusEnvelope.Type;
/** Decode an envelope, refusing any key the schema does not declare at any depth. Synchronous, so
 * it runs inside a Durable Object's SQLite transaction; the error's issues are value-stripped
 *. */
export declare function decodeBusEnvelope(raw: unknown): Result.Result<BusEnvelope, HeraSchemaError>;
