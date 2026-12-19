/**
 * subscription-filter.ts — a session's subscription as terms: the subjects it selects and
 * the filter `eris bus run` applies before it pushes an event, so a quiet session is not woken by
 * machine noise (a PASS gate receipt, a check suite).
 *
 * A term is one written string, kept in `session_patterns` beside the subjects, so it shares their
 * lifecycle (orphan, adopt, expire, drop):
 *   `<subject|glob>`                          selects (the existing patterns)
 *   `!<subject|glob>`                         never deliver what it selects
 *   `where:<field>=<v>[,<v>…]`                deliver only when the field holds one of the values
 *   `exclude:<field>=<v>[,<v>…][|unless:<field>=<v>[,<v>…]][|unless-subscribed:<prefix>[,<prefix>…]]`
 *                                             never deliver when the field holds one, unless the
 *                                             `unless` predicate also holds, or the session holds a
 *                                             subject term written under one of the prefixes
 *
 * Invariants:
 *  - Deterministic: `accepts` reads only the envelope, never time or prose. An event is delivered when
 *    a subject term selects it, no `!` term selects it (negative wins), every `where` holds, and no
 *    `exclude` fires.
 *  - Fail closed: a field or value outside the vendored `bus-envelope@1`
 *    vocabularies is refused at parse, never ignored, so a typo cannot silently filter nothing.
 *  - Canonical: `formatTerm(parseTerm(s))` is the one written form of a term (the `facts.` prefix,
 *    values deduped in vocabulary order), so a repeat subscribe of the same filter is free.
 *  - An older eris reads a filter term as an unparseable pattern and skips it on restore, so a revert
 *    drops the filter rather than misreading it.
 */
import type { BusEnvelope, SubjectPattern } from "../../packages/bus-contract/src/index";
/** Every field a predicate may name, and the values it may hold. */
export declare const FILTER_FIELDS: {
    readonly type: readonly ("ask" | "linear.issue" | "linear.comment" | "linear.document" | "gh.pull_request" | "gh.pull_request_review" | "gh.pull_request_review_comment" | "gh.issue_comment" | "gh.check_suite" | "gh.workflow_run" | "gh.push" | "logfire.alert" | "executor.event" | "yak.checkpoint" | "demeter.run" | "demeter.template" | "linear.agent_session" | "gates.policy" | "ci.run")[];
    readonly action: readonly ("fixed" | "cancelled" | "failed" | "update" | "edited" | "released" | "answered" | "withdrawn" | "deleted" | "cleared" | "completed" | "stopped" | "in_progress" | "closed" | "opened" | "create" | "errored" | "remove" | "assigned" | "auto_merge_disabled" | "auto_merge_enabled" | "converted_to_draft" | "demilestoned" | "dequeued" | "enqueued" | "labeled" | "locked" | "milestoned" | "ready_for_review" | "reopened" | "review_request_removed" | "review_requested" | "stacked" | "synchronize" | "unassigned" | "unlabeled" | "unlocked" | "dismissed" | "submitted" | "created" | "pinned" | "unpinned" | "requested" | "rerequested" | "pushed" | "fired" | "emitted" | "triaged" | "fix-started" | "pr-open" | "merged" | "wont-fix" | "queued" | "running" | "waiting_human" | "succeeded" | "budget_exceeded" | "exported" | "warmed" | "prompted" | "updated" | "passed")[];
    readonly actor_trust: readonly ["operator", "ours", "external"];
    readonly "facts.comment_kind": readonly ["gate_receipt", "doctrine", "close_ledger", "claim_notice", "deploy_wait", "review_verdict", "handback"];
    readonly "facts.gate_verdict": readonly ["pass", "fail", "blocking"];
    readonly "facts.state_type": readonly ["triage", "backlog", "unstarted", "started", "completed", "canceled"];
    readonly "facts.from_state_type": readonly ["triage", "backlog", "unstarted", "started", "completed", "canceled"];
    readonly "facts.changed": readonly ["assignee", "cycle", "delegate", "description", "due_date", "estimate", "labels", "parent", "priority", "project", "project_milestone", "state", "title"];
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
export interface Predicate {
    readonly field: FilterField;
    readonly values: readonly string[];
}
export type SubscriptionTerm = {
    readonly kind: "subject";
    readonly pattern: SubjectPattern;
} | {
    readonly kind: "not";
    readonly pattern: SubjectPattern;
} | {
    readonly kind: "where";
    readonly pred: Predicate;
} | {
    readonly kind: "exclude";
    readonly pred: Predicate;
    readonly unless?: Predicate;
    /** Written subject prefixes (`gh:pr:`): a session holding a subject term under one is exempt. */
    readonly unlessSubscribed?: readonly string[];
};
/** A field as typed: `type`, `action` and `actor_trust` stand alone; any other name is a fact. */
export declare function fieldOf(raw: string): FilterField | null;
/** `<field>=<v>[,<v>…]`, or null when the field or any value is outside the vocabulary. */
export declare function parsePredicate(raw: string): Predicate | null;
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
/** Named filter sets `eris bus subscribe --preset` expands, as written terms. */
export declare const PRESETS: {
    /** A TPM wakes on hand-backs, human comments, blocking or failing verdicts, state changes, reviews,
     *  merges and alerts, never on passing gate receipts, broadcasts, claim notices, close ledgers,
     *  deploy waits or CI runs (a `ci.run` that only queued or started never wakes; one that failed
     *  always does; one that passed or was cancelled wakes only a session subscribed to a `gh:pr:` or
     *  `ci:run:` subject), nor on a Linear update that only moved the assignee, cycle, delegate
     *  or labels: an update that also changed any other field (`changed=[cycle,state]`) still wakes it. */
    readonly tpm: readonly ["exclude:facts.comment_kind=gate_receipt,doctrine,close_ledger,claim_notice,deploy_wait|unless:facts.gate_verdict=fail,blocking", "exclude:type=gh.check_suite,gh.workflow_run", "exclude:type=ci.run|unless:action=failed,cancelled,passed", "exclude:type=ci.run|unless:action=failed|unless-subscribed:gh:pr:,ci:run:", "exclude:facts.changed=assignee,cycle,delegate,labels|unless:facts.changed=description,due_date,estimate,parent,priority,project,project_milestone,state,title"];
};
/** Whether `written` (canonical terms) holds a preset whole, in its current or any earlier expansion. */
export declare const holdsPreset: (name: PresetName, written: ReadonlySet<string>) => boolean;
export type PresetName = keyof typeof PRESETS;
export declare const isPreset: (name: string) => name is PresetName;
