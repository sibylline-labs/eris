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

import { HeraSchema } from "@sibylline-labs/hera/core";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import {
  ACTOR_KINDS,
  ACTOR_TRUST,
  ASK_DOORS,
  ASK_VIAS,
  BUS_ACTIONS,
  BUS_TYPES,
  COMMENT_KINDS,
  GATE_VERDICTS,
  GH_CONCLUSIONS,
  GH_REVIEW_REQUESTS,
  GH_REVIEW_STATES,
  GH_STATUSES,
  LINEAR_CHANGED_FIELDS,
  LINEAR_STATE_TYPES,
  SUBJECT_MAX,
  type BusEnvelope,
  type BusType,
  type SubjectPattern,
  matchSubject,
  parseSubjectPattern,
} from "./envelope";
import { BUS_EVENT_PRESETS, type BusEventPreset } from "./wire";

const BOOLEANS = ["true", "false"] as const;
const PRIORITIES = ["0", "1", "2", "3", "4"] as const;

/** Every field a predicate may name, and the values it may hold. */
export const FILTER_FIELDS = {
  type: BUS_TYPES,
  action: [...new Set(Object.values(BUS_ACTIONS).flat())],
  actor_trust: ACTOR_TRUST,
  "facts.actor_kind": ACTOR_KINDS,
  "facts.comment_kind": COMMENT_KINDS,
  "facts.gate_verdict": GATE_VERDICTS,
  "facts.state_type": LINEAR_STATE_TYPES,
  "facts.from_state_type": LINEAR_STATE_TYPES,
  "facts.changed": LINEAR_CHANGED_FIELDS,
  "facts.priority": PRIORITIES,
  "facts.merged": BOOLEANS,
  "facts.draft": BOOLEANS,
  "facts.blocking": BOOLEANS,
  "facts.conclusion": GH_CONCLUSIONS,
  "facts.review_state": GH_REVIEW_STATES,
  "facts.review_request": GH_REVIEW_REQUESTS,
  "facts.status": GH_STATUSES,
  "facts.door": ASK_DOORS,
  "facts.via": ASK_VIAS,
  "facts.exported": BOOLEANS,
  "facts.has_pr": BOOLEANS,
} as const satisfies Record<string, readonly string[]>;

export type FilterField = keyof typeof FILTER_FIELDS;

/** The value that holds when the envelope states nothing for the field. No vocabulary holds it. */
export const NONE = "none";

export interface Predicate {
  readonly field: FilterField;
  /** Vocabulary values, in vocabulary order. */
  readonly values: readonly string[];
  /** Whether the predicate also holds when the field is absent (`none`). */
  readonly none: boolean;
}

/** Predicates that hold together (`a&b`), in `FILTER_FIELDS` order. */
export type Clause = readonly Predicate[];

export type SubscriptionTerm =
  | { readonly kind: "subject"; readonly pattern: SubjectPattern }
  | { readonly kind: "not"; readonly pattern: SubjectPattern }
  | { readonly kind: "where"; readonly clause: Clause }
  | {
      readonly kind: "exclude";
      readonly clause: Clause;
      readonly unless: readonly Clause[];
      /** Written subject prefixes (`gh:pr:`): a session holding a subject term under one is exempt. */
      readonly unlessSubscribed?: readonly string[];
    };

const TOP_LEVEL = new Set<string>(["type", "action", "actor_trust"]);
const FIELD_ORDER: readonly string[] = Object.keys(FILTER_FIELDS);
const UNLESS = "|unless:";
const UNLESS_SUBSCRIBED = "|unless-subscribed:";

const isField = (name: string): name is FilterField => Object.hasOwn(FILTER_FIELDS, name);

/** A field as typed: `type`, `action` and `actor_trust` stand alone; any other name is a fact. */
export function fieldOf(raw: string): FilterField | null {
  const name = TOP_LEVEL.has(raw) || raw.startsWith("facts.") ? raw : `facts.${raw}`;
  return isField(name) ? name : null;
}

/** `<field>=<v>[,<v>…]`, or null when the field or any value is outside the vocabulary (or `none`). */
export function parsePredicate(raw: string): Predicate | null {
  const eq = raw.indexOf("=");
  if (eq < 1) return null;
  const field = fieldOf(raw.slice(0, eq));
  if (field === null) return null;
  const typed = raw.slice(eq + 1).split(",");
  const allowed: readonly string[] = FILTER_FIELDS[field];
  if (typed.some((value) => value !== NONE && !allowed.includes(value))) return null;
  return { field, values: allowed.filter((value) => typed.includes(value)), none: typed.includes(NONE) };
}

const predicateKey = (p: Predicate): string => `${p.field}=${[...p.values, ...(p.none ? [NONE] : [])].join(",")}`;

/** `<pred>[&<pred>…]`, or null when any predicate does not parse. */
export function parseClause(raw: string): Clause | null {
  const preds: Predicate[] = [];
  for (const part of raw.split("&")) {
    const pred = parsePredicate(part);
    if (pred === null) return null;
    if (!preds.some((held) => predicateKey(held) === predicateKey(pred))) preds.push(pred);
  }
  return preds.sort((a, b) => FIELD_ORDER.indexOf(a.field) - FIELD_ORDER.indexOf(b.field));
}

/** Subject prefixes as written (`gh:pr:,ci:run:`), or null when one is not the root of a valid glob. */
function parsePrefixes(raw: string): readonly string[] | null {
  const prefixes = raw.split(",");
  return prefixes.every((prefix) => prefix.length > 0 && parseSubjectPattern(`${prefix}*`)?.kind === "prefix") ? prefixes : null;
}

function parseExclude(raw: string): SubscriptionTerm | null {
  let body = raw;
  let unlessSubscribed: readonly string[] | undefined;
  const sub = body.indexOf(UNLESS_SUBSCRIBED);
  if (sub !== -1) {
    const prefixes = parsePrefixes(body.slice(sub + UNLESS_SUBSCRIBED.length));
    if (prefixes === null) return null;
    unlessSubscribed = prefixes;
    body = body.slice(0, sub);
  }
  const [head = "", ...rest] = body.split(UNLESS);
  const clause = parseClause(head);
  if (clause === null) return null;
  const unless: Clause[] = [];
  for (const raw of rest) {
    const parsed = parseClause(raw);
    if (parsed === null) return null;
    if (!unless.some((held) => formatClause(held) === formatClause(parsed))) unless.push(parsed);
  }
  return { kind: "exclude", clause, unless, ...(unlessSubscribed === undefined ? {} : { unlessSubscribed }) };
}

/** A written term as it arrives (a socket line, an argv word): a non-empty string within the subject bound. */
const decodeWritten = HeraSchema.decodeResult(Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(SUBJECT_MAX)));

/** One written term, or null when it is none of the four forms (decoded before it is read). */
export function parseTerm(input: unknown): SubscriptionTerm | null {
  const decoded = decodeWritten(input);
  if (Result.isFailure(decoded)) return null;
  const raw = decoded.success;
  if (raw.startsWith("!")) {
    const pattern = parseSubjectPattern(raw.slice(1));
    return pattern === null ? null : { kind: "not", pattern };
  }
  if (raw.startsWith("where:")) {
    const clause = parseClause(raw.slice("where:".length));
    return clause === null ? null : { kind: "where", clause };
  }
  if (raw.startsWith("exclude:")) return parseExclude(raw.slice("exclude:".length));
  const pattern = parseSubjectPattern(raw);
  return pattern === null ? null : { kind: "subject", pattern };
}

const formatPattern = (p: SubjectPattern): string => (p.kind === "exact" ? p.subject : `${p.prefix}*`);
const formatClause = (clause: Clause): string => clause.map(predicateKey).join("&");

/** The canonical written form of a term. */
export function formatTerm(term: SubscriptionTerm): string {
  switch (term.kind) {
    case "subject":
      return formatPattern(term.pattern);
    case "not":
      return `!${formatPattern(term.pattern)}`;
    case "where":
      return `where:${formatClause(term.clause)}`;
    case "exclude": {
      const unless = term.unless.map((clause) => `${UNLESS}${formatClause(clause)}`).join("");
      const subscribedTo = term.unlessSubscribed === undefined ? "" : `${UNLESS_SUBSCRIBED}${term.unlessSubscribed.join(",")}`;
      return `exclude:${formatClause(term.clause)}${unless}${subscribedTo}`;
    }
  }
}

/** The values an envelope holds for a field, as strings: none when the fact is absent or an empty list. */
function valuesOf(envelope: BusEnvelope, field: FilterField): string[] {
  if (field === "type" || field === "action" || field === "actor_trust") return [envelope[field]];
  const value: unknown = (envelope.facts as Record<string, unknown>)[field.slice("facts.".length)];
  if (value === undefined) return [];
  return Array.isArray(value) ? value.map(String) : [String(value)];
}

function holds(pred: Predicate, envelope: BusEnvelope): boolean {
  const values = valuesOf(envelope, pred.field);
  return (pred.none && values.length === 0) || values.some((value) => pred.values.includes(value));
}

const clauseHolds = (clause: Clause, envelope: BusEnvelope): boolean => clause.every((pred) => holds(pred, envelope));

function selects(pattern: SubjectPattern, envelope: BusEnvelope): boolean {
  return envelope.subjects.some((subject) => matchSubject(pattern, subject));
}

/** Whether a subject term selects the envelope: the session subscribes to it at all. */
export function subscribed(terms: Iterable<SubscriptionTerm>, envelope: BusEnvelope): boolean {
  for (const term of terms) if (term.kind === "subject" && selects(term.pattern, envelope)) return true;
  return false;
}

/** Whether an `exclude` term's `unless` clause holds, or the session holds a subject term under one of its prefixes. */
function exempt(term: Extract<SubscriptionTerm, { kind: "exclude" }>, list: readonly SubscriptionTerm[], envelope: BusEnvelope): boolean {
  if (term.unless.some((clause) => clauseHolds(clause, envelope))) return true;
  const prefixes = term.unlessSubscribed;
  if (prefixes === undefined) return false;
  return list.some((held) => held.kind === "subject" && prefixes.some((prefix) => formatPattern(held.pattern).startsWith(prefix)));
}

/** Whether the terms let a subscribed envelope through: no `!` selects it, every `where` holds, no `exclude` fires. */
export function passes(terms: Iterable<SubscriptionTerm>, envelope: BusEnvelope): boolean {
  const list = [...terms];
  for (const term of list) {
    if (term.kind === "not" && selects(term.pattern, envelope)) return false;
    if (term.kind === "where" && !clauseHolds(term.clause, envelope)) return false;
    if (term.kind === "exclude" && clauseHolds(term.clause, envelope) && !exempt(term, list, envelope)) return false;
  }
  return true;
}

/** Whether a session holding `terms` is sent the envelope. */
export function accepts(terms: Iterable<SubscriptionTerm>, envelope: BusEnvelope): boolean {
  const list = [...terms];
  return subscribed(list, envelope) && passes(list, envelope);
}

/** The subject patterns among the terms: what the store's subject index is queried with. */
export function subjectPatternsOf(terms: Iterable<SubscriptionTerm>): SubjectPattern[] {
  const out: SubjectPattern[] = [];
  for (const term of terms) if (term.kind === "subject") out.push(term.pattern);
  return out;
}

const MACHINE_COMMENTS =
  "exclude:facts.comment_kind=gate_receipt,doctrine,close_ledger,claim_notice,deploy_wait,socrates_bot,ask_mirror,evidence|unless:facts.gate_verdict=fail,blocking";
const CI_NOISE = "exclude:type=gh.check_suite,gh.workflow_run";
/** A `ci.run` that is only progress (`queued`, `running`) never wakes, even a session watching the PR. */
const CI_RUN_PROGRESS = "exclude:type=ci.run|unless:action=failed,cancelled,passed";
/** A settled `ci.run` that did not fail wakes only a session that subscribed to a PR or a run by name. */
const CI_RUN_SETTLED = "exclude:type=ci.run|unless:action=failed|unless-subscribed:gh:pr:,ci:run:";
const AGENT_SESSION = "exclude:type=linear.agent_session|unless:action=stopped";
const PR_CHURN =
  "exclude:type=gh.pull_request&action=assigned,converted_to_draft,edited,labeled,locked,synchronize,unassigned,unlabeled,unlocked";
const PR_DRAFT_OPENED = "exclude:type=gh.pull_request&action=opened&facts.draft=true";
const PR_COMMENT_CHURN = "exclude:type=gh.issue_comment&action=edited,deleted";
const BOT_PR_COMMENTS =
  "exclude:type=gh.issue_comment&facts.actor_kind=bot|unless:facts.comment_kind=train_hold|unless:facts.review_request=comment,reviewer";
const TRACKER_CHURN =
  "exclude:type=linear.issue&action=update&facts.changed=assignee,cycle,delegate,description,estimate,labels,title,other,none|unless:facts.changed=parent,project,project_milestone,state|unless:facts.priority=1,2";
const WIP_STATES = "exclude:type=linear.issue&action=update&facts.state_type=backlog,started,canceled|unless:facts.changed=project|unless:facts.priority=1,2";
/** Host-level notices (`host:notice:<topic>/<host>`) are included by default for TPM presets. */
const HOST_NOTICES = "host:notice:*";

const TPM_EXCLUDES = [
  MACHINE_COMMENTS,
  CI_NOISE,
  CI_RUN_PROGRESS,
  CI_RUN_SETTLED,
  AGENT_SESSION,
  PR_CHURN,
  PR_DRAFT_OPENED,
  PR_COMMENT_CHURN,
  BOT_PR_COMMENTS,
  TRACKER_CHURN,
  WIP_STATES,
] as const;

const TPM = [...TPM_EXCLUDES, HOST_NOTICES] as const;

const TPM_INTAKE_EXTRA = [
  "exclude:type=linear.issue&action=update|unless:facts.changed=project|unless:facts.priority=1,2|unless:facts.state_type=triage,unstarted,completed&facts.changed=state",
  "exclude:type=linear.comment|unless:facts.comment_kind=review_verdict,handback,none|unless:facts.gate_verdict=fail,blocking",
  "exclude:type=gh.issue_comment|unless:facts.actor_kind=human|unless:facts.comment_kind=train_hold|unless:facts.review_request=comment,reviewer",
] as const;

/** Named filter sets a subscription may ask for, as written terms (exclusions and included subjects). */
export const PRESETS = {
  /** A TPM wakes on new issues, project moves, urgent and high-priority issues, moves to Todo or Done,
   * hand-backs, failing or blocking verdicts, reviews, ready and merged PRs, people's comments,
   * merge-train holds, asks, failed CI runs, alerts, and host notices (`host:notice:*`, included by
   * default); never on machine comments, check suites, `ci.run` progress, agent-session chatter, PR
   * churn and draft opens, bot PR comments, tracker-field churn, or moves within backlog, started and
   * canceled. A passed or cancelled `ci.run` wakes only a session subscribed to a `gh:pr:` or `ci:run:`
   * subject. */
  tpm: TPM,
  /** `tpm` narrowed for a project intake queue: an issue update wakes only on a project move, an urgent or
   * high priority, or a move into triage, Todo or Done; a Linear comment only when it is a hand-back, a
   * review, a person's, or a failing or blocking verdict; a PR comment only from a person, the merge
   * train or a review request. Also includes `host:notice:*` by default. */
  "tpm-intake": [...TPM, ...TPM_INTAKE_EXTRA],
} as const satisfies Record<BusEventPreset, readonly string[]>;

export type PresetName = keyof typeof PRESETS;

const GATE_NOISE_V1 =
  "exclude:facts.comment_kind=gate_receipt,doctrine,close_ledger,claim_notice,deploy_wait|unless:facts.gate_verdict=fail,blocking";
const TRACKER_CHURN_V1 =
  "exclude:facts.changed=assignee,cycle,delegate,labels|unless:facts.changed=description,due_date,estimate,parent,priority,project,project_milestone,state,title";

/** Earlier expansions of a preset, still stored by sessions that subscribed before it grew. */
export const PRIOR_PRESETS: Record<PresetName, readonly (readonly string[])[]> = {
  tpm: [
    [GATE_NOISE_V1, CI_NOISE],
    [GATE_NOISE_V1, CI_NOISE, TRACKER_CHURN_V1],
    [GATE_NOISE_V1, CI_NOISE, CI_RUN_PROGRESS, CI_RUN_SETTLED, TRACKER_CHURN_V1],
    TPM_EXCLUDES,
  ],
  "tpm-intake": [[...TPM_EXCLUDES, ...TPM_INTAKE_EXTRA]],
};

/** Whether `written` (canonical terms) holds a preset whole, in its current or any earlier expansion. */
export const holdsPreset = (name: PresetName, written: ReadonlySet<string>): boolean =>
  [PRESETS[name], ...PRIOR_PRESETS[name]].some((terms) => terms.every((term) => written.has(term)));

export const isPreset = (name: string): name is PresetName => Object.hasOwn(PRESETS, name);

/** Each preset's terms, parsed once. A term that does not parse is left out; the unit test pins that none is. */
const PRESET_TERMS: Record<PresetName, readonly SubscriptionTerm[]> = {
  tpm: PRESETS.tpm.flatMap((term) => parseTerm(term) ?? []),
  "tpm-intake": PRESETS["tpm-intake"].flatMap((term) => parseTerm(term) ?? []),
};

/** Subject patterns a preset includes by default (`kind === "subject"` terms in `PRESETS`). */
const PRESET_INCLUDES: Record<PresetName, readonly SubjectPattern[]> = {
  tpm: subjectPatternsOf(PRESET_TERMS.tpm),
  "tpm-intake": subjectPatternsOf(PRESET_TERMS["tpm-intake"]),
};

/** The subject patterns a preset includes by default. */
export const presetIncludesOf = (name: PresetName): readonly SubjectPattern[] => PRESET_INCLUDES[name];

/** One pattern of a hub session's event subscriptions, with the filter it was subscribed with. */
export interface EventSubscription {
  readonly pattern: SubjectPattern;
  readonly preset: BusEventPreset | null;
  readonly excludeTypes: readonly BusType[];
}

const StoredFilter = Schema.Struct({
  preset: Schema.NullOr(Schema.Literals(BUS_EVENT_PRESETS)),
  exclude_types: Schema.Array(Schema.Literals(BUS_TYPES)),
});

/** A stored subscription, or null when any part of it does not read: such a row owes nothing. */
export function readEventSubscription(raw: { readonly pattern: unknown; readonly preset: unknown; readonly exclude_types: unknown }): EventSubscription | null {
  const pattern = parseSubjectPattern(raw.pattern);
  const filter = HeraSchema.decodeResult(StoredFilter, { preset: raw.preset, exclude_types: raw.exclude_types });
  if (pattern === null || Result.isFailure(filter)) return null;
  return { pattern, preset: filter.success.preset, excludeTypes: filter.success.exclude_types };
}

/** Whether the subscription's pattern — or any subject pattern its preset includes by default — selects any of the subjects. */
export function eventSelected(subscription: EventSubscription, subjects: readonly string[]): boolean {
  if (subjects.some((subject) => matchSubject(subscription.pattern, subject))) return true;
  if (subscription.preset === null) return false;
  return PRESET_INCLUDES[subscription.preset].some((pattern) => subjects.some((subject) => matchSubject(pattern, subject)));
}

/** Whether the subscription owes the envelope: selected, its type not excluded, and passed by its preset.
 * `held` is every pattern the session holds, which a preset's `unless-subscribed:` reads. */
export function eventOwed(subscription: EventSubscription, envelope: BusEnvelope, held: readonly SubjectPattern[] = [subscription.pattern]): boolean {
  if (!eventSelected(subscription, envelope.subjects)) return false;
  if (subscription.excludeTypes.includes(envelope.type)) return false;
  if (subscription.preset === null) return true;
  const subjects = held.map((pattern): SubscriptionTerm => ({ kind: "subject", pattern }));
  return passes([...PRESET_TERMS[subscription.preset], ...subjects], envelope);
}
