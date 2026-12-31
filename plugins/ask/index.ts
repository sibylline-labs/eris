/**
 * `eris ask`: questions for the operator as ask records (ask.ts, docs/ASK.md). Create, wait, list,
 * withdraw and stats; the answer arrives through the asks service, never from eris.
 *
 * The actor resolver and the org's pulled doctrine belong to other plugins, so the build passes them in
 * (plugins/index.ts).
 */

import type { GateActor, Outcome } from "eris/gates-contract";
import { definePlugin, type VerbContext } from "../../src/cli/plugin";

const b = <const N extends `--${string}`>(name: N, summary: string) => ({ name, takesValue: false, summary }) as const;
const r = <const N extends `--${string}`>(name: N, summary: string, valueName?: string) =>
  ({ name, takesValue: true, repeatable: true, summary, ...(valueName ? { valueName } : {}) }) as const;
const v = <const N extends `--${string}`>(name: N, summary: string, valueName?: string) =>
  ({ name, takesValue: true, summary, ...(valueName ? { valueName } : {}) }) as const;

const ISSUE = v("--issue", "The Linear issue the ask binds (required)", "KEY");

/** Who is asking: the stable key and the display metadata beside it. */
export interface AskActor {
  readonly actor: string;
  readonly actorInfo?: GateActor | undefined;
}

/** What a build supplies `eris ask`. */
export interface AskDefaults {
  readonly resolveActor: (ctx: VerbContext, req: { readonly flag?: string | undefined; readonly cwd: string }) => Promise<AskActor>;
  /** The doctrine that governs `issue` (null: none pulled), whose `ask` block sets the timeout and the session budget. */
  readonly pulled: (ctx: VerbContext, req: { readonly cwd: string; readonly issue?: string | undefined }) => Promise<Outcome<{ readonly doctrineFile: string } | null>>;
}

export const ASK_ROWS = {
  ask: {
    impl: "ts",
    summary: "Ask the operator a question as a tracked record (wait, show, list, withdraw, stats); prints the ask id",
    flags: [
      ISSUE,
      r("--option", "One answer choice, repeated for each; none means a free-text answer"),
      v("--recommend", "The option you recommend, by id", "id"),
      b("--blocking", "Block the gates, closes and merges bound to the issue or PR until answered"),
      v("--door", "one-way or two-way (default); a one-way ask is never answered by a timeout", "one-way|two-way"),
      v("--pr", "The PR the ask binds, beside the issue", "N"),
      r("--link", "A link the operator can follow, repeated for each", "https-url"),
      v("--sign-url", "The Dash Mandate request to sign, shown as a button on the Slack card", "https-url"),
      v("--actor", "Who is asking; the actor gate receipts resolve by default", "who"),
    ],
    pos: ["question?"],
    usage: '"<question>" --issue <KEY> [--option <id>[=<label>]]... [--recommend <id>] [--blocking] [--door one-way|two-way] [--pr <N>] [--link <https-url>]... [--sign-url <https-url>] [--actor <who>]',
  },
  "ask wait": {
    summary: "Block until an ask is answered; print the option id or text (exit 3 withdrawn, 4 held, 124 on --timeout)",
    flags: [v("--timeout", "Stop waiting after this long; the ask stays open")],
    pos: ["id?"],
    usage: "<id> [--timeout <n>s|<n>m|<n>h]",
  },
  "ask show": {
    summary: "Print one ask: its state, answer or hold reason",
    json: true,
    pos: ["id?"],
    usage: "<id>",
  },
  "ask list": {
    summary: "List asks, one tab-separated row each",
    flags: [b("--open", "Keep open asks only"), v("--issue", "Keep the asks bound to this issue", "KEY")],
    usage: "[--open] [--issue <KEY>]",
  },
  "ask withdraw": {
    summary: "Withdraw an open or held ask; --note is posted in the withdrawal reply on its Linear issue",
    flags: [v("--note", "A note posted in the withdrawal reply, at most 2000 characters", "text")],
    pos: ["id?"],
    usage: "<id> [--note <text>]",
  },
  "ask stats": {
    summary: "Ask counts, joins, states, time-to-answer and timeouts per issue",
    json: true,
    flags: [v("--since", "Count asks from this far back: <n>h or <n>d, up to 90d (default 7d)")],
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
