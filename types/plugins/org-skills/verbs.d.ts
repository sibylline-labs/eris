/** verbs.ts — the argv helpers over this plugin's own rows. */
import { type SubIn } from "../../src/cli/gateway";
import plugin from "./index";
export declare const readVerbArgs: <P extends "org-skills" | "org-skills install">(path: P, argv: readonly string[], io: import("../../src/sdk").ArgSinks, opts?: import("../../src/sdk").ReadOptions) => import("../../src/sdk").RowArgs<{
    readonly "org-skills": {
        readonly impl: "ts";
        readonly summary: "Your org's skills repo (Gates skills_repo): install it into ~/.claude, ~/.agents and ~/.config/opencode";
    };
    readonly "org-skills install": {
        readonly summary: "Fetch the org's skills repo into ~/.eris/skills/<orgId>/, lint it, and link it (refuses a home bound to another org)";
        readonly json: true;
        readonly flags: readonly [{
            readonly name: "--project";
            readonly takesValue: false;
            readonly summary: string;
        }, {
            readonly name: "--switch-global";
            readonly takesValue: false;
            readonly summary: string;
        }];
        readonly usage: "[--project | --switch-global]";
        readonly example: "eris org-skills install";
    };
}[P]> | null, usageLine: (path: "org-skills" | "org-skills install") => string, groupArgs: <G extends "org-skills" | "org-skills install">(group: G, argv: readonly string[]) => import("../../src/cli/gateway").BoundGroupArgs<{
    readonly "org-skills": {
        readonly impl: "ts";
        readonly summary: "Your org's skills repo (Gates skills_repo): install it into ~/.claude, ~/.agents and ~/.config/opencode";
    };
    readonly "org-skills install": {
        readonly summary: "Fetch the org's skills repo into ~/.eris/skills/<orgId>/, lint it, and link it (refuses a home bound to another org)";
        readonly json: true;
        readonly flags: readonly [{
            readonly name: "--project";
            readonly takesValue: false;
            readonly summary: string;
        }, {
            readonly name: "--switch-global";
            readonly takesValue: false;
            readonly summary: string;
        }];
        readonly usage: "[--project | --switch-global]";
        readonly example: "eris org-skills install";
    };
}, G>;
/** A command path this plugin's rows declare. */
export type VerbPath = keyof typeof plugin.rows & string;
export type SubOf<G extends VerbPath> = SubIn<typeof plugin.rows, G>;
