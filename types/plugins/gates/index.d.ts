/** `eris gates`: scaffold a repository's Gates CI check (init.ts, docs/GATES.md). */
declare const _default: import("../../src/sdk").ErisPlugin<{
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
}>;
export default _default;
