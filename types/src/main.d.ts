/**
 * main.ts — the eris program, reached through the `eris` shim.
 *
 * One decision per command line (src/cli/router.ts): a TS-routed command runs
 * in this process behind the global `--output` pre-pass; anything else is
 * refused as an unknown command, behind the same pre-pass.
 *
 * The shim hands over its logical directory through a private variable,
 * removed before anything is spawned. The shim has already removed
 * BUN_CONFIG_VERBOSE_FETCH (see its header): it cannot be removed from here,
 * because bun reads it from its own environment at fetch time and
 * `delete process.env.X` does not reach that. Before any of that,
 * `~/.eris/settings.json` fills unset variables in this process's environment
 * (src/runtime/settings.ts). Everything past the router is imported lazily.
 *
 * The commands are core's registry composed with the build's plugin list,
 * plugins/index.ts (src/cli/compose.ts). Another distribution composes its own
 * list and calls `runProgram({ cli })` from its entry; a test hands `main` a
 * composition directly.
 *
 * `erisDir` is the shim's directory when the shim ran, else the install root
 * (src/runtime/home.ts): the checkout, a distribution's own root when its entry
 * named one (`runProgram({ installRoot })`), or a compiled binary's asset home. A
 * binary never reads `_ERIS_SHIM_DIR`: only the shim sets it, and a stray value
 * in a caller's environment must not move the files the binary reads.
 */
import { type Cli, type Session } from "./cli/compose";
import { type Impl } from "./cli/router";
import { type DistributionIdentity } from "./runtime/home";
export declare const SHIM_ENV: readonly ["_ERIS_SHIM_DIR"];
export interface Sink {
    write(chunk: string): unknown;
}
export interface CliContext {
    /** The logical install root: the shim's directory, a distribution's declared root, or a binary's asset home. */
    erisDir: string;
    /** The caller's environment, shim variables removed. */
    env: Record<string, string | undefined>;
    stdout: Sink;
    stderr: Sink;
}
/** What a handler is called with: the command line's context, its output
 *  format, and the session it runs in (absent when a test calls a handler directly). */
export type VerbContext = CliContext & {
    format: "text" | "json";
    session?: Session;
};
export type VerbHandler = (args: string[], ctx: VerbContext) => Promise<number>;
/** The TS implementation of each `ts` row in src/cli/registry.ts, plus the
 *  argv shapes: the bare program and `-h`/`--help` print the top-level usage. */
export declare const HANDLERS: Readonly<Record<string, () => Promise<VerbHandler>>>;
/**
 * Core composed with the build's plugin list, on first call. Lazy so that a
 * distribution importing `eris/sdk` and composing its own CLI never pays for this
 * one: nothing at module evaluation may call it.
 */
export declare function defaultCli(): Cli;
/** The handler an unknown verb reaches, after the global pre-pass. */
export declare const UNKNOWN_VERB = "\0unknown";
export interface MainOptions {
    /** The composed commands; `defaultCli()` when absent. */
    cli?: Cli;
    /** The products this workspace has bought; `NO_ENTITLEMENTS` when absent. */
    entitlements?: ReadonlySet<string>;
    /** Overrides the composition's router table. */
    table?: Readonly<Record<string, Impl>>;
    stdout?: Sink;
    stderr?: Sink;
}
/**
 * A command line that reads nothing from the install root: usage, a `--help`
 * ahead of any `--`, `--version`, and `completion`. A binary whose asset home cannot be
 * written still runs these, because they are what an operator reaches for to
 * find out how to fix it (and `completion` runs on every shell start). Every
 * other command line is refused with `eris-cache-unwritable`. Only consulted
 * after the write failed, so a mistake here never reaches a writable cache: a
 * command wrongly left out gets the block, and one wrongly put in fails on its
 * own missing file instead of the block.
 */
export declare function readsNoAssets(argv: readonly string[]): boolean;
export declare function main(argv: readonly string[], rawEnv?: Record<string, string | undefined>, opts?: MainOptions): Promise<number>;
export interface ProgramOptions extends Pick<MainOptions, "cli" | "entitlements"> {
    /**
     * The distribution's root, an absolute path: what a run from source reads its
     * files from and names its docs under (`ctx.erisDir`, a failure block's local
     * `docs:` line), in place of this package's directory. Pass the directory
     * `build()` takes as `root`, so a run from source and the binary read the
     * same relative paths. A compiled binary ignores it (its asset home is its
     * root), and the shim's `_ERIS_SHIM_DIR` wins over it.
     */
    installRoot?: string;
    /**
     * Who the distribution is (`releaseRepo`, `versionExtra`, `docsBase`), for a
     * run from source: what `eris --version` prints, the repository `eris update`
     * and `releaseRepo()` name, and the base of a failure block's second `docs:`
     * line, in place of this repository's. Pass the values `build()` is given, so a
     * run from source and the binary say the same. Checked as `build()` checks
     * them. A compiled binary keeps the identity its build baked, whatever is
     * passed here; no environment variable moves either.
     */
    identity?: DistributionIdentity;
}
/** The process entry: this file's own when run, and a distribution's. */
export declare function runProgram(opts?: ProgramOptions): void;
