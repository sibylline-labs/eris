/**
 * The workbench plugin's manifest: `eris workbench setup|status|uninstall|doctor`, which register the
 * `eris acp` agents with the Linear coding worker on this machine (docs/WORKBENCH.md). Rows plus a lazy
 * handler thunk (docs/dev/PLUGINS.md).
 *
 * `workbenchPlugin(defaults)` is the same plugin with what a build supplies: how to find the runtime the
 * agents run on and whether the doctrine reads, which the acp plugin answers. The default export has
 * neither, and reports them as unchecked.
 */

import { definePlugin, type VerbContext } from "../../src/cli/plugin";

/** What the agents themselves need, checked by the plugin that runs them. */
export interface WorkbenchAgentChecks {
  /** The runtime a session would run on, or null when there is none. */
  readonly runtime: (env: VerbContext["env"]) => Promise<{ readonly name: string; readonly path: string } | null>;
  /** The doctrine a session in `cwd` would run under, or why it does not read. */
  readonly doctrine: (ctx: VerbContext, cwd: string) => Promise<{ readonly ok: true; readonly doctrine: string } | { readonly ok: false; readonly what: string; readonly fix: string }>;
}

export interface WorkbenchDefaults {
  readonly agents?: WorkbenchAgentChecks;
  /** The row the `status` sub is mounted under when a build names it otherwise (`"workbench agents"`): usage and refusals say that name. */
  readonly statusRow?: `workbench ${string}`;
}

const v = <const N extends `--${string}`>(name: N, summary: string, valueName: string) => ({ name, takesValue: true, summary, valueName }) as const;
const TARGETS = v("--targets", "Which agents, comma-separated: tpm, loop, review (default all three)", "tpm,loop,review");
const YES = { name: "--yes", takesValue: false, alias: "-y", summary: "Confirm without a prompt" } as const;

const ROWS = {
  workbench: { impl: "ts", summary: "Register the Eris agents with Linear's coding worker (setup, status, uninstall, doctor)" },
  "workbench setup": {
    summary: "Register eris-tpm, eris-loop and eris-review with the Linear coding worker (idempotent)",
    json: true,
    flags: [TARGETS, v("--workspace-root", "Also let sessions work in this folder (a parent of several repositories)", "dir"), YES],
    usage: "[--targets tpm,loop,review] [--workspace-root <dir>] [--yes]",
  },
  "workbench status": { summary: "Show the worker, the runtime and which Eris agents are registered", json: true },
  "workbench uninstall": { summary: "Remove the Eris agents from the worker; no other agent is touched", json: true, flags: [TARGETS] , usage: "[--targets tpm,loop,review]" },
  "workbench doctor": { summary: "Check the worker, the runtime, each registered agent's handshake and the doctrine; print each fix", json: true },
} as const;

export function workbenchPlugin(defaults: WorkbenchDefaults = {}) {
  return definePlugin({
    name: "workbench",
    rows: ROWS,
    handlers: { workbench: async () => (await import("./workbench")).workbenchHandler(defaults) },
  });
}

export default workbenchPlugin();
