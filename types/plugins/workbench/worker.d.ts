/**
 * worker.ts — the Linear coding worker's own CLI (`linear-local-coding-worker`), as `eris workbench`
 * uses it: where it is installed, its status, its agents, and its settings.
 *
 * Invariants:
 *  - every write is the worker's `settings set|unset`, at a pointer this module builds from an
 *    `AcpRole`: `/targets/eris-tpm`, `/targets/eris-loop` or `/targets/eris-review`, and the folder list
 *    `/locations/folders`, which only grows here. No other setting is written;
 *  - a target is written whole: the worker refuses `args` at its own pointer and hides it from
 *    `settings get`, so what a target holds is read from the settings file the worker names;
 *  - every call has a deadline, and output that does not decode is `workbench-worker-failed`.
 */
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { ErisError } from "@sibylline-labs/hera/cli";
import type { AcpRole } from "../../packages/gates-contract/src/index";
import { findWorker, type Runner, WORKER_BIN } from "../../src/cli/gateway";
type Env = Readonly<Record<string, string | undefined>>;
export { findWorker, WORKER_BIN };
/** A custom agent as the worker stores one. */
export declare const AcpTarget: Schema.Struct<{
    readonly backend: Schema.Literal<"acp">;
    readonly executable: Schema.String;
    readonly args: Schema.optionalKey<Schema.$Array<Schema.String>>;
    readonly allowUntrustedRefs: Schema.optionalKey<Schema.Boolean>;
}>;
export type AcpTarget = typeof AcpTarget.Type;
declare const Agent: Schema.Struct<{
    readonly enabled: Schema.optionalKey<Schema.Boolean>;
    readonly signedIn: Schema.optionalKey<Schema.Boolean>;
    readonly error: Schema.optionalKey<Schema.String>;
}>;
export type AgentState = typeof Agent.Type;
/**
 * The repositories the worker knows on this machine (`vcs.knownCheckouts` in its settings file, where the
 * desktop app keeps it), read without starting the worker; empty when there is none or it does not read.
 */
export declare function knownCheckouts(env: Env): ReadonlyArray<string>;
export declare const targetName: (role: AcpRole) => `eris-${AcpRole}`;
export declare const workerMissing: () => ErisError;
export interface Worker {
    readonly bin: string;
    readonly runner: Runner;
    readonly env: Env;
}
export declare const workerStatus: (w: Worker) => Effect.Effect<{
    readonly buildId: string;
    readonly running: boolean;
    readonly configPath: string;
}, ErisError, never>;
/** What the settings file holds for each of our targets; absent ones are left out. */
export declare const readTargets: (configPath: string) => Effect.Effect<Record<string, Readonly<Record<string, unknown>>>, ErisError, never>;
/** The keys of a stored target that a whole-target write would drop. */
export declare const droppedKeys: (stored: Readonly<Record<string, unknown>>) => string[];
export declare const setTarget: (w: Worker, role: "tpm" | "loop" | "review", target: {
    readonly backend: "acp";
    readonly executable: string;
    readonly args?: readonly string[] | undefined;
    readonly allowUntrustedRefs?: boolean | undefined;
}) => Effect.Effect<void, ErisError, never>;
export declare const unsetTarget: (w: Worker, role: "tpm" | "loop" | "review") => Effect.Effect<void, ErisError, never>;
/** Add `dir` to the folders sessions may work in; false when it was already there. */
export declare const addFolder: (w: Worker, dir: string) => Effect.Effect<boolean, ErisError, never>;
/** Each agent's sign-in, as the worker reports it after starting it. */
export declare const agentsStatus: (w: Worker) => Effect.Effect<{
    readonly [x: string]: {
        readonly error?: string | undefined;
        readonly enabled?: boolean | undefined;
        readonly signedIn?: boolean | undefined;
    };
}, ErisError, never>;
