/**
 * The workbench plugin's manifest: `eris workbench setup|status|uninstall|doctor`, which register the
 * `eris acp` agents with the Linear coding worker on this machine (docs/WORKBENCH.md). Rows plus a lazy
 * handler thunk (docs/dev/PLUGINS.md).
 *
 * `workbenchPlugin(defaults)` is the same plugin with what a build supplies: how to find the runtime the
 * agents run on and whether the doctrine reads, which the acp plugin answers. The default export has
 * neither, and reports them as unchecked.
 */
import { type VerbContext } from "../../src/cli/plugin";
/** What the agents themselves need, checked by the plugin that runs them. */
export interface WorkbenchAgentChecks {
    /** The runtime a session would run on, or null when there is none. */
    readonly runtime: (env: VerbContext["env"]) => Promise<{
        readonly name: string;
        readonly path: string;
    } | null>;
    /** The doctrine a session in `cwd` would run under, or why it does not read. */
    readonly doctrine: (ctx: VerbContext, cwd: string) => Promise<{
        readonly ok: true;
        readonly doctrine: string;
    } | {
        readonly ok: false;
        readonly what: string;
        readonly fix: string;
    }>;
}
export interface WorkbenchDefaults {
    readonly agents?: WorkbenchAgentChecks;
    /** The row the `status` sub is mounted under when a build names it otherwise (`"workbench agents"`): usage and refusals say that name. */
    readonly statusRow?: `workbench ${string}`;
}
export declare function workbenchPlugin(defaults?: WorkbenchDefaults): import("../../src/sdk").ErisPlugin<{
    readonly workbench: {
        readonly impl: "ts";
        readonly summary: "Register the Eris agents with Linear's coding worker (setup, status, uninstall, doctor)";
    };
    readonly "workbench setup": {
        readonly summary: "Register eris-tpm, eris-loop and eris-review with the Linear coding worker (idempotent)";
        readonly json: true;
        readonly flags: readonly [{
            readonly name: "--targets";
            readonly takesValue: true;
            readonly summary: string;
            readonly valueName: string;
        }, {
            readonly name: "--workspace-root";
            readonly takesValue: true;
            readonly summary: string;
            readonly valueName: string;
        }, {
            readonly name: "--yes";
            readonly takesValue: false;
            readonly alias: "-y";
            readonly summary: "Confirm without a prompt";
        }];
        readonly usage: "[--targets tpm,loop,review] [--workspace-root <dir>] [--yes]";
    };
    readonly "workbench status": {
        readonly summary: "Show the worker, the runtime and which Eris agents are registered";
        readonly json: true;
    };
    readonly "workbench uninstall": {
        readonly summary: "Remove the Eris agents from the worker; no other agent is touched";
        readonly json: true;
        readonly flags: readonly [{
            readonly name: "--targets";
            readonly takesValue: true;
            readonly summary: string;
            readonly valueName: string;
        }];
        readonly usage: "[--targets tpm,loop,review]";
    };
    readonly "workbench doctor": {
        readonly summary: "Check the worker, the runtime, each registered agent's handshake and the doctrine; print each fix";
        readonly json: true;
    };
}>;
declare const _default: import("../../src/sdk").ErisPlugin<{
    readonly workbench: {
        readonly impl: "ts";
        readonly summary: "Register the Eris agents with Linear's coding worker (setup, status, uninstall, doctor)";
    };
    readonly "workbench setup": {
        readonly summary: "Register eris-tpm, eris-loop and eris-review with the Linear coding worker (idempotent)";
        readonly json: true;
        readonly flags: readonly [{
            readonly name: "--targets";
            readonly takesValue: true;
            readonly summary: string;
            readonly valueName: string;
        }, {
            readonly name: "--workspace-root";
            readonly takesValue: true;
            readonly summary: string;
            readonly valueName: string;
        }, {
            readonly name: "--yes";
            readonly takesValue: false;
            readonly alias: "-y";
            readonly summary: "Confirm without a prompt";
        }];
        readonly usage: "[--targets tpm,loop,review] [--workspace-root <dir>] [--yes]";
    };
    readonly "workbench status": {
        readonly summary: "Show the worker, the runtime and which Eris agents are registered";
        readonly json: true;
    };
    readonly "workbench uninstall": {
        readonly summary: "Remove the Eris agents from the worker; no other agent is touched";
        readonly json: true;
        readonly flags: readonly [{
            readonly name: "--targets";
            readonly takesValue: true;
            readonly summary: string;
            readonly valueName: string;
        }];
        readonly usage: "[--targets tpm,loop,review]";
    };
    readonly "workbench doctor": {
        readonly summary: "Check the worker, the runtime, each registered agent's handshake and the doctrine; print each fix";
        readonly json: true;
    };
}>;
export default _default;
