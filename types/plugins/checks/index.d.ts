/**
 * The checks plugin's manifest: `eris checks report` and `eris checks stats` (docs/CHECKS.md).
 *
 * Data plus a lazy handler thunk: nothing here loads Effect or Hera.
 */
declare const _default: import("../../src/sdk").ErisPlugin<{
    readonly checks: {
        readonly impl: "ts";
        readonly summary: "Report a check's verdict, and see what your checks caught (report, stats)";
    };
    readonly "checks report": {
        readonly summary: "Record the verdict of a check eris does not run itself, such as a CI script's";
        readonly usage: "--tool <name> --verdict pass|fail [--slug <slug>=<n>]... [--duration-ms <n>]";
        readonly flags: readonly [{
            readonly name: "--tool";
            readonly takesValue: true;
            readonly valueName: string;
            readonly summary: string;
        }, {
            readonly name: "--verdict";
            readonly takesValue: true;
            readonly valueName: string;
            readonly summary: string;
        }, {
            readonly name: "--slug";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly valueName: "slug=n";
            readonly summary: "A kebab-case finding slug and how often it was found; repeat for each";
        }, {
            readonly name: "--duration-ms";
            readonly takesValue: true;
            readonly valueName: string;
            readonly summary: string;
        }];
    };
    readonly "checks stats": {
        readonly summary: "Runs, passes and failures by check and source, the top finding slugs, and what was caught then fixed";
        readonly json: true;
        readonly usage: "[--repo <owner/name>] [--days <n>] [--source all|local|ci] [--output json]";
        readonly flags: readonly [{
            readonly name: "--repo";
            readonly takesValue: true;
            readonly valueName: string;
            readonly summary: string;
        }, {
            readonly name: "--days";
            readonly takesValue: true;
            readonly valueName: string;
            readonly summary: string;
        }, {
            readonly name: "--source";
            readonly takesValue: true;
            readonly valueName: string;
            readonly summary: string;
        }];
    };
}>;
export default _default;
