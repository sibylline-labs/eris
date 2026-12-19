/**
 * binding.ts — which org a link root is bound to, and the links eris made there.
 *
 * `$HOME`'s binding is `~/.eris/skills/links.json`; a `--project` install keeps its own at
 * `<repo>/.claude/.eris-org-skills.json`. A binding records the org, its checkout, every link eris
 * made (target → source) and every file or directory it moved aside to make one (target → backup).
 * An install for another org refuses unless the user says which they mean: one machine's `$HOME`
 * never silently changes org.
 */
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { ErisError } from "@sibylline-labs/hera/cli";
export declare const Binding: Schema.Struct<{
    readonly version: Schema.Literal<1>;
    readonly org: import("@sibylline-labs/hera/schema").BrandedIdSchema<"OrgId">;
    readonly root: Schema.String;
    readonly links: Schema.$Record<Schema.String, Schema.String>;
    readonly backups: Schema.$Record<Schema.String, Schema.String>;
}>;
export type Binding = typeof Binding.Type;
export declare const emptyBinding: (org: Binding["org"], root: string) => Binding;
/** The binding at `path`, or null when none exists. A file that does not decode is refused, never overwritten. */
export declare function readBinding(path: string): Effect.Effect<Binding | null, ErisError>;
/** Write `binding` to `path` atomically (temp file, then rename). */
export declare function writeBinding(path: string, binding: Binding): void;
export interface GuardInput {
    readonly bound: Binding | null;
    readonly org: Binding["org"];
    readonly switchGlobal: boolean;
    readonly where: string;
}
/** Refuse to re-point a root bound to another org unless `--switch-global` says to. */
export declare function guardOrg(i: GuardInput): Effect.Effect<void, ErisError>;
