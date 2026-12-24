/**
 * The doctrine plugin's manifest: `eris doctrine check`, `schema`, `gates` and `effect` as
 * registry rows plus a handler thunk (docs/dev/PLUGINS.md, docs/DOCTRINE.md). Every verb is
 * offline: it reads a local doctrine file, a profiles file, or stdin.
 *
 * `doctrinePlugin(defaults)` is the same plugin with the files a verb reads when no `--file` or
 * `--profiles` is given: how a distribution points the verbs at its organisation's doctrine. The
 * default export has none, so `check` needs `--file` and the gate map is taken over the built-in
 * profiles.
 */
import { type VerbContext } from "../../src/cli/plugin";
/** The files the verbs read when their flag is absent. */
export interface DoctrineDefaults {
    readonly doctrineFile?: string;
    readonly profilesFile?: string;
}
/** Defaults fixed at composition, or resolved per command line (from its environment, say). */
export type DoctrineDefaultsSource = DoctrineDefaults | ((ctx: VerbContext) => DoctrineDefaults | Promise<DoctrineDefaults>);
/** The doctrine plugin, reading `defaults` when a verb's file flag is absent. */
export declare function doctrinePlugin(defaults?: DoctrineDefaultsSource): import("../../src/sdk").ErisPlugin<{
    readonly doctrine: {
        readonly impl: "ts";
        readonly summary: "Gates: the org's doctrine policy and settings (check, schema, gates, effect, set, pull, push, settings, history, path); the U2/U3 floor cannot be waived";
    };
    readonly "doctrine check": {
        readonly summary: "Validate every posture's policy: block in a doctrine file";
        readonly json: true;
        readonly flags: readonly [{
            readonly name: "--file";
            readonly takesValue: true;
            readonly file: true;
            readonly valueName: "path";
            readonly summary: "The doctrine file to read or change; the org's pulled one when a build supplies it";
        }, {
            readonly name: "--cite";
            readonly takesValue: false;
            readonly summary: "Print only the active posture's citation";
        }];
        readonly usage: "[--file <path>] [--cite]";
    };
    readonly "doctrine schema": {
        readonly summary: "Print the policy: contract as JSON Schema";
    };
    readonly "doctrine gates": {
        readonly summary: "Print the active posture's effective gate map (profile, gate, mode)";
        readonly flags: readonly [{
            readonly name: "--file";
            readonly takesValue: true;
            readonly file: true;
            readonly valueName: "path";
            readonly summary: "The doctrine file to read or change; the org's pulled one when a build supplies it";
        }, {
            readonly name: "--profiles";
            readonly takesValue: true;
            readonly file: true;
            readonly valueName: "file";
            readonly summary: "A YAML map of profile name to gate list; the org's pulled one when a build supplies it";
        }, {
            readonly name: "--explain";
            readonly takesValue: false;
            readonly summary: "Follow each row with lines that say what it means";
        }];
        readonly usage: "[--file <path>] [--profiles <file>] [--explain]";
    };
    readonly "doctrine effect": {
        readonly summary: "Read a before/after policy or surfaces pair on stdin; print one plain-English sentence per changed knob";
        readonly json: true;
        readonly flags: readonly [{
            readonly name: "--profiles";
            readonly takesValue: true;
            readonly file: true;
            readonly valueName: "file";
            readonly summary: "A YAML map of profile name to gate list; the org's pulled one when a build supplies it";
        }];
        readonly usage: "[--profiles <file>] < {\"contract\": \"policy\"|\"surfaces\", \"before\": ..., \"after\": ...}";
    };
    readonly "doctrine pull": {
        readonly summary: "Fetch the org's hosted policy on the eris login bearer and write it to ~/.eris/doctrine/<orgId>/; an edited tree is kept unless --force";
        readonly json: true;
        readonly flags: readonly [{
            readonly name: "--force";
            readonly takesValue: false;
            readonly summary: "Replace a tree you edited, discarding the edits";
        }];
        readonly usage: "[--force]";
    };
    readonly "doctrine push": {
        readonly summary: "Save the org's edited policy tree as its hosted policy (PUT /v1/gates/policy); an unedited tree saves nothing";
        readonly json: true;
        readonly flags: readonly [{
            readonly name: "--no-wait";
            readonly takesValue: false;
            readonly summary: "Do not open or wait for a passkey approval request on a widening refusal";
        }, {
            readonly name: "--no-open";
            readonly takesValue: false;
            readonly summary: "Print the passkey approval link without opening a browser";
        }];
        readonly usage: "[--no-wait] [--no-open]";
    };
    readonly "doctrine settings": {
        readonly summary: "Show the org's Gates settings, or set one (skills repo, staleness, ci.*, spend cap; an org admin's)";
        readonly json: true;
        readonly flags: readonly [{
            readonly name: "--no-wait";
            readonly takesValue: false;
            readonly summary: "Do not open or wait for a passkey approval request on a widening refusal";
        }, {
            readonly name: "--no-open";
            readonly takesValue: false;
            readonly summary: "Print the passkey approval link without opening a browser";
        }];
        readonly pos: readonly ["action?", "key?", "value?"];
        readonly usage: "[show | set <key> <value>] [--no-wait] [--no-open]";
        readonly complete: readonly [readonly ["show", "set"]];
    };
    readonly "doctrine history": {
        readonly summary: "List every saved version of the org's policy, oldest first, with who saved it and whether it loosened the policy";
        readonly json: true;
    };
    readonly "doctrine set": {
        readonly summary: "Switch a doctrine file's active posture and have the gateway comment every impacted open issue";
        readonly flags: readonly [{
            readonly name: "--reason";
            readonly takesValue: true;
            readonly valueName: "why";
            readonly summary: "Why the doctrine is changing (required)";
        }, {
            readonly name: "--file";
            readonly takesValue: true;
            readonly file: true;
            readonly valueName: "path";
            readonly summary: "The doctrine file to read or change; the org's pulled one when a build supplies it";
        }, {
            readonly name: "--profiles";
            readonly takesValue: true;
            readonly file: true;
            readonly valueName: "file";
            readonly summary: "A YAML map of profile name to gate list; the org's pulled one when a build supplies it";
        }, {
            readonly name: "--actor";
            readonly takesValue: true;
            readonly valueName: "who";
            readonly summary: "Who changed the doctrine";
        }, {
            readonly name: "--issues";
            readonly takesValue: true;
            readonly valueName: "KEY,...";
            readonly summary: "Evaluate these issues instead of every open one";
        }];
        readonly pos: readonly ["posture?"];
        readonly usage: "<posture> --reason <why> --file <path> [--profiles <file>] [--actor <who>] [--issues <KEY,KEY>]";
    };
    readonly "doctrine path": {
        readonly summary: "Print the pulled doctrine.md of the org this directory acts as, after verifying it";
    };
}>;
declare const _default: import("../../src/sdk").ErisPlugin<{
    readonly doctrine: {
        readonly impl: "ts";
        readonly summary: "Gates: the org's doctrine policy and settings (check, schema, gates, effect, set, pull, push, settings, history, path); the U2/U3 floor cannot be waived";
    };
    readonly "doctrine check": {
        readonly summary: "Validate every posture's policy: block in a doctrine file";
        readonly json: true;
        readonly flags: readonly [{
            readonly name: "--file";
            readonly takesValue: true;
            readonly file: true;
            readonly valueName: "path";
            readonly summary: "The doctrine file to read or change; the org's pulled one when a build supplies it";
        }, {
            readonly name: "--cite";
            readonly takesValue: false;
            readonly summary: "Print only the active posture's citation";
        }];
        readonly usage: "[--file <path>] [--cite]";
    };
    readonly "doctrine schema": {
        readonly summary: "Print the policy: contract as JSON Schema";
    };
    readonly "doctrine gates": {
        readonly summary: "Print the active posture's effective gate map (profile, gate, mode)";
        readonly flags: readonly [{
            readonly name: "--file";
            readonly takesValue: true;
            readonly file: true;
            readonly valueName: "path";
            readonly summary: "The doctrine file to read or change; the org's pulled one when a build supplies it";
        }, {
            readonly name: "--profiles";
            readonly takesValue: true;
            readonly file: true;
            readonly valueName: "file";
            readonly summary: "A YAML map of profile name to gate list; the org's pulled one when a build supplies it";
        }, {
            readonly name: "--explain";
            readonly takesValue: false;
            readonly summary: "Follow each row with lines that say what it means";
        }];
        readonly usage: "[--file <path>] [--profiles <file>] [--explain]";
    };
    readonly "doctrine effect": {
        readonly summary: "Read a before/after policy or surfaces pair on stdin; print one plain-English sentence per changed knob";
        readonly json: true;
        readonly flags: readonly [{
            readonly name: "--profiles";
            readonly takesValue: true;
            readonly file: true;
            readonly valueName: "file";
            readonly summary: "A YAML map of profile name to gate list; the org's pulled one when a build supplies it";
        }];
        readonly usage: "[--profiles <file>] < {\"contract\": \"policy\"|\"surfaces\", \"before\": ..., \"after\": ...}";
    };
    readonly "doctrine pull": {
        readonly summary: "Fetch the org's hosted policy on the eris login bearer and write it to ~/.eris/doctrine/<orgId>/; an edited tree is kept unless --force";
        readonly json: true;
        readonly flags: readonly [{
            readonly name: "--force";
            readonly takesValue: false;
            readonly summary: "Replace a tree you edited, discarding the edits";
        }];
        readonly usage: "[--force]";
    };
    readonly "doctrine push": {
        readonly summary: "Save the org's edited policy tree as its hosted policy (PUT /v1/gates/policy); an unedited tree saves nothing";
        readonly json: true;
        readonly flags: readonly [{
            readonly name: "--no-wait";
            readonly takesValue: false;
            readonly summary: "Do not open or wait for a passkey approval request on a widening refusal";
        }, {
            readonly name: "--no-open";
            readonly takesValue: false;
            readonly summary: "Print the passkey approval link without opening a browser";
        }];
        readonly usage: "[--no-wait] [--no-open]";
    };
    readonly "doctrine settings": {
        readonly summary: "Show the org's Gates settings, or set one (skills repo, staleness, ci.*, spend cap; an org admin's)";
        readonly json: true;
        readonly flags: readonly [{
            readonly name: "--no-wait";
            readonly takesValue: false;
            readonly summary: "Do not open or wait for a passkey approval request on a widening refusal";
        }, {
            readonly name: "--no-open";
            readonly takesValue: false;
            readonly summary: "Print the passkey approval link without opening a browser";
        }];
        readonly pos: readonly ["action?", "key?", "value?"];
        readonly usage: "[show | set <key> <value>] [--no-wait] [--no-open]";
        readonly complete: readonly [readonly ["show", "set"]];
    };
    readonly "doctrine history": {
        readonly summary: "List every saved version of the org's policy, oldest first, with who saved it and whether it loosened the policy";
        readonly json: true;
    };
    readonly "doctrine set": {
        readonly summary: "Switch a doctrine file's active posture and have the gateway comment every impacted open issue";
        readonly flags: readonly [{
            readonly name: "--reason";
            readonly takesValue: true;
            readonly valueName: "why";
            readonly summary: "Why the doctrine is changing (required)";
        }, {
            readonly name: "--file";
            readonly takesValue: true;
            readonly file: true;
            readonly valueName: "path";
            readonly summary: "The doctrine file to read or change; the org's pulled one when a build supplies it";
        }, {
            readonly name: "--profiles";
            readonly takesValue: true;
            readonly file: true;
            readonly valueName: "file";
            readonly summary: "A YAML map of profile name to gate list; the org's pulled one when a build supplies it";
        }, {
            readonly name: "--actor";
            readonly takesValue: true;
            readonly valueName: "who";
            readonly summary: "Who changed the doctrine";
        }, {
            readonly name: "--issues";
            readonly takesValue: true;
            readonly valueName: "KEY,...";
            readonly summary: "Evaluate these issues instead of every open one";
        }];
        readonly pos: readonly ["posture?"];
        readonly usage: "<posture> --reason <why> --file <path> [--profiles <file>] [--actor <who>] [--issues <KEY,KEY>]";
    };
    readonly "doctrine path": {
        readonly summary: "Print the pulled doctrine.md of the org this directory acts as, after verifying it";
    };
}>;
export default _default;
