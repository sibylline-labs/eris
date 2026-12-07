/**
 * binding.ts — which org a link root is bound to, and the links eris made there.
 *
 * `$HOME`'s binding is `~/.eris/skills/links.json`; a `--project` install keeps its own at
 * `<repo>/.claude/.eris-org-skills.json`. A binding records the org, its checkout, every link eris
 * made (target → source) and every file or directory it moved aside to make one (target → backup).
 * An install for another org refuses unless the user says which they mean: one machine's `$HOME`
 * never silently changes org.
 */

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { ErisError } from "@sibylline-labs/hera/cli";
import { HeraSchema } from "@sibylline-labs/hera/schema";

export const Binding = Schema.Struct({
  version: Schema.Literal(1),
  org: HeraSchema.OrgId,
  root: Schema.String,
  links: Schema.Record(Schema.String, Schema.String),
  backups: Schema.Record(Schema.String, Schema.String),
});
export type Binding = typeof Binding.Type;

export const emptyBinding = (org: Binding["org"], root: string): Binding => ({ version: 1, org, root, links: {}, backups: {} });

/** The binding at `path`, or null when none exists. A file that does not decode is refused, never overwritten. */
export function readBinding(path: string): Effect.Effect<Binding | null, ErisError> {
  if (!existsSync(path)) return Effect.succeed(null);
  return Effect.flatMap(
    Effect.try({
      try: () => JSON.parse(readFileSync(path, "utf8")) as unknown,
      catch: () => corrupt(path),
    }),
    (raw) => Effect.mapError(Schema.decodeUnknownEffect(Binding)(raw), () => corrupt(path)),
  );
}

const corrupt = (path: string) =>
  ErisError.precondition("org-skills-binding-unreadable", {
    what: `${path} is not an org-skills binding eris can read`,
    fix: `Move ${path} aside (the links it lists stay in place), then run 'eris org-skills install' again.`,
    docs: "docs/ERRORS.md#org-skills-binding-unreadable",
  });

/** Write `binding` to `path` atomically (temp file, then rename). */
export function writeBinding(path: string, binding: Binding): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(binding, null, 2)}\n`, { mode: 0o600 });
  renameSync(tmp, path);
}

export interface GuardInput {
  readonly bound: Binding | null;
  readonly org: Binding["org"];
  readonly switchGlobal: boolean;
  readonly where: string;
}

/** Refuse to re-point a root bound to another org unless `--switch-global` says to. */
export function guardOrg(i: GuardInput): Effect.Effect<void, ErisError> {
  if (i.bound === null || i.bound.org === i.org || i.switchGlobal) return Effect.void;
  return ErisError.precondition("org-skills-bound-elsewhere", {
    what: `${i.where} is linked to org ${i.bound.org}'s skills (${i.bound.root}); this directory acts as org ${i.org}`,
    fix: "Run 'eris org-skills install --project' to install org " + i.org + "'s skills into this repository's .claude/ only, or 'eris org-skills install --switch-global' to re-point " + i.where + " at org " + i.org + ".",
    docs: "docs/ERRORS.md#org-skills-bound-elsewhere",
  });
}
