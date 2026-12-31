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
import type { Outcome } from "../../packages/gates-contract/src/index";
import type { ExtraSecretRules } from "../../packages/outbound-scan/src/index";
import { type VerbContext } from "../../src/cli/plugin";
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
    readonly promptLines?: (input: ComposePromptInput & {
        readonly cwd: string;
        readonly tree: LoopTree;
    }) => ReadonlyArray<string>;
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
    readonly afterHandBack?: (ctx: VerbContext, input: {
        readonly issue: string;
    }) => Promise<void>;
}
declare const ROWS: {
    readonly loop: {
        readonly impl: "ts";
        readonly summary: "Run the org's loops as background Claude Code sessions that hold an issue's claim";
    };
    readonly "loop list": {
        readonly summary: "The loops the org's policy carries";
        readonly json: true;
    };
    readonly "loop resolve": {
        readonly summary: "The issue key an operand (a key or a yak id) names";
        readonly json: true;
        readonly pos: readonly ["ref"];
        readonly usage: "<ISSUE|YAK-ID>";
    };
    readonly "loop launch": {
        readonly summary: "Claim an issue and start a loop on it as a background session";
        readonly json: true;
        readonly pos: readonly ["loop", "issue"];
        readonly flags: readonly [{
            readonly valueName?: string | undefined;
            readonly name: "--cwd";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--host";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--max-loops";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly name: "--allow-cloud-overflow";
            readonly takesValue: false;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--budget-usd";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--model";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--runtime";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--multiplexer";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--rex-session";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--report-to";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--caller";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--caller-session";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--context";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--stack-on";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly name: "--force";
            readonly takesValue: false;
            readonly summary: string;
        }, {
            readonly name: "--unclaimed";
            readonly takesValue: false;
            readonly summary: string;
        }];
        readonly usage: "<loop> <ISSUE|YAK-ID> --cwd <abs> --model <m> [--host <local|rex-host|demeter|auto>] [--max-loops <n>] [--allow-cloud-overflow] [--budget-usd <n>] [--runtime <name>] [--multiplexer <auto|rex|legacy>] [--rex-session <label>] [--report-to <KEY>] [--caller <name>] [--caller-session <id>] [--context <text>] [--stack-on <PR>] [--force] [--unclaimed]";
    };
    readonly "loop capacity": {
        readonly summary: "How many loops a machine runs, its cap, and whether it has room for another";
        readonly json: true;
        readonly flags: readonly [{
            readonly valueName?: string | undefined;
            readonly name: "--host";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--max-loops";
            readonly takesValue: true;
            readonly summary: string;
        }];
        readonly usage: "[--host <local|rex-host|all>] [--max-loops <n>]";
    };
    readonly "loop open": {
        readonly summary: "Focus a Rex loop's block and select its window in the connected Rex app (or attach on demand)";
        readonly json: true;
        readonly pos: readonly ["ref"];
        readonly flags: readonly [{
            readonly valueName?: string | undefined;
            readonly name: "--app";
            readonly takesValue: true;
            readonly summary: string;
        }];
        readonly usage: "<ref> [--app <label>]";
    };
    readonly "loop attach": {
        readonly summary: "Alias for 'loop open': focus a Rex loop's block and select its window in Rex (or attach on demand)";
        readonly json: true;
        readonly pos: readonly ["ref"];
        readonly flags: readonly [{
            readonly valueName?: string | undefined;
            readonly name: "--app";
            readonly takesValue: true;
            readonly summary: string;
        }];
        readonly usage: "<ref> [--app <label>]";
    };
    readonly "loop close-ui": {
        readonly summary: "Close detachable loop Rex TUI panes without stopping server sessions or touching PTY/TPM panes";
        readonly json: true;
        readonly pos: readonly ["ref?"];
        readonly flags: readonly [{
            readonly name: "--dry-run";
            readonly takesValue: false;
            readonly summary: string;
        }];
        readonly usage: "[<ref>] [--dry-run]";
    };
    readonly "loop resume": {
        readonly summary: "Continue a finished loop session, holding its claim again";
        readonly json: true;
        readonly pos: readonly ["ref?"];
        readonly flags: readonly [{
            readonly name: "--all";
            readonly takesValue: false;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--prompt";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly name: "--unclaimed";
            readonly takesValue: false;
            readonly summary: string;
        }];
        readonly usage: "<ref> | --all [--prompt <text>] [--unclaimed]";
    };
    readonly "loop status": {
        readonly summary: "Every loop session and its cockpit, or one session's state, claim, in-flight calls and newest message";
        readonly pos: readonly ["ref"];
        readonly usage: "[ref]";
    };
    readonly "loop reap": {
        readonly summary: "Stop finished loop sessions, release their claims, remove clean finished worktrees";
        readonly json: true;
        readonly flags: readonly [{
            readonly valueName?: string | undefined;
            readonly name: "--host";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly name: "--dry-run";
            readonly takesValue: false;
            readonly summary: string;
        }, {
            readonly name: "--worktrees-only";
            readonly takesValue: false;
            readonly summary: string;
        }, {
            readonly name: "--repo";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly valueName: "abs";
            readonly summary: "A repo whose worktrees are reaped, repeated for each; the known clones by default";
        }];
        readonly usage: "[--host <local|rex-host|demeter|all>] [--dry-run] [--worktrees-only] [--repo <abs>]...";
    };
    readonly "loop stop": {
        readonly summary: "Stop a loop session, release its claim, move an In Progress issue to Todo";
        readonly json: true;
        readonly pos: readonly ["ref"];
        readonly flags: readonly [{
            readonly name: "--force";
            readonly takesValue: false;
            readonly summary: string;
        }];
        readonly usage: "<ref> [--force]";
    };
    readonly "loop hand-back": {
        readonly summary: "Post a loop's hand-back (stdin) as the claim's release response, else a comment";
        readonly json: true;
        readonly pos: readonly ["issue"];
        readonly flags: readonly [{
            readonly valueName?: string | undefined;
            readonly name: "--claim";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--report-to";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--outcome";
            readonly takesValue: true;
            readonly summary: string;
        }];
        readonly usage: "<ISSUE> [--claim <id>] [--report-to <KEY>] [--outcome handed_back|aborted] < body";
    };
};
export type LoopRows = typeof ROWS;
/**
 * The runtimes a build supplies, in its order; a runtime named `claude`, or a runtime flag that is a
 * built-in launch flag, is a build error (thrown when the plugin or the handler is built).
 */
export declare function runtimesOf(defaults: LoopDefaults): ReadonlyArray<readonly [string, LoopRuntime]>;
/** Each launch flag the build's runtimes declare, once. */
export declare function runtimeFlagsOf(defaults: LoopDefaults): ReadonlyArray<LoopRuntimeFlag>;
/**
 * The plugin's rows for what the build supplies: `loop launch` also takes each runtime-declared flag,
 * and its usage line lists them. The type stays the public rows' (the parser accepts the added flags;
 * the launch handler reads them by name).
 */
export declare function loopRows(defaults: LoopDefaults): LoopRows;
/** The loop plugin, with what the build supplies. */
export declare function loopPlugin(defaults?: LoopDefaults): import("../../src/sdk").ErisPlugin<{
    readonly loop: {
        readonly impl: "ts";
        readonly summary: "Run the org's loops as background Claude Code sessions that hold an issue's claim";
    };
    readonly "loop list": {
        readonly summary: "The loops the org's policy carries";
        readonly json: true;
    };
    readonly "loop resolve": {
        readonly summary: "The issue key an operand (a key or a yak id) names";
        readonly json: true;
        readonly pos: readonly ["ref"];
        readonly usage: "<ISSUE|YAK-ID>";
    };
    readonly "loop launch": {
        readonly summary: "Claim an issue and start a loop on it as a background session";
        readonly json: true;
        readonly pos: readonly ["loop", "issue"];
        readonly flags: readonly [{
            readonly valueName?: string | undefined;
            readonly name: "--cwd";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--host";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--max-loops";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly name: "--allow-cloud-overflow";
            readonly takesValue: false;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--budget-usd";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--model";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--runtime";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--multiplexer";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--rex-session";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--report-to";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--caller";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--caller-session";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--context";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--stack-on";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly name: "--force";
            readonly takesValue: false;
            readonly summary: string;
        }, {
            readonly name: "--unclaimed";
            readonly takesValue: false;
            readonly summary: string;
        }];
        readonly usage: "<loop> <ISSUE|YAK-ID> --cwd <abs> --model <m> [--host <local|rex-host|demeter|auto>] [--max-loops <n>] [--allow-cloud-overflow] [--budget-usd <n>] [--runtime <name>] [--multiplexer <auto|rex|legacy>] [--rex-session <label>] [--report-to <KEY>] [--caller <name>] [--caller-session <id>] [--context <text>] [--stack-on <PR>] [--force] [--unclaimed]";
    };
    readonly "loop capacity": {
        readonly summary: "How many loops a machine runs, its cap, and whether it has room for another";
        readonly json: true;
        readonly flags: readonly [{
            readonly valueName?: string | undefined;
            readonly name: "--host";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--max-loops";
            readonly takesValue: true;
            readonly summary: string;
        }];
        readonly usage: "[--host <local|rex-host|all>] [--max-loops <n>]";
    };
    readonly "loop open": {
        readonly summary: "Focus a Rex loop's block and select its window in the connected Rex app (or attach on demand)";
        readonly json: true;
        readonly pos: readonly ["ref"];
        readonly flags: readonly [{
            readonly valueName?: string | undefined;
            readonly name: "--app";
            readonly takesValue: true;
            readonly summary: string;
        }];
        readonly usage: "<ref> [--app <label>]";
    };
    readonly "loop attach": {
        readonly summary: "Alias for 'loop open': focus a Rex loop's block and select its window in Rex (or attach on demand)";
        readonly json: true;
        readonly pos: readonly ["ref"];
        readonly flags: readonly [{
            readonly valueName?: string | undefined;
            readonly name: "--app";
            readonly takesValue: true;
            readonly summary: string;
        }];
        readonly usage: "<ref> [--app <label>]";
    };
    readonly "loop close-ui": {
        readonly summary: "Close detachable loop Rex TUI panes without stopping server sessions or touching PTY/TPM panes";
        readonly json: true;
        readonly pos: readonly ["ref?"];
        readonly flags: readonly [{
            readonly name: "--dry-run";
            readonly takesValue: false;
            readonly summary: string;
        }];
        readonly usage: "[<ref>] [--dry-run]";
    };
    readonly "loop resume": {
        readonly summary: "Continue a finished loop session, holding its claim again";
        readonly json: true;
        readonly pos: readonly ["ref?"];
        readonly flags: readonly [{
            readonly name: "--all";
            readonly takesValue: false;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--prompt";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly name: "--unclaimed";
            readonly takesValue: false;
            readonly summary: string;
        }];
        readonly usage: "<ref> | --all [--prompt <text>] [--unclaimed]";
    };
    readonly "loop status": {
        readonly summary: "Every loop session and its cockpit, or one session's state, claim, in-flight calls and newest message";
        readonly pos: readonly ["ref"];
        readonly usage: "[ref]";
    };
    readonly "loop reap": {
        readonly summary: "Stop finished loop sessions, release their claims, remove clean finished worktrees";
        readonly json: true;
        readonly flags: readonly [{
            readonly valueName?: string | undefined;
            readonly name: "--host";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly name: "--dry-run";
            readonly takesValue: false;
            readonly summary: string;
        }, {
            readonly name: "--worktrees-only";
            readonly takesValue: false;
            readonly summary: string;
        }, {
            readonly name: "--repo";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly valueName: "abs";
            readonly summary: "A repo whose worktrees are reaped, repeated for each; the known clones by default";
        }];
        readonly usage: "[--host <local|rex-host|demeter|all>] [--dry-run] [--worktrees-only] [--repo <abs>]...";
    };
    readonly "loop stop": {
        readonly summary: "Stop a loop session, release its claim, move an In Progress issue to Todo";
        readonly json: true;
        readonly pos: readonly ["ref"];
        readonly flags: readonly [{
            readonly name: "--force";
            readonly takesValue: false;
            readonly summary: string;
        }];
        readonly usage: "<ref> [--force]";
    };
    readonly "loop hand-back": {
        readonly summary: "Post a loop's hand-back (stdin) as the claim's release response, else a comment";
        readonly json: true;
        readonly pos: readonly ["issue"];
        readonly flags: readonly [{
            readonly valueName?: string | undefined;
            readonly name: "--claim";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--report-to";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--outcome";
            readonly takesValue: true;
            readonly summary: string;
        }];
        readonly usage: "<ISSUE> [--claim <id>] [--report-to <KEY>] [--outcome handed_back|aborted] < body";
    };
}>;
declare const _default: import("../../src/sdk").ErisPlugin<{
    readonly loop: {
        readonly impl: "ts";
        readonly summary: "Run the org's loops as background Claude Code sessions that hold an issue's claim";
    };
    readonly "loop list": {
        readonly summary: "The loops the org's policy carries";
        readonly json: true;
    };
    readonly "loop resolve": {
        readonly summary: "The issue key an operand (a key or a yak id) names";
        readonly json: true;
        readonly pos: readonly ["ref"];
        readonly usage: "<ISSUE|YAK-ID>";
    };
    readonly "loop launch": {
        readonly summary: "Claim an issue and start a loop on it as a background session";
        readonly json: true;
        readonly pos: readonly ["loop", "issue"];
        readonly flags: readonly [{
            readonly valueName?: string | undefined;
            readonly name: "--cwd";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--host";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--max-loops";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly name: "--allow-cloud-overflow";
            readonly takesValue: false;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--budget-usd";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--model";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--runtime";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--multiplexer";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--rex-session";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--report-to";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--caller";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--caller-session";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--context";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--stack-on";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly name: "--force";
            readonly takesValue: false;
            readonly summary: string;
        }, {
            readonly name: "--unclaimed";
            readonly takesValue: false;
            readonly summary: string;
        }];
        readonly usage: "<loop> <ISSUE|YAK-ID> --cwd <abs> --model <m> [--host <local|rex-host|demeter|auto>] [--max-loops <n>] [--allow-cloud-overflow] [--budget-usd <n>] [--runtime <name>] [--multiplexer <auto|rex|legacy>] [--rex-session <label>] [--report-to <KEY>] [--caller <name>] [--caller-session <id>] [--context <text>] [--stack-on <PR>] [--force] [--unclaimed]";
    };
    readonly "loop capacity": {
        readonly summary: "How many loops a machine runs, its cap, and whether it has room for another";
        readonly json: true;
        readonly flags: readonly [{
            readonly valueName?: string | undefined;
            readonly name: "--host";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--max-loops";
            readonly takesValue: true;
            readonly summary: string;
        }];
        readonly usage: "[--host <local|rex-host|all>] [--max-loops <n>]";
    };
    readonly "loop open": {
        readonly summary: "Focus a Rex loop's block and select its window in the connected Rex app (or attach on demand)";
        readonly json: true;
        readonly pos: readonly ["ref"];
        readonly flags: readonly [{
            readonly valueName?: string | undefined;
            readonly name: "--app";
            readonly takesValue: true;
            readonly summary: string;
        }];
        readonly usage: "<ref> [--app <label>]";
    };
    readonly "loop attach": {
        readonly summary: "Alias for 'loop open': focus a Rex loop's block and select its window in Rex (or attach on demand)";
        readonly json: true;
        readonly pos: readonly ["ref"];
        readonly flags: readonly [{
            readonly valueName?: string | undefined;
            readonly name: "--app";
            readonly takesValue: true;
            readonly summary: string;
        }];
        readonly usage: "<ref> [--app <label>]";
    };
    readonly "loop close-ui": {
        readonly summary: "Close detachable loop Rex TUI panes without stopping server sessions or touching PTY/TPM panes";
        readonly json: true;
        readonly pos: readonly ["ref?"];
        readonly flags: readonly [{
            readonly name: "--dry-run";
            readonly takesValue: false;
            readonly summary: string;
        }];
        readonly usage: "[<ref>] [--dry-run]";
    };
    readonly "loop resume": {
        readonly summary: "Continue a finished loop session, holding its claim again";
        readonly json: true;
        readonly pos: readonly ["ref?"];
        readonly flags: readonly [{
            readonly name: "--all";
            readonly takesValue: false;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--prompt";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly name: "--unclaimed";
            readonly takesValue: false;
            readonly summary: string;
        }];
        readonly usage: "<ref> | --all [--prompt <text>] [--unclaimed]";
    };
    readonly "loop status": {
        readonly summary: "Every loop session and its cockpit, or one session's state, claim, in-flight calls and newest message";
        readonly pos: readonly ["ref"];
        readonly usage: "[ref]";
    };
    readonly "loop reap": {
        readonly summary: "Stop finished loop sessions, release their claims, remove clean finished worktrees";
        readonly json: true;
        readonly flags: readonly [{
            readonly valueName?: string | undefined;
            readonly name: "--host";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly name: "--dry-run";
            readonly takesValue: false;
            readonly summary: string;
        }, {
            readonly name: "--worktrees-only";
            readonly takesValue: false;
            readonly summary: string;
        }, {
            readonly name: "--repo";
            readonly takesValue: true;
            readonly repeatable: true;
            readonly valueName: "abs";
            readonly summary: "A repo whose worktrees are reaped, repeated for each; the known clones by default";
        }];
        readonly usage: "[--host <local|rex-host|demeter|all>] [--dry-run] [--worktrees-only] [--repo <abs>]...";
    };
    readonly "loop stop": {
        readonly summary: "Stop a loop session, release its claim, move an In Progress issue to Todo";
        readonly json: true;
        readonly pos: readonly ["ref"];
        readonly flags: readonly [{
            readonly name: "--force";
            readonly takesValue: false;
            readonly summary: string;
        }];
        readonly usage: "<ref> [--force]";
    };
    readonly "loop hand-back": {
        readonly summary: "Post a loop's hand-back (stdin) as the claim's release response, else a comment";
        readonly json: true;
        readonly pos: readonly ["issue"];
        readonly flags: readonly [{
            readonly valueName?: string | undefined;
            readonly name: "--claim";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--report-to";
            readonly takesValue: true;
            readonly summary: string;
        }, {
            readonly valueName?: string | undefined;
            readonly name: "--outcome";
            readonly takesValue: true;
            readonly summary: string;
        }];
        readonly usage: "<ISSUE> [--claim <id>] [--report-to <KEY>] [--outcome handed_back|aborted] < body";
    };
}>;
export default _default;
