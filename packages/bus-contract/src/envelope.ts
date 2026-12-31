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
import { HeraSchema } from "@sibylline-labs/hera/core";
import type { HeraSchemaError } from "@sibylline-labs/hera/core";

export const BUS_ENVELOPE_SCHEMA = "bus-envelope@1";

/** An ISO 8601 UTC datetime: a real calendar date (leap years included), `HH:MM` with optional
 * seconds and fraction, and `Z`. Shared with the event catalogue (`events.ts`), whose archived
 * payloads were all accepted under it, so it is neither tightened nor loosened. */
export const ISO_UTC_DATETIME =
  /^((\d\d[2468][048]|\d\d[13579][26]|\d\d0[48]|[02468][048]00|[13579][26]00)-02-29|\d{4}-((0[13578]|1[02])-(0[1-9]|[12]\d|3[01])|(0[469]|11)-(0[1-9]|[12]\d|30)|(02)-(0[1-9]|1\d|2[0-8])))T([01]\d|2[0-3]):[0-5]\d(:[0-5]\d(\.\d+)?)?Z$/;

// ---------------------------------------------------------------------------
// Vocabularies
// ---------------------------------------------------------------------------

/** Each source type and the actions it emits. */
export const BUS_ACTIONS = {
  "linear.issue": ["create", "update", "remove"],
  "linear.comment": ["create", "update", "remove"],
  "linear.document": ["create", "update", "remove"],
  "gh.pull_request": [
    "assigned",
    "auto_merge_disabled",
    "auto_merge_enabled",
    "closed",
    "converted_to_draft",
    "demilestoned",
    "dequeued",
    "edited",
    "enqueued",
    "labeled",
    "locked",
    "milestoned",
    "opened",
    "ready_for_review",
    "reopened",
    "review_request_removed",
    "review_requested",
    "stacked",
    "synchronize",
    "unassigned",
    "unlabeled",
    "unlocked",
  ],
  "gh.pull_request_review": ["dismissed", "edited", "submitted"],
  "gh.pull_request_review_comment": ["created", "deleted", "edited"],
  "gh.issue_comment": ["created", "deleted", "edited", "pinned", "unpinned"],
  "gh.check_suite": ["completed", "requested", "rerequested"],
  "gh.workflow_run": ["completed", "in_progress", "requested"],
  // GitHub's `push` carries no action: the ingest derives it from whether the ref still points at a commit.
  "gh.push": ["pushed", "deleted"],
  ask: ["created", "answered", "withdrawn", "held"],
  "logfire.alert": ["fired", "cleared", "errored"],
  "executor.event": ["emitted"],
  // A fix loop's checkpoint on a vendor report: `yak.ts` `YAK_CHECKPOINT_STAGES`, copied because this
  // file imports nothing local; a contract test holds the two equal.
  "yak.checkpoint": ["triaged", "fix-started", "pr-open", "merged", "released", "fixed", "wont-fix"],
  // A cloud run's lifecycle. `exported` is its session captured for `teleport local`, beside the one
  // terminal action (`succeeded`, `failed`, `cancelled` or `budget_exceeded`) sent when it has settled.
  "demeter.run": ["queued", "running", "waiting_human", "succeeded", "failed", "cancelled", "budget_exceeded", "exported"],
  "demeter.template": ["warmed", "failed"],
  // Linear delivers `created` and `prompted`; `stopped` is a prompt whose activity signal is `stop`.
  "linear.agent_session": ["created", "prompted", "stopped"],
  "gates.policy": ["updated"],
  // One run of a repo's CI script on our own runners, told by whoever ran it (`POST /v1/bus/ci-events`).
  "ci.run": ["queued", "running", "passed", "failed", "cancelled"],
  // `@sibylline-labs/mandate`'s wake records, one per signed request and one per node a revocation ended.
  "mandate.request": ["signed"],
  "mandate.node": ["revoked"],
  // A host-level state change or operator notice (`POST /v1/bus/host-notices`).
  "host.notice": ["emitted", "cleared"],
} as const;

/** The subject forms (`ParsedSubject["kind"]`) an event of each type can carry. A
 * `linear.comment`, `linear.agent_session` or `ask` is emitted without a project; the bus log stamps its project on append
 * (`the hub/src/log.ts`). Emitter tests hold each list equal to what the producers send. */
export const BUS_SUBJECTS = {
  "linear.issue": ["linear:issue", "linear:team", "linear:project"],
  "linear.comment": ["linear:issue", "linear:team", "linear:project"],
  "linear.document": ["linear:document"],
  "gh.pull_request": ["gh:pr", "gh:repo", "linear:issue"],
  "gh.pull_request_review": ["gh:pr", "gh:repo", "linear:issue"],
  "gh.pull_request_review_comment": ["gh:pr", "gh:repo", "linear:issue"],
  "gh.issue_comment": ["gh:pr", "gh:repo", "linear:issue"],
  "gh.check_suite": ["gh:check", "gh:pr", "gh:repo"],
  "gh.workflow_run": ["gh:check", "gh:pr", "gh:repo"],
  "gh.push": ["gh:repo", "gh:check"],
  ask: ["linear:issue", "linear:team", "gh:pr", "linear:project"],
  "logfire.alert": ["logfire:alert", "logfire:project"],
  "executor.event": ["executor:event", "executor:app"],
  "yak.checkpoint": ["yak:observation"],
  "demeter.run": ["demeter:run", "gh:repo", "linear:issue"],
  "demeter.template": ["demeter:template", "gh:repo"],
  "linear.agent_session": ["linear:issue", "linear:team", "linear:project"],
  "gates.policy": ["gates:policy"],
  "ci.run": ["ci:run", "gh:repo", "gh:pr", "gh:check", "linear:issue"],
  "mandate.request": ["mandate:request", "mandate:node"],
  "mandate.node": ["mandate:node"],
  "host.notice": ["host:notice", "host:machine"],
} as const satisfies Record<keyof typeof BUS_ACTIONS, readonly ParsedSubject["kind"][]>;

export type BusType = keyof typeof BUS_ACTIONS;
export type BusAction = (typeof BUS_ACTIONS)[BusType][number];

export const BUS_TYPES = Object.keys(BUS_ACTIONS) as readonly BusType[];
const ALL_ACTIONS: readonly BusAction[] = [...new Set(Object.values(BUS_ACTIONS).flat())];

/** Who acted, as the gateway classifies them: the operator, one of our own apps or bots, or
 * anyone else. */
export const ACTOR_TRUST = ["operator", "ours", "external"] as const;
export type ActorTrust = (typeof ACTOR_TRUST)[number];

/** Whether the source account that acted is a bot (a GitHub App or `[bot]` login) or a person. */
export const ACTOR_KINDS = ["human", "bot"] as const;
export type ActorKind = (typeof ACTOR_KINDS)[number];

/** Linear `WorkflowState.type`. */
export const LINEAR_STATE_TYPES = ["triage", "backlog", "unstarted", "started", "completed", "canceled"] as const;

/** The Linear issue fields an update can name as changed (from `updatedFrom` key names, mapped);
 * `other` names an update whose `updatedFrom` holds only keys outside the map (`sortOrder`,...). */
export const LINEAR_CHANGED_FIELDS = [
  "assignee",
  "cycle",
  "delegate",
  "description",
  "due_date",
  "estimate",
  "labels",
  "parent",
  "priority",
  "project",
  "project_milestone",
  "state",
  "title",
  "other",
] as const;

/** GitHub check suite and workflow run `status`. */
export const GH_STATUSES = ["queued", "in_progress", "completed", "requested", "waiting", "pending"] as const;

/** GitHub check suite and workflow run `conclusion`. */
export const GH_CONCLUSIONS = [
  "success",
  "failure",
  "neutral",
  "cancelled",
  "skipped",
  "timed_out",
  "action_required",
  "stale",
  "startup_failure",
] as const;

/** `ask@1`'s door (`ask.ts` `Door`). */
export const ASK_DOORS = ["one-way", "two-way"] as const;

/** `ask@1`'s answer channel (`ask.ts` `Via`). */
export const ASK_VIAS = ["slack", "cli", "dash", "timeout"] as const;

/** GitHub pull request review `state`. */
export const GH_REVIEW_STATES = ["approved", "changes_requested", "commented", "dismissed"] as const;

/** How an admitted pull request review request was made: a `@eris review` line
 * in a new PR comment, or the configured reviewer login requested on the PR. Set only by
 * `apps/ingest-github` after it verified a linked, active org member within the caps; never the
 * words that followed, which the consumer reads from the comment `url` names. */
export const GH_REVIEW_REQUESTS = ["comment", "reviewer"] as const;
export type GhReviewRequest = (typeof GH_REVIEW_REQUESTS)[number];

/** What a comment is: on Linear, as the gateway classifies its body, an eris gate
 * receipt, a doctrine broadcast, a close-out ledger, a claim notice, a deploy wait marker, an
 * adversarial review, a loop hand-back, a Socrates bot comment, an ask's Linear mirror or an evidence
 * note; on GitHub, as `apps/ingest-github` reads the author alone, a merge-train hold. A comment that
 * is none of them (a person writing) carries no kind. */
export const COMMENT_KINDS = [
  "gate_receipt",
  "doctrine",
  "close_ledger",
  "claim_notice",
  "deploy_wait",
  "review_verdict",
  "handback",
  "socrates_bot",
  "ask_mirror",
  "evidence",
  "train_hold",
] as const;
export type CommentKind = (typeof COMMENT_KINDS)[number];

/** A gate receipt's or review's verdict, folded: `PASS`, `AMENDED` and `SKIPPED` pass. */
export const GATE_VERDICTS = ["pass", "fail", "blocking"] as const;
export type GateVerdict = (typeof GATE_VERDICTS)[number];

/** The container kind a Linear Document belongs to: project, team, issue, initiative, or
 * workspace (org). Closed literal enum so no workspace name or title can ride the envelope. */
export const LINEAR_DOCUMENT_CONTAINERS = ["project", "team", "initiative", "issue", "workspace"] as const;
export type LinearDocumentContainer = (typeof LINEAR_DOCUMENT_CONTAINERS)[number];

/** Who triggered a Linear entity webhook, normalized from Linear's `EntityActorWebhookPayload.type`
 * into a closed vocabulary: a workspace user, an OAuth client/app, an integration, an
 * external user, or `unknown` when absent or unrecognised. */
export const LINEAR_ACTOR_TYPES = ["user", "oauth_client", "integration", "external_user", "unknown"] as const;
export type LinearActorType = (typeof LINEAR_ACTOR_TYPES)[number];

// ---------------------------------------------------------------------------
// Subject grammar
// ---------------------------------------------------------------------------

/** The longest subject or pattern. */
export const SUBJECT_MAX = 255;
/** The most subjects one envelope carries. */
export const SUBJECTS_MAX = 16;

/** A GitHub `owner/name` in lowercase: the repo grammar of the `gh:` subjects, shared with `ask@1` `binds.repo`. */
export const GH_REPO_PATTERN = "[a-z0-9][a-z0-9-]{0,38}/[a-z0-9._-]{1,100}";
const REPO = GH_REPO_PATTERN;
const LINEAR_KEY = "[A-Z0-9]{2,10}-[1-9][0-9]*";

const GH_CHECK_RE = new RegExp(`^gh:check:(${REPO})@([0-9a-f]{40})$`);
const GH_PR_RE = new RegExp(`^gh:pr:(${REPO})#([1-9][0-9]{0,9})$`);
const GH_REPO_RE = new RegExp(`^gh:repo:(${REPO})$`);
const LINEAR_ISSUE_RE = new RegExp(`^linear:issue:(${LINEAR_KEY})$`);
const LINEAR_PROJECT_RE = /^linear:project:([a-z0-9]+(?:-[a-z0-9]+)*)$/;
const LINEAR_DOCUMENT_RE = /^linear:document:([a-z0-9]+(?:-[a-z0-9]+)*)$/;
const LINEAR_TEAM_RE = /^linear:team:([A-Z0-9]{2,10})$/;
const LOGFIRE_ALERT_RE = /^logfire:alert:([0-9a-f-]{36})$/;
const LOGFIRE_PROJECT_RE = /^logfire:project:([a-z0-9][a-z0-9-]{0,62})$/;
/** A vendor report by its observation id, a ULID. */
const YAK_OBSERVATION_RE = /^yak:observation:([0-9A-HJKMNP-TV-Z]{26})$/;

/** A Demeter run or template by its ULID. */
const DEMETER_RUN_RE = /^demeter:run:([0-9A-HJKMNP-TV-Z]{26})$/;
const DEMETER_TEMPLATE_RE = /^demeter:template:([0-9A-HJKMNP-TV-Z]{26})$/;
/** A Doctrine policy by its scope inside the org, `org` for the org's own. */
const GATES_POLICY_RE = /^gates:policy:([a-z0-9][a-z0-9-]{0,62})$/;

/** One CI run by its runner's own id, such as a Kubernetes Job name. */
const CI_RUN_RE = /^ci:run:([A-Za-z0-9][A-Za-z0-9._-]{0,63})$/;

/** A mandate root request or a mandate node by its ULID. */
const MANDATE_REQUEST_RE = /^mandate:request:([0-9A-HJKMNP-TV-Z]{26})$/;
const MANDATE_NODE_RE = /^mandate:node:([0-9A-HJKMNP-TV-Z]{26})$/;

/** A host notice topic slug (e.g. `change`, `horsemen`) and host slug (e.g. `mini`, `org`). */
export const HOST_TOPIC_PATTERN = "[a-z0-9][a-z0-9._-]{0,31}";
export const HOST_NAME_PATTERN = "[a-z0-9][a-z0-9._-]{0,63}";
const HOST_NOTICE_RE = new RegExp(`^host:notice:(${HOST_TOPIC_PATTERN})\\/(${HOST_NAME_PATTERN})$`);
const HOST_MACHINE_RE = new RegExp(`^host:machine:(${HOST_NAME_PATTERN})$`);

/** An Executor app slug: no dot, so `<app>.<event>` splits at its first one. */
export const EXECUTOR_APP_PATTERN = "[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?";
/** A declared Executor event name: dotted lower-case words, at most 64 characters. */
export const EXECUTOR_EVENT_PATTERN = "(?=[a-z0-9._-]{1,64}$)[a-z0-9]+(?:[._-][a-z0-9]+)*";
const EXECUTOR_APP_RE = new RegExp(`^executor:app:(${EXECUTOR_APP_PATTERN})$`);
const EXECUTOR_EVENT_RE = new RegExp(`^executor:event:(${EXECUTOR_APP_PATTERN})\\.(${EXECUTOR_EVENT_PATTERN})$`);

/** Every subject form at once: the schema's pattern. `parseSubject` is the per-form reading. */
const SUBJECT_RE = new RegExp(
  [
    GH_CHECK_RE,
    GH_PR_RE,
    GH_REPO_RE,
    LINEAR_ISSUE_RE,
    LINEAR_PROJECT_RE,
    LINEAR_DOCUMENT_RE,
    LINEAR_TEAM_RE,
    LOGFIRE_ALERT_RE,
    LOGFIRE_PROJECT_RE,
    YAK_OBSERVATION_RE,
    EXECUTOR_APP_RE,
    EXECUTOR_EVENT_RE,
    DEMETER_RUN_RE,
    DEMETER_TEMPLATE_RE,
    GATES_POLICY_RE,
    CI_RUN_RE,
    MANDATE_REQUEST_RE,
    MANDATE_NODE_RE,
    HOST_NOTICE_RE,
    HOST_MACHINE_RE,
  ]
    .map((re) => `(?:${re.source})`)
    .join("|"),
);

export type ParsedSubject =
  | { readonly kind: "gh:check"; readonly repo: string; readonly sha: string }
  | { readonly kind: "gh:pr"; readonly repo: string; readonly number: number }
  | { readonly kind: "gh:repo"; readonly repo: string }
  | { readonly kind: "linear:issue"; readonly key: string }
  | { readonly kind: "linear:project"; readonly slug: string }
  | { readonly kind: "linear:document"; readonly slug: string }
  | { readonly kind: "linear:team"; readonly key: string }
  | { readonly kind: "logfire:alert"; readonly id: string }
  | { readonly kind: "logfire:project"; readonly slug: string }
  | { readonly kind: "yak:observation"; readonly id: string }
  | { readonly kind: "executor:app"; readonly app: string }
  | { readonly kind: "executor:event"; readonly app: string; readonly event: string }
  | { readonly kind: "demeter:run"; readonly id: string }
  | { readonly kind: "demeter:template"; readonly id: string }
  | { readonly kind: "gates:policy"; readonly slug: string }
  | { readonly kind: "ci:run"; readonly id: string }
  | { readonly kind: "mandate:request"; readonly id: string }
  | { readonly kind: "mandate:node"; readonly id: string }
  | { readonly kind: "host:notice"; readonly topic: string; readonly host: string }
  | { readonly kind: "host:machine"; readonly host: string };

/** Read a subject into its parts, or `null` when it is not exactly one of the twenty forms. Total over
 * `unknown`. */
export function parseSubject(raw: unknown): ParsedSubject | null {
  if (typeof raw !== "string" || raw.length > SUBJECT_MAX) return null;
  let m: RegExpExecArray | null;
  if ((m = GH_CHECK_RE.exec(raw))) return { kind: "gh:check", repo: m[1]!, sha: m[2]! };
  if ((m = GH_PR_RE.exec(raw))) return { kind: "gh:pr", repo: m[1]!, number: Number(m[2]) };
  if ((m = GH_REPO_RE.exec(raw))) return { kind: "gh:repo", repo: m[1]! };
  if ((m = LINEAR_ISSUE_RE.exec(raw))) return { kind: "linear:issue", key: m[1]! };
  if ((m = LINEAR_PROJECT_RE.exec(raw))) return { kind: "linear:project", slug: m[1]! };
  if ((m = LINEAR_DOCUMENT_RE.exec(raw))) return { kind: "linear:document", slug: m[1]! };
  if ((m = LINEAR_TEAM_RE.exec(raw))) return { kind: "linear:team", key: m[1]! };
  if ((m = LOGFIRE_ALERT_RE.exec(raw))) return { kind: "logfire:alert", id: m[1]! };
  if ((m = LOGFIRE_PROJECT_RE.exec(raw))) return { kind: "logfire:project", slug: m[1]! };
  if ((m = YAK_OBSERVATION_RE.exec(raw))) return { kind: "yak:observation", id: m[1]! };
  if ((m = EXECUTOR_APP_RE.exec(raw))) return { kind: "executor:app", app: m[1]! };
  if ((m = EXECUTOR_EVENT_RE.exec(raw))) return { kind: "executor:event", app: m[1]!, event: m[2]! };
  if ((m = DEMETER_RUN_RE.exec(raw))) return { kind: "demeter:run", id: m[1]! };
  if ((m = DEMETER_TEMPLATE_RE.exec(raw))) return { kind: "demeter:template", id: m[1]! };
  if ((m = GATES_POLICY_RE.exec(raw))) return { kind: "gates:policy", slug: m[1]! };
  if ((m = CI_RUN_RE.exec(raw))) return { kind: "ci:run", id: m[1]! };
  if ((m = MANDATE_REQUEST_RE.exec(raw))) return { kind: "mandate:request", id: m[1]! };
  if ((m = MANDATE_NODE_RE.exec(raw))) return { kind: "mandate:node", id: m[1]! };
  if ((m = HOST_NOTICE_RE.exec(raw))) return { kind: "host:notice", topic: m[1]!, host: m[2]! };
  if ((m = HOST_MACHINE_RE.exec(raw))) return { kind: "host:machine", host: m[1]! };
  return null;
}

/** The subject string for its parts; `parseSubject(formatSubject(p))` equals `p` for every part
 * set the grammar admits. */
export function formatSubject(subject: ParsedSubject): string {
  switch (subject.kind) {
    case "gh:check":
      return `gh:check:${subject.repo}@${subject.sha}`;
    case "gh:pr":
      return `gh:pr:${subject.repo}#${subject.number}`;
    case "gh:repo":
      return `gh:repo:${subject.repo}`;
    case "linear:issue":
      return `linear:issue:${subject.key}`;
    case "linear:project":
      return `linear:project:${subject.slug}`;
    case "linear:document":
      return `linear:document:${subject.slug}`;
    case "linear:team":
      return `linear:team:${subject.key}`;
    case "logfire:alert":
      return `logfire:alert:${subject.id}`;
    case "logfire:project":
      return `logfire:project:${subject.slug}`;
    case "yak:observation":
      return `yak:observation:${subject.id}`;
    case "executor:app":
      return `executor:app:${subject.app}`;
    case "executor:event":
      return `executor:event:${subject.app}.${subject.event}`;
    case "demeter:run":
      return `demeter:run:${subject.id}`;
    case "demeter:template":
      return `demeter:template:${subject.id}`;
    case "gates:policy":
      return `gates:policy:${subject.slug}`;
    case "ci:run":
      return `ci:run:${subject.id}`;
    case "mandate:request":
      return `mandate:request:${subject.id}`;
    case "mandate:node":
      return `mandate:node:${subject.id}`;
    case "host:notice":
      return `host:notice:${subject.topic}/${subject.host}`;
    case "host:machine":
      return `host:machine:${subject.host}`;
  }
}

/** A subscription pattern: an exact subject, or a prefix that ends in the only `*`. */
export type SubjectPattern =
  | { readonly kind: "exact"; readonly subject: string }
  | { readonly kind: "prefix"; readonly prefix: string };

const PREFIX_RE = /^(?:gh|linear|logfire|yak|executor|demeter|gates|ci|mandate|host):[!-)+-~]*$/;

/** Read a subscription pattern, or `null`. A glob's prefix is printable ASCII with no whitespace
 * and no other `*`, and starts at one of the source roots `PREFIX_RE` lists, so `*` alone and `g*` are refused. */
export function parseSubjectPattern(raw: unknown): SubjectPattern | null {
  if (typeof raw !== "string" || raw.length > SUBJECT_MAX) return null;
  if (raw.endsWith("*")) {
    const prefix = raw.slice(0, -1);
    return PREFIX_RE.test(prefix) ? { kind: "prefix", prefix } : null;
  }
  return parseSubject(raw) ? { kind: "exact", subject: raw } : null;
}

/** Whether a subscription pattern selects a subject: equal, or the glob's prefix starts it. */
export function matchSubject(pattern: SubjectPattern, subject: string): boolean {
  return pattern.kind === "exact" ? pattern.subject === subject : subject.startsWith(pattern.prefix);
}

// ---------------------------------------------------------------------------
// Schema
// ---------------------------------------------------------------------------

export const BusSubject = Schema.String.check(
  Schema.isMaxLength(SUBJECT_MAX),
  Schema.isPattern(SUBJECT_RE, { expected: "a bus subject" }),
).pipe(Schema.brand("BusSubject"));
export type BusSubject = typeof BusSubject.Type;

/** A Linear user or app id, or a GitHub login (`name[bot]` included). */
const ActorRef = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9._:[\]-]{0,127}$/, { expected: "an actor ref" }),
);

/** The source's delivery id. */
const DeliveryId = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/, { expected: "a delivery id" }),
);

/** A Linear issue, comment, project or document link without the title slug, a GitHub link, a Logfire alert
 * link (`logfire-us` or `logfire-eu`, an optional `alertRunId` query and nothing else), or a page on the
 * dash: a vendor report's (`/yak/support/<observation id>`), a Demeter run's
 * (`/demeter/runs/<run id>`), the Demeter templates', the Doctrines', the Bus overview page
 * (`/bus`), or the Mandate page and one root request's under it. */
const BusUrl = Schema.String.check(
  Schema.isMaxLength(512),
  Schema.isPattern(
    /^(?:https:\/\/linear\.app\/[a-z0-9-]{1,64}\/(?:issue\/[A-Z0-9]{2,10}-[1-9][0-9]*(?:#comment-[0-9a-f-]{8,36})?|project\/[a-z0-9]+(?:-[a-z0-9]+)*|document\/[a-z0-9]+(?:-[a-z0-9]+)*)|https:\/\/github\.com\/[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}(?:\/[A-Za-z0-9._-]{1,100}){0,6}(?:#[A-Za-z0-9_-]{1,64})?|https:\/\/logfire-(?:us|eu)\.pydantic\.dev\/[a-z0-9][a-z0-9-]{0,62}\/[a-z0-9][a-z0-9-]{0,62}\/alerts\/[0-9a-f-]{36}(?:\?alertRunId=[0-9a-f-]{36})?|https:\/\/dash\.sibylline\.group\/(?:(?:yak\/support|demeter\/runs)\/[0-9A-HJKMNP-TV-Z]{26}|demeter\/templates|gates\/doctrines|bus|mandate(?:\/requests\/[0-9A-HJKMNP-TV-Z]{26})?)|https:\/\/app\.executor\.sh)$/,
    { expected: "a Linear, GitHub, Logfire alert, dash or Executor link with no title slug" },
  ),
);

/** Logfire's alert row count, capped so a customer's result-set size stays a small bounded number. */
const LOGFIRE_ROWS_MAX = 10_000;

const Timestamp = Schema.String.check(Schema.isPattern(ISO_UTC_DATETIME, { expected: "an ISO 8601 UTC datetime" }));

/** A Linear entity UUID (document, project, team, initiative, issue, or organization): lowercase
 * canonical UUID, an opaque pointer, never a title or display name. */
export const LinearUuid = Schema.String.check(
  Schema.isPattern(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/, { expected: "a Linear UUID" }),
);

/** A Linear label id: Linear's lowercase UUID, an opaque pointer, never the label's name. */
export const LinearLabelId = Schema.String.check(
  Schema.isPattern(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/, { expected: "a Linear label id" }),
);
/** The most label ids one `linear.issue` envelope carries. */
export const LINEAR_LABEL_IDS_MAX = 64;

/** Linear issue priority, 0 (none) to 4 (low). */
const LinearPriority = Schema.Number.check(Schema.isInt(), Schema.isBetween({ minimum: 0, maximum: 4 }));

/** An Executor event or subscription id: bounded and whitespace-free. The emitting app chooses an event
 * id, so it is held to 64 characters. */
export const ExecutorId = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/, { expected: "an Executor id" }),
);

/** A Demeter run or template id, or a mandate request or node id. */
const UlidRef = Schema.String.check(Schema.isPattern(/^[0-9A-HJKMNP-TV-Z]{26}$/u, { expected: "a ULID" }));

/** A pushed branch or tag, as git spells it: `refs/heads/` or `refs/tags/`, then path parts of git's safe
 * ASCII characters. No part starts or ends with a dot, ends in `.lock` or holds `..`, so prose, whitespace
 * and shell metacharacters have nowhere to sit. */
const GitRef = Schema.String.check(
  Schema.isMaxLength(255),
  Schema.isPattern(
    /^refs\/(?:heads|tags)(?:\/(?!\.)(?![A-Za-z0-9._@+#=-]*(?:\.\.|\.(?:lock)?(?:\/|$)))[A-Za-z0-9._@+#=-]+)+$/,
    { expected: "a branch or tag ref" },
  ),
);

/** The enumerated facts. Every key is optional: absent means the source did not state it. */
export const BusFacts = Schema.Struct({
  state_type: Schema.optionalKey(Schema.Literals(LINEAR_STATE_TYPES)), // lint-unread: wire contract field; its readers are the bus consumers, outside contracts
  from_state_type: Schema.optionalKey(Schema.Literals(LINEAR_STATE_TYPES)), // lint-unread: wire contract field; its readers are the bus consumers, outside contracts
  changed: Schema.optionalKey( // lint-unread: wire contract field; its readers are the bus consumers, outside contracts
    Schema.Array(Schema.Literals(LINEAR_CHANGED_FIELDS)).check(
      Schema.isMaxLength(LINEAR_CHANGED_FIELDS.length),
      Schema.isUnique(),
    ),
  ),
  priority: Schema.optionalKey(LinearPriority), // lint-unread: wire contract field; its readers are the bus consumers, outside contracts
  merged: Schema.optionalKey(Schema.Boolean), // lint-unread: wire contract field; its readers are the bus consumers, outside contracts
  draft: Schema.optionalKey(Schema.Boolean), // lint-unread: wire contract field; its readers are the bus consumers, outside contracts
  head_sha: Schema.optionalKey( // lint-unread: wire contract field; its readers are the bus consumers, outside contracts
    Schema.String.check(Schema.isPattern(/^[0-9a-f]{40}$/, { expected: "a 40-hex commit sha" })),
  ),
  status: Schema.optionalKey(Schema.Literals(GH_STATUSES)), // lint-unread: wire contract field, validated on decode and passed on whole; its reader is outside this workspace
  conclusion: Schema.optionalKey(Schema.Literals(GH_CONCLUSIONS)), // lint-unread: wire contract field; its readers are the bus consumers, outside contracts
  review_state: Schema.optionalKey(Schema.Literals(GH_REVIEW_STATES)), // lint-unread: wire contract field; its readers are the bus consumers, outside contracts
  review_request: Schema.optionalKey(Schema.Literals(GH_REVIEW_REQUESTS)), // lint-unread: wire contract field; its reader is the review consumer (eris acp review), outside contracts
  ask_id: Schema.optionalKey( // lint-unread: wire contract field; its readers are the bus consumers, outside contracts
    Schema.String.check(Schema.isPattern(/^[0-9A-HJKMNP-TV-Z]{26}$/u, { expected: "a ULID ask id" })),
  ),
  option: Schema.optionalKey( // lint-unread: wire contract field; its readers are the bus consumers, outside contracts
    Schema.String.check(Schema.isPattern(/^[a-z0-9][a-z0-9_-]{0,39}$/, { expected: "an ask option id" })),
  ),
  door: Schema.optionalKey(Schema.Literals(ASK_DOORS)), // lint-unread: wire contract field; its readers are the bus consumers, outside contracts
  blocking: Schema.optionalKey(Schema.Boolean), // lint-unread: wire contract field; its readers are the bus consumers, outside contracts
  via: Schema.optionalKey(Schema.Literals(ASK_VIAS)), // lint-unread: wire contract field; its readers are the bus consumers, outside contracts
  comment_kind: Schema.optionalKey(Schema.Literals(COMMENT_KINDS)), // lint-unread: wire contract field; its readers are the bus consumers, outside contracts
  gate_verdict: Schema.optionalKey(Schema.Literals(GATE_VERDICTS)), // lint-unread: wire contract field; its readers are the bus consumers, outside contracts
  rows: Schema.optionalKey( // lint-unread: wire contract field; its readers are the bus consumers, outside contracts
    Schema.Number.check(Schema.isInt(), Schema.isBetween({ minimum: 0, maximum: LOGFIRE_ROWS_MAX })),
  ),
  app: Schema.optionalKey( // lint-unread: wire contract field; its readers are the bus consumers, outside contracts
    Schema.String.check(Schema.isPattern(new RegExp(`^${EXECUTOR_APP_PATTERN}$`), { expected: "an Executor app slug" })),
  ),
  event: Schema.optionalKey( // lint-unread: wire contract field; its readers are the bus consumers, outside contracts
    Schema.String.check(Schema.isPattern(new RegExp(`^${EXECUTOR_EVENT_PATTERN}$`), { expected: "an Executor event name" })),
  ),
  event_id: Schema.optionalKey(ExecutorId), // lint-unread: wire contract field; its readers are the bus consumers, outside contracts
  subscription_id: Schema.optionalKey(ExecutorId), // lint-unread: wire contract field; its readers are the bus consumers, outside contracts
  label_ids: Schema.optionalKey( // lint-unread: wire contract field; its readers are the bus consumers (the hub → Demeter trigger dispatch)
    Schema.Array(LinearLabelId).check(Schema.isMinLength(1), Schema.isMaxLength(LINEAR_LABEL_IDS_MAX), Schema.isUnique()),
  ),
  run_id: Schema.optionalKey(UlidRef), // lint-unread: wire contract field; its readers are the bus consumers, outside contracts
  template_id: Schema.optionalKey(UlidRef), // lint-unread: wire contract field; its readers are the bus consumers, outside contracts
  exported: Schema.optionalKey(Schema.Boolean), // lint-unread: wire contract field; its readers are the bus consumers, outside contracts
  has_pr: Schema.optionalKey(Schema.Boolean), // lint-unread: wire contract field; its readers are the bus consumers, outside contracts
  error_code: Schema.optionalKey( // lint-unread: wire contract field; its readers are the bus consumers, outside contracts
    Schema.String.check(Schema.isPattern(/^[a-z][a-z0-9_]{0,63}$/, { expected: "a stable error code" })),
  ),
  bundle_sha: Schema.optionalKey( // lint-unread: wire contract field; its readers are the bus consumers, outside contracts
    // The gates bundle's 12-hex sha (pantheon-contracts `computeGatesBundleSha`).
    Schema.String.check(Schema.isPattern(/^[0-9a-f]{12}$/, { expected: "a 12-hex bundle sha" })),
  ),
  ref: Schema.optionalKey(GitRef),
  failed_gate: Schema.optionalKey( // lint-unread: wire contract field; its readers are the bus consumers, outside contracts
    Schema.String.check(Schema.isPattern(/^[a-z0-9][a-z0-9:._-]{0,63}$/, { expected: "a CI gate name" })),
  ),
  runner_size: Schema.optionalKey( // lint-unread: wire contract field; its readers are the bus consumers, outside contracts
    Schema.String.check(Schema.isPattern(/^[a-z0-9][a-z0-9-]{0,31}$/, { expected: "a runner size label" })),
  ),
  request_id: Schema.optionalKey(UlidRef), // lint-unread: wire contract field; its readers are the bus consumers, outside contracts
  mandate_id: Schema.optionalKey(UlidRef), // lint-unread: wire contract field; its readers are the bus consumers, outside contracts
  root_id: Schema.optionalKey(UlidRef), // lint-unread: wire contract field; its readers are the bus consumers, outside contracts
  document_id: Schema.optionalKey(LinearUuid), // lint-unread: wire contract field; its readers are the bus consumers, outside contracts
  container: Schema.optionalKey(Schema.Literals(LINEAR_DOCUMENT_CONTAINERS)), // lint-unread: wire contract field; its readers are the bus consumers, outside contracts
  container_id: Schema.optionalKey(LinearUuid), // lint-unread: wire contract field; its readers are the bus consumers, outside contracts
  actor_type: Schema.optionalKey(Schema.Literals(LINEAR_ACTOR_TYPES)), // lint-unread: wire contract field; its readers are the bus consumers, outside contracts
  actor_kind: Schema.optionalKey(Schema.Literals(ACTOR_KINDS)), // lint-unread: wire contract field; its readers are the bus filters and consumers, outside contracts
  source: Schema.optionalKey( // lint-unread: wire contract field; its readers are the bus consumers, outside contracts
    Schema.String.check(Schema.isPattern(/^[a-z0-9][a-z0-9._-]{0,31}$/, { expected: "a notice source slug" })),
  ),
  tag: Schema.optionalKey( // lint-unread: wire contract field; its readers are the bus consumers, outside contracts
    Schema.String.check(Schema.isPattern(/^[a-z0-9][a-z0-9._-]{0,63}$/, { expected: "a notice tag slug" })),
  ),
});
export type BusFacts = typeof BusFacts.Type;

const actionFitsType = Schema.makeFilter(
  (e: { readonly type: BusType; readonly action: BusAction }) =>
    (BUS_ACTIONS[e.type] as readonly BusAction[]).includes(e.action),
  { expected: "an action the envelope's type emits" },
);

export const BusEnvelope = Schema.Struct({
  envelope: Schema.Literal(BUS_ENVELOPE_SCHEMA), // lint-unread: wire contract field; its readers are the bus consumers, outside contracts
  type: Schema.Literals(BUS_TYPES),
  action: Schema.Literals(ALL_ACTIONS),
  subjects: Schema.Array(BusSubject).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(SUBJECTS_MAX),
    Schema.isUnique(),
  ),
  actor: ActorRef, // lint-unread: wire contract field; its readers are the bus consumers, outside contracts
  actor_trust: Schema.Literals(ACTOR_TRUST), // lint-unread: wire contract field; its readers are the bus consumers, outside contracts
  url: BusUrl, // lint-unread: wire contract field; its readers are the bus consumers, outside contracts
  occurred_at: Timestamp, // lint-unread: wire contract field; its readers are the bus consumers, outside contracts
  delivery_id: DeliveryId, // lint-unread: wire contract field; its readers are the bus consumers, outside contracts
  facts: BusFacts, // lint-unread: wire contract field; its readers are the bus consumers, outside contracts
}).check(actionFitsType);
export type BusEnvelope = typeof BusEnvelope.Type;

/** Decode an envelope, refusing any key the schema does not declare at any depth. Synchronous, so
 * it runs inside a Durable Object's SQLite transaction; the error's issues are value-stripped
 *. */
export function decodeBusEnvelope(raw: unknown): Result.Result<BusEnvelope, HeraSchemaError> {
  return HeraSchema.decodeResultStrict(BusEnvelope, raw);
}
