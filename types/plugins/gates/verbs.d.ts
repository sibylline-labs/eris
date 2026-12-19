/** verbs.ts — the argv helpers over this plugin's own rows. */
import { type SubIn } from "../../src/cli/gateway";
import plugin from "./index";
export declare const readVerbArgs: <P extends "gates" | "gates init">(path: P, argv: readonly string[], io: import("../../src/sdk").ArgSinks, opts?: import("../../src/sdk").ReadOptions) => import("../../src/sdk").RowArgs<{
    readonly gates: {
        readonly impl: "ts";
        readonly summary: "Scaffold this repository's Gates CI check (init); not gate receipts, see 'eris gate'";
    };
    readonly "gates init": {
        readonly summary: "Scaffold the repo's Gates CI check: repo.org, .claude/surfaces.yml, .github/workflows/gates.yml (idempotent)";
        readonly flags: readonly [{
            readonly name: "--org";
            readonly takesValue: true;
            readonly valueName: "ulid";
            readonly summary: "The org id; the signed-in org when omitted";
        }, {
            readonly name: "--apply-ruleset";
            readonly takesValue: false;
            readonly summary: "Also create a repository ruleset requiring the 'gates' check";
        }, {
            readonly name: "--dry-run";
            readonly takesValue: false;
            readonly summary: "Print what would be written or created; change nothing";
        }, {
            readonly name: "--no-workbench";
            readonly takesValue: false;
            readonly summary: "Do not offer to register the Eris agents with the Linear coding worker";
        }];
        readonly usage: "[--org <ulid>] [--apply-ruleset] [--dry-run] [--no-workbench]";
    };
}[P]> | null, usageLine: (path: "gates" | "gates init") => string, groupArgs: <G extends "gates" | "gates init">(group: G, argv: readonly string[]) => import("../../src/cli/gateway").BoundGroupArgs<{
    readonly gates: {
        readonly impl: "ts";
        readonly summary: "Scaffold this repository's Gates CI check (init); not gate receipts, see 'eris gate'";
    };
    readonly "gates init": {
        readonly summary: "Scaffold the repo's Gates CI check: repo.org, .claude/surfaces.yml, .github/workflows/gates.yml (idempotent)";
        readonly flags: readonly [{
            readonly name: "--org";
            readonly takesValue: true;
            readonly valueName: "ulid";
            readonly summary: "The org id; the signed-in org when omitted";
        }, {
            readonly name: "--apply-ruleset";
            readonly takesValue: false;
            readonly summary: "Also create a repository ruleset requiring the 'gates' check";
        }, {
            readonly name: "--dry-run";
            readonly takesValue: false;
            readonly summary: "Print what would be written or created; change nothing";
        }, {
            readonly name: "--no-workbench";
            readonly takesValue: false;
            readonly summary: "Do not offer to register the Eris agents with the Linear coding worker";
        }];
        readonly usage: "[--org <ulid>] [--apply-ruleset] [--dry-run] [--no-workbench]";
    };
}, G>;
/** A command path this plugin's rows declare. */
export type VerbPath = keyof typeof plugin.rows & string;
export type SubOf<G extends VerbPath> = SubIn<typeof plugin.rows, G>;
