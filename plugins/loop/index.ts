/**
 * The loop plugin's manifest: `eris loop`, the org's loops run as detached Claude Code background
 * sessions on tracker issues, each holding its issue's claim until its hand-back (docs/LOOP.md). Rows
 * plus a lazy handler thunk (docs/dev/PLUGINS.md). Every tracker read and write is a gates-client
 * request on the `eris login` bearer (docs/dev/GATES-CLIENT.md).
 *
 * `loopPlugin(defaults)` is the same plugin with what a build supplies: the org's pulled, verified
 * policy tree, refreshed when a claim names a newer bundle, which is the only place a loop body is read
 * from, and the distribution seams (docs/LOOP.md#distribution-seams). The default export has none, so
 * its verbs that need a body refuse, and every seam behaves as if it were never supplied.
 *
 * Invariants:
 *  - `loopRows(defaults)` is the one place the rows are built: the manifest composes them and the
 *    handler parses with them, so a flag a runtime adds is the flag the parser accepts;
 *  - no build replaces the built-in `claude` runtime, and no runtime flag shadows a built-in launch flag.
 */

import type { Outcome } from "eris/gates-contract";
import type { ExtraSecretRules } from "eris/outbound-scan";
import { definePlugin, type VerbContext } from "../../src/cli/plugin";
import type { ComposePromptInput } from "./prompt";
import type { LoopRuntime, LoopRuntimeFlag } from "./runtime";

/** The org's verified policy tree, as the loop verbs read it. */
export interface LoopTree {
  readonly org: string;
  /** The tree's directory, resolved once, so every read sees one tree. */
  readonly dir: string;
  readonly bundleSha: string;
  /** The loop slugs the tree's manifest carries, sorted. */
  readonly loops: ReadonlyArray<string>;
}

/** What `policy` is asked: the directory whose org is meant, the home its trees live under, and the claim's view of the policy. */
export interface PolicyRequest {
  readonly cwd: string;
  readonly home: string;
  /** The claim reply's `bundle_sha`: a tree that is not this one is pulled first. Absent: any verified tree serves. */
  readonly claimSha?: string | undefined;
  /** The issue a launch is for: an override that governs it may carry its own loops. Absent: the checkout's policy. */
  readonly issue?: string | undefined;
  readonly fetch?: typeof globalThis.fetch | undefined;
}

/** Names a build used for its loops before this plugin's: read, never written. */
export interface LoopLegacy {
  /** Session-name prefixes (`<prefix><slug>-<issue>`) read beside `eris-loop-`. */
  readonly sessionPrefixes: ReadonlyArray<string>;
  /** Claim-ledger directories read after `~/.eris/loop/claims`. */
  readonly claimDirs: (home: string) => ReadonlyArray<string>;
}

/** What `launchEnv` is told about the session about to start. */
export interface LaunchEnvInput {
  readonly issue: string;
  readonly slug: string;
  /** The directory the session runs in. */
  readonly cwd: string;
  readonly runtime: string;
}

/** What a build supplies the loop verbs. Each seam left out behaves as it does in the public build. */
export interface LoopDefaults {
  /** The org's verified tree, pulled first when absent or older than the claim's view; an edited tree is refused. */
  readonly policy?: (ctx: VerbContext, req: PolicyRequest) => Promise<Outcome<LoopTree>>;
  /** Runtimes beside the built-in `claude`, by the name `--runtime` takes. */
  readonly runtimes?: Readonly<Record<string, LoopRuntime>>;
  /** Lines a launch prompt carries after its `Hand-back:` line, before the loop's body. `tree` is the policy tree the launch read its body from. */
  readonly promptLines?: (input: ComposePromptInput & { readonly cwd: string; readonly tree: LoopTree }) => ReadonlyArray<string>;
  /** Older session names and ledger directories that status, stop, resume, reap and the live check also read. */
  readonly legacy?: LoopLegacy;
  /** Loop slugs that run with no claim and no status write, as if launched or resumed `--unclaimed`. */
  readonly claimless?: ReadonlyArray<string>;
  /** Env names no loop child inherits, beside the built-in ones; `X*` drops every name starting `X`. */
  readonly scrubEnv?: ReadonlyArray<string>;
  /**
   * Names a launch or a resume adds to its session's env, after the scrub (so a scrubbed name the
   * build sets here still arrives). A failed outcome stops the verb with its failure block and
   * releases the claim it reserved, before anything is spawned.
   */
  readonly launchEnv?: (ctx: VerbContext, input: LaunchEnvInput) => Promise<Outcome<Readonly<Record<string, string>>>>;
  /**
   * Secret rules a distribution adds to the built-in scan of a hand-back's body: given a text, the ids of
   * the rules that match it. It can only refuse more. One that throws refuses the hand-back. Absent adds none.
   */
  readonly extraSecretRules?: ExtraSecretRules;
  /** Run once a hand-back reached every target, best effort: a failure only warns. */
  readonly afterHandBack?: (ctx: VerbContext, input: { readonly issue: string }) => Promise<void>;
}

const v = <const N extends `--${string}`>(name: N, summary: string, valueName?: string) =>
  ({ name, takesValue: true, summary, ...(valueName ? { valueName } : {}) }) as const;
const b = <const N extends `--${string}`>(name: N, summary: string) => ({ name, takesValue: false, summary }) as const;

const REPORT_TO = v("--report-to", "An issue key the hand-back is also posted on", "KEY");
const APP = v("--app", "The Rex app to show it in, by label ('rex client ls'); this machine's for a loop on another host, else the only one attached", "label");
const UNCLAIMED = b("--unclaimed", "Run with no claim and no status write");

const ROWS = {
  loop: { impl: "ts", summary: "Run the org's loops as background Claude Code sessions that hold an issue's claim" },
  "loop list": { summary: "The loops the org's policy carries", json: true },
  "loop resolve": { summary: "The issue key an operand (a key or a yak id) names", json: true, pos: ["ref"], usage: "<ISSUE|YAK-ID>" },
  "loop launch": {
    summary: "Claim an issue and start a loop on it as a background session",
    json: true,
    pos: ["loop", "issue"],
    flags: [
      v("--cwd", "The target repo (absolute, not $HOME); its org's policy is used", "abs"),
      v("--host", "Where the loop runs: local (the default), a Rex host's label ('rex hosts list'), demeter for a cloud run, or auto for the least loaded of your machines", "local|rex-host|demeter|auto"),
      v("--max-loops", "Refuse, before the claim, when the machine already runs this many loops", "n"),
      b("--allow-cloud-overflow", "Let --host auto start a paid cloud run when none of your machines has room (--runtime opencode only)"),
      v("--budget-usd", "A cloud run's spend cap, at most 100; the service's default when omitted (--host demeter, or auto when it may overflow)", "n"),
      v("--model", "Claude's model: an alias such as sonnet or opus, or a full name; <provider>/<model> and optional on demeter", "m"),
      v("--runtime", "The runtime the session runs on: claude (the default), or one this build supplies; opencode alone on demeter", "name"),
      v("--multiplexer", "Where the session runs: auto (Rex >= 1.0 else legacy), rex, or legacy", "auto|rex|legacy"),
      v("--rex-session", "The Rex session label to open loop windows in (default: eris-loops)", "label"),
      REPORT_TO,
      v("--caller", "The launching session's name, for the loop to message", "name"),
      v("--caller-session", "The bus session a hand-back wakes, when the launch does not run in the launcher's own session", "id"),
      v("--context", "One line of context for the loop, at most 1024 characters", "text"),
      v("--stack-on", "An open PR in the --cwd repo the loop branches from and opens its PR against", "PR"),
      b("--force", "Launch beside a live session; release the prior claim"),
      UNCLAIMED,
    ],
    usage: "<loop> <ISSUE|YAK-ID> --cwd <abs> --model <m> [--host <local|rex-host|demeter|auto>] [--max-loops <n>] [--allow-cloud-overflow] [--budget-usd <n>] [--runtime <name>] [--multiplexer <auto|rex|legacy>] [--rex-session <label>] [--report-to <KEY>] [--caller <name>] [--caller-session <id>] [--context <text>] [--stack-on <PR>] [--force] [--unclaimed]",
  },
  "loop capacity": {
    summary: "How many loops a machine runs, its cap, and whether it has room for another",
    json: true,
    flags: [
      v("--host", "What to measure: local (the default), a Rex host's label, or all (this machine and every Rex host)", "local|rex-host|all"),
      v("--max-loops", "A cap to measure against, when lower than the machine's own", "n"),
    ],
    usage: "[--host <local|rex-host|all>] [--max-loops <n>]",
  },
  "loop open": { summary: "Focus a Rex loop's block and select its window in the connected Rex app (or attach on demand)", json: true, pos: ["ref"], flags: [APP], usage: "<ref> [--app <label>]" },
  "loop attach": { summary: "Alias for 'loop open': focus a Rex loop's block and select its window in Rex (or attach on demand)", json: true, pos: ["ref"], flags: [APP], usage: "<ref> [--app <label>]" },
  "loop close-ui": {
    summary: "Close detachable loop Rex TUI panes without stopping server sessions or touching PTY/TPM panes",
    json: true,
    pos: ["ref?"],
    flags: [b("--dry-run", "Print which loop TUI panes would be closed; change nothing")],
    usage: "[<ref>] [--dry-run]",
  },
  "loop resume": {
    summary: "Continue a finished loop session, holding its claim again",
    json: true,
    pos: ["ref?"],
    flags: [
      b("--all", "Resume every failed loop session on an open issue"),
      v("--prompt", "The continuation prompt, one line, at most 1024 characters", "text"),
      b("--unclaimed", "Reserve no claim"),
    ],
    usage: "<ref> | --all [--prompt <text>] [--unclaimed]",
  },
  "loop status": { summary: "Every loop session and its cockpit, or one session's state, claim, in-flight calls and newest message", pos: ["ref"], usage: "[ref]" },
  "loop reap": {
    summary: "Stop finished loop sessions, release their claims, remove clean finished worktrees",
    json: true,
    flags: [
      v("--host", "What to reap: local (the default: this machine and its cloud loops), a Rex host's label, demeter (the cloud loops alone), or all (this machine, then every Rex host)", "local|rex-host|demeter|all"),
      b("--dry-run", "Print what would be done; change nothing"),
      b("--worktrees-only", "Remove finished worktrees; stop no session and release no claim"),
      { name: "--repo", takesValue: true, repeatable: true, valueName: "abs", summary: "A repo whose worktrees are reaped, repeated for each; the known clones by default" },
    ],
    usage: "[--host <local|rex-host|demeter|all>] [--dry-run] [--worktrees-only] [--repo <abs>]...",
  },
  "loop stop": { summary: "Stop a loop session, release its claim, move an In Progress issue to Todo", json: true, pos: ["ref"], flags: [b("--force", "Stop a tpm loop even while its project has open PRs not labelled train-ready")], usage: "<ref> [--force]" },
  "loop hand-back": {
    summary: "Post a loop's hand-back (stdin) as the claim's release response, else a comment",
    json: true,
    pos: ["issue"],
    flags: [v("--claim", "The claim id from the loop's Claim: line", "id"), REPORT_TO, v("--outcome", "handed_back (default) or aborted", "handed_back|aborted")],
    usage: "<ISSUE> [--claim <id>] [--report-to <KEY>] [--outcome handed_back|aborted] < body",
  },
} as const;

const JSON_FIX = `  eris loop list                           {loops}
  eris loop resolve                        {issue, yak?}
  eris loop launch                         {issue, slug, session, runtime, model, claimId?, yak?, stackOn?, rex?, host?, placement?}
  eris loop capacity                       {hosts}
  eris loop open|attach                    {session, name, rex, host?}
  eris loop close-ui                       {lines}
  eris loop resume|stop|reap               {lines}
  eris loop hand-back                      {lines, failed}
`;

export type LoopRows = typeof ROWS;

/** The built-in runtime, which `--runtime` defaults to and no build replaces. */
const BUILT_IN_RUNTIME = "claude";

/**
 * The runtimes a build supplies, in its order; a runtime named `claude`, or a runtime flag that is a
 * built-in launch flag, is a build error (thrown when the plugin or the handler is built).
 */
export function runtimesOf(defaults: LoopDefaults): ReadonlyArray<readonly [string, LoopRuntime]> {
  const builtIn = new Set<string>(ROWS["loop launch"].flags.map((f) => f.name));
  const entries = Object.entries(defaults.runtimes ?? {});
  for (const [name, rt] of entries) {
    if (name === BUILT_IN_RUNTIME) throw new Error(`loop runtime '${BUILT_IN_RUNTIME}' is built in and cannot be replaced`);
    for (const f of rt.flags ?? []) if (builtIn.has(f.name)) throw new Error(`loop runtime '${name}' declares ${f.name}, a built-in launch flag`);
  }
  return entries;
}

/** Each launch flag the build's runtimes declare, once. */
export function runtimeFlagsOf(defaults: LoopDefaults): ReadonlyArray<LoopRuntimeFlag> {
  const seen = new Map<string, LoopRuntimeFlag>();
  for (const [, rt] of runtimesOf(defaults)) for (const f of rt.flags ?? []) if (!seen.has(f.name)) seen.set(f.name, { name: f.name, takesValue: true, summary: f.summary });
  return [...seen.values()];
}

/**
 * The plugin's rows for what the build supplies: `loop launch` also takes each runtime-declared flag,
 * and its usage line lists them. The type stays the public rows' (the parser accepts the added flags;
 * the launch handler reads them by name).
 */
export function loopRows(defaults: LoopDefaults): LoopRows {
  const extra = runtimeFlagsOf(defaults);
  if (extra.length === 0) return ROWS;
  const launch = ROWS["loop launch"];
  const row = { ...launch, flags: [...launch.flags, ...extra], usage: `${launch.usage} ${extra.map((f) => `[${f.name} <value>]`).join(" ")}` };
  return { ...ROWS, "loop launch": row } as unknown as LoopRows;
}

/** The loop plugin, with what the build supplies. */
export function loopPlugin(defaults: LoopDefaults = {}) {
  return definePlugin({
    name: "loop",
    rows: loopRows(defaults),
    handlers: {
      loop: async () => (await import("./handlers")).loopHandler(defaults),
    },
    jsonFix: JSON_FIX,
  });
}

export default loopPlugin();
