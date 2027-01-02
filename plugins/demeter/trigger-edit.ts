/**
 * trigger-edit.ts: `eris demeter triggers update`, a whole-spec replace built from the trigger as read.
 *
 * Invariants:
 *  - A field no flag names goes back exactly as read, one this build does not know included.
 *  - The PUT carries the version read, so an edit someone else saved in between is refused, not overwritten.
 *  - An edit never leaves a trigger that cannot fire, or one that lost the only thing narrowing it.
 */

import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { fn } from "@sibylline-labs/hera/cli";
import {
  DEMETER_ACTIONS_MAX,
  DEMETER_COOLDOWN_MAX_S,
  DEMETER_COOLDOWN_MIN_S,
  DEMETER_LABELS_MAX,
  DEMETER_SUBJECT_MAX,
  DEMETER_SUBJECTS_MAX,
  DEMETER_TRIGGER_EVENT_TYPES,
  DEMETER_TRIGGER_PRESETS,
  DemeterAdapter,
  type DemeterAdapterShape,
  type DemeterTriggerSpec,
  demeterTriggerNotFound,
  type ResolvedLabel,
  resolveLabels,
} from "./adapter";
import { IntText, OnOff, Repeated, Repo, Text, Ulid, usageError } from "./call";
import { changeLine, changesOf, type DryRun, NO_CHANGE } from "./edit";

/** A Linear label id as the trigger contract takes it: a lowercase UUID. */
export const LABEL_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const CLEARABLE = ["subjects", "labels", "labels-none", "actions"] as const;

export const UpdateTriggerArgs = Schema.Struct({
  id: Ulid,
  name: Schema.optionalKey(Text("--name", 80)),
  repo: Schema.optionalKey(Repo),
  preset: Schema.optionalKey(Schema.Literals(DEMETER_TRIGGER_PRESETS)),
  eventTypes: Repeated(Schema.Literals(DEMETER_TRIGGER_EVENT_TYPES), "--event-type", DEMETER_TRIGGER_EVENT_TYPES.length),
  subjects: Repeated(Text("--subject", DEMETER_SUBJECT_MAX), "--subject", DEMETER_SUBJECTS_MAX),
  labels: Repeated(Text("--label", 80), "--label", DEMETER_LABELS_MAX),
  labelsNone: Repeated(Text("--labels-none", 80), "--labels-none", DEMETER_LABELS_MAX),
  team: Schema.optionalKey(Text("--team", 80)),
  actions: Repeated(Text("--action", 32), "--action", DEMETER_ACTIONS_MAX),
  cooldown: Schema.optionalKey(IntText("--cooldown-seconds", DEMETER_COOLDOWN_MIN_S, DEMETER_COOLDOWN_MAX_S)),
  attest: Schema.optionalKey(OnOff),
  clear: Repeated(Schema.Literals(CLEARABLE), "--clear", CLEARABLE.length),
  dryRun: Schema.Boolean,
}).check(
  Schema.makeFilter((a) => a.team !== undefined || [...a.labels, ...a.labelsNone].every((ref) => LABEL_ID.test(ref)), { expected: "--team <KEY> to resolve label names, or label ids only" }),
  Schema.makeFilter(({ id: _id, team: _team, dryRun: _dryRun, ...fields }) => Object.values(fields).some((v) => (Array.isArray(v) ? v.length > 0 : v !== undefined)), {
    expected: "at least one flag that names a change",
  }),
);
type Update = typeof UpdateTriggerArgs.Type;

const listed = (value: unknown): ReadonlyArray<unknown> => (Array.isArray(value) ? value : []);

/** Why a spec would never fire, or fire on everything of its type; null when neither. */
function problemOf(spec: DemeterTriggerSpec): string | null {
  const any = listed(spec["labels_any"]);
  if (listed(spec["labels_none"]).some((id) => any.includes(id))) return "a label would be in both --label and --labels-none, so the trigger could never fire";
  if (spec.preset === "yak-backlog-pickup" && any.length === 0) return "a yak-backlog-pickup trigger needs at least one --label";
  if (spec.preset === "logfire-alert-triage" && listed(spec["subjects"]).length === 0) return "a logfire-alert-triage trigger needs at least one --subject, such as logfire:project:<slug>";
  return null;
}

function nextSpec(held: DemeterTriggerSpec, a: Update, labels: { readonly any: ReadonlyArray<string>; readonly none: ReadonlyArray<string> }): DemeterTriggerSpec {
  /** A list flag's values, else empty when cleared, else as held. */
  const list = (field: string, given: ReadonlyArray<string>, clear: (typeof CLEARABLE)[number] | null) =>
    given.length > 0 ? { [field]: given } : clear !== null && a.clear.includes(clear) ? { [field]: [] } : {};
  const { labels_none, ...rest } = held;
  return {
    ...rest,
    name: a.name ?? held.name,
    repo: a.repo ?? held.repo,
    preset: a.preset ?? held.preset,
    enabled: held.enabled,
    ...list("event_types", a.eventTypes, null),
    ...list("subjects", a.subjects, "subjects"),
    ...list("labels_any", labels.any, "labels"),
    ...list("actions", a.actions, "actions"),
    // The one list the contract lets a spec leave out.
    ...(labels.none.length > 0 ? { labels_none: labels.none } : labels_none === undefined || a.clear.includes("labels-none") ? {} : { labels_none }),
    ...(a.cooldown === undefined ? {} : { cooldown_seconds: Number(a.cooldown) }),
    ...(a.attest === undefined ? {} : { attest_on_complete: a.attest === "on" }),
  };
}

export const updateTrigger = fn("DemeterCli.updateTrigger")(function* (api: DemeterAdapterShape, a: Update, note: (line: string) => void) {
  const held = (yield* api.listTriggers()).find((t) => t.trigger_id === a.id);
  if (held === undefined) return yield* demeterTriggerNotFound(a.id);
  let labels = { any: a.labels, none: a.labelsNone };
  if (a.team !== undefined && a.labels.length + a.labelsNone.length > 0) {
    const found = yield* resolveLabels(a.team, labels).pipe(Effect.provideService(DemeterAdapter, api));
    const line = (field: string) => (l: ResolvedLabel) => note(`${field}: ${l.name} = ${l.id}`);
    found.any.forEach(line("labels_any"));
    found.none.forEach(line("labels_none"));
    labels = { any: found.any.map((l) => l.id), none: found.none.map((l) => l.id) };
  }
  const next = nextSpec(held.trigger, a, labels);
  const problem = problemOf(next);
  // A trigger saved that way already can still have its other fields edited.
  if (problem !== null && problem !== problemOf(held.trigger)) return yield* usageError(`${problem}; nothing was changed`, "demeter triggers update");
  const changes = changesOf(new Map(Object.entries(held.trigger)), new Map(Object.entries(next)));
  if (changes.length === 0) note(NO_CHANGE);
  if (a.dryRun) return { dry_run: true, changes } satisfies DryRun;
  if (changes.length === 0) return held;
  for (const change of changes) note(changeLine(change));
  return yield* api.replaceTrigger(a.id, next, held.updated_at);
});
