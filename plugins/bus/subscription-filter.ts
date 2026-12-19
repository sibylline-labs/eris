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

import {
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
  matchSubject,
  parseSubjectPattern,
} from "eris/bus-contract";
import type { BusEnvelope, SubjectPattern } from "eris/bus-contract";
import { HeraSchema } from "@sibylline-labs/hera/core";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

const BOOLEANS = ["true", "false"] as const;

/** Every field a predicate may name, and the values it may hold. */
export const FILTER_FIELDS = {
  type: BUS_TYPES,
  action: [...new Set(Object.values(BUS_ACTIONS).flat())],
  actor_trust: ACTOR_TRUST,
  "facts.comment_kind": COMMENT_KINDS,
  "facts.gate_verdict": GATE_VERDICTS,
  "facts.state_type": LINEAR_STATE_TYPES,
  "facts.from_state_type": LINEAR_STATE_TYPES,
  "facts.changed": LINEAR_CHANGED_FIELDS,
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

export interface Predicate {
  readonly field: FilterField;
  readonly values: readonly string[];
}

export type SubscriptionTerm =
  | { readonly kind: "subject"; readonly pattern: SubjectPattern }
  | { readonly kind: "not"; readonly pattern: SubjectPattern }
  | { readonly kind: "where"; readonly pred: Predicate }
  | {
      readonly kind: "exclude";
      readonly pred: Predicate;
      readonly unless?: Predicate;
      /** Written subject prefixes (`gh:pr:`): a session holding a subject term under one is exempt. */
      readonly unlessSubscribed?: readonly string[];
    };

const TOP_LEVEL = new Set<string>(["type", "action", "actor_trust"]);
const UNLESS = "|unless:";
const UNLESS_SUBSCRIBED = "|unless-subscribed:";

const isField = (name: string): name is FilterField => Object.hasOwn(FILTER_FIELDS, name);

/** A field as typed: `type`, `action` and `actor_trust` stand alone; any other name is a fact. */
export function fieldOf(raw: string): FilterField | null {
  const name = TOP_LEVEL.has(raw) || raw.startsWith("facts.") ? raw : `facts.${raw}`;
  return isField(name) ? name : null;
}

/** `<field>=<v>[,<v>…]`, or null when the field or any value is outside the vocabulary. */
export function parsePredicate(raw: string): Predicate | null {
  const eq = raw.indexOf("=");
  if (eq < 1) return null;
  const field = fieldOf(raw.slice(0, eq));
  if (field === null) return null;
  const typed = raw.slice(eq + 1).split(",");
  const allowed: readonly string[] = FILTER_FIELDS[field];
  if (typed.length === 0 || typed.some((value) => !allowed.includes(value))) return null;
  return { field, values: allowed.filter((value) => typed.includes(value)) };
}

/** Subject prefixes as written (`gh:pr:,ci:run:`), or null when one is not the root of a valid glob. */
function parsePrefixes(raw: string): readonly string[] | null {
  const prefixes = raw.split(",");
  return prefixes.every((prefix) => prefix.length > 0 && parseSubjectPattern(`${prefix}*`)?.kind === "prefix") ? prefixes : null;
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
    const pred = parsePredicate(raw.slice("where:".length));
    return pred === null ? null : { kind: "where", pred };
  }
  if (raw.startsWith("exclude:")) {
    let body = raw.slice("exclude:".length);
    let unlessSubscribed: readonly string[] | undefined;
    const sub = body.indexOf(UNLESS_SUBSCRIBED);
    if (sub !== -1) {
      const prefixes = parsePrefixes(body.slice(sub + UNLESS_SUBSCRIBED.length));
      if (prefixes === null) return null;
      unlessSubscribed = prefixes;
      body = body.slice(0, sub);
    }
    const at = body.indexOf(UNLESS);
    const pred = parsePredicate(at === -1 ? body : body.slice(0, at));
    if (pred === null) return null;
    const unless = at === -1 ? undefined : parsePredicate(body.slice(at + UNLESS.length));
    if (unless === null) return null;
    return { kind: "exclude", pred, ...(unless === undefined ? {} : { unless }), ...(unlessSubscribed === undefined ? {} : { unlessSubscribed }) };
  }
  const pattern = parseSubjectPattern(raw);
  return pattern === null ? null : { kind: "subject", pattern };
}

const formatPattern = (p: SubjectPattern): string => (p.kind === "exact" ? p.subject : `${p.prefix}*`);
const formatPredicate = (p: Predicate): string => `${p.field}=${p.values.join(",")}`;

/** The canonical written form of a term. */
export function formatTerm(term: SubscriptionTerm): string {
  switch (term.kind) {
    case "subject":
      return formatPattern(term.pattern);
    case "not":
      return `!${formatPattern(term.pattern)}`;
    case "where":
      return `where:${formatPredicate(term.pred)}`;
    case "exclude":
      return `exclude:${formatPredicate(term.pred)}${term.unless === undefined ? "" : `${UNLESS}${formatPredicate(term.unless)}`}${term.unlessSubscribed === undefined ? "" : `${UNLESS_SUBSCRIBED}${term.unlessSubscribed.join(",")}`}`;
  }
}

/** The values an envelope holds for a field, as strings: none when the fact is absent. */
function valuesOf(envelope: BusEnvelope, field: FilterField): string[] {
  if (field === "type" || field === "action" || field === "actor_trust") return [envelope[field]];
  const value: unknown = (envelope.facts as Record<string, unknown>)[field.slice("facts.".length)];
  if (value === undefined) return [];
  return Array.isArray(value) ? value.map(String) : [String(value)];
}

function holds(pred: Predicate, envelope: BusEnvelope): boolean {
  return valuesOf(envelope, pred.field).some((value) => pred.values.includes(value));
}

function selects(pattern: SubjectPattern, envelope: BusEnvelope): boolean {
  return envelope.subjects.some((subject) => matchSubject(pattern, subject));
}

/** Whether a subject term selects the envelope: the session subscribes to it at all. */
export function subscribed(terms: Iterable<SubscriptionTerm>, envelope: BusEnvelope): boolean {
  for (const term of terms) if (term.kind === "subject" && selects(term.pattern, envelope)) return true;
  return false;
}

/** Whether the terms let a subscribed envelope through: no `!` selects it, every `where` holds, no `exclude` fires. */
export function passes(terms: Iterable<SubscriptionTerm>, envelope: BusEnvelope): boolean {
  const list = [...terms];
  for (const term of list) {
    if (term.kind === "not" && selects(term.pattern, envelope)) return false;
    if (term.kind === "where" && !holds(term.pred, envelope)) return false;
    if (term.kind === "exclude" && holds(term.pred, envelope) && !exempt(term, list, envelope)) return false;
  }
  return true;
}

/** Whether an `exclude` term's `unless` predicate holds, or the session holds a subject term under one of its prefixes. */
function exempt(term: Extract<SubscriptionTerm, { kind: "exclude" }>, list: readonly SubscriptionTerm[], envelope: BusEnvelope): boolean {
  if (term.unless !== undefined && holds(term.unless, envelope)) return true;
  const prefixes = term.unlessSubscribed;
  if (prefixes === undefined) return false;
  return list.some((held) => held.kind === "subject" && prefixes.some((prefix) => formatPattern(held.pattern).startsWith(prefix)));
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

const GATE_NOISE =
  "exclude:facts.comment_kind=gate_receipt,doctrine,close_ledger,claim_notice,deploy_wait|unless:facts.gate_verdict=fail,blocking";
const CI_NOISE = "exclude:type=gh.check_suite,gh.workflow_run";
/** A `ci.run` that is only progress (`queued`, `running`) never wakes, even a session watching the PR. */
const CI_RUN_PROGRESS = "exclude:type=ci.run|unless:action=failed,cancelled,passed";
/** A settled `ci.run` that did not fail wakes only a session that subscribed to a PR or a run by name. */
const CI_RUN_SETTLED = "exclude:type=ci.run|unless:action=failed|unless-subscribed:gh:pr:,ci:run:";

/** Named filter sets `eris bus subscribe --preset` expands, as written terms. */
export const PRESETS = {
  /** A TPM wakes on hand-backs, human comments, blocking or failing verdicts, state changes, reviews,
   *  merges and alerts, never on passing gate receipts, broadcasts, claim notices, close ledgers,
   *  deploy waits or CI runs (a `ci.run` that only queued or started never wakes; one that failed
   *  always does; one that passed or was cancelled wakes only a session subscribed to a `gh:pr:` or
   *  `ci:run:` subject), nor on a Linear update that only moved the assignee, cycle, delegate
   *  or labels: an update that also changed any other field (`changed=[cycle,state]`) still wakes it. */
  tpm: [
    GATE_NOISE,
    CI_NOISE,
    CI_RUN_PROGRESS,
    CI_RUN_SETTLED,
    "exclude:facts.changed=assignee,cycle,delegate,labels|unless:facts.changed=description,due_date,estimate,parent,priority,project,project_milestone,state,title",
  ],
} as const satisfies Record<string, readonly string[]>;

/** Earlier expansions of a preset, still stored in `session_patterns` by sessions that subscribed before it grew. */
const PRIOR_PRESETS: Record<PresetName, readonly (readonly string[])[]> = {
  tpm: [
    [GATE_NOISE, CI_NOISE],
    [GATE_NOISE, CI_NOISE, "exclude:facts.changed=assignee,cycle,delegate,labels|unless:facts.changed=description,due_date,estimate,parent,priority,project,project_milestone,state,title"],
  ],
};

/** Whether `written` (canonical terms) holds a preset whole, in its current or any earlier expansion. */
export const holdsPreset = (name: PresetName, written: ReadonlySet<string>): boolean =>
  [PRESETS[name], ...PRIOR_PRESETS[name]].some((terms) => terms.every((term) => written.has(term)));

export type PresetName = keyof typeof PRESETS;

export const isPreset = (name: string): name is PresetName => Object.hasOwn(PRESETS, name);
