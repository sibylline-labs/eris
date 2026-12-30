/**
 * subscription-filter.ts — a session's subscription as terms: the subjects it selects and the filter
 * `eris bus run` applies before it pushes an event, so a quiet session is not woken by machine noise.
 * The grammar, evaluator and preset table are the service's own, vendored in `packages/bus-contract`
 * (`event-filter.ts`), so a push, a replay and a local delivery never disagree; this module only names
 * them for the bus plugin. Terms are kept in `session_patterns` beside the subjects, so they share their
 * lifecycle (orphan, adopt, expire, drop). An older eris reads a filter term it does not know as an
 * unparseable pattern and skips it on restore, so a revert drops the filter rather than misreading it.
 */

export {
  FILTER_FIELDS,
  NONE,
  PRESETS,
  PRIOR_PRESETS,
  accepts,
  fieldOf,
  formatTerm,
  holdsPreset,
  isPreset,
  parseClause,
  parsePredicate,
  parseTerm,
  passes,
  presetIncludesOf,
  subjectPatternsOf,
  subscribed,
} from "eris/bus-contract/event-filter";
export type { Clause, FilterField, PresetName, Predicate, SubscriptionTerm } from "eris/bus-contract/event-filter";
