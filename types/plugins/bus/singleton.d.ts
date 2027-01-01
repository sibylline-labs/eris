/**
 * singleton.ts — the machine's one bus daemon, from the client side: where its directory
 * is, what is running there, starting one nobody owns when none answers, and replacing a running
 * one make-before-break.
 *
 * Invariants:
 *  - The bus directory is per org: the machine's default org's is `ERIS_BUS_DIR` when set
 *    and non-empty, else `$HOME/.eris`; any other org's is `orgs/<org id>` under that root, so no two
 *    orgs ever share a daemon, socket or store. Every bus verb resolves it here, absolute against the
 *    caller's cwd (a relative `HOME` included). A detached daemon inherits the env that chose it (an
 *    `ERIS_ORG` for a non-default org: its cwd selects none), with `ERIS_BUS_DIR` set to the absolute
 *    root, so its own cwd never re-resolves it and `orgs/<org id>` is never applied twice.
 *  - `bus.lock` names a daemon while its PID is alive and not certainly something else (`ps` shows
 *    another command): a PID the OS recycled after a crash reads as no holder, so it never wedges a
 *    start or a replace; a PID `ps` cannot judge still counts as a daemon.
 *  - A detached daemon is a child in its own process group with no stdio pipe to its starter
 *    (stdin and stdout ignored, stderr appended to `bus.log`), unref'd: closing the starter's
 *    terminal or session does not stop it, and nothing that captures the starter's output waits
 *    on it.
 *  - Exactly one daemon wins a start race: the starters only spawn `eris bus run`, which takes the
 *    atomic `bus.lock` before anything else; a loser finds the winner and exits 0.
 *  - A daemon is replaced automatically only when this eris is a compiled binary at the same path
 *    with a different build (an `eris update` of the running binary). Any other mismatch is a
 *    warning naming `eris bus run --replace --detach`, so no two installs take a daemon from
 *    each other.
 *  - A process is signalled only when something answered on this directory's socket as a daemon
 *    that cannot hand over (`legacy`) or took no answer (`silent`), the lock still names it, and
 *    its command line is an `eris bus run`. A dead socket (`none`) is never a reason to signal: a
 *    daemon starting or mid-handover looks the same, and so does a stale lock whose PID was reused.
 *  - A failed or refused `handover` request is not a failure by itself: the replace then waits on
 *    the lock, so a concurrent replacer that lost the race exits as "replaced by a peer".
 *  - Every wait is a bounded poll; nothing fans out.
 */
import * as Effect from "effect/Effect";
import { ErisError } from "@sibylline-labs/hera/cli";
import { isBusRun } from "./daemon";
import type { BusHolderCheck, BusIdentity, BusPaths } from "./daemon";
export { isBusRun };
import type { LocalRoster, LocalStatus } from "./local-wire";
/** Set on a daemon an automatic replace spawns: it replaces only the daemon with this PID. */
export declare const REPLACE_PID_ENV = "_ERIS_BUS_REPLACE_PID";
/** Set on every detached daemon: its stderr is `bus.log`, so it writes JSON log lines only. */
export declare const DETACHED_ENV = "_ERIS_BUS_DETACHED";
/** How long a status probe waits for its answer. */
export declare const PROBE_DEADLINE_MS = 2000;
/** How long a start waits for a daemon to answer. */
export declare const START_DEADLINE_MS = 10000;
/** How long a replace waits for the old daemon to let go of the lock. */
export declare const RELEASE_DEADLINE_MS = 10000;
/** `bus.log` is rotated to `bus.log.1` past this, when a daemon is started. */
export declare const LOG_ROTATE_BYTES: number;
export declare function resolveBusDir(env: Readonly<Record<string, string | undefined>>, home: string, cwd?: string): string;
/** The paths of the bus directory `env` and `home` resolve to, from `cwd`. */
export declare function resolveBusPaths(env: Readonly<Record<string, string | undefined>>, home: string, cwd?: string): BusPaths;
/**
 * The paths of `org`'s bus directory: the default org's (`org` null) is `resolveBusPaths`; any
 * other org's is `<that root>/orgs/<org id>`, so `ERIS_BUS_DIR` moves every org's daemon together
 * and never merges two orgs into one directory.
 */
export declare function resolveOrgBusPaths(env: Readonly<Record<string, string | undefined>>, home: string, org: string | null, cwd?: string): BusPaths;
/** Which bus a directory uses: its org's directory, and that org when it is not the machine's default. */
export interface BusTarget {
    readonly paths: BusPaths;
    /** The org a non-default daemon acts as; null for the machine's default org. */
    readonly org: string | null;
}
/**
 * The bus for the org this directory acts as: the default org (no selector, or one naming
 * the default token's org) keeps `$ERIS_BUS_DIR`, else `~/.eris`; any other signed-in org gets its
 * own `orgs/<org id>` directory under that root, and so its own daemon, socket, store and bearer. With
 * no selector, an `ERIS_YAKS_TOKEN` whose org is not the default token's is that org's bus, so an env
 * bearer never lands on the default org's daemon. An unusable selector, an unreadable sign-in file,
 * or an org this machine is not signed in to fails with its slug before anything opens: never the
 * default org's bus in its place.
 */
export declare const busTarget: (env: Readonly<Record<string, string | undefined>>, home: string, cwd?: string | undefined) => Effect.Effect<{
    paths: BusPaths;
    org: string | null;
}, ErisError, never>;
/** The env a daemon started for `target` runs with: a non-default org's carries `ERIS_ORG`, since its cwd selects none. */
export declare function daemonEnv(target: BusTarget, env: Readonly<Record<string, string | undefined>>): Readonly<Record<string, string | undefined>>;
/** Which eris this process is. */
export declare function selfIdentity(): BusIdentity;
/**
 * What answers on the socket: a daemon and its status, a daemon too old to report one (`legacy`),
 * nothing (`none`), or a connection that took no answer in time (`silent`).
 */
export type DaemonProbe = {
    readonly kind: "running";
    readonly status: LocalStatus;
} | {
    readonly kind: "legacy";
} | {
    readonly kind: "none";
} | {
    readonly kind: "silent";
};
export declare const probeDaemon: (socket: string, deadlineMs?: number | undefined) => Effect.Effect<DaemonProbe, never, never>;
/**
 * What answers a `roster` request: a daemon and its cached roster, a daemon too old to know the op
 * (`legacy`), nothing (`none`), or a connection that took no answer in time (`silent`).
 */
export type RosterProbe = {
    readonly kind: "answered";
    readonly roster: LocalRoster;
} | {
    readonly kind: "legacy";
} | {
    readonly kind: "none";
} | {
    readonly kind: "silent";
};
/** Ask the daemon on `socket` for its cached roster; never starts one. */
export declare const requestRoster: (socket: string, deadlineMs?: number | undefined) => Effect.Effect<RosterProbe, never, never>;
/** What a client does about the daemon it found: nothing, replace it, or say how to. */
export declare function staleness(status: Pick<LocalStatus, "build" | "exe" | "version">, self: BusIdentity): "same" | "replace" | "warn";
/** The warning for a daemon this eris does not replace on its own. */
export declare function staleWarning(found: {
    readonly version: string;
    readonly pid?: number;
} | "legacy", self: BusIdentity): string;
/** The live daemon PID `bus.lock` names, or null when it is free, its holder is dead, or not a daemon. */
export declare function lockHolder(paths: BusPaths, isBusHolder?: BusHolderCheck): number | null;
/** A started daemon: its PID, and its exit code once it exits (null while it runs). */
export interface StartedDaemon {
    readonly pid: number;
    exitCode(): number | null;
}
export type SpawnDaemon = (paths: BusPaths, env: Readonly<Record<string, string | undefined>>, args: readonly string[]) => StartedDaemon;
export declare const spawnDetachedDaemon: SpawnDaemon;
/** Spawn a detached `eris bus run --replace` (or `args`, which must replace too) and wait until a daemon other than `notPid` answers. */
export declare const startDetached: (paths: BusPaths, env: Readonly<Record<string, string | undefined>>, notPid?: number | undefined, spawnDaemon?: SpawnDaemon | undefined, deadlineMs?: number | undefined, args?: readonly string[] | undefined) => Effect.Effect<{
    readonly pid: number;
    readonly version: string;
    readonly started_at: string;
    readonly sessions: readonly {
        readonly pid: number;
        readonly patterns: readonly string[];
        readonly pending?: number | undefined;
        readonly session_key?: string | undefined;
        readonly oldest_pending_at?: string | undefined;
    }[];
    readonly op: "status";
    readonly build: string | null;
    readonly exe: string;
    readonly hub: "refused" | "unsubscribed" | "connected" | "connecting" | "handing_over";
    readonly hub_refusal?: {
        readonly at: string;
        readonly status: number;
        readonly code?: string | undefined;
    } | undefined;
    readonly store_fault?: {
        readonly code: string;
        readonly since: string;
    } | undefined;
    readonly hub_contested?: {
        readonly since: string;
    } | undefined;
    readonly max_sessions?: number | undefined;
    readonly channel_sessions?: readonly {
        readonly runtime: "opencode" | "claude-code" | "sdk";
        readonly session: string;
        readonly pid?: number | null | undefined;
        readonly push_live?: boolean | undefined;
        readonly unshown_wakes?: number | undefined;
    }[] | undefined;
    readonly handoffs?: readonly {
        readonly session: string;
        readonly state: "paused" | "local" | "away";
    }[] | undefined;
} | null, ErisError, never>;
/** `3m12s`, `2h05m`, `4d03h`: how long ago `startedAt` was, at `now`. */
export declare function formatUptime(startedAt: string, now: Date): string;
/** The one line naming a running daemon: `eris bus run (pid 1, eris v0.11.0, up 3m12s)`. */
export declare function describeDaemon(status: LocalStatus | null, now: Date): string;
export interface EnsureOptions {
    readonly paths: BusPaths;
    readonly env: Readonly<Record<string, string | undefined>>;
    readonly self: BusIdentity;
    /** Runs before a daemon is spawned (the login check), so its refusal is the one reported. */
    readonly beforeSpawn?: Effect.Effect<void, ErisError> | undefined;
    readonly spawn?: SpawnDaemon | undefined;
    readonly deadlineMs?: number | undefined;
    /** Whether a live lock holder is a daemon; `lockDaemonCheck` when absent. */
    readonly isBusHolder?: BusHolderCheck | undefined;
}
export interface Ensured {
    /** The running daemon's status; null for a daemon too old to report one. */
    readonly status: LocalStatus | null;
    /** What this call did: found one running, started one, or replaced a stale one. */
    readonly action: "found" | "started" | "replaced";
    /** A line for stderr when the daemon is another eris this one does not replace. */
    readonly warning?: string;
}
/**
 * Make sure a daemon answers on the bus directory's socket: start one detached when none does, and
 * replace one that an upgrade of this very binary left behind.
 */
export declare const ensureBus: (opts: EnsureOptions) => Effect.Effect<{
    status: null;
    action: "found";
    warning: string;
} | {
    status: {
        readonly pid: number;
        readonly version: string;
        readonly started_at: string;
        readonly sessions: readonly {
            readonly pid: number;
            readonly patterns: readonly string[];
            readonly pending?: number | undefined;
            readonly session_key?: string | undefined;
            readonly oldest_pending_at?: string | undefined;
        }[];
        readonly op: "status";
        readonly build: string | null;
        readonly exe: string;
        readonly hub: "refused" | "unsubscribed" | "connected" | "connecting" | "handing_over";
        readonly hub_refusal?: {
            readonly at: string;
            readonly status: number;
            readonly code?: string | undefined;
        } | undefined;
        readonly store_fault?: {
            readonly code: string;
            readonly since: string;
        } | undefined;
        readonly hub_contested?: {
            readonly since: string;
        } | undefined;
        readonly max_sessions?: number | undefined;
        readonly channel_sessions?: readonly {
            readonly runtime: "opencode" | "claude-code" | "sdk";
            readonly session: string;
            readonly pid?: number | null | undefined;
            readonly push_live?: boolean | undefined;
            readonly unshown_wakes?: number | undefined;
        }[] | undefined;
        readonly handoffs?: readonly {
            readonly session: string;
            readonly state: "paused" | "local" | "away";
        }[] | undefined;
    };
    action: "found";
    warning: string;
} | {
    status: {
        readonly pid: number;
        readonly version: string;
        readonly started_at: string;
        readonly sessions: readonly {
            readonly pid: number;
            readonly patterns: readonly string[];
            readonly pending?: number | undefined;
            readonly session_key?: string | undefined;
            readonly oldest_pending_at?: string | undefined;
        }[];
        readonly op: "status";
        readonly build: string | null;
        readonly exe: string;
        readonly hub: "refused" | "unsubscribed" | "connected" | "connecting" | "handing_over";
        readonly hub_refusal?: {
            readonly at: string;
            readonly status: number;
            readonly code?: string | undefined;
        } | undefined;
        readonly store_fault?: {
            readonly code: string;
            readonly since: string;
        } | undefined;
        readonly hub_contested?: {
            readonly since: string;
        } | undefined;
        readonly max_sessions?: number | undefined;
        readonly channel_sessions?: readonly {
            readonly runtime: "opencode" | "claude-code" | "sdk";
            readonly session: string;
            readonly pid?: number | null | undefined;
            readonly push_live?: boolean | undefined;
            readonly unshown_wakes?: number | undefined;
        }[] | undefined;
        readonly handoffs?: readonly {
            readonly session: string;
            readonly state: "paused" | "local" | "away";
        }[] | undefined;
    } | null;
    action: "replaced";
    warning?: undefined;
} | {
    status: {
        readonly pid: number;
        readonly version: string;
        readonly started_at: string;
        readonly sessions: readonly {
            readonly pid: number;
            readonly patterns: readonly string[];
            readonly pending?: number | undefined;
            readonly session_key?: string | undefined;
            readonly oldest_pending_at?: string | undefined;
        }[];
        readonly op: "status";
        readonly build: string | null;
        readonly exe: string;
        readonly hub: "refused" | "unsubscribed" | "connected" | "connecting" | "handing_over";
        readonly hub_refusal?: {
            readonly at: string;
            readonly status: number;
            readonly code?: string | undefined;
        } | undefined;
        readonly store_fault?: {
            readonly code: string;
            readonly since: string;
        } | undefined;
        readonly hub_contested?: {
            readonly since: string;
        } | undefined;
        readonly max_sessions?: number | undefined;
        readonly channel_sessions?: readonly {
            readonly runtime: "opencode" | "claude-code" | "sdk";
            readonly session: string;
            readonly pid?: number | null | undefined;
            readonly push_live?: boolean | undefined;
            readonly unshown_wakes?: number | undefined;
        }[] | undefined;
        readonly handoffs?: readonly {
            readonly session: string;
            readonly state: "paused" | "local" | "away";
        }[] | undefined;
    } | null;
    action: "found" | "started";
    warning?: undefined;
}, ErisError, never>;
/** What a replace found: nothing to replace, the daemon it replaced, or another one already in its place. */
export type Replaced = {
    readonly kind: "none";
} | {
    readonly kind: "released";
    readonly pid: number;
    readonly how: "handover" | "signal";
} | {
    readonly kind: "peer";
    readonly pid: number;
};
export interface ReplaceOptions {
    readonly paths: BusPaths;
    /** Replace only the daemon with this PID (an automatic replace); another holder is a peer's. */
    readonly onlyPid?: number | undefined;
    /** Where the `WARN` for a signalled legacy daemon goes. */
    readonly warn: (line: string) => void;
    readonly deadlineMs?: number | undefined;
    /** Whether a live lock holder is a daemon; `lockDaemonCheck` when absent. */
    readonly isBusHolder?: BusHolderCheck | undefined;
}
/**
 * Get the running daemon to let go of the bus directory: ask it to hand over, which keeps its hub
 * socket open until this process's daemon replaces it, or (for a daemon too old to hand over, or
 * one that does not answer) send it SIGTERM. Settles once the lock is free, or another daemon
 * holds it.
 */
export declare const replaceBus: (opts: ReplaceOptions) => Effect.Effect<{
    readonly kind: "released";
    readonly pid: number;
    readonly how: "handover" | "signal";
} | {
    readonly kind: "peer";
    readonly pid: number;
} | {
    kind: "none";
}, ErisError, never>;
