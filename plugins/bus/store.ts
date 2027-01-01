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

import { Database } from "bun:sqlite";
import { randomBytes } from "node:crypto";
import { chmodSync, closeSync, mkdirSync, openSync } from "node:fs";
import { hostname as osHostname } from "node:os";
import { dirname } from "node:path";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { ErisError } from "@sibylline-labs/hera/cli";
import { BusEnvelope, matchSubject } from "eris/bus-contract";
import type { SubjectPattern } from "eris/bus-contract";
import { BusMachineId } from "eris/bus-contract";
import { daemonMachineId } from "./machine-id";
import { LocalChannelFrame, SESSIONS_CEILING } from "./local-wire";
import type { ChannelPendingFilter, SessionRef } from "./local-wire";
import { decodeBusClientFrameV3 } from "eris/bus-contract";
import type { BusChannelClientFrame } from "eris/bus-contract";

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
export type ChannelAttach = Extract<BusChannelClientFrame, { readonly t: "session_attach" }>;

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
export const CHANNEL_RETENTION_MS = 24 * 60 * 60_000;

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
  handoffs(): { readonly session: string; readonly state: Exclude<HandoffState, "local"> }[];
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
  insertChannelFrame(frame: LocalChannelFrame, at: string): { readonly inserted: boolean };
  /**
   * `session`'s unhandled frames under `filter`, oldest first, at most `limit` (the newest), and how
   * many matched; `new` lists only frames no hook was shown and marks those listed shown at `at`.
   */
  channelPending(session: string, filter: ChannelPendingFilter, limit: number, at: string): { readonly frames: LocalChannelFrame[]; readonly total: number };
  /** Mark `cSeq` shown to `session` at `at` (a channel notification carried it), so `pending --new` does not list it again. */
  markChannelSurfaced(session: string, cSeq: number, at: string): void;
  /** Mark `cSeq` handled for `session`: `"already"` when it was, `"unknown"` when no row has it. */
  markChannelHandled(session: string, cSeq: number, at: string): "handled" | "already" | "unknown";
  /** The newest unhandled waking (`queue` or `steer`) `c_seq` stored for `session`, or null. */
  newestWake(session: string): number | null;
  /** Delete bindings last seen before `before` (ISO) and frames received before it; the sessions whose binding went. */
  expireChannel(before: string): string[];
  /** Store `seq` unless its seq or delivery id is already stored. */
  insert(seq: number, envelope: BusEnvelope): { readonly inserted: boolean };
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
  claimMachineId(device: string | null, fresh: boolean): { readonly id: BusMachineId; readonly replaced: BusMachineId | null };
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
export const EVENTS_KEEP = 10_000;
/** How long the store keeps an acked row. */
export const EVENTS_MAX_AGE_MS = 30 * 24 * 60 * 60_000;

export interface OpenBusStoreOptions {
  /** The host name the machine id is minted from; `os.hostname()` when absent. */
  readonly hostname?: string | undefined;
  readonly now?: (() => Date) | undefined;
}

/** Applied in order; `meta.schema` counts how many have run. */
const MIGRATIONS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS events (
     seq INTEGER PRIMARY KEY,
     delivery_id TEXT NOT NULL UNIQUE,
     envelope TEXT NOT NULL,
     received_at TEXT NOT NULL,
     handled_at TEXT,
     handled_by INTEGER
   )`,
  `CREATE TABLE IF NOT EXISTS session_patterns (
     pid INTEGER NOT NULL,
     pattern TEXT NOT NULL,
     saved_at TEXT NOT NULL,
     orphaned_at TEXT,
     PRIMARY KEY (pid, pattern)
   )`,
  // Handled marks move to one row per (session, event). The acker of each existing mark
  // keeps it as its keyless session; the machine-global columns go.
  `CREATE TABLE handled (
     pid INTEGER NOT NULL,
     session_key TEXT NOT NULL,
     seq INTEGER NOT NULL,
     handled_at TEXT NOT NULL,
     orphaned_at TEXT,
     PRIMARY KEY (pid, session_key, seq)
   );
   INSERT INTO handled (pid, session_key, seq, handled_at)
     SELECT handled_by, '', seq, handled_at FROM events WHERE handled_at IS NOT NULL AND handled_by IS NOT NULL;
   ALTER TABLE events DROP COLUMN handled_at;
   ALTER TABLE events DROP COLUMN handled_by;`,
  // Patterns are kept per (pid, session_key); every existing row is a keyless session's.
  `CREATE TABLE session_patterns_v2 (
     pid INTEGER NOT NULL,
     session_key TEXT NOT NULL,
     pattern TEXT NOT NULL,
     saved_at TEXT NOT NULL,
     orphaned_at TEXT,
     PRIMARY KEY (pid, session_key, pattern)
   );
   INSERT INTO session_patterns_v2 (pid, session_key, pattern, saved_at, orphaned_at)
     SELECT pid, '', pattern, saved_at, orphaned_at FROM session_patterns ORDER BY rowid;
   DROP TABLE session_patterns;
   ALTER TABLE session_patterns_v2 RENAME TO session_patterns;`,
  // Subjects indexed for pattern queries, received_at for the age prune; existing rows backfilled.
  `CREATE TABLE event_subjects (
     subject TEXT NOT NULL,
     seq INTEGER NOT NULL,
     PRIMARY KEY (subject, seq)
   ) WITHOUT ROWID;
   CREATE INDEX event_subjects_seq ON event_subjects (seq);
   CREATE INDEX events_received_at ON events (received_at);
   INSERT OR IGNORE INTO event_subjects (subject, seq)
     SELECT j.value, e.seq FROM events e, json_each(e.envelope, '$.subjects') j WHERE json_valid(e.envelope);`,
];

/**
 * Created idempotently on every open, outside `MIGRATIONS`: a migration would raise `meta.schema`, and
 * an eris without this table would then refuse the store as `bus-store-version`, so a revert of the
 * change could not run against a store this one opened.
 */
const SKIPPED_TABLE = `CREATE TABLE IF NOT EXISTS skipped (
  seq INTEGER PRIMARY KEY,
  reason TEXT NOT NULL,
  skipped_at TEXT NOT NULL
)`;

/** The channel binding and frame tables, created idempotently outside `MIGRATIONS` for the same reason as `skipped`. */
const CHANNEL_TABLES = [
  `CREATE TABLE IF NOT EXISTS channel_bindings (
     session_id TEXT PRIMARY KEY,
     attach TEXT NOT NULL,
     cwd TEXT,
     patterns TEXT NOT NULL DEFAULT '[]',
     seen_at TEXT NOT NULL
   )`,
  `CREATE TABLE IF NOT EXISTS channel_frames (
     session_id TEXT NOT NULL,
     c_seq INTEGER NOT NULL,
     frame TEXT NOT NULL,
     wakes INTEGER NOT NULL,
     received_at TEXT NOT NULL,
     surfaced_at TEXT,
     handled_at TEXT,
     PRIMARY KEY (session_id, c_seq)
   )`,
  "CREATE INDEX IF NOT EXISTS channel_frames_received_at ON channel_frames (received_at)",
];

const SYNC_TABLES = [
  `CREATE TABLE IF NOT EXISTS session_sync (
     session_id TEXT PRIMARY KEY,
     state TEXT NOT NULL DEFAULT 'local',
     driven INTEGER NOT NULL DEFAULT 0,
     filter TEXT
   )`,
  `CREATE TABLE IF NOT EXISTS hub_patterns (
     session_id TEXT NOT NULL,
     pattern TEXT NOT NULL,
     from_seq INTEGER NOT NULL,
     PRIMARY KEY (session_id, pattern)
   )`,
  `CREATE TABLE IF NOT EXISTS hub_settled (
     session_id TEXT NOT NULL,
     seq INTEGER NOT NULL,
     PRIMARY KEY (session_id, seq)
   ) WITHOUT ROWID`,
  "CREATE INDEX IF NOT EXISTS hub_settled_seq ON hub_settled (seq)",
];

/** Which events a bound channel session was shown by `pending --new`; created idempotently outside `MIGRATIONS` for the same reason as `skipped`. */
const EVENT_SHOWN_TABLES = [
  `CREATE TABLE IF NOT EXISTS event_shown (
     session_id TEXT NOT NULL,
     seq INTEGER NOT NULL,
     PRIMARY KEY (session_id, seq)
   ) WITHOUT ROWID`,
  "CREATE INDEX IF NOT EXISTS event_shown_seq ON event_shown (seq)",
];

/** Columns added to `channel_bindings`, each by a guarded `ALTER TABLE` outside `MIGRATIONS` for the same reason as `skipped`. */
const CHANNEL_BINDING_COLUMNS = [
  ["pid", "INTEGER"],
  ["last_active_at", "TEXT"],
] as const;

/** Add each `CHANNEL_BINDING_COLUMNS` column `channel_bindings` lacks; a store that has them is untouched. */
function addChannelBindingColumns(db: Database): void {
  const have = new Set(db.query<{ name: string }, []>("PRAGMA table_info(channel_bindings)").all().map((c) => c.name));
  for (const [name, type] of CHANNEL_BINDING_COLUMNS) if (!have.has(name)) db.run(`ALTER TABLE channel_bindings ADD COLUMN ${name} ${type}`);
}

/** The bound just above every string a prefix starts: SQLite compares text bytewise (BINARY). */
const PREFIX_END = "\u{10FFFF}";

/** The `event_subjects` condition selecting `patterns`, and its parameters in order. */
function subjectFilter(patterns: readonly SubjectPattern[]): { readonly sql: string; readonly params: string[] } {
  const params: string[] = [];
  const terms = patterns.map((p) => {
    if (p.kind === "exact") {
      params.push(p.subject);
      return "s.subject = ?";
    }
    params.push(p.prefix, `${p.prefix}${PREFIX_END}`);
    return "(s.subject >= ? AND s.subject < ?)";
  });
  return { sql: terms.join(" OR "), params };
}

/** A session's key as SQL holds it: `''` for the keyless session. */
const sqlKey = (session: SessionRef): string => session.key ?? "";

const decodeEnvelope = Schema.decodeUnknownResult(BusEnvelope);
const decodeMachineId = Schema.decodeUnknownResult(BusMachineId);
const decodeChannelFrame = Schema.decodeUnknownResult(LocalChannelFrame);

/** Parse stored JSON text, or undefined when it is not JSON. */
function parseJsonText(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** A stored attach, or null when it is not a `session_attach` frame for `session`. */
function decodeStoredAttach(text: string, session: string): ChannelAttach | null {
  const decoded = decodeBusClientFrameV3(parseJsonText(text));
  if (Result.isFailure(decoded) || decoded.success.t !== "session_attach" || decoded.success.session !== session) return null;
  return decoded.success;
}

/** A stored channel frame, or null when it does not decode. */
function decodeStoredFrame(text: string): LocalChannelFrame | null {
  const decoded = decodeChannelFrame(parseJsonText(text));
  return Result.isFailure(decoded) ? null : decoded.success;
}

/** A stored pattern list: the strings in a JSON array, else none. */
function decodeStoredPatterns(text: string): string[] {
  const raw = parseJsonText(text);
  return Array.isArray(raw) ? raw.filter((p): p is string => typeof p === "string") : [];
}

/** A stored envelope, or null when it is not JSON or not an envelope this eris can read. */
function decodeStored(text: string): BusEnvelope | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  const decoded = decodeEnvelope(parsed);
  return Result.isFailure(decoded) ? null : decoded.success;
}

/**
 * Run `body` in a transaction that takes the write lock first. A deferred one that reads before it
 * writes fails at once, whatever the busy timeout, when another connection commits in between, and
 * two daemons hold this file during a handover.
 */
const writing = <T>(db: Database, body: () => T): T => db.transaction(body).immediate();

/**
 * Apply the migrations `meta.schema` has not counted. A mark past what this eris knows (a
 * downgrade), or one that is not a count, is refused `bus-store-version`.
 */
// 0600 file, WAL, versioned migrations
function migrate(db: Database, path: string): void {
  db.run("CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL)");
  const row = db.query<{ v: string }, [string]>("SELECT v FROM meta WHERE k = ?").get("schema");
  const applied = row === null ? 0 : Number(row.v);
  if (!Number.isSafeInteger(applied) || applied < 0 || applied > MIGRATIONS.length) {
    throw ErisError.precondition("bus-store-version", {
      what: `${path} has schema ${row?.v ?? "unknown"}; this eris knows ${MIGRATIONS.length}: a newer eris wrote it`,
      fix: `Upgrade eris (./install.sh), or move ${path} aside to start a fresh store.`,
      docs: "docs/ERRORS.md#bus-store-version",
    });
  }
  writing(db, () => {
    for (const sql of MIGRATIONS.slice(applied)) db.run(sql);
    db.run(SKIPPED_TABLE);
    for (const sql of [...CHANNEL_TABLES, ...SYNC_TABLES, ...EVENT_SHOWN_TABLES]) db.run(sql);
    addChannelBindingColumns(db);
    db.run("INSERT INTO meta (k, v) VALUES ('schema', ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v", [
      String(MIGRATIONS.length),
    ]);
  });
}

// 0600 file, WAL, versioned migrations
export function openBusStore(path: string, options: OpenBusStoreOptions = {}): BusStore {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  closeSync(openSync(path, "a", 0o600));
  chmodSync(path, 0o600);
  const db = new Database(path, { create: true, strict: true });
  // First, so that every later statement waits for a lock another daemon holds.
  db.run("PRAGMA busy_timeout = 2000");
  db.run("PRAGMA journal_mode = WAL");
  try {
    migrate(db, path);
  } catch (err) {
    db.close();
    throw err;
  }

  const now = options.now ?? (() => new Date());
  const getMeta = db.query<{ v: string }, [string]>("SELECT v FROM meta WHERE k = ?");
  const dropMeta = db.query<null, [string]>("DELETE FROM meta WHERE k = ?");
  const putMeta = db.query<null, [string, string]>(
    "INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v",
  );
  const insertEvent = db.query<null, [number, string, string, string]>(
    "INSERT OR IGNORE INTO events (seq, delivery_id, envelope, received_at) VALUES (?, ?, ?, ?)",
  );
  const markEvent = db.query<null, [number, string, string, number]>(
    "INSERT OR IGNORE INTO handled (pid, session_key, seq, handled_at) SELECT ?, ?, seq, ? FROM events WHERE seq = ?",
  );
  const eventExists = db.query<{ seq: number }, [number]>("SELECT seq FROM events WHERE seq = ?");
  const insertSubject = db.query<null, [string, number]>("INSERT OR IGNORE INTO event_subjects (subject, seq) VALUES (?, ?)");
  /** One statement over every pattern: candidate seqs come from the subject index, never a scan. */
  const matching = (patterns: readonly SubjectPattern[], select: string, tail: string, shownTo?: string) => {
    const filter = subjectFilter(patterns);
    return {
      sql: `SELECT ${select} FROM events e
            WHERE e.seq IN (SELECT s.seq FROM event_subjects s WHERE ${filter.sql})
              AND NOT EXISTS (SELECT 1 FROM handled h WHERE h.pid = ? AND h.session_key = ? AND h.seq = e.seq)
              ${shownTo === undefined ? "" : "AND NOT EXISTS (SELECT 1 FROM event_shown x WHERE x.session_id = ? AND x.seq = e.seq)"}
            ${tail}`,
      params: filter.params,
    };
  };
  const putShown = db.query<null, [string, number]>("INSERT OR IGNORE INTO event_shown (session_id, seq) VALUES (?, ?)");
  const deleteShown = db.query<null, [string]>("DELETE FROM event_shown WHERE session_id = ?");
  const maxSeq = db.query<{ seq: number | null }, []>("SELECT MAX(seq) AS seq FROM events");
  const maxSeqBefore = db.query<{ seq: number | null }, [string]>("SELECT MAX(seq) AS seq FROM events WHERE received_at < ?");
  const maxSkippedSeq = db.query<{ seq: number | null }, []>("SELECT MAX(seq) AS seq FROM skipped");
  const maxSkippedBefore = db.query<{ seq: number | null }, [string]>("SELECT MAX(seq) AS seq FROM skipped WHERE skipped_at < ?");
  // A kept pattern selects a subject: equal, or `prefix*` starts it.
  const prunable = db.query<{ seq: number }, [number]>(
    `SELECT e.seq FROM events e WHERE e.seq <= ? AND NOT EXISTS (
       SELECT 1 FROM session_patterns p JOIN event_subjects s ON s.seq = e.seq
       WHERE (CASE WHEN substr(p.pattern, -1) = '*'
                THEN substr(s.subject, 1, length(p.pattern) - 1) = substr(p.pattern, 1, length(p.pattern) - 1)
                ELSE s.subject = p.pattern END)
         AND NOT EXISTS (SELECT 1 FROM handled h WHERE h.pid = p.pid AND h.session_key = p.session_key AND h.seq = e.seq))
     ORDER BY e.seq`,
  );
  const pruneRows = (["events", "event_subjects", "handled", "hub_settled", "event_shown"] as const).map((t) =>
    db.query<null, [string]>(`DELETE FROM ${t} WHERE seq IN (SELECT value FROM json_each(?))`),
  );
  const unindex = db.query<null, [number]>("DELETE FROM event_subjects WHERE seq = ?");
  const seqsAbove = db.query<{ seq: number }, [number, number]>(
    "SELECT seq FROM events WHERE seq > ? UNION SELECT seq FROM skipped WHERE seq > ? ORDER BY seq",
  );
  const seqsBetween = db.query<{ seq: number }, [number, number, number, number]>(
    "SELECT seq FROM events WHERE seq > ? AND seq <= ? UNION SELECT seq FROM skipped WHERE seq > ? AND seq <= ? ORDER BY seq",
  );
  const insertSkipped = db.query<null, [number, string, string]>("INSERT OR IGNORE INTO skipped (seq, reason, skipped_at) VALUES (?, ?, ?)");
  const pruneSkipped = db.query<null, [number]>("DELETE FROM skipped WHERE seq <= ?");
  const insertPattern = db.query<null, [number, string, string, string]>(
    "INSERT OR IGNORE INTO session_patterns (pid, session_key, pattern, saved_at) VALUES (?, ?, ?, ?)",
  );
  const deletePattern = db.query<null, [number, string, string]>(
    "DELETE FROM session_patterns WHERE pid = ? AND session_key = ? AND pattern = ?",
  );
  const deleteAllPatterns = db.query<null, [number, string]>(
    "DELETE FROM session_patterns WHERE pid = ? AND session_key = ?",
  );
  const patternsFor = db.query<{ pattern: string }, [number, string, string]>(
    "SELECT pattern FROM session_patterns WHERE pid = ? AND session_key = ? AND (orphaned_at IS NULL OR orphaned_at >= ?) ORDER BY saved_at, rowid",
  );
  // Every statement below runs over both session tables: patterns and handled marks share a lifecycle.
  const SESSION_TABLES = ["session_patterns", "handled"] as const;
  const orphanRows = SESSION_TABLES.map((t) => db.query<null, [string]>(`UPDATE ${t} SET orphaned_at = ? WHERE orphaned_at IS NULL`));
  const adoptRows = SESSION_TABLES.map((t) => db.query<null, [number, string]>(`UPDATE ${t} SET orphaned_at = NULL WHERE pid = ? AND session_key = ?`));
  const expireRows = SESSION_TABLES.map((t) => db.query<null, [string]>(`DELETE FROM ${t} WHERE orphaned_at < ?`));
  const deleteSession = SESSION_TABLES.map((t) => db.query<null, [number, string]>(`DELETE FROM ${t} WHERE pid = ? AND session_key = ?`));
  const orphanSessionRows = SESSION_TABLES.map((t) => db.query<null, [string, number, string]>(`UPDATE ${t} SET orphaned_at = ? WHERE pid = ? AND session_key = ? AND orphaned_at IS NULL`));
  // A key's orphaned rows under other PIDs move to the new PID; a row the new PID already holds is kept and the moved duplicate deleted.
  const moveKeyRows = SESSION_TABLES.map((t) =>
    db.query<null, [number, string, number, string]>(`UPDATE OR IGNORE ${t} SET pid = ?, orphaned_at = NULL WHERE session_key = ? AND pid <> ? AND orphaned_at >= ?`),
  );
  const dropMovedRows = SESSION_TABLES.map((t) => db.query<null, [string, number, string]>(`DELETE FROM ${t} WHERE session_key = ? AND pid <> ? AND orphaned_at >= ?`));
  const deletePid = SESSION_TABLES.map((t) => db.query<null, [number]>(`DELETE FROM ${t} WHERE pid = ? AND session_key = ''`));
  const storedKeyless = db.query<{ n: number }, [number, string, number, string]>(
    `SELECT (SELECT COUNT(*) FROM session_patterns WHERE pid = ? AND session_key = '' AND (orphaned_at IS NULL OR orphaned_at >= ?))
          + (SELECT COUNT(*) FROM handled WHERE pid = ? AND session_key = '' AND (orphaned_at IS NULL OR orphaned_at >= ?)) AS n`,
  );
  const storedKeyed = db.query<{ pid: number }, [string, string, string, string]>(
    `SELECT pid FROM (
       SELECT pid, saved_at AS at FROM session_patterns WHERE session_key = ? AND (orphaned_at IS NULL OR orphaned_at >= ?)
       UNION ALL SELECT pid, handled_at AS at FROM handled WHERE session_key = ? AND (orphaned_at IS NULL OR orphaned_at >= ?)
     ) ORDER BY at DESC LIMIT 1`,
  );
  const sessionPids = db.query<{ pid: number }, []>("SELECT pid FROM session_patterns WHERE session_key = '' UNION SELECT pid FROM handled WHERE session_key = ''");

  const mintMachineId = (): BusMachineId => {
    const minted = Result.getOrThrow(daemonMachineId(options.hostname ?? osHostname(), randomBytes(4).toString("hex")));
    putMeta.run("machine_id", minted);
    return minted;
  };

  const metaNumber = (key: string): number | null => {
    const row = getMeta.get(key);
    return row === null ? null : Number(row.v);
  };

  type BindingRow = { session_id: string; attach: string; cwd: string | null; patterns: string; seen_at: string; pid: number | null; last_active_at: string | null };
  const BINDING_COLUMNS = "session_id, attach, cwd, patterns, seen_at, pid, last_active_at";
  /** `last_active_at` moved to `?` unless it is already later (scalar `MAX` is null when the column is). */
  const LATER_ACTIVE = "COALESCE(MAX(last_active_at, ?), ?)";
  const upsertBinding = db.query<null, [string, string, string | null, string, number | null, string, string, string]>(
    `INSERT INTO channel_bindings (session_id, attach, cwd, seen_at, pid, last_active_at) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT (session_id) DO UPDATE SET attach = excluded.attach, cwd = COALESCE(excluded.cwd, cwd), seen_at = excluded.seen_at,
       pid = COALESCE(excluded.pid, pid), last_active_at = ${LATER_ACTIVE}`,
  );
  const touchBinding = db.query<null, [string, string, string]>(`UPDATE channel_bindings SET last_active_at = ${LATER_ACTIVE} WHERE session_id = ?`);
  const deleteBinding = db.query<null, [string]>("DELETE FROM channel_bindings WHERE session_id = ?");
  const deleteFrames = db.query<null, [string]>("DELETE FROM channel_frames WHERE session_id = ?");
  const getBinding = db.query<BindingRow, [string]>(`SELECT ${BINDING_COLUMNS} FROM channel_bindings WHERE session_id = ?`);
  const liveBindings = db.query<BindingRow, [string]>(
    `SELECT ${BINDING_COLUMNS} FROM channel_bindings WHERE seen_at >= ? ORDER BY seen_at, session_id`,
  );
  const putPatterns = db.query<null, [string, string]>("UPDATE channel_bindings SET patterns = ? WHERE session_id = ?");
  const insertFrame = db.query<null, [string, number, string, number, string]>(
    "INSERT OR IGNORE INTO channel_frames (session_id, c_seq, frame, wakes, received_at) VALUES (?, ?, ?, ?, ?)",
  );
  const FRAME_FILTERS: Record<ChannelPendingFilter, string> = {
    all: "",
    new: "AND surfaced_at IS NULL",
    wakes: "AND wakes = 1",
  };
  const pendingFrames = Object.fromEntries(
    (Object.keys(FRAME_FILTERS) as ChannelPendingFilter[]).map((f) => [
      f,
      {
        list: db.query<{ c_seq: number; frame: string }, [string, number]>(
          `SELECT c_seq, frame FROM channel_frames WHERE session_id = ? AND handled_at IS NULL ${FRAME_FILTERS[f]} ORDER BY c_seq DESC LIMIT ?`,
        ),
        count: db.query<{ n: number }, [string]>(`SELECT COUNT(*) AS n FROM channel_frames WHERE session_id = ? AND handled_at IS NULL ${FRAME_FILTERS[f]}`),
      },
    ]),
  ) as Record<ChannelPendingFilter, { list: ReturnType<typeof db.query<{ c_seq: number; frame: string }, [string, number]>>; count: ReturnType<typeof db.query<{ n: number }, [string]>> }>;
  const surface = db.query<null, [string, string, number]>(
    "UPDATE channel_frames SET surfaced_at = COALESCE(surfaced_at, ?) WHERE session_id = ? AND c_seq = ?",
  );
  const frameHandled = db.query<{ handled_at: string | null }, [string, number]>("SELECT handled_at FROM channel_frames WHERE session_id = ? AND c_seq = ?");
  const handleFrame = db.query<null, [string, string, number]>(
    "UPDATE channel_frames SET handled_at = COALESCE(handled_at, ?) WHERE session_id = ? AND c_seq = ?",
  );
  const newestWakeQuery = db.query<{ c_seq: number | null }, [string]>(
    "SELECT MAX(c_seq) AS c_seq FROM channel_frames WHERE session_id = ? AND wakes = 1 AND handled_at IS NULL",
  );
  const staleBindings = db.query<{ session_id: string }, [string]>(`DELETE FROM channel_bindings WHERE seen_at < ?
     AND session_id NOT IN (SELECT session_id FROM session_sync WHERE state <> 'local') RETURNING session_id`);
  const staleFrames = db.query<null, [string]>("DELETE FROM channel_frames WHERE received_at < ?");
  type SyncRow = { state: string; driven: number; filter: string | null };
  const getSync = db.query<SyncRow, [string]>("SELECT state, driven, filter FROM session_sync WHERE session_id = ?");
  const putSync = db.query<null, [string, string, number, string | null]>(
    `INSERT INTO session_sync (session_id, state, driven, filter) VALUES (?, ?, ?, ?)
     ON CONFLICT (session_id) DO UPDATE SET state = excluded.state, driven = excluded.driven, filter = excluded.filter`,
  );
  const handoffRows = db.query<{ session_id: string; state: string }, []>("SELECT session_id, state FROM session_sync WHERE state <> 'local' ORDER BY session_id");
  const drivenRows = db.query<{ session_id: string }, []>("SELECT session_id FROM session_sync WHERE driven = 1 ORDER BY session_id");
  const hubPatternRows = db.query<{ pattern: string; from_seq: number }, [string]>("SELECT pattern, from_seq FROM hub_patterns WHERE session_id = ? ORDER BY rowid");
  const putHubPattern = db.query<null, [string, string, number]>("INSERT OR IGNORE INTO hub_patterns (session_id, pattern, from_seq) VALUES (?, ?, ?)");
  const deleteHubPattern = db.query<null, [string, string]>("DELETE FROM hub_patterns WHERE session_id = ? AND pattern = ?");
  const putSettled = db.query<null, [string, number]>("INSERT OR IGNORE INTO hub_settled (session_id, seq) VALUES (?, ?)");
  const deleteSettled = db.query<null, [string, number]>("DELETE FROM hub_settled WHERE session_id = ? AND seq = ?");
  const unmark = db.query<null, [number, string, number]>("DELETE FROM handled WHERE pid = ? AND session_key = ? AND seq = ?");
  const isMarked = db.query<{ seq: number }, [number, string, number]>("SELECT seq FROM handled WHERE pid = ? AND session_key = ? AND seq = ?");
  const unshown = db.query<{ frame: string }, [string]>(
    "SELECT frame FROM channel_frames WHERE session_id = ? AND handled_at IS NULL AND surfaced_at IS NULL ORDER BY c_seq",
  );
  const unshownWakesBySession = db.query<{ session_id: string; n: number }, []>(
    "SELECT session_id, COUNT(*) AS n FROM channel_frames WHERE wakes = 1 AND surfaced_at IS NULL AND handled_at IS NULL GROUP BY session_id",
  );
  const deleteUnhandled = db.query<null, [string]>("DELETE FROM channel_frames WHERE session_id = ? AND handled_at IS NULL");
  const ackableFrame = db.query<{ c_seq: number | null }, [string, string]>(
    `SELECT MAX(c_seq) AS c_seq FROM channel_frames WHERE session_id = ? AND handled_at IS NOT NULL
     AND c_seq < COALESCE((SELECT MIN(c_seq) FROM channel_frames WHERE session_id = ? AND handled_at IS NULL), 9007199254740991)`,
  );
  const stateOf = (raw: string): HandoffState => (raw === "paused" || raw === "away" ? raw : "local");
  const readSync = (session: string): SessionSync => {
    const row = getSync.get(session);
    return row === null ? { state: "local", driven: false, filter: null } : { state: stateOf(row.state), driven: row.driven === 1, filter: row.filter };
  };
  const bindingOf = (row: BindingRow | null): ChannelBinding | null => {
    if (row === null) return null;
    const attach = decodeStoredAttach(row.attach, row.session_id);
    if (attach === null) return null;
    const pid = Number.isSafeInteger(row.pid) && (row.pid ?? 0) > 0 ? row.pid : null;
    return { attach, cwd: row.cwd, patterns: decodeStoredPatterns(row.patterns), seenAt: row.seen_at, pid, lastActiveAt: row.last_active_at };
  };

  return {
    sessionSync: readSync,

    setSessionSync(session, change) {
      writing(db, () => {
        const next = { ...readSync(session), ...change };
        putSync.run(session, next.state, next.driven ? 1 : 0, next.filter);
      });
    },

    handoffs() {
      return handoffRows.all().flatMap((row) => {
        const state = stateOf(row.state);
        return state === "local" ? [] : [{ session: row.session_id, state }];
      });
    },

    drivenSessions() {
      return drivenRows.all().map((row) => row.session_id);
    },

    hubPatterns(session) {
      return new Map(hubPatternRows.all(session).map((row) => [row.pattern, row.from_seq]));
    },

    saveHubPatterns(session, patterns, from) {
      writing(db, () => patterns.forEach((pattern) => putHubPattern.run(session, pattern, from)));
    },

    dropHubPatterns(session, patterns) {
      writing(db, () => patterns.forEach((pattern) => deleteHubPattern.run(session, pattern)));
    },

    settleByHub(session, ref, seqs) {
      writing(db, () => {
        const stamp = now().toISOString();
        for (const seq of seqs) if (markEvent.run(ref.pid, sqlKey(ref), stamp, seq).changes === 1) putSettled.run(session, seq);
      });
    },

    reopen(session, ref, seq) {
      return writing(db, () => {
        if (deleteSettled.run(session, seq).changes === 0) return false;
        unmark.run(ref.pid, sqlKey(ref), seq);
        return true;
      });
    },

    isHandled(seq, ref) {
      return isMarked.get(ref.pid, sqlKey(ref), seq) !== null;
    },

    hasEvent(seq) {
      return eventExists.get(seq) !== null;
    },

    newestSeq() {
      return maxSeq.get()?.seq ?? 0;
    },

    unshownFrames(session) {
      return unshown.all(session).flatMap((row) => decodeStoredFrame(row.frame) ?? []);
    },

    unshownWakeCounts() {
      return new Map(unshownWakesBySession.all().map((row) => [row.session_id, row.n]));
    },

    dropUnhandledFrames(session) {
      deleteUnhandled.run(session);
    },

    channelAckable(session) {
      return ackableFrame.get(session, session)?.c_seq ?? null;
    },

    bindChannel(attach, cwd, at, pid) {
      const { last_active_at: _activity, ...stored } = attach;
      upsertBinding.run(attach.session, JSON.stringify(stored), cwd, at, pid, at, at, at);
    },

    touchChannel(session, at) {
      touchBinding.run(at, at, session);
    },

    dropChannelBinding(session) {
      writing(db, () => {
        deleteBinding.run(session);
        deleteFrames.run(session);
        deleteShown.run(session);
      });
    },

    channelBinding(session) {
      return bindingOf(getBinding.get(session));
    },

    channelBindings(notBefore) {
      return liveBindings.all(notBefore).flatMap((row) => {
        const b = bindingOf(row);
        return b === null ? [] : [b];
      });
    },

    setChannelPatterns(session, patterns) {
      putPatterns.run(JSON.stringify(patterns), session);
    },

    insertChannelFrame(frame, at) {
      const wakes = frame.message.delivery === "queue" || frame.message.delivery === "steer" ? 1 : 0;
      return { inserted: insertFrame.run(frame.session, frame.c_seq, JSON.stringify(frame), wakes, at).changes > 0 };
    },

    channelPending(session, filter, limit, at) {
      return writing(db, () => {
        const q = pendingFrames[filter];
        const rows = q.list.all(session, limit).reverse();
        const total = q.count.get(session)?.n ?? 0;
        if (filter === "new") for (const row of rows) surface.run(at, session, row.c_seq);
        const frames = rows.flatMap((row) => {
          const f = decodeStoredFrame(row.frame);
          return f === null ? [] : [f];
        });
        return { frames, total };
      });
    },

    markChannelSurfaced(session, cSeq, at) {
      surface.run(at, session, cSeq);
    },

    markChannelHandled(session, cSeq, at) {
      return writing(db, (): "handled" | "already" | "unknown" => {
        const row = frameHandled.get(session, cSeq);
        if (row === null) return "unknown";
        if (row.handled_at !== null) return "already";
        handleFrame.run(at, session, cSeq);
        return "handled";
      });
    },

    newestWake(session) {
      return newestWakeQuery.get(session)?.c_seq ?? null;
    },

    expireChannel(before) {
      return writing(db, () => {
        const gone = staleBindings.all(before).map((r) => r.session_id);
        staleFrames.run(before);
        for (const session of gone) deleteShown.run(session);
        return gone;
      });
    },

    insert(seq, envelope) {
      return writing(db, () => {
        const { changes } = insertEvent.run(seq, envelope.delivery_id, JSON.stringify(envelope), now().toISOString());
        if (changes !== 1) return { inserted: false };
        for (const subject of envelope.subjects) insertSubject.run(subject, seq);
        return { inserted: true };
      });
    },

    markHandled(seq, session) {
      if (markEvent.run(session.pid, sqlKey(session), now().toISOString(), seq).changes === 1) return "handled";
      return eventExists.get(seq) === null ? "unknown" : "already";
    },

    markHandledMany(seqs, session) {
      if (seqs.length === 0) return 0;
      return writing(db, () => {
        const stamp = now().toISOString();
        let marked = 0;
        for (const seq of seqs) marked += markEvent.run(session.pid, sqlKey(session), stamp, seq).changes;
        return marked;
      });
    },

    storedSession(ancestry, key, notBefore) {
      if (key !== null) {
        const row = storedKeyed.get(key, notBefore, key, notBefore);
        return row === null ? null : { pid: row.pid, key };
      }
      for (const pid of ancestry) {
        if ((storedKeyless.get(pid, notBefore, pid, notBefore)?.n ?? 0) > 0) return { pid, key: null };
      }
      return null;
    },

    unhandledMatching(patterns, limit, session, shownTo) {
      if (limit < 1 || patterns.length === 0) return [];
      const q = matching(patterns, "e.seq, e.envelope", "ORDER BY e.seq DESC LIMIT ?", shownTo);
      const bound = shownTo === undefined ? [] : [shownTo];
      const page = db.query<{ seq: number; envelope: string }, (string | number)[]>(q.sql);
      // Each pass that meets an undecodable row unindexes it, so the loop ends.
      for (;;) {
        const newest: StoredEvent[] = [];
        let undecodable = 0;
        for (const row of page.all(...q.params, session.pid, sqlKey(session), ...bound, limit)) {
          const envelope = decodeStored(row.envelope);
          if (envelope === null) {
            unindex.run(row.seq);
            undecodable++;
            continue;
          }
          if (!patterns.some((pattern) => envelope.subjects.some((subject) => matchSubject(pattern, subject)))) continue;
          newest.push({ seq: row.seq, envelope });
        }
        if (undecodable === 0) return newest.reverse();
      }
    },

    countUnhandled(patterns, session, shownTo) {
      if (patterns.length === 0) return 0;
      const q = matching(patterns, "COUNT(*) AS n", "", shownTo);
      return db.query<{ n: number }, (string | number)[]>(q.sql).get(...q.params, session.pid, sqlKey(session), ...(shownTo === undefined ? [] : [shownTo]))?.n ?? 0;
    },

    markShown(shownTo, seqs) {
      writing(db, () => {
        for (const seq of seqs) putShown.run(shownTo, seq);
      });
    },

    oldestUnhandledAt(patterns, session) {
      if (patterns.length === 0) return null;
      const q = matching(patterns, "MIN(e.received_at) AS at", "");
      return db.query<{ at: string | null }, (string | number)[]>(q.sql).get(...q.params, session.pid, sqlKey(session))?.at ?? null;
    },

    prune({ upTo, keep, before }) {
      const eventNewest = maxSeq.get()?.seq ?? null;
      const skippedNewest = maxSkippedSeq.get()?.seq ?? null;
      const newest = eventNewest === null ? skippedNewest : skippedNewest === null ? eventNewest : Math.max(eventNewest, skippedNewest);
      if (newest === null) return [];
      const aged = Math.max(maxSeqBefore.get(before)?.seq ?? 0, maxSkippedBefore.get(before)?.seq ?? 0);
      const cut = Math.min(upTo, Math.max(newest - keep, aged));
      if (cut < 1) return [];
      return writing(db, () => {
        pruneSkipped.run(cut);
        if (eventNewest === null) return [];
        const gone = prunable.all(cut).map((row) => row.seq);
        if (gone.length > 0) {
          const list = JSON.stringify(gone);
          pruneRows.forEach((q) => q.run(list));
        }
        return gone;
      });
    },

    skip(seq, reason) {
      insertSkipped.run(seq, reason, now().toISOString());
    },

    missingBetween(after, through) {
      if (after >= through) return [];
      const present = new Set<number>();
      for (const row of seqsBetween.iterate(after, through, after, through)) present.add(row.seq);
      const missing: number[] = [];
      for (let seq = after + 1; seq <= through; seq++) if (!present.has(seq)) missing.push(seq);
      return missing;
    },

    ackable(cursor) {
      let prefix = cursor;
      for (const row of seqsAbove.iterate(cursor, cursor)) {
        if (row.seq !== prefix + 1) break;
        prefix = row.seq;
      }
      return prefix;
    },

    machineId() {
      const stored = getMeta.get("machine_id");
      if (stored !== null) {
        const decoded = decodeMachineId(stored.v);
        if (Result.isFailure(decoded)) {
          throw ErisError.precondition("bus-store-corrupt", {
            what: `${path} meta.machine_id is not a bus machine id`,
            fix: `Move ${path} aside to start a fresh store, which mints a new machine id.`,
            docs: "docs/ERRORS.md#bus-store-corrupt",
          });
        }
        return decoded.success;
      }
      return mintMachineId();
    },

    claimMachineId(device, fresh) {
      const current = this.machineId();
      const bound = getMeta.get("machine_device")?.v ?? null;
      const replace = fresh || (device !== null && bound !== null && bound !== device);
      if (replace) for (const row of liveBindings.all("")) this.dropChannelBinding(row.session_id);
      return writing(db, () => {
        if (device !== null && bound !== device) {
          putMeta.run("machine_device", device);
          if (bound !== null) dropMeta.run("max_sessions");
        }
        return replace ? { id: mintMachineId(), replaced: current } : { id: current, replaced: null };
      });
    },

    claimMaxSessions(asked) {
      if (asked !== undefined) putMeta.run("max_sessions", String(asked));
      const stored = Number(getMeta.get("max_sessions")?.v);
      return Number.isInteger(stored) && stored >= 1 && stored <= SESSIONS_CEILING ? stored : null;
    },

    setHubPosition(cursor, head) {
      writing(db, () => {
        putMeta.run("hub_cursor", String(cursor));
        if (head !== undefined) putMeta.run("seq_head", String(head));
      });
    },

    hubPosition() {
      return { cursor: metaNumber("hub_cursor"), head: metaNumber("seq_head") };
    },

    savePattern(session, pattern) {
      insertPattern.run(session.pid, sqlKey(session), pattern, now().toISOString());
    },

    savePatternFromNow(session, written, pattern) {
      writing(db, () => {
        insertPattern.run(session.pid, sqlKey(session), written, now().toISOString());
        const stamp = now().toISOString();
        for (const event of this.unhandledMatching([pattern], Number.MAX_SAFE_INTEGER, session)) {
          markEvent.run(session.pid, sqlKey(session), stamp, event.seq);
        }
      });
    },

    removePattern(session, pattern) {
      return deletePattern.run(session.pid, sqlKey(session), pattern).changes > 0;
    },

    clearPatterns(session) {
      deleteAllPatterns.run(session.pid, sqlKey(session));
    },

    patternsOf(session, notBefore) {
      return patternsFor.all(session.pid, sqlKey(session), notBefore).map((row) => row.pattern);
    },

    orphanAll(at) {
      writing(db, () => orphanRows.forEach((q) => q.run(at)));
    },

    adopt(session) {
      writing(db, () => adoptRows.forEach((q) => q.run(session.pid, sqlKey(session))));
    },

    orphanSession(session, at) {
      writing(db, () => orphanSessionRows.forEach((q) => q.run(at, session.pid, sqlKey(session))));
    },

    adoptKey(session, notBefore) {
      if (session.key === null) return;
      const key = session.key;
      writing(db, () => {
        moveKeyRows.forEach((q) => q.run(session.pid, key, session.pid, notBefore));
        dropMovedRows.forEach((q) => q.run(key, session.pid, notBefore));
      });
    },

    expireOrphans(before) {
      return writing(db, () => expireRows.reduce((count, q) => count + q.run(before).changes, 0));
    },

    dropSession(session) {
      writing(db, () => deleteSession.forEach((q) => q.run(session.pid, sqlKey(session))));
    },

    pruneDead(isAlive) {
      const gone = sessionPids.all().map((row) => row.pid).filter((pid) => !isAlive(pid));
      if (gone.length > 0) writing(db, () => gone.forEach((pid) => deletePid.forEach((q) => q.run(pid))));
      return gone.length;
    },

    close() {
      db.close();
    },
  };
}
