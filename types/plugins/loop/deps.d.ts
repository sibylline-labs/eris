/**
 * deps.ts — what every loop verb runs on: the home, directory, clock and fetch (a test's, else the
 * process's), the gates endpoint on the `eris login` bearer of the org a directory acts as, and the
 * subprocess seam every child goes through (the SDK's `runCommand`: argv only, a deadline, the whole
 * tree killed on expiry).
 *
 * Invariants:
 *  - every child runs with `childEnv`: the caller's env minus its Claude Code session markers, eris's
 *    own bearer (`ERIS_YAKS_TOKEN`) and every name the build scrubs (`LoopDefaults.scrubEnv`), so a
 *    loop never inherits its launcher's session or token; a runtime a build supplies is handed that
 *    same env (`runtimeEnv`), never the caller's;
 *  - a child that cannot run, times out or is killed is a value, never a throw; the verb words it.
 */
import { type GatesEndpoint, type RetryOpts } from "../../packages/gates-contract/src/index";
import { type OrgBearer, type VerbContext } from "../../src/cli/plugin";
import { type Ledger } from "./claims";
import { type LoopDefaults, type LoopTree } from "./index";
import type { LoopRuntime, LoopRuntimeEnv } from "./runtime";
/** What a test injects; the process's own when absent. */
export interface LoopDeps {
    readonly home?: string;
    /** The directory the verb acts from (its org's bearer); `launch` uses its `--cwd`. */
    readonly cwd?: string;
    readonly fetch?: typeof globalThis.fetch;
    /** Wall-clock epoch milliseconds. */
    readonly now?: () => number;
    readonly sleep?: (ms: number) => Promise<void>;
    /** `hand-back`'s body instead of fd 0. */
    readonly stdin?: string;
    /** `hand-back`'s 429 retry. */
    readonly retry?: RetryOpts;
}
/** A verb's resolved world. */
export interface Run {
    readonly ctx: VerbContext;
    readonly home: string;
    readonly cwd: string;
    readonly env: Readonly<Record<string, string | undefined>>;
    readonly fetch: typeof globalThis.fetch | undefined;
    readonly now: () => number;
    readonly sleep: (ms: number) => Promise<void>;
    readonly deps: LoopDeps;
    /** One WARN line on stderr. */
    readonly warn: (line: string) => void;
    /** What the build supplies. */
    readonly defaults: LoopDefaults;
    /** The claim ledger: the primary directory, then the build's legacy ones. */
    readonly ledger: Ledger;
    /** The build's legacy session-name prefixes (`[]` for none); every `loopOf` reads them. */
    readonly legacyPrefixes: ReadonlyArray<string>;
    /** The env names (and `X*` prefixes) no child inherits, beside the built-in ones. */
    readonly scrub: ReadonlyArray<string>;
    /** The runtimes beside the built-in `claude`, in the build's order. */
    readonly runtimes: ReadonlyArray<readonly [string, LoopRuntime]>;
}
export declare function runOf(ctx: VerbContext, defaults: LoopDefaults, deps: LoopDeps): Run;
/** What a supplied runtime runs on, acting from `cwd`: the run's clock and the scrubbed child env. */
export declare function runtimeEnv(run: Run, cwd?: string, extra?: Readonly<Record<string, string>>): LoopRuntimeEnv;
/** The `eris login` bearer of the org `cwd` acts as; no login stops with `eris-login-required`. */
export declare function login(run: Run, cwd?: string): Promise<OrgBearer>;
/** The gates endpoint on `login`'s bearer. */
export declare function endpoint(run: Run, cwd?: string): Promise<GatesEndpoint>;
/**
 * A loop child's env: the caller's, minus `CLAUDECODE`, `CLAUDE_CODE_*`, eris's bearers and each name in
 * `scrub` (an entry ending `*` drops every name it prefixes; `[]` for none).
 */
export declare function childEnv(env: Readonly<Record<string, string | undefined>>, scrub: ReadonlyArray<string>): Record<string, string>;
/** The executable `name` resolves to on the env's PATH, or null. */
export declare function which(name: string, env: Readonly<Record<string, string | undefined>>): string | null;
/** `claude --bg` and `claude stop` return as soon as the job is registered or stopped. */
export declare const CHILD_TIMEOUT_MS = 60000;
/** A child's outcome: it exited (any code), or it never produced one. */
export type ChildRun = {
    readonly kind: "exited";
    readonly code: number;
    readonly stdout: string;
    readonly stderr: string;
} | {
    readonly kind: "failed";
    readonly why: string;
};
/** Run `argv` to completion, stdin closed unless `input` is given, under a deadline; never throws. */
export declare function runChild(run: Run, argv: readonly string[], opts?: {
    cwd?: string;
    timeoutMs?: number;
    extraEnv?: Readonly<Record<string, string>>;
    input?: string;
}): Promise<ChildRun>;
/** What a failed child said: stderr, else stdout, trimmed. */
export declare const childDetail: (r: {
    readonly stdout: string;
    readonly stderr: string;
}) => string;
/** `hand-back`'s body: the injected text, else stdin; a terminal with nothing piped is no body, never a prompt. */
export declare const readStdin: (deps: LoopDeps) => string;
/** The org's verified tree for `req`, through what the build supplies; a build that supplies none refuses. */
export declare function treeOf(defaults: LoopDefaults, run: Run, req: {
    cwd: string;
    claimSha?: string | undefined;
    issue?: string | undefined;
}): Promise<LoopTree>;
