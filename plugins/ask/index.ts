/**
 * `eris ask`: questions for the operator as ask records (ask.ts, docs/ASK.md). Create, wait, list,
 * withdraw and stats; the answer arrives through the asks service, never from eris.
 *
 * The actor resolver and the org's pulled doctrine belong to other plugins, so the build passes them in
 * (plugins/index.ts).
 */

import type { GateActor, Outcome } from "eris/gates-contract";
import { definePlugin, type VerbContext } from "../../src/cli/plugin";

const b = <const N extends `--${string}`>(name: N) => ({ name, takesValue: false }) as const;
const r = <const N extends `--${string}`>(name: N) => ({ name, takesValue: true, repeatable: true }) as const;
const v = <const N extends `--${string}`>(name: N) => ({ name, takesValue: true }) as const;

/** Who is asking: the stable key and the display metadata beside it. */
export interface AskActor {
  readonly actor: string;
  readonly actorInfo?: GateActor | undefined;
}

/** What a build supplies `eris ask`. */
export interface AskDefaults {
  readonly resolveActor: (ctx: VerbContext, req: { readonly flag?: string | undefined; readonly cwd: string }) => Promise<AskActor>;
  /** The org's pulled, verified doctrine (null: none pulled), whose `ask` block sets the timeout and the session budget. */
  readonly pulled: (ctx: VerbContext, req: { readonly cwd: string }) => Promise<Outcome<{ readonly doctrineFile: string } | null>>;
}

export const ASK_ROWS = {
  ask: {
    impl: "ts",
    summary: "Ask the operator a question as a tracked record (wait, list, withdraw, stats); prints the ask id",
    flags: [v("--issue"), r("--option"), v("--recommend"), b("--blocking"), v("--door"), v("--pr"), r("--link"), v("--sign-url"), v("--actor")],
    pos: ["question?"],
    usage: '"<question>" --issue <KEY> [--option <id>[=<label>]]... [--recommend <id>] [--blocking] [--door one-way|two-way] [--pr <N>] [--link <https-url>]... [--sign-url <https-url>] [--actor <who>]',
  },
  "ask wait": {
    summary: "Block until an ask is answered; print the option id or text (exit 3 withdrawn, 124 on --timeout)",
    flags: [v("--timeout")],
    pos: ["id?"],
    usage: "<id> [--timeout <n>s|<n>m|<n>h]",
  },
  "ask list": {
    summary: "List asks, one tab-separated row each",
    flags: [b("--open"), v("--issue")],
    usage: "[--open] [--issue <KEY>]",
  },
  "ask withdraw": {
    summary: "Withdraw an open ask; --note is posted in the withdrawal reply on its Linear issue",
    flags: [v("--note")],
    pos: ["id?"],
    usage: "<id> [--note <text>]",
  },
  "ask stats": {
    summary: "Ask counts, joins, states, time-to-answer and timeouts per issue",
    json: true,
    flags: [v("--since")],
    usage: "[--since <n>d|<n>h]",
  },
} as const;

/** The ask plugin, with what the build supplies. */
export function askPlugin(defaults: AskDefaults) {
  return definePlugin({
    name: "ask",
    rows: ASK_ROWS,
    handlers: {
      ask: async () => {
        const { runAsk } = await import("./ask");
        return (args, ctx) => runAsk(args, ctx, defaults);
      },
    },
  });
}
