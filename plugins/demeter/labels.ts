/**
 * Linear label refs to label ids for `eris demeter triggers create`. A trigger and the
 * bus hold ids only, never names.
 *
 * Invariants:
 *  - A ref names exactly one non-group label of the chosen team's catalog (team and workspace
 *    labels): by id, else by name ignoring case. Anything else stops the create, so a `labels_none`
 *    that did not resolve never becomes a trigger that fires more widely.
 *  - An id in both lists stops it too: that trigger could never fire.
 */

import * as Effect from "effect/Effect";
import { type ErisError, fn } from "@sibylline-labs/hera/cli";
import { demeterLabelUnresolved, type LinearLabelCatalog } from "./contract";
import { DemeterAdapter } from "./service";

export interface ResolvedLabel {
  readonly id: string;
  readonly name: string;
}

export interface ResolvedLabels {
  readonly any: ReadonlyArray<ResolvedLabel>;
  readonly none: ReadonlyArray<ResolvedLabel>;
}

const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

function pickAll(refs: ReadonlyArray<string>, labels: LinearLabelCatalog["labels"]): Effect.Effect<ReadonlyArray<ResolvedLabel>, ErisError> {
  const picked = new Map<string, ResolvedLabel>();
  for (const ref of refs) {
    const usable = labels.filter((l) => !l.isGroup);
    const byId = usable.filter((l) => l.id === ref);
    const matches = byId.length > 0 ? byId : usable.filter((l) => same(l.name, ref));
    const [first, ...others] = matches;
    if (first === undefined) return Effect.fail(demeterLabelUnresolved(`no label matches '${ref}'`));
    if (others.length > 0) {
      return Effect.fail(demeterLabelUnresolved(`label '${ref}' matches ${matches.length} labels (${matches.map((l) => l.id).join(", ")})`));
    }
    picked.set(first.id, { id: first.id, name: first.name });
  }
  return Effect.succeed([...picked.values()]);
}

/** Resolve both lists against `team`'s labels (its id, key or name). */
export const resolveLabels = fn("Demeter.resolveLabels")(function* (
  team: string,
  refs: { readonly any: ReadonlyArray<string>; readonly none: ReadonlyArray<string> },
) {
  const api = yield* DemeterAdapter.current;
  const first = yield* api.labelCatalog();
  const teams = first.teams.filter((t) => t.id === team || same(t.key, team) || same(t.name, team));
  const [chosen, ...others] = teams;
  if (chosen === undefined || others.length > 0) {
    return yield* demeterLabelUnresolved(`--team '${team}' matches ${teams.length} of the Linear teams ${first.teams.map((t) => t.key).join(", ") || "(none)"}`);
  }
  const catalog = first.team_id === chosen.id ? first : yield* api.labelCatalog(chosen.id);
  if (catalog.team_id !== chosen.id) return yield* demeterLabelUnresolved(`the label catalog answered another team than ${chosen.key}`);
  const any = yield* pickAll(refs.any, catalog.labels);
  const none = yield* pickAll(refs.none, catalog.labels);
  const both = any.find((a) => none.some((n) => n.id === a.id));
  if (both !== undefined) return yield* demeterLabelUnresolved(`label '${both.name}' is in both --label and --labels-none`);
  return { any, none } satisfies ResolvedLabels;
});
