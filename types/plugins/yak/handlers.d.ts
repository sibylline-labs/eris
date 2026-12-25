/**
 * handlers.ts — `eris yak issue|suggest|fatal`,
 * loaded only when `eris yak` dispatches (the manifest is ./index.ts).
 *
 * A thin dispatcher over the yak core (./yak.ts, `runYak`): this file
 * owns the group usage, the unknown-verb block, and the per-call environment
 * the core reads; the core owns each verb's grammar, its `--help`, and every
 * receipt / warn / failure rendering. The three verbs share one body, so they
 * share this one file rather than one file per sub.
 *
 * Invariants:
 *   - `ERIS_OUTPUT` carries the global `--output` (already stripped from argv)
 *     into the core, which reads it from its env.
 *   - `ERIS_YAK_SHELL_ID` is the pid of the caller's shell: the shim `exec`s
 *     bun, so this process's parent IS that shell. It is the
 *     `shell:<pid>` execution_id rung (plugins/yak/yak-identity.ts), constant across
 *     every call from one terminal so idempotency converges outside Claude Code.
 *   - A dependency the checkout cannot resolve WARNS and exits 0
 *     (`yak-deps-not-installed`), as a missing token does: the command that
 *     reports a broken harness must not become one more thing that stops the
 *     agent. Under `--output json` it is the bare record on stdout, stderr empty.
 */
import { type VerbContext } from "../../src/cli/plugin";
import plugin from "./index";
import type { YakExtensions } from "./points";
/** What `yakPlugin({ extends })` hands its handler: the extended rows and the specs behind them. */
export interface YakExtended {
    readonly rows: typeof plugin.rows;
    readonly specs: YakExtensions;
}
type RunYak = typeof import("./yak").runYak;
export interface YakVerbDeps {
    /** The caller's shell pid. Defaults to this process's parent. */
    ppid?: number;
    cwd?: string;
    /** Loads the core. Injected to exercise an uninstalled dependency. */
    load?: () => Promise<RunYak>;
    extended?: YakExtended;
}
export declare const YAK_USAGE: string;
export declare function runYakVerb(args: string[], ctx: VerbContext, deps?: YakVerbDeps): Promise<number>;
export {};
