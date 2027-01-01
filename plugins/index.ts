/**
 * plugins/index.ts — the plugins this build compiles in.
 *
 * src/main.ts composes this list with core's registry. Adding a plugin to the
 * build is an import and an entry here; nothing under src/ changes. Order is
 * the order of the plugin groups in `eris --help`. docs/dev/PLUGINS.md.
 */

import type { ErisPlugin } from "../src/cli/plugin";
import { type AcpDefaults, acpPlugin } from "./acp";
import advisor from "./advisor";
import { type AskDefaults, askPlugin } from "./ask";
import bus from "./bus";
import checks from "./checks";
import demeter from "./demeter";
import doctor from "./doctor";
import doctrine from "./doctrine";
import { GATE_SUBCOMMAND_ROWS, type GateDefaults, gatePlugin } from "./gate";
import type { LaunchRound } from "./gate/subcommands";
import gates from "./gates";
import { type LoopDefaults, loopPlugin } from "./loop";
import mandate from "./mandate";
import orgSkills from "./org-skills";
import settings from "./settings";
import socrates from "./socrates";
import { tpmPlugin } from "./tpm";
import { workbenchPlugin } from "./workbench";
import { yakPlugin } from "./yak";

/** `eris login` pulls the signed-in org's policy once the token is written (a WARN when it cannot). */
const yak = yakPlugin({ afterLogin: async () => (await import("./doctrine/pull")).seedAfterLogin() });

/** Runtimes `eris gate remediate` can launch on this build's loop defaults (built-in `claude` plus supplied runtimes). */
const loopRuntimes = (): readonly string[] => ["claude", ...Object.keys(LOOP_DEFAULTS.runtimes ?? {})];

/** The gate verbs read the org's pulled, verified tree for their doctrine, profiles and policy sha; `monotone`, `schema` and `linear-review` come from `gatePlugin` by default. */
const GATE_DEFAULTS: GateDefaults = {
  raiseAsk: async (ep, notice) => (await import("./ask/notice")).raiseNotice(ep, notice),
  pulled: async (ctx, req) => (await import("./doctrine/pull")).pulledTree(ctx, req),
  gateSummary: "Gate receipts on tracker issues (record, skip, check, monotone, schema, remediate, linear-review, parity, ci); not feature flags",
  subcommands: {
    remediate: {
      row: GATE_SUBCOMMAND_ROWS["gate remediate"],
      run: async (args, ctx) => (await import("./gate/subcommands")).remediateHandler(GATE_DEFAULTS, launchRound, {}, { runtimes: loopRuntimes() })(args, ctx),
    },
  },
};

const gate = gatePlugin(GATE_DEFAULTS);

/** `eris gate remediate` launches its round as `eris loop launch` does, on this build's loop defaults. */
const launchRound: LaunchRound = async (ctx, input, where) => {
  const [{ runOf }, { launchLoop }] = await Promise.all([import("./loop/deps"), import("./loop/launch")]);
  return launchLoop(runOf(ctx, LOOP_DEFAULTS, where), input);
};

/** `eris ask` names its asker as a gate receipt names its actor, and reads its timeout and budget from the org's pulled doctrine. */
export const ASK_DEFAULTS: AskDefaults = {
  resolveActor: async (ctx, req) => {
    const [{ resolveActor }, { liveGit }] = await Promise.all([import("./gate/actor"), import("./gate/git")]);
    return resolveActor({ flag: req.flag, g: liveGit(ctx.env), cwd: req.cwd });
  },
  pulled: async (ctx, req) => (await import("./doctrine/pull")).pulledTree(ctx, req),
};
const ask = askPlugin(ASK_DEFAULTS);

/** The loop verbs read loop bodies only from the org's pulled, verified tree, pulled again when a claim names a newer bundle. */
export const LOOP_DEFAULTS: LoopDefaults = {
  policy: async (ctx, req) => (await import("./doctrine/pull")).freshTree(ctx, req.claimSha, { home: req.home, cwd: req.cwd, issue: req.issue, ...(req.fetch !== undefined ? { fetch: req.fetch } : {}) }),
};

const loop = loopPlugin(LOOP_DEFAULTS);

/** `eris acp` reads the org's pulled, verified tree for its doctrine and profiles, never pulling one itself, and the Workbench worker's known checkouts for `eris-tpm`. */
export const ACP_DEFAULTS: AcpDefaults = {
  pulled: async (ctx, req) => (await import("./doctrine/pull")).pulledTree(ctx, req),
  checkouts: async (env) => (await import("./workbench/worker")).knownCheckouts(env),
};
const acp = acpPlugin(ACP_DEFAULTS);

/** `eris workbench` checks the runtime and the doctrine the way `eris acp` reads them. */
const workbench = workbenchPlugin({
  agents: {
    runtime: async (env) => (await import("./acp/checks")).workbenchChecks(ACP_DEFAULTS).runtime(env),
    doctrine: async (ctx, cwd) => (await import("./acp/checks")).workbenchChecks(ACP_DEFAULTS).doctrine(ctx, cwd),
  },
});

/** `eris tpm audit` reads the org's pulled, verified doctrine for its thresholds and review routing, never pulling one itself. */
const tpm = tpmPlugin({ pulled: async (ctx, req) => (await import("./doctrine/pull")).pulledTree(ctx, req) });

export const PLUGINS: readonly ErisPlugin[] = [yak, socrates, doctor, advisor, doctrine, orgSkills, gates, gate, loop, ask, mandate, bus, demeter, acp, workbench, tpm, settings, checks];
