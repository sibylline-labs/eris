/**
 * doctrine.ts — `eris doctrine <command>`: the doctrine `policy:` contract's offline verbs.
 * `check` validates a doctrine file and prints each posture's parsed policy, `schema` prints the
 * contract as JSON Schema, `gates` prints the active posture's effective gate map, and `effect`
 * turns a before/after pair into one sentence per changed knob. `pull` and `path` (pull.ts) fetch
 * the org's hosted policy and name the tree it was written to. None of them restates the shape
 * or the user-impact floor: they read it from eris/gates-contract (docs/DOCTRINE.md).
 */
import { type VerbHandler } from "../../src/cli/plugin";
import { type DoctrineDefaultsSource } from "./index";
import type { PullDeps } from "./pull";
/**
 * The `eris doctrine` handler, reading `defaults` when a verb's file flag is absent. `stdin` is
 * what `effect` reads (fd 0 when absent); `pull` is what `pull` and `path` reach the gateway, the
 * home directory and the clock through (the process's own when absent).
 */
export declare function doctrineHandler(defaults?: DoctrineDefaultsSource, stdin?: () => string, pull?: PullDeps): VerbHandler;
/** `eris doctrine` with no defaults: `check` needs `--file`, and the gate map uses the built-in profiles. */
export declare const runDoctrine: VerbHandler;
