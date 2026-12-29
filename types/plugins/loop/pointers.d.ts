/**
 * pointers.ts — this machine's record of each loop it launched on another host: which host runs the
 * session and where in that host's Rex it is (docs/LOOP.md#hosts).
 *
 * One file per session, `~/.eris/loop/pointers/<session>.json`. It is not a claim: the host that runs the
 * loop holds the claim and its ledger entry, and `stop` and `reap` here release only what
 * `~/.eris/loop/claims/` names, so a pointer never lives there.
 *
 * Invariants:
 *  - a record is written whole and owner-only (dir 0700, file 0600);
 *  - `rex.server` is the host's label, the name `rex -S` reaches it by from this machine;
 *  - a record that does not decode reads as absent.
 */
import * as Schema from "effect/Schema";
import type { Run } from "./deps";
export declare const LoopPointer: Schema.Struct<{
    readonly issue: Schema.String;
    readonly loop: Schema.String;
    /** The session's name on its host, `eris-loop-<slug>-<issue>`. */
    readonly name: Schema.String;
    readonly runtime: Schema.String;
    readonly model: Schema.String;
    readonly session_id: Schema.String;
    /** The Rex host's label. */
    readonly host: Schema.String;
    /** The repo's checkout on the host. */
    readonly cwd: Schema.String;
    readonly created_at: Schema.String;
    /** The claim the host holds for the loop; absent for an unclaimed launch. */
    readonly claim_id: Schema.optionalKey<Schema.String>;
    /** Absent when the session runs headless on the host. */
    readonly rex: Schema.optionalKey<Schema.Struct<{
        readonly server: Schema.String;
        readonly session_id: Schema.String;
        readonly window_id: Schema.String;
        readonly block_id: Schema.String;
    }>>;
}>;
export type LoopPointer = typeof LoopPointer.Type;
export declare const pointersDir: (home: string) => string;
/** Record a loop on another host; a failure only warns, since the loop is already running there. */
export declare function writePointer(run: Run, pointer: LoopPointer): void;
/** Every pointer that decodes, sorted by file name. */
export declare function listPointers(home: string): ReadonlyArray<LoopPointer>;
