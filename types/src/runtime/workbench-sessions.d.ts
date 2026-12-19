/**
 * workbench-sessions.ts — the local registry of Linear Workbench sessions (`~/.eris/workbench/sessions/`),
 * and what `eris acp` and `eris loop` read from it and from the worker and the loop claim ledger.
 *
 * `eris acp` writes a record when a Workbench session opens and removes it when the session closes;
 * `eris loop` reads them, so status lists them, open attaches Rex to their checkout and reap keeps
 * their worktree.
 *
 * Invariants:
 *  - a record is written whole (temp file + rename), owner-only (dir 0700, file 0600); one that does
 *    not decode reads as absent;
 *  - a record idle for `SESSION_IDLE_MS` is expired: reads skip it and `pruneWorkbenchSessions`
 *    removes it, so an archive the worker never reports still ends;
 *  - nothing here spawns a process: a caller passes `exec`, which runs an argv under its own deadline
 *    and returns null when it did not finish;
 *  - the claim ledger is read, never written, and only its primary directory (`~/.eris/loop/claims`).
 */
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { type EnvLike } from "./env";
/** How long a session may sit untouched before its record expires. */
export declare const SESSION_IDLE_MS: number;
export declare const WORKER_BIN = "linear-local-coding-worker";
export declare const WorkbenchSession: Schema.Struct<{
    /** The ACP session id the runtime gave the session. */
    readonly session_id: Schema.String;
    /** The agent's role: `loop`, `tpm` or `review`. */
    readonly role: Schema.String;
    /** The issue the session works, once its first prompt names one. */
    readonly issue: Schema.NullOr<Schema.String>;
    /** The directory the session opened in. */
    readonly cwd: Schema.String;
    /** The coding agent running the session. */
    readonly runtime: Schema.String;
    /** SHA-256 hex digest of the last `[eris session]` brief sent into this session. */
    readonly brief_sha: Schema.optionalKey<Schema.String>;
    readonly created_at: Schema.String;
    readonly updated_at: Schema.String;
}>;
export type WorkbenchSession = typeof WorkbenchSession.Type;
export declare const sessionsDir: (home: string) => string;
/** Write `rec` whole and owner-only; a directory that cannot be written is silent: the registry is advisory. */
export declare function writeWorkbenchSession(home: string, rec: WorkbenchSession): boolean;
/** The sessions not yet expired at `nowMs`, newest first. */
export declare function readWorkbenchSessions(home: string, nowMs: number): ReadonlyArray<WorkbenchSession>;
/** Remove every expired record; how many went. */
export declare function pruneWorkbenchSessions(home: string, nowMs: number): number;
/** Remove one session's record. */
export declare function removeWorkbenchSession(home: string, sessionId: string): void;
/** Remove every record whose role is in `roles` (all roles when none is named); how many went. */
export declare function clearWorkbenchSessions(home: string, roles?: ReadonlyArray<string>): number;
/** Record that a session opened (or was loaded again): its first time keeps `created_at`, its issue survives. */
export declare function openWorkbenchSession(home: string, input: {
    sessionId: string;
    role: string;
    cwd: string;
    runtime: string;
    nowMs: number;
}): void;
/** Refresh a session's `updated_at`, and set its issue or brief digest when given; false when it has no record. */
export declare function touchWorkbenchSession(home: string, sessionId: string, nowMs: number, issue?: string, briefSha?: string): boolean;
/** The sessions `ref` names: a session id (or an id prefix of 8 or more characters), or an issue key in any case. */
export declare function matchWorkbenchSessions(sessions: ReadonlyArray<WorkbenchSession>, ref: string): ReadonlyArray<WorkbenchSession>;
/** The worker's CLI on this machine, or null: PATH first, then where the desktop app installs it. */
export declare function findWorker(env: EnvLike): string | null;
/** Runs an argv under the caller's deadline; null when it did not finish. */
export type Exec = (argv: readonly string[]) => Promise<{
    readonly code: number;
    readonly stdout: string;
} | null>;
/**
 * The checkout `linear-local-coding-worker sessions checkout <id>` names for a session, or null when the
 * worker is absent, did not answer, does not know the session, or named a path that is not absolute.
 */
export declare const workerCheckout: (exec: Exec, bin: string, sessionId: string) => Effect.Effect<string | null, never, never>;
declare const LedgerClaim: Schema.Struct<{
    readonly issue: Schema.String;
    readonly claim_id: Schema.String;
    readonly loop: Schema.String;
    readonly session_id: Schema.NullOr<Schema.String>;
    readonly claimed_at: Schema.String;
    readonly rex: Schema.optionalKey<Schema.Struct<{
        readonly server: Schema.String;
        readonly session_id: Schema.String;
        readonly window_id: Schema.String;
        readonly block_id: Schema.String;
    }>>;
}>;
export type HeldLoopClaim = typeof LedgerClaim.Type;
/** The claim this machine's loop ledger holds for `issue`, or null. */
export declare function heldLoopClaim(home: string, issue: string): HeldLoopClaim | null;
/**
 * Whether a Rex block still runs: `gone` when Rex says there is no such block or the program has exited,
 * `unknown` when Rex did not answer, else `live`.
 */
export declare const rexBlockAlive: (exec: Exec, bin: string, rex: {
    readonly server: string;
    readonly session_id: string;
    readonly window_id: string;
    readonly block_id: string;
}) => Effect.Effect<"unknown" | "gone" | "live", never, never>;
export declare const CLAIM_ACTIVE_SLUG = "loop-claim-active";
/** The text a Workbench loop is refused with while a loop holds its issue. */
export declare const claimActiveText: (c: HeldLoopClaim) => string;
export {};
