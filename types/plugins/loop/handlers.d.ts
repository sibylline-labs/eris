/**
 * handlers.ts — `eris loop <command>`: the dispatch, the one place a failure is rendered, and the
 * read-only verbs `list`, `resolve` and `capacity` (docs/LOOP.md).
 *
 * stdout carries only the payload; every diagnostic goes to stderr. Exit status: 0 done; 1 the
 * runtime failed to start or stop, or a hand-back reached no target; 2 an operand refused before
 * anything was claimed or spawned; 3 a precondition (not signed in, the issue claimed by another
 * loop, the org's policy tree edited, a tpm loop with open PRs).
 *
 * `status`, `open`, `resume` and `stop` ask route.ts first whether the ref names a loop on another host.
 *
 * The handler parses with `loopRows(defaults)`, the rows the manifest composed for the same defaults,
 * so a flag a runtime declares is one the parser accepts. A build's `afterHandBack` runs once a
 * hand-back reached every target, and its failure only warns.
 */
import { type VerbHandler } from "../../src/cli/plugin";
import { type LoopDeps } from "./deps";
import { type LoopDefaults } from "./index";
export type { LoopDeps } from "./deps";
/** The `eris loop` group: dispatch, then one place that renders a failure. */
export declare function loopHandler(defaults?: LoopDefaults, deps?: LoopDeps): VerbHandler;
