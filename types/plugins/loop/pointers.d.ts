/**
 * pointers.ts — this machine's record of each loop it launched on another host or in the cloud: which host
 * runs the session and where in Rex it is (docs/LOOP.md#hosts).
 *
 * One file per session, `~/.eris/loop/pointers/<session>.json`. It is not a claim: the host that runs the
 * loop holds the claim and its ledger entry, and `stop` and `reap` here release only what
 * `~/.eris/loop/claims/` names, so a pointer never lives there. The verbs that follow it are in route.ts. A
 * cloud run (`host` is `demeter`) has no eris of its own to hold a claim, so its claim is in the ledger here.
 *
 * Invariants:
 *  - a pointer outlives the hand-back, since the session can still be read and resumed. It goes only when
 *    the host says the session was stopped or is gone, never because the host did not answer;
 *  - a record is written whole and owner-only (dir 0700, file 0600);
 *  - `rex.server` is the host's label, the name `rex -S` reaches it by from this machine; for a cloud run it
 *    is the server here that shows the run;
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
    /** The Rex host's label, or `demeter`. */
    readonly host: Schema.String;
    /** The repo's checkout on the host; for a cloud run, the one here it was launched from. */
    readonly cwd: Schema.String;
    /** The org a cloud run was started in; absent on a Rex host's pointer, and when the bearer named none. */
    readonly org: Schema.optionalKey<Schema.String>;
    readonly created_at: Schema.String;
    /** The claim the launch took on the host; absent for an unclaimed launch. */
    readonly claim_id: Schema.optionalKey<Schema.String>;
    /** Where its Rex window was when it was launched or last opened; absent when it ran headless. */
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
/** Forget a session on another host. The session itself is untouched. */
export declare function dropPointer(home: string, session: string): void;
/** Every pointer that decodes, sorted by file name. */
export declare function listPointers(home: string): ReadonlyArray<LoopPointer>;
/** The pointers `ref` names, in the first tier that matches: session id (or block id), then exact name, then issue key. */
export declare function matchPointers(home: string, ref: string): ReadonlyArray<LoopPointer>;
