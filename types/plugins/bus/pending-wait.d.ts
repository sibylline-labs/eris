/**
 * pending-wait.ts — the wait behind `eris bus pending --wait`: hold until the session has an event or
 * channel message no `--new` listing has shown it, then return that listing. A Claude Code `Stop` hook
 * with `asyncRewake` runs it, so an idle session whose channel is not registered still gets a turn.
 *
 * Invariants:
 *  - It waits only for a session that subscribed: one with no subject pattern returns at once.
 *  - One waiter per session: `<bus dir>/waiters/<session>` names the newest waiter's PID, and an older
 *    one returns empty when it reads another PID there. A hook that fires each turn never piles up.
 *  - It never outlives its session: it returns once the PID the session is attached under is gone.
 *  - A daemon that is being replaced (`bus-not-running`) is waited for; any other refusal ends the wait.
 *  - The channel binding expires a day after its last bind, and only a prompt renews it, so a waiter
 *    binds again every `BIND_REFRESH_MS`: a session idle for days stays wakeable.
 */
import * as Effect from "effect/Effect";
import { type ErisError } from "@sibylline-labs/hera/cli";
import type { BusSend } from "./verb-common";
/** How often a waiter asks the daemon. */
export declare const WAIT_POLL_MS = 5000;
export interface WaitInput {
    readonly send: BusSend;
    /** The bus directory the waiter file lives in. */
    readonly dir: string;
    readonly channelSession: string;
    readonly ancestry: readonly number[];
    readonly sessionKey?: string | undefined;
    readonly cwd: string;
    /** One `--new` listing; empty when nothing is fresh. */
    readonly list: Effect.Effect<readonly string[], ErisError>;
}
interface HeldSession {
    readonly pid: number;
    readonly session_key?: string;
    readonly patterns: readonly string[];
}
/**
 * The session `ancestry` holds under exactly `key`, as its PID and whether it subscribed. A keyed
 * lookup whose ancestry misses (a harness that detaches its shell) takes the sole session under
 * `key`; none or several give null, and a keyless lookup is ancestry-only.
 */
export declare function holderIn(sessions: readonly HeldSession[], ancestry: readonly number[], key: string | undefined): {
    readonly pid: number;
    readonly subscribed: boolean;
} | null;
/** The first fresh listing for the session, or empty when there is nothing left to wait for. */
export declare const waitForFresh: (w: WaitInput) => Effect.Effect<readonly string[], ErisError, never>;
export {};
