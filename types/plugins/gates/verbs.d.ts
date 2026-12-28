/** verbs.ts — the argv helpers over this plugin's own rows. */
import { type SubIn } from "../../src/cli/gateway";
import plugin from "./index";
export declare const readVerbArgs: <P extends "gates" | "gates init" | "gates recent" | "gates attestations" | "gates show" | "gates usage" | "gates retention" | "gates archive" | "gates linear-teams" | "gates linear-projects">(path: P, argv: readonly string[], io: import("../../src/sdk").ArgSinks, opts?: import("../../src/sdk").ReadOptions) => import("../../src/sdk").RowArgs<{
    readonly gates: {
        readonly impl: "ts";
        readonly summary: "Scaffold this repository's Gates CI check (init) and read the org's Gates data (recent, attestations, show, usage, retention, archive, linear-teams, linear-projects); not gate receipts, see 'eris gate'";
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
    readonly "gates recent": {
        readonly summary: "The org's newest confirmed gate receipts, newest first (GET /v1/gates/receipts/recent)";
        readonly json: true;
        readonly flags: readonly [{
            readonly name: "--limit";
            readonly takesValue: true;
            readonly valueName: "1..50";
            readonly summary: "The most receipts to read (20 by default)";
        }];
        readonly usage: "[--limit <1..50>]";
    };
    readonly "gates attestations": {
        readonly summary: "The org's newest CI check results, newest first (GET /v1/gates/attestations)";
        readonly json: true;
        readonly flags: readonly [{
            readonly name: "--limit";
            readonly takesValue: true;
            readonly valueName: "1..100";
            readonly summary: "The most results to read";
        }];
        readonly usage: "[--limit <1..100>]";
    };
    readonly "gates show": {
        readonly summary: "One stored receipt, doctrine snapshot, review report or artifact copy, read by its sha";
        readonly json: true;
        readonly pos: readonly ["kind?", "sha?"];
        readonly usage: "<receipt|doctrine|review|artifact> <sha>";
        readonly complete: readonly [readonly ["receipt", "doctrine", "review", "artifact"]];
    };
    readonly "gates usage": {
        readonly summary: "The org's metered Gates calls this month against what its seats include and its cap (GET /v1/gates/usage)";
        readonly json: true;
    };
    readonly "gates retention": {
        readonly summary: "Show the org's forensic retention window, or set it (an org admin's); a set prints the change before it sends";
        readonly json: true;
        readonly flags: readonly [{
            readonly name: "--dry-run";
            readonly takesValue: false;
            readonly summary: "On 'set', print the change and send nothing";
        }];
        readonly pos: readonly ["action?", "window?"];
        readonly usage: "[show | set <off|1y|3y|7y> [--dry-run]]";
        readonly complete: readonly [readonly ["show", "set"], readonly ["off", "1y", "3y", "7y"]];
    };
    readonly "gates archive": {
        readonly summary: "One page of the receipts recorded inside the retention window, oldest first, each with its stored text (GET /v1/gates/archive)";
        readonly json: true;
        readonly flags: readonly [{
            readonly name: "--after";
            readonly takesValue: true;
            readonly valueName: "cursor";
            readonly summary: "The cursor a previous page's 'next' named";
        }, {
            readonly name: "--limit";
            readonly takesValue: true;
            readonly valueName: "1..50";
            readonly summary: "The most receipts in the page (20 by default)";
        }];
        readonly usage: "[--after <cursor>] [--limit <1..50>]";
    };
    readonly "gates linear-teams": {
        readonly summary: "The org's tracker teams, for a policy scope override (GET /v1/linear/teams)";
        readonly json: true;
        readonly flags: readonly [{
            readonly name: "--refresh";
            readonly takesValue: false;
            readonly summary: "Skip the gateway's 10-minute cache";
        }];
        readonly usage: "[--refresh]";
    };
    readonly "gates linear-projects": {
        readonly summary: "The org's tracker projects, for a policy scope override (GET /v1/linear/projects)";
        readonly json: true;
    };
}[P]> | null, usageLine: (path: "gates" | "gates init" | "gates recent" | "gates attestations" | "gates show" | "gates usage" | "gates retention" | "gates archive" | "gates linear-teams" | "gates linear-projects") => string, groupArgs: <G extends "gates" | "gates init" | "gates recent" | "gates attestations" | "gates show" | "gates usage" | "gates retention" | "gates archive" | "gates linear-teams" | "gates linear-projects">(group: G, argv: readonly string[]) => import("../../src/cli/gateway").BoundGroupArgs<{
    readonly gates: {
        readonly impl: "ts";
        readonly summary: "Scaffold this repository's Gates CI check (init) and read the org's Gates data (recent, attestations, show, usage, retention, archive, linear-teams, linear-projects); not gate receipts, see 'eris gate'";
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
    readonly "gates recent": {
        readonly summary: "The org's newest confirmed gate receipts, newest first (GET /v1/gates/receipts/recent)";
        readonly json: true;
        readonly flags: readonly [{
            readonly name: "--limit";
            readonly takesValue: true;
            readonly valueName: "1..50";
            readonly summary: "The most receipts to read (20 by default)";
        }];
        readonly usage: "[--limit <1..50>]";
    };
    readonly "gates attestations": {
        readonly summary: "The org's newest CI check results, newest first (GET /v1/gates/attestations)";
        readonly json: true;
        readonly flags: readonly [{
            readonly name: "--limit";
            readonly takesValue: true;
            readonly valueName: "1..100";
            readonly summary: "The most results to read";
        }];
        readonly usage: "[--limit <1..100>]";
    };
    readonly "gates show": {
        readonly summary: "One stored receipt, doctrine snapshot, review report or artifact copy, read by its sha";
        readonly json: true;
        readonly pos: readonly ["kind?", "sha?"];
        readonly usage: "<receipt|doctrine|review|artifact> <sha>";
        readonly complete: readonly [readonly ["receipt", "doctrine", "review", "artifact"]];
    };
    readonly "gates usage": {
        readonly summary: "The org's metered Gates calls this month against what its seats include and its cap (GET /v1/gates/usage)";
        readonly json: true;
    };
    readonly "gates retention": {
        readonly summary: "Show the org's forensic retention window, or set it (an org admin's); a set prints the change before it sends";
        readonly json: true;
        readonly flags: readonly [{
            readonly name: "--dry-run";
            readonly takesValue: false;
            readonly summary: "On 'set', print the change and send nothing";
        }];
        readonly pos: readonly ["action?", "window?"];
        readonly usage: "[show | set <off|1y|3y|7y> [--dry-run]]";
        readonly complete: readonly [readonly ["show", "set"], readonly ["off", "1y", "3y", "7y"]];
    };
    readonly "gates archive": {
        readonly summary: "One page of the receipts recorded inside the retention window, oldest first, each with its stored text (GET /v1/gates/archive)";
        readonly json: true;
        readonly flags: readonly [{
            readonly name: "--after";
            readonly takesValue: true;
            readonly valueName: "cursor";
            readonly summary: "The cursor a previous page's 'next' named";
        }, {
            readonly name: "--limit";
            readonly takesValue: true;
            readonly valueName: "1..50";
            readonly summary: "The most receipts in the page (20 by default)";
        }];
        readonly usage: "[--after <cursor>] [--limit <1..50>]";
    };
    readonly "gates linear-teams": {
        readonly summary: "The org's tracker teams, for a policy scope override (GET /v1/linear/teams)";
        readonly json: true;
        readonly flags: readonly [{
            readonly name: "--refresh";
            readonly takesValue: false;
            readonly summary: "Skip the gateway's 10-minute cache";
        }];
        readonly usage: "[--refresh]";
    };
    readonly "gates linear-projects": {
        readonly summary: "The org's tracker projects, for a policy scope override (GET /v1/linear/projects)";
        readonly json: true;
    };
}, G>;
/** A command path this plugin's rows declare. */
export type VerbPath = keyof typeof plugin.rows & string;
export type SubOf<G extends VerbPath> = SubIn<typeof plugin.rows, G>;
