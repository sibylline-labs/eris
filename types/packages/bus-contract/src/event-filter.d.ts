/**
 * Which envelopes a subscription owes: the one filter grammar, evaluator and preset
 * table the hub (the hub) and the `eris bus` daemon both run, so a hub push, a hub
 * replay and a local delivery never disagree. `sibylline-labs/eris` vendors this file byte for byte: it
 * imports only `effect`, `@sibylline-labs/hera/core`, `./bus-envelope` and `./bus-wire`.
 *
 * A term is one written string:
 * `<subject|glob>` selects
 * `!<subject|glob>` never deliver what it selects
 * `where:<clause>` deliver only when the clause holds
 * `exclude:<clause>[|unless:<clause>]…[|unless-subscribed:<prefix>[,<prefix>…]]`
 * never deliver when the clause holds, unless one `unless`
 * clause also holds, or the session holds a subject term
 * written under one of the prefixes
 * A clause is `<field>=<v>[,<v>…]` joined by `&`; it holds when every predicate holds. A predicate holds
 * when the field holds one of the values; the value `none` holds when the envelope states no value.
 *
 * Invariants:
 * - Deterministic: the evaluator reads only the envelope and the held terms, never time or prose.
 * - Fail closed: a field or value outside the `bus-envelope@1` vocabularies is refused at parse, never
 * ignored, so a typo cannot silently filter nothing.
 * - Canonical: `formatTerm(parseTerm(s))` is the one written form (the `facts.` prefix, predicates in
 * `FILTER_FIELDS` order, values in vocabulary order with `none` last, `unless` clauses deduped in
 * written order). A single-predicate term formats as it did before conjunctions, so stored terms and
 * `PRIOR_PRESETS` still read.
 */
import { type BusEnvelope, type BusType, type SubjectPattern } from "./envelope";
import { type BusEventPreset } from "./wire";
/** Every field a predicate may name, and the values it may hold. */
export declare const FILTER_FIELDS: {
    readonly type: readonly ("ask" | "linear.issue" | "logfire.alert" | "gh.issue_comment" | "gh.pull_request" | "linear.comment" | "linear.document" | "gh.pull_request_review" | "gh.pull_request_review_comment" | "gh.check_suite" | "gh.workflow_run" | "gh.push" | "executor.event" | "yak.checkpoint" | "demeter.run" | "demeter.template" | "linear.agent_session" | "gates.policy" | "ci.run" | "mandate.request" | "mandate.node" | "host.notice")[];
    readonly action: readonly ("update" | "fixed" | "edited" | "released" | "revoked" | "answered" | "withdrawn" | "held" | "deleted" | "cleared" | "running" | "in_progress" | "queued" | "completed" | "stopped" | "waiting_human" | "budget_exceeded" | "cancelled" | "succeeded" | "failed" | "create" | "fired" | "passed" | "closed" | "opened" | "updated" | "remove" | "assigned" | "auto_merge_disabled" | "auto_merge_enabled" | "converted_to_draft" | "demilestoned" | "dequeued" | "enqueued" | "labeled" | "locked" | "milestoned" | "ready_for_review" | "reopened" | "review_request_removed" | "review_requested" | "stacked" | "synchronize" | "unassigned" | "unlabeled" | "unlocked" | "dismissed" | "submitted" | "created" | "pinned" | "unpinned" | "requested" | "rerequested" | "pushed" | "errored" | "emitted" | "triaged" | "fix-started" | "pr-open" | "merged" | "wont-fix" | "exported" | "warmed" | "prompted" | "signed")[];
    readonly actor_trust: readonly ["operator", "ours", "external"];
    readonly "facts.actor_kind": readonly ["human", "bot"];
    readonly "facts.comment_kind": readonly ["gate_receipt", "doctrine", "close_ledger", "claim_notice", "deploy_wait", "review_verdict", "handback", "socrates_bot", "ask_mirror", "evidence", "train_hold"];
    readonly "facts.gate_verdict": readonly ["pass", "fail", "blocking"];
    readonly "facts.state_type": readonly ["triage", "backlog", "unstarted", "started", "completed", "canceled"];
    readonly "facts.from_state_type": readonly ["triage", "backlog", "unstarted", "started", "completed", "canceled"];
    readonly "facts.changed": readonly ["assignee", "cycle", "delegate", "description", "due_date", "estimate", "labels", "parent", "priority", "project", "project_milestone", "state", "title", "other"];
    readonly "facts.priority": readonly ["0", "1", "2", "3", "4"];
    readonly "facts.merged": readonly ["true", "false"];
    readonly "facts.draft": readonly ["true", "false"];
    readonly "facts.blocking": readonly ["true", "false"];
    readonly "facts.conclusion": readonly ["success", "failure", "neutral", "cancelled", "skipped", "timed_out", "action_required", "stale", "startup_failure"];
    readonly "facts.review_state": readonly ["approved", "changes_requested", "commented", "dismissed"];
    readonly "facts.review_request": readonly ["comment", "reviewer"];
    readonly "facts.status": readonly ["queued", "in_progress", "completed", "requested", "waiting", "pending"];
    readonly "facts.door": readonly ["one-way", "two-way"];
    readonly "facts.via": readonly ["slack", "cli", "dash", "timeout"];
    readonly "facts.exported": readonly ["true", "false"];
    readonly "facts.has_pr": readonly ["true", "false"];
};
export type FilterField = keyof typeof FILTER_FIELDS;
/** The value that holds when the envelope states nothing for the field. No vocabulary holds it. */
export declare const NONE = "none";
export interface Predicate {
    readonly field: FilterField;
    /** Vocabulary values, in vocabulary order. */
    readonly values: readonly string[];
    /** Whether the predicate also holds when the field is absent (`none`). */
    readonly none: boolean;
}
/** Predicates that hold together (`a&b`), in `FILTER_FIELDS` order. */
export type Clause = readonly Predicate[];
export type SubscriptionTerm = {
    readonly kind: "subject";
    readonly pattern: SubjectPattern;
} | {
    readonly kind: "not";
    readonly pattern: SubjectPattern;
} | {
    readonly kind: "where";
    readonly clause: Clause;
} | {
    readonly kind: "exclude";
    readonly clause: Clause;
    readonly unless: readonly Clause[];
    /** Written subject prefixes (`gh:pr:`): a session holding a subject term under one is exempt. */
    readonly unlessSubscribed?: readonly string[];
};
/** A field as typed: `type`, `action` and `actor_trust` stand alone; any other name is a fact. */
export declare function fieldOf(raw: string): FilterField | null;
/** `<field>=<v>[,<v>…]`, or null when the field or any value is outside the vocabulary (or `none`). */
export declare function parsePredicate(raw: string): Predicate | null;
/** `<pred>[&<pred>…]`, or null when any predicate does not parse. */
export declare function parseClause(raw: string): Clause | null;
/** One written term, or null when it is none of the four forms (decoded before it is read). */
export declare function parseTerm(input: unknown): SubscriptionTerm | null;
/** The canonical written form of a term. */
export declare function formatTerm(term: SubscriptionTerm): string;
/** Whether a subject term selects the envelope: the session subscribes to it at all. */
export declare function subscribed(terms: Iterable<SubscriptionTerm>, envelope: BusEnvelope): boolean;
/** Whether the terms let a subscribed envelope through: no `!` selects it, every `where` holds, no `exclude` fires. */
export declare function passes(terms: Iterable<SubscriptionTerm>, envelope: BusEnvelope): boolean;
/** Whether a session holding `terms` is sent the envelope. */
export declare function accepts(terms: Iterable<SubscriptionTerm>, envelope: BusEnvelope): boolean;
/** The subject patterns among the terms: what the store's subject index is queried with. */
export declare function subjectPatternsOf(terms: Iterable<SubscriptionTerm>): SubjectPattern[];
/** Named filter sets a subscription may ask for, as written terms (exclusions and included subjects). */
export declare const PRESETS: {
    /** A TPM wakes on new issues, project moves, urgent and high-priority issues, moves to Todo or Done,
     * hand-backs, failing or blocking verdicts, reviews, ready and merged PRs, people's comments,
     * merge-train holds, asks, failed CI runs, alerts, and host notices (`host:notice:*`, included by
     * default); never on machine comments, check suites, `ci.run` progress, agent-session chatter, PR
     * churn and draft opens, bot PR comments, tracker-field churn, or moves within backlog, started and
     * canceled. A passed or cancelled `ci.run` wakes only a session subscribed to a `gh:pr:` or `ci:run:`
     * subject. */
    readonly tpm: readonly ["exclude:facts.comment_kind=gate_receipt,doctrine,close_ledger,claim_notice,deploy_wait,socrates_bot,ask_mirror,evidence|unless:facts.gate_verdict=fail,blocking", "exclude:type=gh.check_suite,gh.workflow_run", "exclude:type=ci.run|unless:action=failed,cancelled,passed", "exclude:type=ci.run|unless:action=failed|unless-subscribed:gh:pr:,ci:run:", "exclude:type=linear.agent_session|unless:action=stopped", "exclude:type=gh.pull_request&action=assigned,converted_to_draft,edited,labeled,locked,synchronize,unassigned,unlabeled,unlocked", "exclude:type=gh.pull_request&action=opened&facts.draft=true", "exclude:type=gh.issue_comment&action=edited,deleted", "exclude:type=gh.issue_comment&facts.actor_kind=bot|unless:facts.comment_kind=train_hold|unless:facts.review_request=comment,reviewer", "exclude:type=linear.issue&action=update&facts.changed=assignee,cycle,delegate,description,estimate,labels,title,other,none|unless:facts.changed=parent,project,project_milestone,state|unless:facts.priority=1,2", "exclude:type=linear.issue&action=update&facts.state_type=backlog,started,canceled|unless:facts.changed=project|unless:facts.priority=1,2", "host:notice:*"];
    /** `tpm` narrowed for a project intake queue: an issue update wakes only on a project move, an urgent or
     * high priority, or a move into triage, Todo or Done; a Linear comment only when it is a hand-back, a
     * review, a person's, or a failing or blocking verdict; a PR comment only from a person, the merge
     * train or a review request. Also includes `host:notice:*` by default. */
    readonly "tpm-intake": readonly ["exclude:facts.comment_kind=gate_receipt,doctrine,close_ledger,claim_notice,deploy_wait,socrates_bot,ask_mirror,evidence|unless:facts.gate_verdict=fail,blocking", "exclude:type=gh.check_suite,gh.workflow_run", "exclude:type=ci.run|unless:action=failed,cancelled,passed", "exclude:type=ci.run|unless:action=failed|unless-subscribed:gh:pr:,ci:run:", "exclude:type=linear.agent_session|unless:action=stopped", "exclude:type=gh.pull_request&action=assigned,converted_to_draft,edited,labeled,locked,synchronize,unassigned,unlabeled,unlocked", "exclude:type=gh.pull_request&action=opened&facts.draft=true", "exclude:type=gh.issue_comment&action=edited,deleted", "exclude:type=gh.issue_comment&facts.actor_kind=bot|unless:facts.comment_kind=train_hold|unless:facts.review_request=comment,reviewer", "exclude:type=linear.issue&action=update&facts.changed=assignee,cycle,delegate,description,estimate,labels,title,other,none|unless:facts.changed=parent,project,project_milestone,state|unless:facts.priority=1,2", "exclude:type=linear.issue&action=update&facts.state_type=backlog,started,canceled|unless:facts.changed=project|unless:facts.priority=1,2", "host:notice:*", "exclude:type=linear.issue&action=update|unless:facts.changed=project|unless:facts.priority=1,2|unless:facts.state_type=triage,unstarted,completed&facts.changed=state", "exclude:type=linear.comment|unless:facts.comment_kind=review_verdict,handback,none|unless:facts.gate_verdict=fail,blocking", "exclude:type=gh.issue_comment|unless:facts.actor_kind=human|unless:facts.comment_kind=train_hold|unless:facts.review_request=comment,reviewer"];
};
export type PresetName = keyof typeof PRESETS;
/** Earlier expansions of a preset, still stored by sessions that subscribed before it grew. */
export declare const PRIOR_PRESETS: Record<PresetName, readonly (readonly string[])[]>;
/** Whether `written` (canonical terms) holds a preset whole, in its current or any earlier expansion. */
export declare const holdsPreset: (name: PresetName, written: ReadonlySet<string>) => boolean;
export declare const isPreset: (name: string) => name is PresetName;
/** The subject patterns a preset includes by default. */
export declare const presetIncludesOf: (name: PresetName) => readonly SubjectPattern[];
/** One pattern of a hub session's event subscriptions, with the filter it was subscribed with. */
export interface EventSubscription {
    readonly pattern: SubjectPattern;
    readonly preset: BusEventPreset | null;
    readonly excludeTypes: readonly BusType[];
}
/** A stored subscription, or null when any part of it does not read: such a row owes nothing. */
export declare function readEventSubscription(raw: {
    readonly pattern: unknown;
    readonly preset: unknown;
    readonly exclude_types: unknown;
}): EventSubscription | null;
/** Whether the subscription's pattern — or any subject pattern its preset includes by default — selects any of the subjects. */
export declare function eventSelected(subscription: EventSubscription, subjects: readonly string[]): boolean;
/** Whether the subscription owes the envelope: selected, its type not excluded, and passed by its preset.
 * `held` is every pattern the session holds, which a preset's `unless-subscribed:` reads. */
export declare function eventOwed(subscription: EventSubscription, envelope: BusEnvelope, held?: readonly SubjectPattern[]): boolean;
