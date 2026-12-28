/**
 * verb-common.ts — what the `eris bus` verbs share: the `HeraCli.verb` context, the operand schemas, the
 * bus directory, the ensure step (start a daemon nobody owns when none answers), and one
 * request to `bus.sock` with every way it can fail mapped to a slug.
 *
 * A daemon `{op:"error"}` reply arrives as a reply (client.ts), so the mapping of
 * daemon codes to slugs lives here, next to the transport failures.
 */
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { ErisError } from "@sibylline-labs/hera/cli";
import { busTarget, daemonEnv } from "./singleton";
import type { BusTarget, Ensured } from "./singleton";
import type { LocalReply, LocalRequest } from "./local-wire";
import type { VerbContext } from "../../src/cli/gateway";
export { busTarget, daemonEnv };
export type { BusTarget };
/**
 * Warn on stderr about the daemon's hub link, from a `subscribed`, `unwatched`, or `pending` reply: at once when it is
 * terminal (the daemon will not reconnect, and says why and what to run), else when its last frame or pong is older than
 * the liveness bound (the daemon is reconnecting).
 */
export declare function warnHub(reply: {
    readonly stale_ms?: number;
    readonly hub_terminal?: "refused" | "unsubscribed";
}, stderr: VerbContext["stderr"]): void;
/** The `docs/ERRORS.md` heading for a store that refuses events. */
export declare const STORE_FAULT_SLUG = "bus-store-unwritable";
/** What an operator does about a store that refuses events with `code`; the daemon retries on its own. */
export declare function storeFaultFix(code: string, db: string): string;
/** A PID or an event id as typed: a positive integer below 10^15 (inside the safe-integer range). */
export declare const PositiveIntArg: (expected: string) => Schema.String;
export declare const SessionArg: Schema.optionalKey<Schema.String>;
/** `--session-key`: the wire's `SessionKey` shape, refused at decode (exit 2) before any socket opens. */
export declare const SessionKeyArg: Schema.optionalKey<Schema.String>;
/**
 * The `--session` and `--session-key` operands as typed, for a verb's args struct. With neither flag the key
 * defaults from `ERIS_BUS_SESSION_KEY`, else, inside OpenCode (`OPENCODE=1` and no `CLAUDECODE`), from
 * `OPENCODE_SESSION_ID`, so a `shell` call binds to its own keyed session. The key is decoded with the
 * flag's own pattern, so a bad env value is refused (exit 2) like a bad flag.
 */
export declare function sessionFlags(flags: Readonly<Record<string, string | undefined>>, env: Readonly<Record<string, string | undefined>>): {
    session?: string;
    sessionKey?: string;
};
/**
 * The session of the runtime this process runs in, or null. A shell can hold the id of a runtime it is not in (one
 * started from the other, or a host that resumed it), so `CLAUDECODE`, then `OPENCODE=1`, decides, and an id alone
 * decides only when it is the only one. `register` and the session verbs both ask here, so neither takes a leaked id.
 */
export declare function runtimeSession(env: Readonly<Record<string, string | undefined>>): {
    readonly session: string;
    readonly runtime: "claude-code" | "opencode";
} | null;
/** Which session a request names: the ancestry (or `--session`'s PID) and, for a keyed session, its key. */
export declare function sessionTarget(args: {
    readonly session?: string;
    readonly sessionKey?: string;
}): {
    ancestry: number[];
    session_key?: string;
};
/** The `--session` and `--session-key` lines every session verb's HELP carries. */
export declare const SESSION_FLAGS_HELP = "  --session      The session's PID. Without it, the first PID in this process's\n                 ancestry that has an attached session\n  --session-key  The session's key, for a host that runs several sessions in\n                 one process (opencode serve). Without it (and without\n                 --session), $ERIS_BUS_SESSION_KEY, else inside OpenCode\n                 $OPENCODE_SESSION_ID; with none, only a keyless session\n                 matches. With a key, only the session with that key";
export declare const PatternArg: Schema.String;
/** `--session`'s PID alone, else this process's ancestry (itself first). */
export declare function ancestryFor(session: string | undefined): number[];
/** `busTarget` for a verb's context. */
export declare function busTargetFor(ctx: VerbContext): Effect.Effect<BusTarget, ErisError>;
/** How long a request right after a fresh start waits for its session to (re-)attach. */
export declare const SESSION_SETTLE_MS = 5000;
/**
 * Make sure a daemon answers, starting one detached (after the login check) when none does; a
 * daemon this eris does not replace on its own is a `WARN` on stderr, or goes to `onWarning`.
 */
export declare function ensureFor(ctx: VerbContext, onWarning?: (ensured: Ensured) => void): Effect.Effect<Ensured, ErisError>;
/** `bus-unknown-event` naming each id the store does not hold (none when the request named no id). */
export declare function unknownEventRefusal(ids: readonly number[]): ErisError;
/** One request to the daemon, its reply checked as `op`: what `busSession` hands a verb. */
export type BusSend = <Op extends LocalReply["op"]>(request: LocalRequest, op: Op) => Effect.Effect<Extract<LocalReply, {
    op: Op;
}>, ErisError>;
/**
 * Resolve the bus target and make sure a daemon answers (`ensureAt`) once, then return the sender a
 * verb uses for every request it makes, so a variadic verb opens one `status` probe and emits one
 * daemon-mismatch `WARN` however many requests it sends. When this call started or
 * replaced the daemon, a `no_session` refusal is retried until one `SESSION_SETTLE_MS` window,
 * shared by every request: the session's channel re-attaches on its own backoff.
 */
export declare const busSession: (ctx: VerbContext) => Effect.Effect<BusSend, ErisError, never>;
/** `busSession`, then one request: the single-request form of the verbs' sender. */
export declare function ask<Op extends LocalReply["op"]>(ctx: VerbContext, request: LocalRequest, op: Op): Effect.Effect<Extract<LocalReply, {
    op: Op;
}>, ErisError>;
/** One request to the daemon on `sock`, its reply checked as `op`. */
export declare function askAt<Op extends LocalReply["op"]>(sock: string, request: LocalRequest, op: Op): Effect.Effect<Extract<LocalReply, {
    op: Op;
}>, ErisError>;
