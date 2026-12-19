/**
 * The doctor plugin's manifest: `eris doctor`, one local pass over Claude
 * usage, spend and agent setup — plus signed-in org and repo checks when
 * present (docs/DOCTOR.md).
 *
 * Data plus a lazy handler thunk: nothing here loads Effect, Hera or fs.
 */
export declare const DOCTOR_ROWS: {
    readonly doctor: {
        readonly impl: "ts";
        readonly summary: "Check Claude usage, quota burn, agent setup, and any signed-in org or eris repo (--usage, --fix)";
        readonly json: true;
        readonly flags: readonly [{
            readonly name: "--usage";
            readonly takesValue: false;
            readonly summary: "Run only local AI-agent usage, quota and setup checks (skip org and repo checks)";
        }, {
            readonly name: "--days";
            readonly takesValue: true;
            readonly valueName: "n";
            readonly summary: "Days of local agent transcripts to inspect (default: 14, range: 1-365)";
        }, {
            readonly name: "--project";
            readonly takesValue: true;
            readonly valueName: "name";
            readonly summary: "Narrow usage checks to projects whose path or name matches";
        }, {
            readonly name: "--org";
            readonly takesValue: true;
            readonly valueName: "id";
            readonly summary: "Check only this signed-in org (machine, usage and repo checks still run)";
        }, {
            readonly name: "--fix";
            readonly takesValue: false;
            readonly summary: "Apply safe local repairs (such as tightening ~/.eris/yaks.json mode to 0600)";
        }];
        readonly usage: "[--usage] [--days <n>] [--project <name>] [--org <id>] [--fix]";
    };
};
declare const _default: import("../../src/sdk").ErisPlugin<{
    readonly doctor: {
        readonly impl: "ts";
        readonly summary: "Check Claude usage, quota burn, agent setup, and any signed-in org or eris repo (--usage, --fix)";
        readonly json: true;
        readonly flags: readonly [{
            readonly name: "--usage";
            readonly takesValue: false;
            readonly summary: "Run only local AI-agent usage, quota and setup checks (skip org and repo checks)";
        }, {
            readonly name: "--days";
            readonly takesValue: true;
            readonly valueName: "n";
            readonly summary: "Days of local agent transcripts to inspect (default: 14, range: 1-365)";
        }, {
            readonly name: "--project";
            readonly takesValue: true;
            readonly valueName: "name";
            readonly summary: "Narrow usage checks to projects whose path or name matches";
        }, {
            readonly name: "--org";
            readonly takesValue: true;
            readonly valueName: "id";
            readonly summary: "Check only this signed-in org (machine, usage and repo checks still run)";
        }, {
            readonly name: "--fix";
            readonly takesValue: false;
            readonly summary: "Apply safe local repairs (such as tightening ~/.eris/yaks.json mode to 0600)";
        }];
        readonly usage: "[--usage] [--days <n>] [--project <name>] [--org <id>] [--fix]";
    };
}>;
export default _default;
