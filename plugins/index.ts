/**
 * plugins/index.ts — the plugins this build compiles in.
 *
 * src/main.ts composes this list with core's registry. Adding a plugin to the
 * build is an import and an entry here; nothing under src/ changes. Order is
 * the order of the plugin groups in `eris --help`. docs/dev/PLUGINS.md.
 */

import type { ErisPlugin, VerbHandler } from "../src/cli/plugin";
import { askPlugin } from "./ask";
import bus from "./bus";
import demeter from "./demeter";
import doctrine from "./doctrine";
import { GATE_SUBCOMMAND_ROWS, type GateDefaults, gatePlugin } from "./gate";
import type { LaunchRound } from "./gate/subcommands";
import gates from "./gates";
import { type LoopDefaults, loopPlugin } from "./loop";
import mandate from "./mandate";
import orgSkills from "./org-skills";
import socrates from "./socrates";
import { yakPlugin } from "./yak";

/** `eris login` pulls the signed-in org's policy once the token is written (a WARN when it cannot). */
const yak = yakPlugin({ afterLogin: async () => (await import("./doctrine/pull")).seedAfterLogin() });

/** One of `eris gate monotone|schema|remediate`, its code loaded on dispatch. */
const gateSub =
  (sub: "monotone" | "schema" | "remediate"): VerbHandler =>
  async (args, ctx) =>
    (await import("./gate/subcommands")).gateSubcommands(GATE_DEFAULTS, launchRound)[sub](args, ctx);

/** The gate verbs read the org's pulled, verified tree for their doctrine, profiles and policy sha. */
const GATE_DEFAULTS: GateDefaults = {
  pulled: async (ctx, req) => (await import("./doctrine/pull")).pulledTree(ctx, req),
  gateSummary: "Gate receipts on tracker issues (record, skip, check, monotone, schema, remediate, linear-review, ci); not feature flags",
  subcommands: {
    monotone: { row: GATE_SUBCOMMAND_ROWS["gate monotone"], run: gateSub("monotone") },
    schema: { row: GATE_SUBCOMMAND_ROWS["gate schema"], run: gateSub("schema") },
    remediate: { row: GATE_SUBCOMMAND_ROWS["gate remediate"], run: gateSub("remediate") },
    "linear-review": {
      row: GATE_SUBCOMMAND_ROWS["gate linear-review"],
      run: async (args, ctx) => (await import("./gate/linear-review")).linearReviewHandler(GATE_DEFAULTS)(args, ctx),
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
const ask = askPlugin({
  resolveActor: async (ctx, req) => {
    const [{ resolveActor }, { liveGit }] = await Promise.all([import("./gate/actor"), import("./gate/git")]);
    return resolveActor({ flag: req.flag, g: liveGit(ctx.env), cwd: req.cwd });
  },
  pulled: async (ctx, req) => (await import("./doctrine/pull")).pulledTree(ctx, req),
});

/** The loop verbs read loop bodies only from the org's pulled, verified tree, pulled again when a claim names a newer bundle. */
export const LOOP_DEFAULTS: LoopDefaults = {
  policy: async (ctx, req) => (await import("./doctrine/pull")).freshTree(ctx, req.claimSha, { home: req.home, cwd: req.cwd, ...(req.fetch !== undefined ? { fetch: req.fetch } : {}) }),
};

const loop = loopPlugin(LOOP_DEFAULTS);

export const PLUGINS: readonly ErisPlugin[] = [yak, socrates, doctrine, orgSkills, gates, gate, loop, ask, mandate, bus, demeter];
