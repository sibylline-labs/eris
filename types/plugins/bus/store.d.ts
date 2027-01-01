/**
 * `~/.eris/bus.sqlite`: the machine's copy of every event the hub
 * pushed, written before the hub ack is sent, and the handled marks `eris bus ack` sets.
 *
 * Invariants:
 *  - The file and its WAL are 0600: the database is chmodded before WAL is switched on, and SQLite
 *    gives the `-wal` and `-shm` files the database's own mode. The directory is created 0700.
 *  - A row is keyed by the hub `seq` and unique on the source's `delivery_id`; an insert that hits
 *    either is ignored, so a re-pushed or re-delivered event is stored once.
 *  - `ackable` reads only stored keys: it never answers past a seq that has no row, so the hub's
 *    cumulative cursor never claims an event that is not on disk.
 *  - A seq the client refused on every decode may be recorded as deliberately skipped (`skip`): a
 *    tombstone row in `skipped`, holding the seq and a reason and no envelope. `ackable` counts it as
 *    present, so the cursor passes it; it is never dispatched, and `prune` deletes it alongside the
 *    pruned prefix once the hub confirms a cursor at or past it.
 *  - Rows hold the pointer-and-facts envelope only.
 *  - Each event's subjects are indexed in `event_subjects`, written in the same transaction as the
 *    row, so a pattern query reads (and decodes) only the rows it returns.
 *  - `prune` deletes only rows at or below a cursor the hub confirmed, so `ackable` never sees a hole
 *    above it and a reconnect never replays a pruned seq. It never deletes an event a kept session
 *    pattern (live or orphaned) selects that the session has not handled. A pruned seq's subjects
 *    and handled marks go with it in one transaction.
 *  - An envelope this eris cannot decode is dropped from the subject index the first time a pattern
 *    query reaches it, so it never holds a place in `pending` or its count.
 *  - A session is `(pid, session_key)`; SQL holds the keyless session's key as `''`, which no wire
 *    key can be (a `SessionKey` is never empty), so the two never collide.
 *  - A handled mark belongs to one session (`handled`): an ack hides the event from that session's
 *    catch-up and pending only, never from another session's.
 *  - A session's patterns (`session_patterns`) and its handled marks (`handled`) share one
 *    lifecycle, so a restarted or replaced daemon gives a re-attaching session back what it
 *    subscribed to and what it acked: the daemon deletes both when the session itself goes away,
 *    and prunes the rows of dead PIDs at start. A daemon marks every row it finds at start orphaned
 *    (`orphanAll`); an orphaned row is given back only to a session that re-attaches within the
 *    restore window, and expires after it, so a PID reused later inherits neither an old session's
 *    subscriptions nor its acks (an inherited ack would hide an event the new session needs).
 *  - A keyed session's rows belong to its key, not its PID: its close orphans them
 *    (`orphanSession`), a dead PID's prune leaves them, and an attach of the same key under any PID
 *    within the restore window adopts them (`adoptKey`). A key names one host session (OpenCode's
 *    `ses_…`), never reused, so a reused PID cannot inherit them; the keyless session keeps
 *    delete-on-close and prune-on-dead-PID.
 *  - A channel binding is keyed by its bus session id and outlives any process: the daemon
 *    attaches it on the hub socket until it expires (`expireChannel`, 24 h after its last bind). A
 *    channel frame is keyed `(session, c_seq)`, so a repeat is stored once; its `surfaced_at` and
 *    `handled_at` stamps only ever move from null to a time (`COALESCE`), each in one statement.
 *    Both tables are created idempotently outside `MIGRATIONS`, as `skipped` is, so an
 *    older eris still opens the store. A stored attach or frame is decoded on every read, and a row that
 *    does not decode is not served.
 *  - A binding's `pid` (the push target's process; null for a Claude Code hook bind) and
 *    `last_active_at` (its last real activity: a bind or a channel ack) are columns added by a guarded
 *    `ALTER TABLE` outside `MIGRATIONS` for the same reason. `last_active_at` never moves
 *    back, and the stored attach never carries it: the daemon adds it to the frame it sends.
 *  - What the hub knows of a session (`session_sync`, `hub_patterns`, `hub_settled`) is keyed by its bus
 *    session id, outlives its process, and is created outside `MIGRATIONS` as `skipped` is. A session with
 *    no `session_sync` row is `local` and not driven. `hub_settled` names the handled marks this daemon
 *    set because the hub did not owe the event, never an ack: `reopen` removes only those.
 *  - An event is shown to a bound channel session at most once (`event_shown`, keyed `(session_id, seq)`): `pending --new`
 *    lists the unhandled events not yet shown to it and marks them in the same transaction. A shown mark never hides an
 *    event from a plain `pending`, catch-up or ack. The table is created outside `MIGRATIONS` as `skipped` is, goes with its
 *    event on prune and with its binding on drop or expiry.
 *  - A binding whose session is paused or away does not expire: its identity is what a resume attaches.
 *  - `meta.schema` is the applied migration count; a store a newer eris migrated is refused
 *    (`bus-store-version`), and a stored machine id that is not one is refused (`bus-store-corrupt`).
 */
import { BusEnvelope } from "../../packages/bus-contract/src/index";
import type { SubjectPattern } from "../../packages/bus-contract/src/index";
import { BusMachineId } from "../../packages/bus-contract/src/index";
import { LocalChannelFrame } from "./local-wire";
import type { ChannelPendingFilter, SessionRef } from "./local-wire";
import type { BusChannelClientFrame } from "../../packages/bus-contract/src/index";
/** One stored event: its hub `seq` and envelope. */
export interface StoredEvent {
    readonly seq: number;
    readonly envelope: BusEnvelope;
}
/** The hub position last reported (`hello`, `acked`); advisory, the hub owns the cursor. */
export interface HubPosition {
    readonly cursor: number | null;
    readonly head: number | null;
}
/** A `bus-wire@3` `session_attach` frame: what a channel binding attaches on the hub. */
export type ChannelAttach = Extract<BusChannelClientFrame, {
    readonly t: "session_attach";
}>;
/** One channel binding as the store keeps it. */
export interface ChannelBinding {
    readonly attach: ChannelAttach;
    readonly cwd: string | null;
    /** The patterns `channel_subscribe` added, as written. */
    readonly patterns: readonly string[];
    readonly seenAt: string;
    /** The PID of the local session frames are pushed to, when a bind named one; a dead one marks a zombie. */
    readonly pid: number | null;
    /** The binding's last real activity (a bind, a channel ack), ISO; null on a row an older eris wrote. */
    readonly lastActiveAt: string | null;
}
/** How long a channel binding outlives its last bind, and a channel frame its arrival (the hub keeps channel messages 24 h). */
export declare const CHANNEL_RETENTION_MS: number;
/** Where a session stands between this machine and another owner of the same member: `local` (delivered
 *  here), `paused` (held on the hub, delivered nowhere) or `away` (another machine holds it). */
export type HandoffState = "local" | "paused" | "away";
/** What the store keeps about a session's hub side. */
export interface SessionSync {
    readonly state: HandoffState;
    /** The session has been away: only events the hub says it is owed are delivered. */
    readonly driven: boolean;
    /** The hub filter last sent for its patterns, as JSON; null before the first. */
    readonly filter: string | null;
}
export interface BusStore {
    sessionSync(session: string): SessionSync;
    /** Merge `change` into `session`'s hub side. */
    setSessionSync(session: string, change: Partial<SessionSync>): void;
    /** Every session that is paused or away. */
    handoffs(): {
        readonly session: string;
        readonly state: Exclude<HandoffState, "local">;
    }[];
    /** Every session that has been away. */
    drivenSessions(): string[];
    /** The event patterns the hub was given for `session`, each with the newest seq stored here at that time. */
    hubPatterns(session: string): ReadonlyMap<string, number>;
    saveHubPatterns(session: string, patterns: readonly string[], from: number): void;
    dropHubPatterns(session: string, patterns: readonly string[]): void;
    /** Mark `seqs` handled for `ref` because the hub does not owe them to `session`; a seq already handled is untouched. */
    settleByHub(session: string, ref: SessionRef, seqs: readonly number[]): void;
    /** Undo `settleByHub` for `seq`: the hub does owe it. False when it was not settled that way. */
    reopen(session: string, ref: SessionRef, seq: number): boolean;
    isHandled(seq: number, ref: SessionRef): boolean;
    hasEvent(seq: number): boolean;
    /** The highest stored seq, 0 when none. */
    newestSeq(): number;
    /** `session`'s channel frames that are neither handled nor shown, ascending. */
    unshownFrames(session: string): LocalChannelFrame[];
    /** Count of stored unhandled, unsurfaced waking (`queue` or `steer`) frames per session. */
    unshownWakeCounts(): ReadonlyMap<string, number>;
    /** Forget `session`'s unhandled channel frames: the hub re-sends those it was not told were acked. */
    dropUnhandledFrames(session: string): void;
    /** The highest handled `c_seq` of `session` with no unhandled frame below it, or null. */
    channelAckable(session: string): number | null;
    /**
     * Keep `attach` as its session's binding, seen and active at `at`; a repeat replaces the attach (and
     * `cwd` and `pid`, when given) and keeps the patterns.
     */
    bindChannel(attach: ChannelAttach, cwd: string | null, at: string, pid: number | null): void;
    /** Record real activity of `session`'s binding at `at` (never moving `last_active_at` back); a no-op with no binding. */
    touchChannel(session: string, at: string): void;
    /** Delete `session`'s binding and its frames, as expiry does. */
    dropChannelBinding(session: string): void;
    /** `session`'s binding, or null when none decodes. */
    channelBinding(session: string): ChannelBinding | null;
    /** Every binding seen at or after `notBefore` (ISO), oldest bind first. */
    channelBindings(notBefore: string): ChannelBinding[];
    /** Replace `session`'s subscribed patterns. */
    setChannelPatterns(session: string, patterns: readonly string[]): void;
    /** Store a frame for its session unless `(session, c_seq)` is stored. */
    insertChannelFrame(frame: LocalChannelFrame, at: string): {
        readonly inserted: boolean;
    };
    /**
     * `session`'s unhandled frames under `filter`, oldest first, at most `limit` (the newest), and how
     * many matched; `new` lists only frames no hook was shown and marks those listed shown at `at`.
     */
    channelPending(session: string, filter: ChannelPendingFilter, limit: number, at: string): {
        readonly frames: LocalChannelFrame[];
        readonly total: number;
    };
    /** Mark `cSeq` shown to `session` at `at` (a channel notification carried it), so `pending --new` does not list it again. */
    markChannelSurfaced(session: string, cSeq: number, at: string): void;
    /** Mark `cSeq` handled for `session`: `"already"` when it was, `"unknown"` when no row has it. */
    markChannelHandled(session: string, cSeq: number, at: string): "handled" | "already" | "unknown";
    /** The newest unhandled waking (`queue` or `steer`) `c_seq` stored for `session`, or null. */
    newestWake(session: string): number | null;
    /** Delete bindings last seen before `before` (ISO) and frames received before it; the sessions whose binding went. */
    expireChannel(before: string): string[];
    /** Store `seq` unless its seq or delivery id is already stored. */
    insert(seq: number, envelope: BusEnvelope): {
        readonly inserted: boolean;
    };
    /** Mark `seq` handled for `session` only: `"already"` when it was, `"unknown"` when no row has it. */
    markHandled(seq: number, session: SessionRef): "handled" | "already" | "unknown";
    /** Mark every stored seq of `seqs` handled for `session`, in one transaction; the count newly marked. */
    markHandledMany(seqs: readonly number[], session: SessionRef): number;
    /**
     * The session whose rows (patterns or handled marks, live or orphaned at or after `notBefore`) the store
     * keeps for `key` under the first PID of `ancestry` (a keyless key), or under any PID (a keyed one, which
     * names one host session): the target of a session-less `ack` or `unwatch`. Null when none.
     */
    storedSession(ancestry: readonly number[], key: string | null, notBefore: string): SessionRef | null;
    /** The newest `limit` events any of `patterns` selects that `session` has not handled, oldest first; with `shownTo`, only those not yet shown to that channel session. */
    unhandledMatching(patterns: readonly SubjectPattern[], limit: number, session: SessionRef, shownTo?: string): StoredEvent[];
    /** How many stored events any of `patterns` selects that `session` has not handled (and, with `shownTo`, not yet shown to that channel session). */
    countUnhandled(patterns: readonly SubjectPattern[], session: SessionRef, shownTo?: string): number;
    /** Mark `seqs` shown to the channel session `shownTo`; a seq already shown is untouched. */
    markShown(shownTo: string, seqs: readonly number[]): void;
    /** When the oldest of those events was stored, or null when there is none. */
    oldestUnhandledAt(patterns: readonly SubjectPattern[], session: SessionRef): string | null;
    /**
     * Delete the events at or below `cut = min(upTo, max(newest - keep, newest received before
     * `before` (ISO)))` that no kept session pattern still waits on, with their subjects and handled
     * marks; answers the seqs deleted.
     */
    prune(bounds: PruneBounds): number[];
    /** Record `seq` as deliberately skipped, so `ackable` passes it; a repeat is a no-op. */
    skip(seq: number, reason: string): void;
    /** Seqs in `(after, through]` that are neither stored in `events` nor recorded in `skipped`, ascending. */
    missingBetween(after: number, through: number): number[];
    /** The highest `s >= cursor` such that every seq in `(cursor, s]` is stored or skipped. */
    ackable(cursor: number): number;
    /** This machine's bus id, minted once as `<host-slug>-<8 hex>`. */
    machineId(): BusMachineId;
    /**
     * `machineId`, bound to this machine's `device` id. An id bound to another device came with a copied store, so a
     * new one is minted, as `fresh` asks for outright; `replaced` is the old one. The channel bindings go with it: they
     * are the other machine's sessions. A store from another device also forgets its session limit, which was set for
     * that machine. A null `device`, or a store bound to none yet, never replaces the id.
     */
    claimMachineId(device: string | null, fresh: boolean): {
        readonly id: BusMachineId;
        readonly replaced: BusMachineId | null;
    };
    /** The session limit this store remembers, after storing `asked` when given; null when none was ever set or it is unusable. */
    claimMaxSessions(asked: number | undefined): number | null;
    setHubPosition(cursor: number, head?: number): void;
    /** Keep `pattern` (as written) for `session`; a repeat is a no-op. */
    savePattern(session: SessionRef, pattern: string): void;
    /** `savePattern`, then mark every event `pattern` selects handled for `session`, in one transaction: all or nothing. */
    savePatternFromNow(session: SessionRef, written: string, pattern: SubjectPattern): void;
    /** Remove `pattern` (as written) from `session`'s persisted patterns; handled acks stay. Whether a row went. */
    removePattern(session: SessionRef, pattern: string): boolean;
    /** Remove every persisted pattern for `session`; handled acks stay. */
    clearPatterns(session: SessionRef): void;
    /** The patterns kept for `session` that are live or were orphaned at or after `notBefore` (ISO). */
    patternsOf(session: SessionRef, notBefore: string): string[];
    /** Mark every pattern and handled row no session of this daemon owns yet as orphaned at `at` (ISO). */
    orphanAll(at: string): void;
    /** Make `session`'s rows live again: it re-attached. */
    adopt(session: SessionRef): void;
    /** Mark `session`'s live rows orphaned at `at` (ISO): a keyed session closed, and may re-attach under a new PID. */
    orphanSession(session: SessionRef, at: string): void;
    /**
     * Move the rows its key left orphaned under another PID, at or after `notBefore` (ISO), to `session`'s PID and make
     * them live: a keyed host restarted (`opencode serve`, new PID, same `ses_…` key). A row `session` already holds wins.
     */
    adoptKey(session: SessionRef, notBefore: string): void;
    /** Delete the pattern and handled rows orphaned before `before` (ISO); the count deleted. */
    expireOrphans(before: string): number;
    /** Forget every pattern and handled mark kept for `session`. */
    dropSession(session: SessionRef): void;
    /** Forget the keyless patterns and handled marks of every PID `isAlive` says is gone; the count of PIDs pruned. Keyed rows outlive their PID for the restore window. */
    pruneDead(isAlive: (pid: number) => boolean): number;
    hubPosition(): HubPosition;
    close(): void;
}
/** What `prune` may delete: at or below `upTo` (hub-confirmed), past the newest `keep` rows or older than `before`. */
export interface PruneBounds {
    readonly upTo: number;
    readonly keep: number;
    readonly before: string;
}
/** The newest rows the store keeps past the hub-acked prefix. */
export declare const EVENTS_KEEP = 10000;
/** How long the store keeps an acked row. */
export declare const EVENTS_MAX_AGE_MS: number;
export interface OpenBusStoreOptions {
    /** The host name the machine id is minted from; `os.hostname()` when absent. */
    readonly hostname?: string | undefined;
    readonly now?: (() => Date) | undefined;
}
export declare function openBusStore(path: string, options?: OpenBusStoreOptions): BusStore;
