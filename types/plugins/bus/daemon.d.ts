/**
 * `eris bus run`'s process: one per bus directory
 * (`resolveOrgBusPaths`: `ERIS_BUS_DIR`, else `~/.eris`, or `orgs/<org id>` under it), owning its `bus.sqlite`, `bus.sock` and the machine's hub
 * WebSocket.
 *
 * Invariants:
 *  - One daemon per bus directory: Hera's `bus.lock` is taken before the socket is touched, so a
 *    second start never unlinks a live daemon's socket. The lock is stale when its holder PID is
 *    dead, or is alive and certainly not an `eris bus run` (a PID the OS recycled after a crash).
 *    A holder `ps` cannot judge counts as a daemon (fail closed), and this process counts only while
 *    it holds a live handle. A foreign lock is broken only after Hera refuses it, under the
 *    `bus.reclaim.lock` mutex, and only while it is still the `{pid, inode}` judged, so exactly one
 *    contender wins it.
 *  - A handover is make-before-break: the old daemon answers `handing_over`, closes its
 *    sessions and its socket and releases the lock, but holds its hub socket (and keeps storing
 *    what the hub pushes) until the new daemon's connect replaces it, or `HANDOVER_DEADLINE_MS`.
 *    It never reconnects after that.
 *  - A session is `(pid, session_key)`: a multi-session host attaches each of its
 *    sessions under its one PID with its own key, and a keyless attach is the PID's own session.
 *  - A session's patterns are persisted by `(pid, session_key)` as it subscribes, and its acks as
 *    it acks; an attach restores both (with catch-up) and a keyless session's own close deletes both,
 *    but a close the daemon causes while stopping or handing over does not. A keyed session's close
 *    orphans both instead, and an attach of that key under any PID within `RESTORE_WINDOW_MS` adopts
 *    them (an `opencode serve` restart keeps its subscriptions and acks). Rows a new daemon finds are
 *    restored only to a session that re-attaches within `RESTORE_WINDOW_MS` of its start, then
 *    expire.
 *  - The hub ack for a seq is sent only after its row commits, and it
 *    claims only the contiguous stored prefix above the hub cursor (`store.ackable`): a seq that
 *    never reached SQLite stalls the ack (logged `bus.gap` once per gap) and never is skipped.
 *  - A stored seq waits for its ack at most `ACK_DEBOUNCE_MS` or until `ACK_DEBOUNCE_EVENTS` seqs
 *    are unacked. A hello, a floor skip, a quarantine skip, a handover (and everything
 *    stored during it) and `stop()` ack at once; the next hello acks what a lost socket dropped.
 *  - What the machine missed is replayed (`bus-wire@2`): at hello, a stored prefix below
 *    `seq_head` sends `replay {after: prefix}`, and each `replayed {more: true}` asks again from its
 *    `through`, so a reconnect stores every seq it missed, once, ascending. Only a seq at or below
 *    the hub's `floor` (past its retention) is skipped: acked as `floor` and logged
 *    `bus.gap_skipped {from, to: floor}`.
 *  - While a replay is open (from sending `replay` until a `replayed`) every event frame is held by
 *    seq, not stored: a push the hub sent before it read the request can precede the page that
 *    re-sends it. Each `replayed {through}` applies the held seqs at or below `through` ascending,
 *    once, and drops the rest (a later page re-sends them). A hello clears the hold.
 *  - A gap stalls the ack (`bus.gap`) and is never skipped above the floor. A new gap that opens
 *    mid-connection (not replaying) asks for one replay from the stored prefix; a seq the client
 *    keeps refusing keeps the hub cursor below it.
 *  - A seq the replay re-sent that is still not stored was refused on decode (a replay page covers
 *    every seq up to its `through`). One refused on two connections of this process is deterministic:
 *    it is recorded as skipped (`store.skip`), logged `bus.seq_skipped {seq}` at error, and the
 *    cursor passes it, so a later reconnect does not replay the log above it. Its
 *    content is never stored or dispatched.
 *  - A failed store write sends no ack: the hub socket closes 1011 and the backoff reconnects, waiting longer each
 *    time until a new event row commits (`hub.recovered`). The hello's own write is not that proof: every connect makes it.
 *  - The machine id belongs to the device it was bound to (`store.claimMachineId`): a store copied to another device
 *    starts there with a new id and none of the copied channel bindings. A handing-over daemon ignores
 *    `session_handover`: a successor under a new id takes its sessions, and the store they share must not call them away.
 *  - A seq at or below the acked prefix, or one already stored, is never dispatched again; an
 *    event a session handled is never pushed to that session again (the store's per-session mark,
 *    the table's sent-once set), and stays pending for every other session.
 *  - Every socket line is `unknown` until `decodeLocalRequest` accepts it; a line that does not,
 *    or a partial line past `LOCAL_LINE_MAX`, is answered `bad_request` and its connection closed.
 *  - A session lives on its attach connection: closing it drops its subscriptions; re-attaching
 *    its `(pid, session_key)` elsewhere closes the old connection and the new one restores the
 *    persisted patterns.
 *  - `~/.eris` is created 0700 when absent and never chmodded when present; `bus.sqlite`, its WAL
 *    and `bus.sock` are 0600. The socket is bound inside a fresh 0700 staging directory, made 0600,
 *    then renamed into place, so it never exists with wider bits where others can reach it; the
 *    process umask is never changed.
 *  - Nothing fans out: dispatch is a synchronous loop of buffered writes, each session's backlog
 *    bounded (`SESSION_BACKLOG_MAX`; past it the session is dropped).
 *  - A channel binding is attached on the hub socket on every open,
 *    first connect and each reconnect, until it expires (`CHANNEL_RETENTION_MS` after its last bind):
 *    the hub keeps a session only while the socket that attached it is open, and never replays a
 *    channel message. A `channel_event` for a bound session is stored once per `c_seq`; only a newly
 *    stored one is pushed to the binding's local connection (when the bind named one) and, for a
 *    `claude-code` binding with a waking delivery, handed to the Claude waker (wake.ts).
 *    A frame for no binding is dropped. A local `channel_ack` marks the frame handled before the hub's is sent.
 *  - A bind inherits each identity field (agent, repo, issue, lane, caller) it omits from the live
 *    stored binding, so a hook's plain per-prompt bind keeps a registered `agent:`.
 *  - A binding's `last_active_at` is real activity (a bind, a local `channel_ack`, a Claude session's
 *    `channel_pending`), never a reconnect's re-attach. It rides the `session_attach` only on a hub
 *    connection whose `roster` carried the key (an older hub refuses the frame); the first such roster
 *    re-sends only the attaches it shows an older time for.
 *  - An open attaches the most recently active binding first, then the rest in batches of
 *    `ATTACH_BATCH` once a roster arrives (or `ATTACH_FIRST_WAIT_MS` passes), one attach per binding.
 *  - A `bad_frame` answering an attach stops the wave and holds every `session_attach`, across
 *    reconnects, for a doubling backoff; the retry sends only what the roster does not list, probing
 *    one unlisted session at a time until a roster confirms it before resuming batching.
 *  - A paused or away session (session-sync.ts) is never attached on the hub, whatever path asks: `sendAttach` is the
 *    one sender of `session_attach`. Its channel frames wake nothing and its dead push PID drops nothing.
 *  - The hub's `channel_ack` settles every message up to its `c_seq`, so the one sent is the highest handled
 *    with none unhandled below it (`store.channelAckable`).
 *  - A binding whose recorded push PID no longer runs is dropped with its frames
 *    (`bus.channel_pruned`) and detached from the hub (`session_detach`) when its local push
 *    connection closes (with a short recheck for graceful shutdowns), on the periodic channel
 *    sweep, before storing an inbound channel frame, and on hub open (never attached). A Claude
 *    Code hook bind records no PID and is never pruned this way: a parked Claude session must stay
 *    attached to be woken.
 *  - The hub drops a closed socket's sessions only when no other socket of this machine is open, and a
 *    handover or a half-open socket overlaps two. So every dropped session is detached explicitly
 *    (`detachOnHub`), and again on each hub open until a roster no longer lists it.
 *  - A binding with nothing to wake it for (no channel pattern, no agent or lane, no unhandled
 *    wake frame, no push connection — and no PID for `claude-code`, while `opencode` may still carry
 *    its shared server PID) is a finished session: it is pruned and detached the same way once
 *    idle `ONEOFF_IDLE_MS`, or `IDENTIFIED_IDLE_MS` when it names a repo, issue or caller (on the sweep,
 *    at daemon start and on hub open, so bindings an older build leaked go without a manual step).
 */
import * as Effect from "effect/Effect";
import { ErisError } from "@sibylline-labs/hera/cli";
import type { DirLockHandle } from "@sibylline-labs/hera/cli";
import type { BusEnvelope, SubjectPattern } from "../../packages/bus-contract/src/index";
import type { SubscriptionTerm } from "./subscription-filter";
import type { BusMachineId } from "../../packages/bus-contract/src/index";
import { PATTERNS_PER_SESSION_MAX } from "./local-wire";
import type { SessionRef } from "./local-wire";
import type { Runner } from "../../src/cli/gateway";
import type { BusStore, OpenBusStoreOptions, StoredEvent } from "./store";
/** The longest unix socket path, in bytes (macOS `sun_path` is 104 with its NUL). */
export declare const SOCKET_PATH_MAX = 103;
/** The most stored unhandled events a new subscription is sent. */
export declare const CATCH_UP_MAX = 100;
/** The most bytes a session may leave unread before it is dropped. */
export declare const SESSION_BACKLOG_MAX: number;
/** How long after a daemon starts a session's persisted patterns wait for it to re-attach. */
export declare const RESTORE_WINDOW_MS: number;
/** The longest a newly stored contiguous seq waits for its hub ack. */
export declare const ACK_DEBOUNCE_MS = 1000;
/** How many unacked contiguous seqs send the hub ack at once. */
export declare const ACK_DEBOUNCE_EVENTS = 10;
/** How many stored events between two retention prunes. */
export declare const PRUNE_EVERY = 256;
/** The least time between two hub re-attaches a session's local `channel_ack` causes (each one makes the hub push the org a roster). */
export declare const CHANNEL_TOUCH_RESEND_MS = 60000;
/** How long after a local push connection closes to recheck whether its PID has finished exiting. */
export declare const CHANNEL_CLOSE_RECHECK_MS = 1000;
/** How often to sweep for dead-PID and expired channel bindings while the hub stays open. */
export declare const CHANNEL_SWEEP_INTERVAL_MS = 30000;
/** How long a hook-bound Claude session with no subscription may sit idle before its binding is pruned: a one-off (`claude -p`) never binds again, an interactive one binds on every prompt. */
export declare const ONEOFF_IDLE_MS: number;
/** How long an idle hook binding that names a repo, issue or caller (a finished loop session) keeps its roster slot. */
export declare const IDENTIFIED_IDLE_MS: number;
/** The most attaches an open sends at once after its first, and the gap before the next batch. */
export declare const ATTACH_BATCH = 16;
export declare const ATTACH_BATCH_MS = 50;
/** The longest an open waits for a roster after its first attach before it sends the rest. */
export declare const ATTACH_FIRST_WAIT_MS = 1000;
/** The first and longest hold on `session_attach` after the hub answers one `bad_frame`; it doubles between them. */
export declare const ATTACH_BACKOFF_MS = 1000;
export declare const ATTACH_BACKOFF_MAX_MS: number;
/** How long after an attach a `bad_frame` is read as its answer. */
export declare const ATTACH_ANSWER_MS = 5000;
/** How long a socket publish waits for its `published` before the caller is told to use HTTP. */
export declare const PUBLISH_ANSWER_MS = 5000;
/** How long a handing-over daemon holds its hub socket for the new daemon's connect to replace it. */
export declare const HANDOVER_DEADLINE_MS = 15000;
export declare const LOCK_NAME = "bus.lock";
export interface BusPaths {
    readonly dir: string;
    readonly db: string;
    readonly socket: string;
    /** Hera's lock directory; its `pid` file names the daemon holding it. */
    readonly lock: string;
    /** Where a detached daemon's stderr goes. */
    readonly log: string;
}
/** The files of the bus directory `dir` (`resolveBusDir`, singleton.ts). */
export declare function busPaths(dir: string): BusPaths;
/** Which eris a daemon is, as `status` reports it. */
export interface BusIdentity {
    readonly version: string;
    /** The compiled binary's build id; null from a checkout. */
    readonly build: string | null;
    /** The binary (compiled) or the entry script (a checkout) this eris runs from. */
    readonly exe: string;
}
/** True while `pid` names a live process (signal 0; EPERM is alive). */
export declare function pidAlive(pid: number): boolean;
/** Whether a command line is an `eris bus run`. */
export declare function isBusRunCommand(command: string): boolean;
/**
 * What `ps` says `pid` runs: an `eris bus run`, something else, or `unknown` when `ps` is missing,
 * fails or prints nothing for a live PID. `-ww` keeps a long command line from being cut to the
 * terminal width.
 */
export declare function busRunState(pid: number): "bus" | "other" | "unknown";
/** True only when `ps` shows `pid` is an `eris bus run`: the one process a replace may signal. */
export declare function isBusRun(pid: number): boolean;
/** Whether a live PID named in `bus.lock` is a daemon whose lock must not be taken. */
export type BusHolderCheck = (pid: number) => boolean;
/**
 * The default holder check for `lockDir`: this process is a daemon there only while it holds the
 * lock; any other live PID is one unless `ps` shows it is certainly not `eris bus run`.
 */
export declare function lockDaemonCheck(lockDir: string): BusHolderCheck;
/** The `eris login` credential the hub upgrade carries. */
export interface BusLogin {
    readonly url: string;
    readonly token: string;
}
export interface StartBusOptions {
    /** The bus directory (`resolveBusDir`). */
    readonly dir: string;
    readonly identity: BusIdentity;
    readonly login: BusLogin;
    /** Where the `bus.*` JSON log lines go: the verb's stderr. */
    readonly stderr: (text: string) => void;
    readonly now?: (() => Date) | undefined;
    /** The wait before hub reconnect `attempt`; Hera-free `backoffMs` when absent. */
    readonly backoff?: ((attempt: number) => number) | undefined;
    /** How often an open hub socket sends a ping; `HUB_PING_INTERVAL_MS` when absent. */
    readonly pingIntervalMs?: number | undefined;
    /** Silence bound before a hub socket is treated as lost; `HUB_LIVENESS_BOUND_MS` when absent. */
    readonly livenessBoundMs?: number | undefined;
    /** How long a hub socket holds before a fault is over; `HUB_SETTLED_MS` when absent. */
    readonly hubSettleMs?: number | undefined;
    /** `PUBLISH_ANSWER_MS` when absent. */
    readonly publishAnswerMs?: number | undefined;
    /** This device's id (`readDeviceId`), which the machine id is bound to; null or absent when it has none. */
    readonly deviceId?: string | null | undefined;
    /** Take a new machine id, whatever the store holds (`eris bus run --new-machine-id`). */
    readonly newMachineId?: boolean | undefined;
    /** Hold at most this many sessions from now on (`eris bus run --max-sessions`); the store's remembered limit, else `SESSIONS_MAX`, when absent. */
    readonly maxSessions?: number | undefined;
    /** The host name a first start mints the machine id from; `os.hostname()` when absent. */
    readonly hostname?: string | undefined;
    /** Opens the store; `openBusStore` when absent. */
    readonly openStore?: ((path: string, options?: OpenBusStoreOptions) => BusStore) | undefined;
    /** The longest a stored seq waits for its hub ack; `ACK_DEBOUNCE_MS` when absent. */
    readonly ackDebounceMs?: number | undefined;
    /** How long a handover holds the hub socket; `HANDOVER_DEADLINE_MS` when absent. */
    readonly handoverDeadlineMs?: number | undefined;
    /** Whether a PID still runs, for pruning persisted patterns; `pidAlive` when absent. */
    readonly isAlive?: ((pid: number) => boolean) | undefined;
    /** Whether a live `bus.lock` holder is a daemon to refuse to; `lockDaemonCheck` when absent. */
    readonly isBusHolder?: BusHolderCheck | undefined;
    /** Runs the `claude` CLI for the wake bridge; eris's `nodeRunner` when absent. */
    readonly claudeRunner?: Runner | undefined;
    /** The wake bridge's recheck and hold bounds (wake.ts defaults when absent). */
    readonly wake?: {
        readonly recheckMs?: number;
        readonly holdMaxMs?: number;
    } | undefined;
    /** How long a paused session waits for another machine to take it (session-sync.ts default when absent). */
    readonly pauseMaxMs?: number | undefined;
    /** How long after a local push socket closes to recheck a still-alive PID; `CHANNEL_CLOSE_RECHECK_MS` when absent. */
    readonly channelCloseRecheckMs?: number | undefined;
    /** How long a subscription-less hook binding may sit idle before it is pruned; `ONEOFF_IDLE_MS` when absent. */
    readonly oneOffIdleMs?: number | undefined;
    /** The same for a binding that names a repo, issue or caller; `IDENTIFIED_IDLE_MS` when absent. */
    readonly identifiedIdleMs?: number | undefined;
    /** The first `bad_frame` attach hold; `ATTACH_BACKOFF_MS` when absent. */
    readonly attachBackoffMs?: number | undefined;
    /** How often to sweep for dead-PID and expired channel bindings; `CHANNEL_SWEEP_INTERVAL_MS` when absent. */
    readonly channelSweepIntervalMs?: number | undefined;
    /** Retention of `bus.sqlite`; `EVENTS_KEEP`, `EVENTS_MAX_AGE_MS` and `PRUNE_EVERY` when absent. */
    readonly retention?: {
        readonly keep?: number;
        readonly maxAgeMs?: number;
        readonly every?: number;
    } | undefined;
}
export interface BusHandle {
    readonly socketPath: string;
    readonly machineId: BusMachineId;
    /** Close the hub 1000, the socket server, the store; remove `bus.sock`; release the lock. */
    stop(): Promise<void>;
    /** Settles once a handover has finished (the daemon then holds nothing); never otherwise. */
    readonly handedOver: Promise<void>;
    /** How many seqs `ref`'s session holds as sent (`SessionTable.sentCount`); for tests. */
    sentCount(ref: SessionRef): number;
}
/** The sessions a daemon holds when its store remembers no other limit. */
export declare const SESSIONS_MAX = 64;
export { PATTERNS_PER_SESSION_MAX };
export interface SessionTable<C> {
    /** Register `conn` as `ref`'s session; `replaced` is the connection it displaced, for the caller
     *  to close. `"full"` when a new ref would pass the table's `max`. */
    attach(ref: SessionRef, conn: C): {
        readonly replaced?: C;
    } | "full";
    /** Forget whatever session `conn` owns; a no-op for a connection that owns none. */
    detach(conn: C): void;
    /** The first pid in `ancestry` with a session under exactly `key`, as its ref. For a non-null
     *  `key` with no ancestry hit (a harness that detaches its shell from the attached process), the
     *  one session attached under `key`; `null` when none or several hold it. A keyless lookup is
     *  ancestry-only. */
    resolve(ancestry: readonly number[], key: string | null): SessionRef | null;
    /** The subject patterns `ref`'s session holds; none for a ref with no session. */
    patternsOf(ref: SessionRef): SubjectPattern[];
    /** Every term `ref`'s session holds, subjects and filter terms; none for a ref with no session. */
    termsOf(ref: SessionRef): SubscriptionTerm[];
    /** The connection that owns `ref`'s session, or `null`. */
    connectionOf(ref: SessionRef): C | null;
    /** Whether `subscribe(ref, pattern)` would accept `pattern`, without mutating the table. */
    canSubscribe(ref: SessionRef, pattern: TermLike): "ok" | "full" | "no_session";
    /** Add `pattern` to `ref`'s session; a pattern it already holds is `"ok"` and costs nothing. */
    subscribe(ref: SessionRef, pattern: TermLike): "ok" | "full" | "no_session";
    /** What `unwatch(ref, pattern)` would answer, without mutating the table. */
    canUnwatch(ref: SessionRef, pattern: TermLike): "ok" | "absent" | "no_session";
    /** Remove `pattern` from `ref`'s session: `"ok"` when removed, `"absent"` when not held, `"no_session"` when unattached. */
    unwatch(ref: SessionRef, pattern: TermLike): "ok" | "absent" | "no_session";
    /** Remove every pattern from `ref`'s session and return those removed, or `"no_session"` when unattached. */
    unwatchAll(ref: SessionRef): string[] | "no_session";
    /** The connections to send `seq` to, each marked as sent it; a session `quiet` names is left out. */
    dispatch(seq: number, envelope: BusEnvelope, handled: boolean, quiet?: (ref: SessionRef) => boolean): C[];
    /** `ref`'s connection, marked as sent `seq`; null when it was sent it before or has no session. */
    offer(ref: SessionRef, seq: number): C | null;
    /** The session attached under `key`, whatever its PID, or null. */
    keyed(key: string): SessionRef | null;
    /** The sessions a subject term of which selects `envelope` but whose filter drops it, and that were not sent it. */
    filteredOut(seq: number, envelope: BusEnvelope): SessionRef[];
    /** The events of `events` that `pattern` selects, the session's filter passes and `ref`'s session
     *  has not been sent, each marked sent, in the order given. */
    catchUp(ref: SessionRef, pattern: SubjectPattern, events: readonly StoredEvent[]): StoredEvent[];
    /** Every session's PID, key and patterns (as written), in attach order. */
    list(): {
        readonly pid: number;
        readonly key: string | null;
        readonly patterns: string[];
    }[];
    /** `ref`'s session acked `seq`: no path offers it again, so it leaves the sent set. */
    acked(ref: SessionRef, seq: number): void;
    /** The store pruned `seqs`: drop them from every session's sent set. */
    forget(seqs: readonly number[]): void;
    /** How many seqs `ref`'s session holds as sent; 0 for a ref with no session. */
    sentCount(ref: SessionRef): number;
}
/** A subscription term, or a bare subject pattern (a subject term). */
export type TermLike = SubscriptionTerm | SubjectPattern;
export declare function createSessionTable<C>(max?: number): SessionTable<C>;
/**
 * Bind a unix socket at `path` that never exists with wider bits than 0600: `bind` binds at a
 * staging path inside a fresh 0700 directory beside `path`, the socket is chmodded 0600 there, then
 * renamed into place. The process umask is never touched (it is process-wide, threads included).
 */
export declare function bindPrivate<T>(path: string, bind: (at: string) => T): T;
/** The mutex a reclaim of a foreign `bus.lock` runs under; stale after its holder dies or this long. */
export declare const RECLAIM_LOCK_NAME = "bus.reclaim.lock";
/** Take `bus.lock` in `dir`, creating `dir` 0700 when it is absent (never chmodding it otherwise). */
export declare function takeLock(dir: string, isBusHolder?: BusHolderCheck): Effect.Effect<DirLockHandle, ErisError>;
/**
 * Start `eris bus run`'s daemon for the bus directory `options.dir`. Fails `bus-socket-path` before touching
 * anything when the socket path is too long for a unix socket, `bus-already-running` when another
 * daemon holds the home's lock, `bus-store-version` when a newer eris migrated `bus.sqlite`, and
 * `bus-store-corrupt` when its stored machine id is not one.
 *
 * @pragma:consumes
 *   from: bus
 *   consumes:
 *     - linear.issue
 *     - linear.comment
 *     - linear.document
 *     - gh.pull_request
 *     - gh.pull_request_review
 *     - gh.pull_request_review_comment
 *     - gh.issue_comment
 *     - gh.push
 *     - gh.check_suite
 *     - gh.workflow_run
 *     - ask
 *     - logfire.alert
 *     - executor.event
 *     - yak.checkpoint
 *     - demeter.run
 *     - demeter.template
 *     - linear.agent_session
 *     - gates.policy
 *     - ci.run
 *     - host.notice
 *   role: handle
 */
export declare const startBus: (options: StartBusOptions) => Effect.Effect<BusHandle, ErisError, never>;
