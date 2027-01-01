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

import type { Socket } from "bun";
import { randomBytes } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import { ErisError, acquireDirLockSync, fn } from "@sibylline-labs/hera/cli";
import type { DirLockHandle } from "@sibylline-labs/hera/cli";
import type { BusEnvelope, SubjectPattern } from "eris/bus-contract";
import { accepts, formatTerm, parseTerm, passes, subjectPatternsOf, subscribed } from "./subscription-filter";
import type { SubscriptionTerm } from "./subscription-filter";
import type { BusMachineId } from "eris/bus-contract";
import { screenPublish } from "./direct";
import { connectHub } from "./hub";
import type { HubLink, RosterFrame } from "./hub";
import { LOCAL_LINE_MAX, PATTERNS_PER_SESSION_MAX, PENDING_MAX, decodeLocalRequest, encodeLocal, loginDigest } from "./local-wire";
import { keyField, sessionRefOf } from "./local-wire";
import type { LocalErrorCode, LocalReply, LocalRequest, LocalRoster, LocalStatus, SessionRef } from "./local-wire";
import { createBusLog, errorName, storeErrorCode } from "./log-events";
import { nodeRunner } from "../../src/cli/gateway";
import type { Runner } from "../../src/cli/gateway";
import { decodeBusClientFrameV3 } from "eris/bus-contract";
import type { BusChannelClientFrame } from "eris/bus-contract";
import { createSessionSync } from "./session-sync";
import type { SessionSync } from "./session-sync";
import { createClaudeWaker, decodeClaudeSessionId } from "./wake";
import type { ClaudeSessionId, ClaudeWaker } from "./wake";
import type { ChannelBindRequest, LocalChannelFrame } from "./local-wire";
import type { BusLog } from "./log-events";
import { lineReader, lineWriter } from "./ndjson";
import type { LineFeed, LineWriter } from "./ndjson";
import { openBusStore } from "./store";
import { CHANNEL_RETENTION_MS, EVENTS_KEEP, EVENTS_MAX_AGE_MS } from "./store";
import type { BusStore, ChannelAttach, ChannelBinding, OpenBusStoreOptions, StoredEvent } from "./store";

/** The longest unix socket path, in bytes (macOS `sun_path` is 104 with its NUL). */
export const SOCKET_PATH_MAX = 103;
/** The most stored unhandled events a new subscription is sent. */
export const CATCH_UP_MAX = 100;
/** The most bytes a session may leave unread before it is dropped. */
export const SESSION_BACKLOG_MAX = 1024 * 1024;

/** How long after a daemon starts a session's persisted patterns wait for it to re-attach. */
export const RESTORE_WINDOW_MS = 10 * 60_000;

/** The longest a newly stored contiguous seq waits for its hub ack. */
export const ACK_DEBOUNCE_MS = 1_000;
/** How many unacked contiguous seqs send the hub ack at once. */
export const ACK_DEBOUNCE_EVENTS = 10;

/** How many stored events between two retention prunes. */
export const PRUNE_EVERY = 256;

/** The least time between two hub re-attaches a session's local `channel_ack` causes (each one makes the hub push the org a roster). */
export const CHANNEL_TOUCH_RESEND_MS = 60_000;
/** How long after a local push connection closes to recheck whether its PID has finished exiting. */
export const CHANNEL_CLOSE_RECHECK_MS = 1_000;
/** How often to sweep for dead-PID and expired channel bindings while the hub stays open. */
export const CHANNEL_SWEEP_INTERVAL_MS = 30_000;

/** How long a hook-bound Claude session with no subscription may sit idle before its binding is pruned: a one-off (`claude -p`) never binds again, an interactive one binds on every prompt. */
export const ONEOFF_IDLE_MS = 30 * 60_000;

/** How long an idle hook binding that names a repo, issue or caller (a finished loop session) keeps its roster slot. */
export const IDENTIFIED_IDLE_MS = 2 * 60 * 60_000;

/** The most attaches an open sends at once after its first, and the gap before the next batch. */
export const ATTACH_BATCH = 16;
export const ATTACH_BATCH_MS = 50;
/** The longest an open waits for a roster after its first attach before it sends the rest. */
export const ATTACH_FIRST_WAIT_MS = 1_000;
/** The first and longest hold on `session_attach` after the hub answers one `bad_frame`; it doubles between them. */
export const ATTACH_BACKOFF_MS = 1_000;
export const ATTACH_BACKOFF_MAX_MS = 5 * 60_000;
/** How long after an attach a `bad_frame` is read as its answer. */
export const ATTACH_ANSWER_MS = 5_000;
/** How long a socket publish waits for its `published` before the caller is told to use HTTP. */
export const PUBLISH_ANSWER_MS = 5_000;

/** The identity a `session_attach` carries, which a bind that omits a field inherits from the live binding. */
const IDENTITY_FIELDS = ["agent", "repo", "issue", "lane", "caller_session"] as const;

/** How long a handing-over daemon holds its hub socket for the new daemon's connect to replace it. */
export const HANDOVER_DEADLINE_MS = 15_000;

export const LOCK_NAME = "bus.lock";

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
export function busPaths(dir: string): BusPaths {
  return { dir, db: join(dir, "bus.sqlite"), socket: join(dir, "bus.sock"), lock: join(dir, LOCK_NAME), log: join(dir, "bus.log") };
}

/** Which eris a daemon is, as `status` reports it. */
export interface BusIdentity {
  readonly version: string;
  /** The compiled binary's build id; null from a checkout. */
  readonly build: string | null;
  /** The binary (compiled) or the entry script (a checkout) this eris runs from. */
  readonly exe: string;
}

/** True while `pid` names a live process (signal 0; EPERM is alive). */
export function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * `bus run` as eris's argv puts it: the `bus` verb group, any flags (with their values) between
 * it and the verb, an optional `--` end-of-flags token, then `run` (`eris bus --output text -- run`).
 */
const BUS_RUN_RE = /(?:^|\s)bus(?:\s+--?[A-Za-z][\w-]*(?:=\S*)?(?:\s+(?!run(?:\s|$))[^-\s]\S*)?)*(?:\s+--)?\s+run(?:\s|$)/;

/** Whether a command line is an `eris bus run`. */
export function isBusRunCommand(command: string): boolean {
  return BUS_RUN_RE.test(command);
}

/**
 * What `ps` says `pid` runs: an `eris bus run`, something else, or `unknown` when `ps` is missing,
 * fails or prints nothing for a live PID. `-ww` keeps a long command line from being cut to the
 * terminal width.
 */
export function busRunState(pid: number): "bus" | "other" | "unknown" {
  let ps: ReturnType<typeof Bun.spawnSync>;
  try {
    ps = Bun.spawnSync(["ps", "-ww", "-o", "command=", "-p", String(pid)], { env: process.env, stdout: "pipe", stderr: "ignore" });
  } catch {
    return "unknown";
  }
  const command = ps.stdout?.toString().trim() ?? "";
  if (ps.exitCode !== 0 || command === "") return pidAlive(pid) ? "unknown" : "other";
  return isBusRunCommand(command) ? "bus" : "other";
}

/** True only when `ps` shows `pid` is an `eris bus run`: the one process a replace may signal. */
export function isBusRun(pid: number): boolean {
  return busRunState(pid) === "bus";
}

/** Whether a live PID named in `bus.lock` is a daemon whose lock must not be taken. */
export type BusHolderCheck = (pid: number) => boolean;

/** The lock directories this process holds through a live `takeLock` handle. */
const heldLocks = new Set<string>();

/**
 * The default holder check for `lockDir`: this process is a daemon there only while it holds the
 * lock; any other live PID is one unless `ps` shows it is certainly not `eris bus run`.
 */
export function lockDaemonCheck(lockDir: string): BusHolderCheck {
  const dir = resolve(lockDir);
  return (pid) => (pid === process.pid ? heldLocks.has(dir) : busRunState(pid) !== "other");
}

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
  readonly wake?: { readonly recheckMs?: number; readonly holdMaxMs?: number } | undefined;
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
  readonly retention?: { readonly keep?: number; readonly maxAgeMs?: number; readonly every?: number } | undefined;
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

/*
 * Who receives which event: the in-memory table of sessions attached to
 * `bus.sock`, and the pure delivery decision over it. `run` does the I/O; the table only decides,
 * so every rule here is testable without a socket.
 *
 * Invariants:
 *  - A session is keyed by its `SessionRef`, the PID it attached under and its key (`null` when
 *    keyless), and owned by one connection `C` (compared by identity); a connection owns at most
 *    one session. Re-attaching a ref replaces the connection and starts the session empty: the old
 *    connection's subscriptions die with it, and its late `detach` is a no-op. Refs that differ
 *    only in key are separate sessions.
 *  - A ref resolves by exact key: a keyless lookup never lands on a keyed session, nor the reverse.
 *    A keyed lookup whose ancestry misses lands on the key's sole session, never on one of several.
 *  - An event goes to a session at most once, whichever path (dispatch or catch-up) sends it, and
 *    never once it is handled.
 *  - At most `max` sessions and `PATTERNS_PER_SESSION_MAX` distinct patterns each.
 *  - A session's sent set holds only seqs some path could still offer it: an ack (the store then
 *    hides the seq from its catch-up) or a prune (the row is gone) removes the seq, so the set is
 *    bounded by the store's retained rows, not by the session's lifetime.
 */

/** The sessions a daemon holds when its store remembers no other limit. */
export const SESSIONS_MAX = 64;
export { PATTERNS_PER_SESSION_MAX };

export interface SessionTable<C> {
  /** Register `conn` as `ref`'s session; `replaced` is the connection it displaced, for the caller
   *  to close. `"full"` when a new ref would pass the table's `max`. */
  attach(ref: SessionRef, conn: C): { readonly replaced?: C } | "full";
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
  list(): { readonly pid: number; readonly key: string | null; readonly patterns: string[] }[];
  /** `ref`'s session acked `seq`: no path offers it again, so it leaves the sent set. */
  acked(ref: SessionRef, seq: number): void;
  /** The store pruned `seqs`: drop them from every session's sent set. */
  forget(seqs: readonly number[]): void;
  /** How many seqs `ref`'s session holds as sent; 0 for a ref with no session. */
  sentCount(ref: SessionRef): number;
}

/** A keyed session's key on a log line, as `session`: Hera redacts any `*_key` field. */
const logSession = (key: string | null | undefined): { readonly session?: string } => (key === null || key === undefined ? {} : { session: key });

/** A ref as a map key: unambiguous for any key, `null` included. */
const idOf = (ref: SessionRef): string => JSON.stringify([ref.pid, ref.key]);

interface Session<C> {
  readonly ref: SessionRef;
  readonly conn: C;
  /** Keyed by the term's canonical form, so a repeat subscribe is free. */
  readonly patterns: Map<string, SubscriptionTerm>;
  readonly sent: Set<number>;
}

/** A subscription term, or a bare subject pattern (a subject term). */
export type TermLike = SubscriptionTerm | SubjectPattern;

function termOf(like: TermLike): SubscriptionTerm {
  return like.kind === "exact" || like.kind === "prefix" ? { kind: "subject", pattern: like } : like;
}

function patternKey(like: TermLike): string {
  return formatTerm(termOf(like));
}

export function createSessionTable<C>(max: number = SESSIONS_MAX): SessionTable<C> {
  const sessions = new Map<string, Session<C>>();
  const idByConn = new Map<C, string>();

  const detach = (conn: C): void => {
    const id = idByConn.get(conn);
    if (id === undefined) return;
    idByConn.delete(conn);
    sessions.delete(id);
  };

  return {
    attach(ref, conn) {
      const id = idOf(ref);
      const previous = sessions.get(id);
      if (previous === undefined && sessions.size >= max) return "full";
      detach(conn);
      if (previous !== undefined) idByConn.delete(previous.conn);
      sessions.set(id, { ref: { pid: ref.pid, key: ref.key }, conn, patterns: new Map(), sent: new Set() });
      idByConn.set(conn, id);
      return previous === undefined || previous.conn === conn ? {} : { replaced: previous.conn };
    },

    detach,

    resolve(ancestry, key) {
      for (const pid of ancestry) {
        const session = sessions.get(idOf({ pid, key }));
        if (session !== undefined) return session.ref;
      }
      if (key === null) return null;
      let sole: SessionRef | null = null;
      for (const session of sessions.values()) {
        if (session.ref.key !== key) continue;
        if (sole !== null) return null;
        sole = session.ref;
      }
      return sole;
    },

    connectionOf(ref) {
      return sessions.get(idOf(ref))?.conn ?? null;
    },

    patternsOf(ref) {
      return subjectPatternsOf(sessions.get(idOf(ref))?.patterns.values() ?? []);
    },

    termsOf(ref) {
      return [...(sessions.get(idOf(ref))?.patterns.values() ?? [])];
    },

    canSubscribe(ref, pattern) {
      const session = sessions.get(idOf(ref));
      if (session === undefined) return "no_session";
      if (session.patterns.has(patternKey(pattern))) return "ok";
      if (session.patterns.size >= PATTERNS_PER_SESSION_MAX) return "full";
      return "ok";
    },

    subscribe(ref, pattern) {
      const session = sessions.get(idOf(ref));
      if (session === undefined) return "no_session";
      const key = patternKey(pattern);
      if (session.patterns.has(key)) return "ok";
      if (session.patterns.size >= PATTERNS_PER_SESSION_MAX) return "full";
      session.patterns.set(key, termOf(pattern));
      return "ok";
    },

    canUnwatch(ref, pattern) {
      const session = sessions.get(idOf(ref));
      if (session === undefined) return "no_session";
      return session.patterns.has(patternKey(pattern)) ? "ok" : "absent";
    },

    unwatch(ref, pattern) {
      const session = sessions.get(idOf(ref));
      if (session === undefined) return "no_session";
      return session.patterns.delete(patternKey(pattern)) ? "ok" : "absent";
    },

    unwatchAll(ref) {
      const session = sessions.get(idOf(ref));
      if (session === undefined) return "no_session";
      const removed = [...session.patterns.keys()];
      session.patterns.clear();
      return removed;
    },

    offer(ref, seq) {
      const session = sessions.get(idOf(ref));
      if (session === undefined || session.sent.has(seq)) return null;
      session.sent.add(seq);
      return session.conn;
    },

    keyed(key) {
      for (const session of sessions.values()) if (session.ref.key === key) return session.ref;
      return null;
    },

    dispatch(seq, envelope, handled, quiet) {
      if (handled) return [];
      const targets: C[] = [];
      for (const session of sessions.values()) {
        if (session.sent.has(seq) || quiet?.(session.ref) === true) continue;
        if (!accepts(session.patterns.values(), envelope)) continue;
        session.sent.add(seq);
        targets.push(session.conn);
      }
      return targets;
    },

    filteredOut(seq, envelope) {
      const refs: SessionRef[] = [];
      for (const session of sessions.values()) {
        if (session.sent.has(seq)) continue;
        if (subscribed(session.patterns.values(), envelope) && !passes(session.patterns.values(), envelope)) refs.push(session.ref);
      }
      return refs;
    },

    catchUp(ref, pattern, events) {
      const session = sessions.get(idOf(ref));
      if (session === undefined) return [];
      const subject: SubscriptionTerm = { kind: "subject", pattern };
      const due = events.filter((event) => !session.sent.has(event.seq) && subscribed([subject], event.envelope) && passes(session.patterns.values(), event.envelope));
      for (const event of due) session.sent.add(event.seq);
      return due;
    },

    list() {
      return [...sessions.values()].map((session) => ({ pid: session.ref.pid, key: session.ref.key, patterns: [...session.patterns.keys()] }));
    },

    acked(ref, seq) {
      sessions.get(idOf(ref))?.sent.delete(seq);
    },

    forget(seqs) {
      for (const session of sessions.values()) for (const seq of seqs) session.sent.delete(seq);
    },

    sentCount(ref) {
      return sessions.get(idOf(ref))?.sent.size ?? 0;
    },
  };
}

interface Conn {
  readonly socket: Socket<undefined>;
  readonly feed: LineFeed;
  readonly out: LineWriter;
  /** The session this connection last attached as. */
  session: SessionRef | null;
  closed: boolean;
}

interface LocalHandlers {
  readonly onLine: (conn: Conn, line: string) => void;
  readonly onOversize: (conn: Conn) => void;
  readonly onClose: (conn: Conn) => void;
}

/**
 * Bind a unix socket at `path` that never exists with wider bits than 0600: `bind` binds at a
 * staging path inside a fresh 0700 directory beside `path`, the socket is chmodded 0600 there, then
 * renamed into place. The process umask is never touched (it is process-wide, threads included).
 */
export function bindPrivate<T>(path: string, bind: (at: string) => T): T {
  const stage = join(dirname(path), ".s");
  rmSync(stage, { recursive: true, force: true });
  mkdirSync(stage, { mode: 0o700 });
  chmodSync(stage, 0o700);
  try {
    const at = join(stage, "b");
    const bound = bind(at);
    chmodSync(at, 0o600);
    renameSync(at, path);
    return bound;
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

// line-framed request/reply and push over a 0600 socket
function listenLocal(path: string, handlers: LocalHandlers): { stop(): void; drain(): void } {
  const conns = new Map<Socket<undefined>, Conn>();
  const listener = bindPrivate(path, (at) => Bun.listen({
    unix: at,
    socket: {
      open(socket) {
        const conn: Conn = {
          socket,
          feed: lineReader(LOCAL_LINE_MAX, (line) => {
            if (!conn.closed) handlers.onLine(conn, line);
          }),
          out: lineWriter(socket, SESSION_BACKLOG_MAX),
          session: null,
          closed: false,
        };
        conns.set(socket, conn);
      },
      data(socket, chunk) {
        const conn = conns.get(socket);
        if (conn !== undefined && conn.feed(chunk) === "oversize" && !conn.closed) handlers.onOversize(conn);
      },
      drain(socket) {
        conns.get(socket)?.out.drain();
      },
      close(socket) {
        const conn = conns.get(socket);
        if (conn === undefined) return;
        conns.delete(socket);
        conn.closed = true;
        handlers.onClose(conn);
      },
    },
  }));
  chmodSync(path, 0o600);
  return {
    stop() {
      listener.stop(true);
    },
    /** Stop accepting and end every connection gracefully, so a reply already written is flushed. */
    drain() {
      listener.stop(false);
      for (const conn of conns.values()) {
        if (conn.closed) continue;
        conn.closed = true;
        conn.socket.end();
      }
    },
  };
}

const alreadyRunning = (dir: string): ErisError =>
  ErisError.precondition("bus-already-running", {
    what: `eris bus run is already running for ${dir} (it holds ${join(dir, LOCK_NAME)})`,
    fix: "Use the running one (eris bus status), or replace it with this eris: eris bus run --replace --detach",
    docs: "docs/ERRORS.md#bus-already-running",
  });

const lockFailed = (dir: string): ErisError =>
  ErisError.precondition("bus-lock-failed", {
    what: `eris bus run could not create its lock in ${dir}`,
    fix: `Make ${dir} a directory you own and can write (ls -ld ${dir}), then run eris bus run again.`,
    docs: "docs/ERRORS.md#bus-lock-failed",
  });

function readLockPid(pidFile: string): number | null {
  try {
    const pid = Number(readFileSync(pidFile, "utf8").trim());
    return Number.isSafeInteger(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

/** The mutex a reclaim of a foreign `bus.lock` runs under; stale after its holder dies or this long. */
export const RECLAIM_LOCK_NAME = "bus.reclaim.lock";
const RECLAIM_LOCK_MAX_AGE_MS = 10_000;

/** The lock as judged: the PID its `pid` file names and the directory's inode. */
interface LockSnapshot {
  readonly pid: number | null;
  readonly ino: number;
}

function snapshotLock(lockDir: string): LockSnapshot | null {
  try {
    return { pid: readLockPid(join(lockDir, "pid")), ino: statSync(lockDir).ino };
  } catch {
    return null;
  }
}

/**
 * Move `lockDir` aside when it is still exactly `judged` (same inode, same PID), and put back
 * whatever was moved if it turns out not to be: a lock some contender published in between is
 * never taken from it. Runs only under `bus.reclaim.lock`.
 */
// reclaim a lock whose live holder fails a predicate, by compare-and-rename
function moveAsideIfSame(lockDir: string, judged: LockSnapshot): void {
  const now = snapshotLock(lockDir);
  if (now === null || now.ino !== judged.ino || now.pid !== judged.pid) return;
  const aside = `${lockDir}.foreign.${judged.pid}.${process.pid}.${randomBytes(4).toString("hex")}`;
  try {
    renameSync(lockDir, aside);
  } catch {
    return;
  }
  const moved = snapshotLock(aside);
  if (moved !== null && moved.ino === judged.ino) {
    rmSync(aside, { recursive: true, force: true });
    return;
  }
  try {
    renameSync(aside, lockDir);
  } catch {
    // The owner of the moved lock published it after the judged one died; a newer lock now stands.
    rmSync(aside, { recursive: true, force: true });
  }
}

/** Hera's acquire; a held lock is `null`, every other failure throws. */
function tryAcquire(dir: string, lockName: string, maxAgeMs: number): DirLockHandle | null {
  try {
    return acquireDirLockSync(dir, { lockName, maxAgeMs });
  } catch (err) {
    if (ErisError.is(err) && err.slug === "lock-held") return null;
    throw err;
  }
}

/**
 * Take `bus.lock`. When Hera refuses it, break it only if its live holder is not a daemon, under
 * `bus.reclaim.lock`, so contenders reclaim one at a time; a contender that finds the mutex held
 * is refused as if the lock were held.
 */
function acquireBusLock(dir: string, isBusHolder: BusHolderCheck): DirLockHandle | null {
  const lockDir = join(dir, LOCK_NAME);
  const first = tryAcquire(dir, LOCK_NAME, Number.MAX_SAFE_INTEGER);
  if (first !== null) return first;
  const breaker = tryAcquire(dir, RECLAIM_LOCK_NAME, RECLAIM_LOCK_MAX_AGE_MS);
  if (breaker === null) return null;
  try {
    const judged = snapshotLock(lockDir);
    if (judged !== null && judged.pid !== null && pidAlive(judged.pid)) {
      if (isBusHolder(judged.pid)) return null;
      moveAsideIfSame(lockDir, judged);
    }
    return tryAcquire(dir, LOCK_NAME, Number.MAX_SAFE_INTEGER);
  } finally {
    breaker.release();
  }
}

/** Take `bus.lock` in `dir`, creating `dir` 0700 when it is absent (never chmodding it otherwise). */
export function takeLock(dir: string, isBusHolder?: BusHolderCheck): Effect.Effect<DirLockHandle, ErisError> {
  return Effect.suspend(() => {
    try {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      const lockDir = resolve(dir, LOCK_NAME);
      const handle = acquireBusLock(dir, isBusHolder ?? lockDaemonCheck(lockDir));
      if (handle === null) return Effect.fail(alreadyRunning(dir));
      heldLocks.add(lockDir);
      return Effect.succeed({
        ...handle,
        release: () => {
          heldLocks.delete(lockDir);
          handle.release();
        },
      });
    } catch (err) {
      if (ErisError.is(err)) return Effect.fail(lockFailed(dir));
      // mkdir of ~/.eris itself: a file in its place (EEXIST, ENOTDIR) or a home we cannot write.
      const code = (err as NodeJS.ErrnoException).code;
      if (code === "EEXIST" || code === "ENOTDIR" || code === "EACCES" || code === "EPERM" || code === "EROFS") return Effect.fail(lockFailed(dir));
      return Effect.die(err);
    }
  });
}

function run(options: StartBusOptions, paths: BusPaths, lock: DirLockHandle): BusHandle {
  rmSync(paths.socket, { force: true });
  const store = (options.openStore ?? openBusStore)(paths.db, { hostname: options.hostname, now: options.now });
  let server: { stop(): void; drain(): void } | null = null;
  let clearChannelTimers = (): void => {};
  try {
    const { id: machineId, replaced } = store.claimMachineId(options.deviceId ?? null, options.newMachineId === true);
    const log: BusLog = createBusLog(options.stderr).child({ machine_id: machineId });
    if (replaced !== null) log.warn("bus.machine_rekeyed", { replaced, reason: options.newMachineId === true ? "asked" : "device" });
    const maxSessions = store.claimMaxSessions(options.maxSessions) ?? SESSIONS_MAX;
    const sessions: SessionTable<Conn> = createSessionTable<Conn>(maxSessions);
    const clock = options.now ?? (() => new Date());
    const startedAt = clock().toISOString();
    const restoreFrom = (): string => new Date(clock().getTime() - RESTORE_WINDOW_MS).toISOString();
    let stopped = false;
    let handingOver = false;
    const { promise: handedOver, resolve: handedOverResolve } = Promise.withResolvers<void>();
    const pruned = store.pruneDead(options.isAlive ?? pidAlive);
    if (pruned > 0) log.info("bus.sessions_pruned", { count: pruned });
    // Every row is a session no connection of this daemon owns yet: it has the restore window.
    store.orphanAll(startedAt);
    store.expireOrphans(restoreFrom());

    const endConn = (conn: Conn): void => {
      if (conn.closed) return;
      conn.closed = true;
      conn.socket.end();
    };
    const send = (conn: Conn, reply: LocalReply): void => {
      if (conn.closed) return;
      if (conn.out.write(encodeLocal(reply)) === "backlog") {
        log.warn("bus.session_dropped", { pid: conn.session?.pid ?? null, ...logSession(conn.session?.key), reason: "backlog" });
        endConn(conn);
      }
    };
    const refuse = (conn: Conn, code: LocalErrorCode): void => {
      log.warn("bus.request_refused", { reason: code });
      send(conn, { op: "error", code });
    };
    const push = (conn: Conn, seq: number, envelope: BusEnvelope): void => send(conn, { op: "event", id: seq, envelope });
    /** The stored events `pattern` selects that `ref`'s session has not handled or been sent and its filter passes, each marked sent. */
    const dueFor = (ref: SessionRef, pattern: SubjectPattern): StoredEvent[] =>
      sessions.connectionOf(ref) === null ? [] : sessions.catchUp(ref, pattern, store.unhandledMatching([pattern], CATCH_UP_MAX, ref));
    /** Push `events` to `ref`'s session connection. */
    const pushAll = (ref: SessionRef, events: readonly StoredEvent[]): void => {
      const target = sessions.connectionOf(ref);
      if (target !== null) for (const event of events) push(target, event.seq, event.envelope);
    };
    /** Send `ref`'s session every stored event `pattern` selects that it has not handled or been sent. */
    const catchUp = (ref: SessionRef, pattern: SubjectPattern): void => pushAll(ref, dueFor(ref, pattern));
    /**
     * Mark handled for `ref` every stored event its subjects select that its filter drops, so a
     * filtered event is never pushed, never pending and never holds the prune back; the count marked.
     */
    const sweep = (ref: SessionRef): number => {
      const terms = sessions.termsOf(ref);
      if (terms.every((term) => term.kind === "subject")) return 0;
      const dropped = store
        .unhandledMatching(subjectPatternsOf(terms), Number.MAX_SAFE_INTEGER, ref)
        .filter((event) => !passes(terms, event.envelope))
        .map((event) => event.seq);
      const marked = store.markHandledMany(dropped, ref);
      for (const seq of dropped) sessions.acked(ref, seq);
      return marked;
    };
    /** The session a verb names: the live one, else the one whose rows the store keeps, for a session-less ack or unwatch. */
    const targetOf = (ancestry: readonly number[], key: string | null): { readonly ref: SessionRef; readonly live: boolean } | null => {
      const live = sessions.resolve(ancestry, key);
      if (live !== null) return { ref: live, live: true };
      const stored = store.storedSession(ancestry, key, restoreFrom());
      return stored === null ? null : { ref: stored, live: false };
    };
    // The channel bindings: the store keeps them, the hub socket attaches them, and a bind
    // that named an attached local session pushes its frames to that session's connection.
    const channelSince = (): string => new Date(clock().getTime() - CHANNEL_RETENTION_MS).toISOString();
    const pushTargets = new Map<string, SessionRef>();
    /** The live local push connection currently serving `session`, or null. */
    const pushConnOf = (session: string): Conn | null => {
      const target = pushTargets.get(session);
      return target === undefined ? null : sessions.connectionOf(target);
    };
    const liveBinding = (session: string): ChannelBinding | null => {
      const b = store.channelBinding(session);
      return b !== null && b.seenAt >= channelSince() ? b : null;
    };
    // Whether the live hub connection's hub tracks activity: a `roster` on it carried `last_active_at`
    //. An older hub refuses that key on `session_attach`, so until then it is never sent.
    let hubTracksActivity = false;
    // When each session's local `channel_ack` last re-sent its attach, in ms; cleared on each hub open.
    const touchResentAt = new Map<string, number>();
    // Sessions whose attach went out on the live hub connection, and when the last one did.
    const attached = new Set<string>();
    let attachSentAt = 0;
    let lastAttach: { readonly session: string; readonly runtime: ChannelAttach["runtime"]; readonly alreadyListed: boolean } | null = null;
    // Sessions an open (or a retry) still has to attach, and the timer for the next batch.
    let wave: string[] = [];
    let waveTimer: ReturnType<typeof setTimeout> | null = null;
    let awaitingRoster = false;
    // The `bad_frame` hold: its timer while held, how many holds in a row, when the last one ended,
    // and the single unlisted session being probed before normal batching resumes.
    let attachHeld: ReturnType<typeof setTimeout> | null = null;
    let attachHolds = 0;
    let attachHoldEndedAt = 0;
    let attachProbing: string | null = null;
    // Socket publishes awaiting their answer, by id. `hubLacksAck` marks a connection whose hub refused
    // `ack` (`bad_frame` with no `ref`), so later publishes go straight to HTTP until the next open.
    const publishes = new Map<string, { readonly conn: Conn; readonly timer: ReturnType<typeof setTimeout> }>();
    let hubLacksAck = false;
    const ownLogin = loginDigest(options.login.url, options.login.token);
    /** Answer the publish waiting on `id`, if any: with the hub's confirmation, or `unsent`. */
    const settlePublish = (id: string, confirmed?: { readonly c_seq: number; readonly delivered: number }): boolean => {
      const waiting = publishes.get(id);
      if (waiting === undefined) return false;
      publishes.delete(id);
      clearTimeout(waiting.timer);
      send(waiting.conn, confirmed === undefined ? { op: "channel_publish_unsent", id } : { op: "channel_published", id, c_seq: confirmed.c_seq, delivered: confirmed.delivered });
      return true;
    };
    const settleAllPublishes = (): void => {
      for (const id of [...publishes.keys()]) settlePublish(id);
    };
    const clearWave = (): void => {
      if (waveTimer !== null) clearTimeout(waveTimer);
      waveTimer = null;
      awaitingRoster = false;
      attachProbing = null;
      wave = [];
    };
    // Sessions dropped here that the hub may still list. The hub keeps a closed socket's rows while another socket
    // of this machine is open, so a detach not sent, or lost with its socket, is sent again on each hub open until a roster shows the row gone.
    const detaching = new Set<string>();
    /** Detach a dropped session from the hub: now when the socket is open, and again on each open until it is confirmed. */
    const detachOnHub = (session: string): void => {
      detaching.add(session);
      attached.delete(session);
      hub.send({ t: "session_detach", session });
    };
    /** Send `binding`'s attach on the live hub socket, stamped with its activity when the hub tracks it; false when no socket is open or its session is paused or away. */
    const sendAttach = (binding: ChannelBinding): boolean => {
      detaching.delete(binding.attach.session);
      if (attachHeld !== null || !sync.attachable(binding.attach.session)) return false;
      if (!hub.send(hubTracksActivity && binding.lastActiveAt !== null ? { ...binding.attach, last_active_at: binding.lastActiveAt } : binding.attach)) return false;
      attached.add(binding.attach.session);
      attachSentAt = Date.now();
      lastAttach = {
        session: binding.attach.session,
        runtime: binding.attach.runtime,
        alreadyListed: roster?.sessions.some((s) => s.session === binding.attach.session) ?? false,
      };
      return true;
    };
    /** Attach `binding` on the live hub socket, then subscribe its patterns; a closed socket re-sends on its next open. */
    const attachOnHub = (binding: ChannelBinding): boolean => {
      if (!sendAttach(binding)) return false;
      if (binding.patterns.length > 0) hub.send({ t: "subscribe", session: binding.attach.session, patterns: [...binding.patterns] });
      sync.attached(binding.attach.session);
      return true;
    };
    /** Send the next `size` attaches of the wave (or one probe while recovering from `bad_frame`), then arm the timer for what is left. */
    const sendWave = (size: number, waitMs: number): void => {
      if (waveTimer !== null) clearTimeout(waveTimer);
      waveTimer = null;
      const step = attachHolds > 0 ? 1 : size;
      let sentProbe: string | null = null;
      for (const session of wave.splice(0, step)) {
        const binding = attached.has(session) ? null : store.channelBinding(session);
        if (binding !== null && attachOnHub(binding) && sentProbe === null) sentProbe = session;
      }
      if (attachHolds > 0 && sentProbe !== null) attachProbing = sentProbe;
      if (wave.length === 0) return;
      waveTimer = setTimeout(() => {
        awaitingRoster = false;
        guarded(undefined, () => sendWave(attachHolds > 0 ? 1 : ATTACH_BATCH, attachHolds > 0 ? ATTACH_FIRST_WAIT_MS : ATTACH_BATCH_MS));
      }, waitMs);
      waveTimer.unref?.();
    };
    /** Attach `bindings`: the most recently active alone (or an unlisted one first while recovering from `bad_frame`), the rest once the hub has answered it. */
    const startWave = (bindings: readonly ChannelBinding[]): void => {
      clearWave();
      const at = (b: ChannelBinding): string => b.lastActiveAt ?? b.seenAt;
      const listed = attachHolds > 0 ? new Set(roster?.sessions.map((s) => s.session)) : null;
      wave = [...bindings]
        .sort((a, b) => {
          if (listed !== null) {
            const diff = Number(listed.has(a.attach.session)) - Number(listed.has(b.attach.session));
            if (diff !== 0) return diff;
          }
          return at(b).localeCompare(at(a));
        })
        .map((b) => b.attach.session);
      sendWave(1, ATTACH_FIRST_WAIT_MS);
      awaitingRoster = wave.length > 0;
    };
    /** Push `session`'s stored channel frames that were never shown, oldest first, to the connection its bind named. */
    const pushUnshown = (session: string): void => {
      const conn = pushConnOf(session);
      if (conn === null) return;
      for (const frame of store.unshownFrames(session)) {
        send(conn, { op: "channel_event", ...frame });
        store.markChannelSurfaced(session, frame.c_seq, clock().toISOString());
      }
    };
    const sync: SessionSync = createSessionSync<Conn>({
      store,
      sessions,
      log,
      send: (frame) => hub.send(frame),
      refOf: (session) => sessions.keyed(session) ?? store.storedSession([], session, restoreFrom()),
      bound: (session) => store.channelBinding(session) !== null,
      attach: (session) => {
        const kept = store.channelBinding(session);
        if (kept === null) return;
        // A long absence must not expire the binding the moment it is back.
        store.bindChannel(kept.attach, kept.cwd, clock().toISOString(), kept.pid);
        attachOnHub(kept);
      },
      catchUp: (session, ref) => {
        if (!sync.quiet(ref)) for (const pattern of sessions.patternsOf(ref)) catchUp(ref, pattern);
        pushUnshown(session);
      },
      logCursor: () => acked,
      push,
      now: clock,
      pauseMaxMs: options.pauseMaxMs,
    });
    const isAlive = options.isAlive ?? pidAlive;
    const claudeSession = (binding: ChannelBinding): ClaudeSessionId | null =>
      binding.attach.runtime === "claude-code" ? decodeClaudeSessionId(binding.attach.session) : null;
    const waker: ClaudeWaker = createClaudeWaker({
      runner: options.claudeRunner ?? nodeRunner,
      newestWake: (session) => store.newestWake(session),
      cwdOf: (session) => liveBinding(session)?.cwd ?? null,
      log,
      recheckMs: options.wake?.recheckMs,
      holdMaxMs: options.wake?.holdMaxMs,
    });
    /** The `session_attach` a bind asks for, decoded as the hub will decode it, or null. */
    const attachOf = (request: ChannelBindRequest): ChannelAttach | null => {
      const decoded = decodeBusClientFrameV3({
        t: "session_attach",
        session: request.session,
        runtime: request.runtime,
        ...(request.agent === undefined ? {} : { agent: request.agent }),
        ...(request.repo === undefined ? {} : { repo: request.repo }),
        ...(request.issue === undefined ? {} : { issue: request.issue }),
        ...(request.lane === undefined ? {} : { lane: request.lane }),
        ...(request.caller_session === undefined ? {} : { caller_session: request.caller_session }),
      });
      return Result.isSuccess(decoded) && decoded.success.t === "session_attach" ? (decoded.success as BusChannelClientFrame & ChannelAttach) : null;
    };
    /** Drop a live binding whose recorded push PID no longer runs (leaving paused/away sessions alone). */
    const pruneDeadBinding = (binding: ChannelBinding, opts: { readonly requireDisconnected: boolean }): boolean => {
      const session = binding.attach.session;
      if (binding.pid === null || (opts.requireDisconnected && pushConnOf(session) !== null) || isAlive(binding.pid) || !sync.attachable(session)) {
        return false;
      }
      store.dropChannelBinding(session);
      pushTargets.delete(session);
      touchResentAt.delete(session);
      detachOnHub(session);
      log.info("bus.channel_pruned", { session, pid: binding.pid });
      return true;
    };
    const oneOffIdleMs = options.oneOffIdleMs ?? ONEOFF_IDLE_MS;
    const identifiedIdleMs = options.identifiedIdleMs ?? IDENTIFIED_IDLE_MS;
    /**
     * Drop a `claude-code` or `opencode` binding that holds nothing to wake it for: no push connection,
     * no channel pattern, no agent or lane, no unhandled wake frame, and idle past `oneOffIdleMs`, or
     * `identifiedIdleMs` when it names a repo, issue or caller. A `claude-code` binding must also carry
     * no PID; an `opencode` binding may still carry its shared server PID, which stays alive across
     * finished sessions. A parked or disconnected session re-binds on its next prompt; one that
     * subscribed, registered, or holds a live push socket is never touched.
     */
    const pruneIdle = (binding: ChannelBinding): boolean => {
      const session = binding.attach.session;
      if (binding.attach.runtime !== "claude-code" && binding.attach.runtime !== "opencode") return false;
      if (binding.attach.runtime === "claude-code" && binding.pid !== null) return false;
      if (binding.patterns.length > 0) return false;
      if (binding.attach.agent !== undefined || binding.attach.lane !== undefined) return false;
      const identified = IDENTITY_FIELDS.some((field) => binding.attach[field] !== undefined);
      if (pushConnOf(session) !== null || !sync.attachable(session) || store.newestWake(session) !== null) return false;
      const idleSince = Date.parse(binding.lastActiveAt ?? binding.seenAt);
      if (!(clock().getTime() - idleSince >= (identified ? identifiedIdleMs : oneOffIdleMs))) return false;
      store.dropChannelBinding(session);
      pushTargets.delete(session);
      touchResentAt.delete(session);
      detachOnHub(session);
      log.info("bus.channel_pruned", { session, pid: binding.pid, reason: identified ? "idle_identified" : "idle_oneoff" });
      return true;
    };
    /** Prune every disconnected dead-PID channel binding, optionally narrowed to `pid`; with no `pid`, idle one-off hook bindings too. */
    const pruneDeadChannels = (pid?: number): number => {
      let prunedCount = 0;
      for (const binding of store.channelBindings(channelSince())) {
        if (pid !== undefined && binding.pid !== pid) continue;
        if (pruneDeadBinding(binding, { requireDisconnected: true })) prunedCount += 1;
        else if (pid === undefined && pruneIdle(binding)) prunedCount += 1;
      }
      return prunedCount;
    };
    /** Whether `pid` still owns an attachable binding with no live local push connection. */
    const hasUnpushedBindingForPid = (pid: number): boolean =>
      store
        .channelBindings(channelSince())
        .some((b) => b.pid === pid && sync.attachable(b.attach.session) && pushConnOf(b.attach.session) === null);
    const closeRechecks = new Map<number, ReturnType<typeof setTimeout>>();
    const closeRecheckMs = options.channelCloseRecheckMs ?? CHANNEL_CLOSE_RECHECK_MS;
    let sweepTimer: ReturnType<typeof setInterval> | null = null;
    clearChannelTimers = () => {
      if (sweepTimer !== null) {
        clearInterval(sweepTimer);
        sweepTimer = null;
      }
      clearWave();
      if (attachHeld !== null) clearTimeout(attachHeld);
      attachHeld = null;
      for (const timer of closeRechecks.values()) clearTimeout(timer);
      closeRechecks.clear();
    };
    /** Schedule one delayed dead-PID recheck after a push socket closes while its process is still exiting. */
    const scheduleCloseRecheck = (pid: number): void => {
      if (closeRechecks.has(pid)) return;
      const timer = setTimeout(() => {
        closeRechecks.delete(pid);
        if (stopped || handingOver) return;
        try {
          pruneDeadChannels(pid);
        } catch (err) {
          log.error("bus.store_failed", { error: errorName(err) });
        }
      }, closeRecheckMs);
      timer.unref?.();
      closeRechecks.set(pid, timer);
    };
    /** A frame the hub pushed: store it once; a new one is pushed to its local session and may wake it. */
    const onChannelFrame = (frame: LocalChannelFrame): void => {
      const binding = liveBinding(frame.session);
      const state = sync.state(frame.session);
      if (binding === null || state === "away") return;
      if (pruneDeadBinding(binding, { requireDisconnected: true })) return;
      const { inserted } = store.insertChannelFrame(frame, clock().toISOString());
      if (!inserted) return;
      log.info("bus.channel_frame", { session: frame.session, c_seq: frame.c_seq, delivery: frame.message.delivery });
      if (state === "paused") return;
      const conn = pushConnOf(frame.session);
      if (conn !== null) {
        send(conn, { op: "channel_event", ...frame });
        store.markChannelSurfaced(frame.session, frame.c_seq, clock().toISOString());
      }
      const claude = claudeSession(binding);
      if (claude !== null && (frame.message.delivery === "queue" || frame.message.delivery === "steer")) waker.wake(claude);
    };
    /** Drop bindings and frames past their retention, detaching each expired session from the hub. */
    const expireChannel = (): void => {
      for (const session of store.expireChannel(channelSince())) {
        pushTargets.delete(session);
        touchResentAt.delete(session);
        detachOnHub(session);
        log.info("bus.channel_expired", { session });
      }
    };

    /** What a `subscribed`, `unwatched`, or `pending` reply says about the hub link: a terminal state (never reconnecting, so no staleness), else `stale_ms` when the link is silent past the bound. */
    const hubNote = (): { hub_terminal: "refused" | "unsubscribed" } | { stale_ms: number } | Record<string, never> => {
      const state = hub.state();
      if (state === "refused" || state === "unsubscribed") return { hub_terminal: state };
      const staleMs = hub.staleMs();
      return staleMs === null ? {} : { stale_ms: staleMs };
    };
    const status = (): LocalStatus => {
      const refusal = hub.refusal();
      const storeFault = hub.storeFault();
      const contestedSince = hub.contestedSince();
      const handoffs = store.handoffs();
      const unshownWakes = store.unshownWakeCounts();
      return {
        op: "status",
        pid: process.pid,
        version: options.identity.version,
        build: options.identity.build,
        exe: options.identity.exe,
        started_at: startedAt,
        hub: handingOver ? "handing_over" : hub.state(),
        ...(refusal === null ? {} : { hub_refusal: refusal }),
        ...(storeFault === null ? {} : { store_fault: storeFault }),
        ...(contestedSince === null ? {} : { hub_contested: { since: contestedSince } }),
        sessions: sessions.list().map(({ pid, key, patterns }) => {
          const ref = { pid, key };
          const away = key !== null && sync.state(key) === "away";
          const subjects = away ? [] : sessions.patternsOf(ref);
          const oldest = store.oldestUnhandledAt(subjects, ref);
          return { pid, ...keyField(key), patterns, pending: store.countUnhandled(subjects, ref), ...(oldest === null ? {} : { oldest_pending_at: oldest }) };
        }),
        max_sessions: maxSessions,
        channel_sessions: store.channelBindings(channelSince()).map((b) => ({
          session: b.attach.session,
          runtime: b.attach.runtime,
          pid: b.pid,
          push_live: pushConnOf(b.attach.session) !== null,
          unshown_wakes: unshownWakes.get(b.attach.session) ?? 0,
        })),
        ...(handoffs.length === 0 ? {} : { handoffs }),
      };
    };
    // The last `roster` the hub pushed on the live connection, and when; null until one arrives. Each
    // `hello` clears it: a roster from a dropped connection may name sessions that left meanwhile.
    let roster: { readonly sessions: RosterFrame["sessions"]; readonly received_at: string } | null = null;
    const rosterReply = (): LocalRoster => ({
      op: "roster",
      hub: handingOver ? "handing_over" : hub.state(),
      received_at: roster?.received_at ?? null,
      sessions: roster?.sessions ?? null,
    });
    /** Answer `handing_over`, let go of the sessions, the socket and the lock, then of the hub. */
    const handOver = (conn: Conn): void => {
      send(conn, { op: "handing_over", pid: process.pid });
      if (handingOver) return;
      handingOver = true;
      settleAllPublishes();
      // The new daemon's connect can replace the hub socket at any moment: nothing waits from here.
      guarded(undefined, () => void flushAck());
      clearChannelTimers();
      waker.stop();
      sync.stop();
      log.info("bus.handover_started", {});
      server?.drain();
      rmSync(paths.socket, { force: true });
      lock.release();
      const deadlineMs = options.handoverDeadlineMs ?? HANDOVER_DEADLINE_MS;
      Effect.runFork(
        Effect.flatMap(Effect.promise(() => hub.release(deadlineMs)), (outcome) =>
          Effect.sync(() => {
            if (outcome === "deadline") log.warn("bus.handover_timeout", { deadline_ms: deadlineMs });
            store.close();
            log.info("bus.handed_over", { outcome });
            handedOverResolve();
          }),
        ),
      );
    };

    // The highest seq acked on the live socket (the hello's cursor, then each ack sent: every seq up
    // to it is stored; the stored prefix runs ahead of it while an ack is debounced), the first missing seq last logged as a gap, and whether a replay is open.
    let acked = 0;
    let gapAt: number | null = null;
    let replaying = false;
    // Events received while a replay is open, by seq; applied ascending at the next `replayed`.
    const held = new Map<number, BusEnvelope>();
    // Hello count, the lower bound of the open replay page, and for each seq a replay page left
    // unstored how many distinct replaying connections saw it so and the last connection that did.
    let connection = 0;
    let replayAfter = 0;
    const refusedOn = new Map<number, { count: number; lastConnection: number }>();

    // Retention runs only up to the cursor the hub confirmed (`hello`, `acked`), never the ack this
    // daemon merely sent: a seq the hub has not committed may be replayed after a reconnect, and its
    // row and handled marks must still be here to keep it from being delivered twice.
    let sincePrune = 0;
    let confirmed = 0;
    const keep = options.retention?.keep ?? EVENTS_KEEP;
    const maxAgeMs = options.retention?.maxAgeMs ?? EVENTS_MAX_AGE_MS;
    const pruneEvery = options.retention?.every ?? PRUNE_EVERY;
    /** Drop retained rows at or below the confirmed cursor, and the pruned seqs from every sent set. */
    const prune = (): void => {
      sincePrune = 0;
      // An orphan past the window is not restorable, so it must not pin events: expire before the prune
      // reads the patterns, not only on attach.
      store.expireOrphans(restoreFrom());
      const gone = store.prune({ upTo: confirmed, keep, before: new Date(clock().getTime() - maxAgeMs).toISOString() });
      if (gone.length > 0) sessions.forget(gone);
      expireChannel();
    };
    // The armed debounced ack; it is armed once per wait, so a steady stream cannot postpone it.
    let ackTimer: ReturnType<typeof setTimeout> | null = null;
    const clearAckTimer = (): void => {
      if (ackTimer !== null) clearTimeout(ackTimer);
      ackTimer = null;
    };
    /** Ack the stored prefix now; a failed send leaves it to the next hello. Answers the prefix. */
    const flushAck = (): number => {
      clearAckTimer();
      const prefix = store.ackable(acked);
      if (prefix > acked && hub.ack(prefix)) acked = prefix;
      return prefix;
    };
    /** `flushAck`, debounced to `ACK_DEBOUNCE_EVENTS` seqs or `ACK_DEBOUNCE_MS`; answers the prefix. */
    const ackPrefix = (): number => {
      const prefix = store.ackable(acked);
      if (prefix <= acked) return prefix;
      if (handingOver || prefix - acked >= ACK_DEBOUNCE_EVENTS) return flushAck();
      ackTimer ??= setTimeout(() => guarded(undefined, () => void flushAck()), options.ackDebounceMs ?? ACK_DEBOUNCE_MS);
      return prefix;
    };
    /** Log a gap once per missing seq; answers whether this gap is new. */
    const noteGap = (prefix: number, fields: Readonly<Record<string, number>>): boolean => {
      if (gapAt === prefix + 1) return false;
      gapAt = prefix + 1;
      log.warn("bus.gap", { cursor: prefix, ...fields });
      return true;
    };
    /** Ask the hub for the stored rows above `after`; a failed send leaves it to the next hello. */
    const requestReplay = (after: number): void => {
      replaying = hub.replay(after);
      if (replaying) {
        replayAfter = after;
        log.info("bus.replay_requested", { after });
      }
    };
    /**
     * A seq at or below the hub's floor is past its retention and can never arrive: holding the
     * hub cursor below it protects nothing and strands the machine. Ack the floor and log the lost
     * range; a failed send leaves it to the next hello. Answers the stored prefix after it.
     */
    const skipRetained = (prefix: number, floor: number): number => {
      if (prefix >= floor) return prefix;
      log.warn("bus.gap_skipped", { from: prefix + 1, to: floor });
      if (hub.ack(floor)) acked = floor;
      return flushAck();
    };
    /**
     * A replay page through `through` left unstored seqs above `max(prefix, replayAfter)`, so this
     * client refused them. Each seq refused on two distinct replaying connections is skipped:
     * tombstoned, logged at error with its refusing-connection count, and the cursor moves on.
     * Answers the stored-or-skipped prefix.
     */
    const quarantine = (prefix: number, through: number): number => {
      const from = Math.max(prefix, replayAfter);
      const missing = store.missingBetween(from, through);
      let skippedAny = false;
      for (const seq of missing) {
        const seen = refusedOn.get(seq);
        if (seen === undefined) {
          refusedOn.set(seq, { count: 1, lastConnection: connection });
          continue;
        }
        if (seen.lastConnection === connection) continue;
        const refusedConnections = seen.count + 1;
        store.skip(seq, "refused");
        refusedOn.delete(seq);
        log.error("bus.seq_skipped", { seq, refused_connections: refusedConnections });
        skippedAny = true;
      }
      const next = skippedAny ? flushAck() : prefix;
      for (const seq of refusedOn.keys()) if (seq <= next) refusedOn.delete(seq);
      return next;
    };
    /** Store one event, ack the stored prefix, and dispatch it if it is new; answers the prefix. */
    const apply = (seq: number, envelope: BusEnvelope): number => {
      const { inserted } = store.insert(seq, envelope);
      if (inserted) hub.recovered();
      const prefix = ackPrefix();
      if (inserted) {
        // A session whose filter drops the event has it marked handled: no push, no pending.
        for (const ref of sessions.filteredOut(seq, envelope)) store.markHandled(seq, ref);
        for (const conn of sessions.dispatch(seq, envelope, false, sync.quiet)) push(conn, seq, envelope);
        sync.stored(seq, envelope);
      }
      if (inserted) sincePrune++;
      return prefix;
    };
    /** A store failure inside a hub handler: no ack, close 1011, reconnect after the backoff. */
    const guarded = (seq: number | undefined, body: () => void): void => {
      try {
        body();
      } catch (err) {
        const code = storeErrorCode(err);
        log.error("bus.store_failed", { ...(seq === undefined ? {} : { seq }), error: errorName(err), code });
        hub.fail(code);
      }
    };

    const handle = (conn: Conn, request: LocalRequest): void => {
      switch (request.op) {
        case "attach": {
          const ref = sessionRefOf(request.pid, request.session_key);
          const previous = conn.session;
          const ownedPrevious = previous !== null && sessions.connectionOf(previous) === conn;
          const result = sessions.attach(ref, conn);
          if (result === "full") return refuse(conn, "too_many_sessions");
          conn.session = ref;
          // Switching to another session closes the old one: its rows go as `onClose` would drop them.
          if (ownedPrevious && (previous.pid !== ref.pid || previous.key !== ref.key)) store.dropSession(previous);
          if (result.replaced !== undefined) endConn(result.replaced);
          send(conn, { op: "attached", pid: ref.pid, ...keyField(ref.key) });
          const restored: SubscriptionTerm[] = [];
          store.expireOrphans(restoreFrom());
          if (ref.key !== null) store.adoptKey(ref, restoreFrom());
          const kept = store.patternsOf(ref, restoreFrom());
          store.adopt(ref);
          for (const written of kept) {
            const term = parseTerm(written);
            if (term !== null && sessions.subscribe(ref, term) === "ok") restored.push(term);
          }
          log.info("bus.session_attached", { pid: ref.pid, ...logSession(ref.key), replaced: result.replaced !== undefined, restored: restored.length });
          sweep(ref);
          if (sync.quiet(ref)) sync.reattached(ref);
          else for (const pattern of subjectPatternsOf(restored)) catchUp(ref, pattern);
          sync.mirror(ref);
          return;
        }
        case "subscribe": {
          const ref = sessions.resolve(request.ancestry, request.session_key ?? null);
          if (ref === null) return refuse(conn, "no_session");
          const term = parseTerm(request.pattern);
          if (term === null) return refuse(conn, "bad_pattern");
          const written = formatTerm(term);
          const allowed = sessions.canSubscribe(ref, term);
          if (allowed !== "ok") return refuse(conn, allowed === "full" ? "too_many_patterns" : "no_session");
          if (term.kind === "subject" && request.from_now === true) store.savePatternFromNow(ref, written, term.pattern);
          else store.savePattern(ref, written);
          sessions.subscribe(ref, term);
          // Filter first, then catch up: a dropped event is marked handled before any push.
          sweep(ref);
          const held = ref.key !== null && !sync.attachable(ref.key);
          const due = term.kind === "subject" && request.from_now !== true && !held ? dueFor(ref, term.pattern) : [];
          send(conn, { op: "subscribed", pid: ref.pid, ...keyField(ref.key), pattern: written, ...(due.length > 0 ? { replayed: due.length } : {}), ...hubNote() });
          pushAll(ref, due);
          sync.mirror(ref);
          sync.settle(ref);
          return;
        }
        case "unwatch": {
          const target = targetOf(request.ancestry, request.session_key ?? null);
          if (target === null) return refuse(conn, "no_session");
          const { ref, live } = target;
          // Check the table, commit the store, then mutate the table: a throw in the store leaves both as they were.
          // A session that is not attached has only its stored rows to remove.
          let removed: string[];
          if ("all" in request && request.all === true) {
            const stored = live ? [] : store.patternsOf(ref, restoreFrom());
            store.clearPatterns(ref);
            const res = live ? sessions.unwatchAll(ref) : stored;
            removed = res === "no_session" ? [] : res;
            sync.dropOnHub(ref);
          } else {
            const term = parseTerm("pattern" in request ? request.pattern : "");
            if (term === null) return refuse(conn, "bad_pattern");
            const written = formatTerm(term);
            const held = live ? sessions.canUnwatch(ref, term) : "absent";
            if (held === "no_session") return refuse(conn, "no_session");
            const stored = store.removePattern(ref, written);
            if (live) sessions.unwatch(ref, term);
            removed = held === "ok" || stored ? [written] : [];
            if (term.kind === "subject") sync.dropOnHub(ref, [written]);
          }
          if (live) sync.mirror(ref);
          send(conn, { op: "unwatched", pid: ref.pid, ...keyField(ref.key), removed, ...hubNote() });
          return;
        }
        case "pending": {
          const ref = sessions.resolve(request.ancestry, request.session_key ?? null);
          if (ref === null) return refuse(conn, "no_session");
          if (request.shown_to !== undefined && liveBinding(request.shown_to) === null) return refuse(conn, "unbound");
          // Marks nothing sent or handled, so catch-up and ack are unaffected; only `shown_to` records a shown mark.
          // One query over every pattern; only the rows shown are decoded.
          const handedOff = ref.key !== null && sync.state(ref.key) === "away";
          // A paused or away channel session is shown nothing, as in `channel_pending`: its next owner gets what it has not acked.
          const patterns = handedOff || (request.shown_to !== undefined && !sync.attachable(request.shown_to)) ? [] : sessions.patternsOf(ref);
          // With `shown_to` (`pending --new`), only events not yet shown to that channel session, marked shown as listed.
          const shown = store.unhandledMatching(patterns, PENDING_MAX, ref, request.shown_to);
          const total = store.countUnhandled(patterns, ref, request.shown_to);
          if (request.shown_to !== undefined) store.markShown(request.shown_to, shown.map((e) => e.seq));
          send(conn, {
            op: "pending",
            events: shown.map((e) => ({ id: e.seq, envelope: e.envelope })),
            more: Math.max(0, total - shown.length),
            ...hubNote(),
          });
          return;
        }
        case "ack": {
          const target = targetOf(request.ancestry, request.session_key ?? null);
          if (target === null) return refuse(conn, "no_session");
          const { ref } = target;
          const state = store.markHandled(request.id, ref);
          if (state === "unknown") return refuse(conn, "unknown_event");
          sessions.acked(ref, request.id);
          sync.settle(ref);
          send(conn, { op: "acked", id: request.id, state });
          return;
        }
        case "ack_many": {
          const target = targetOf(request.ancestry, request.session_key ?? null);
          if (target === null) return refuse(conn, "no_session");
          const { ref } = target;
          let handled = 0;
          let already = 0;
          const unknown: number[] = [];
          for (const id of request.ids) {
            const state = store.markHandled(id, ref);
            if (state !== "unknown") sessions.acked(ref, id);
            if (state === "handled") handled += 1;
            else if (state === "already") already += 1;
            else unknown.push(id);
          }
          sync.settle(ref);
          send(conn, { op: "acked_many", handled, already, unknown });
          return;
        }
        case "ack_all": {
          const target = targetOf(request.ancestry, request.session_key ?? null);
          if (target === null) return refuse(conn, "no_session");
          const { ref, live } = target;
          // A stored session's subjects come from its rows; a live one's from the table.
          const terms = live ? sessions.termsOf(ref) : store.patternsOf(ref, restoreFrom()).flatMap((w) => parseTerm(w) ?? []);
          const seqs = store.unhandledMatching(subjectPatternsOf(terms), Number.MAX_SAFE_INTEGER, ref).map((e) => e.seq);
          const handled = store.markHandledMany(seqs, ref);
          for (const seq of seqs) sessions.acked(ref, seq);
          sync.settle(ref);
          send(conn, { op: "acked_many", handled, already: 0, unknown: [] });
          return;
        }
        case "channel_bind": {
          const kept = request.keep_identity === true ? store.channelBinding(request.session) : null;
          const stored = kept === null ? liveBinding(request.session) : null;
          const inherited: Record<string, string> = {};
          for (const field of IDENTITY_FIELDS) {
            const value = stored?.attach[field];
            if (request[field] === undefined && typeof value === "string") inherited[field] = value;
          }
          const attach = kept?.attach ?? attachOf({ ...request, ...inherited });
          if (attach === null) return refuse(conn, "bad_request");
          if (attach.runtime === "claude-code" && decodeClaudeSessionId(attach.session) === null) return refuse(conn, "bad_request");
          let target: SessionRef | null = null;
          if (request.ancestry !== undefined) {
            target = sessions.resolve(request.ancestry, request.session_key ?? null);
            if (target === null) return refuse(conn, "no_session");
          }
          // A Claude Code session outlives its process (parked, it is woken by resume): its binding records no PID, so it is never pruned by one.
          const pid = attach.runtime === "claude-code" ? null : (target?.pid ?? null);
          store.bindChannel(attach, request.cwd ?? null, clock().toISOString(), pid);
          if (target !== null) pushTargets.set(attach.session, target);
          const binding = store.channelBinding(attach.session);
          if (binding !== null) attachOnHub(binding);
          touchResentAt.set(attach.session, clock().getTime());
          log.info("bus.channel_bound", { session: attach.session, runtime: attach.runtime, push: target !== null });
          send(conn, { op: "channel_bound", session: attach.session });
          return;
        }
        case "channel_publish": {
          const { id } = request;
          const message = screenPublish(request.message);
          if (
            Result.isFailure(message) ||
            request.login !== ownLogin ||
            hubLacksAck ||
            publishes.has(id) ||
            hub.staleMs() !== null ||
            !hub.send({
              t: "publish",
              id,
              message: message.success,
              ...(request.active_within_seconds === undefined ? {} : { active_within_seconds: request.active_within_seconds }),
              ack: true,
            })
          ) {
            send(conn, { op: "channel_publish_unsent", id });
            return;
          }
          const timer = setTimeout(() => settlePublish(id), options.publishAnswerMs ?? PUBLISH_ANSWER_MS);
          publishes.set(id, { conn, timer });
          return;
        }
        case "channel_subscribe": {
          const binding = liveBinding(request.session);
          if (binding === null) return refuse(conn, "unbound");
          const patterns = [...new Set([...binding.patterns, ...request.patterns])];
          if (patterns.length > PATTERNS_PER_SESSION_MAX) return refuse(conn, "too_many_patterns");
          store.setChannelPatterns(request.session, patterns);
          if (sync.state(request.session) !== "away") hub.send({ t: "subscribe", session: request.session, patterns: [...request.patterns] });
          send(conn, { op: "channel_subscribed", session: request.session, patterns });
          return;
        }
        case "channel_pending": {
          if (liveBinding(request.session) === null) return refuse(conn, "unbound");
          // A paused or away session is shown nothing here: its next owner gets what it has not acked.
          if (!sync.attachable(request.session)) return send(conn, { op: "channel_pending", frames: [], more: 0 });
          // A Claude session's hooks read here after every tool call: a running loop with no new prompt is not idle.
          if (store.channelBinding(request.session)?.attach.runtime === "claude-code") store.touchChannel(request.session, clock().toISOString());
          const { frames, total } = store.channelPending(request.session, request.filter, PENDING_MAX, clock().toISOString());
          send(conn, { op: "channel_pending", frames, more: Math.max(0, total - frames.length) });
          return;
        }
        case "channel_ack": {
          if (liveBinding(request.session) === null) return refuse(conn, "unbound");
          let handled = 0;
          let already = 0;
          const unknown: number[] = [];
          for (const cSeq of request.c_seqs) {
            const state = store.markChannelHandled(request.session, cSeq, clock().toISOString());
            if (state === "unknown") {
              unknown.push(cSeq);
              continue;
            }
            if (state === "handled") handled += 1;
            else already += 1;
          }
          const settled = store.channelAckable(request.session);
          if (settled !== null && handled + already > 0 && sync.state(request.session) !== "away") hub.send({ t: "channel_ack", session: request.session, c_seq: settled });
          // An ack is the session's activity: stored now, told to a hub that tracks it at most once per CHANNEL_TOUCH_RESEND_MS.
          const at = clock();
          store.touchChannel(request.session, at.toISOString());
          const last = touchResentAt.get(request.session);
          if (hubTracksActivity && (last === undefined || at.getTime() - last >= CHANNEL_TOUCH_RESEND_MS)) {
            const touched = liveBinding(request.session);
            if (touched !== null && sendAttach(touched)) touchResentAt.set(request.session, at.getTime());
          }
          send(conn, { op: "channel_acked", handled, already, unknown });
          return;
        }
        case "session_pause": {
          if (store.channelBinding(request.session) === null) return refuse(conn, "unbound");
          send(conn, { op: "session_state", session: request.session, state: sync.pause(request.session) });
          return;
        }
        case "session_resume":
          send(conn, { op: "session_state", session: request.session, state: sync.resume(request.session) });
          return;
        case "status":
          send(conn, status());
          return;
        case "roster":
          send(conn, rosterReply());
          return;
        case "handover":
          handOver(conn);
          return;
      }
    };

    const badRequest = (conn: Conn, reason: string): void => {
      log.warn("bus.request_refused", { reason });
      send(conn, { op: "error", code: "bad_request" });
      endConn(conn);
    };

    server = listenLocal(paths.socket, {
      onLine(conn, line) {
        if (stopped || handingOver) return;
        const decoded = decodeLocalRequest(line);
        if (Result.isFailure(decoded)) return badRequest(conn, decoded.failure);
        try {
          handle(conn, decoded.success);
        } catch (err) {
          log.error("bus.request_failed", { op: decoded.success.op, error: errorName(err) });
          endConn(conn);
        }
      },
      onOversize: (conn) => badRequest(conn, "oversize"),
      onClose(conn) {
        const ref = conn.session;
        const owned = ref !== null && sessions.connectionOf(ref) === conn;
        sessions.detach(conn);
        if (!owned) return;
        log.info("bus.session_detached", { pid: ref.pid, ...logSession(ref.key) });
        if (stopped || handingOver) return;
        // A keyed session may come back under a new PID (an `opencode serve` restart): keep its rows for the window.
        if (ref.key !== null) store.orphanSession(ref, clock().toISOString());
        else store.dropSession(ref);
        try {
          pruneDeadChannels(ref.pid);
          if (hasUnpushedBindingForPid(ref.pid)) scheduleCloseRecheck(ref.pid);
        } catch (err) {
          log.error("bus.store_failed", { error: errorName(err) });
        }
      },
    });
    // Listen before connecting: nothing the hub pushes is lost to a socket that failed to bind.
    const now = options.now;
    const hub: HubLink = connectHub({
      url: options.login.url,
      token: options.login.token,
      machine: machineId,
      log,
      backoff: options.backoff,
      pingIntervalMs: options.pingIntervalMs,
      livenessBoundMs: options.livenessBoundMs,
      settleMs: options.hubSettleMs,
      now: now === undefined ? undefined : () => now().getTime(),
      onHello: ({ seq_head, cursor, floor }) =>
        guarded(undefined, () => {
          connection += 1;
          roster = null;
          acked = cursor;
          gapAt = null;
          replaying = false;
          replayAfter = 0;
          held.clear();
          store.setHubPosition(cursor, seq_head);
          log.info("bus.connected", { cursor, seq_head, floor });
          const prefix = skipRetained(flushAck(), floor);
          for (const seq of refusedOn.keys()) if (seq <= prefix) refusedOn.delete(seq);
          confirmed = cursor;
          prune();
          if (prefix < seq_head) requestReplay(prefix);
        }),
      onEvent: (seq, envelope) =>
        guarded(seq, () => {
          if (seq <= acked) return;
          if (replaying) {
            held.set(seq, envelope);
            return;
          }
          const prefix = apply(seq, envelope);
          if (seq > prefix && noteGap(prefix, { seq })) requestReplay(prefix);
        }),
      onReplayed: ({ through, floor, more }) =>
        guarded(undefined, () => {
          const page = [...held].filter(([seq]) => seq <= through).sort(([a], [b]) => a - b);
          held.clear();
          for (const [seq, envelope] of page) if (seq > acked) apply(seq, envelope);
          let prefix = skipRetained(ackPrefix(), floor);
          // A seq the page covered that is still not stored was refused on the way in: the cursor
          // stays below it until a second connection refuses it too.
          if (prefix < through) prefix = quarantine(prefix, through);
          if (prefix < through) noteGap(prefix, { seq: through });
          if (more) requestReplay(through);
          else replaying = false;
        }),
      onAcked: (cursor) =>
        guarded(undefined, () => {
          store.setHubPosition(cursor);
          log.info("bus.acked", { cursor });
          confirmed = Math.max(confirmed, cursor);
          if (sincePrune >= pruneEvery) prune();
        }),
      onPublished: ({ id, c_seq, delivered }) => void settlePublish(id, { c_seq, delivered }),
      onDisconnect: () => settleAllPublishes(),
      onError: (code, ref) => {
        const now = Date.now();
        const attachInFlight = ref === undefined && now - attachSentAt <= ATTACH_ANSWER_MS && lastAttach !== null;
        log.warn("bus.hub_error", {
          code,
          ...(ref === undefined ? {} : { ref }),
          ...(ref === undefined && publishes.size > 0 ? { publishes_in_flight: publishes.size } : {}),
          ...(attachInFlight && lastAttach !== null
            ? {
                last_attach_session: lastAttach.session,
                last_attach_runtime: lastAttach.runtime,
                last_attach_listed: lastAttach.alreadyListed,
                roster_count: roster?.sessions.length ?? null,
                wave_remaining: wave.length,
                attach_holds: attachHolds,
              }
            : {}),
        });
        // A refused publish burns no id: HTTP answers it again, with the refusal the verb reports.
        if (ref !== undefined && settlePublish(ref)) return;
        if (code === "bad_frame" && ref === undefined && publishes.size > 0) {
          hubLacksAck = true;
          settleAllPublishes();
          return;
        }
        if (code !== "bad_frame" || attachHeld !== null || now - attachSentAt > ATTACH_ANSWER_MS) return;
        clearWave();
        if (now - attachHoldEndedAt > ATTACH_ANSWER_MS) attachHolds = 0;
        const retryMs = Math.min((options.attachBackoffMs ?? ATTACH_BACKOFF_MS) * 2 ** attachHolds, ATTACH_BACKOFF_MAX_MS);
        attachHolds += 1;
        log.warn("bus.attach_backoff", { attempt: attachHolds, retry_ms: retryMs });
        attachHeld = setTimeout(() => {
          attachHeld = null;
          attachHoldEndedAt = Date.now();
          guarded(undefined, () => {
            // The error names no session: what the hub took is what its roster lists.
            const listed = new Set(roster?.sessions.map((s) => s.session));
            const refused = store.channelBindings(channelSince()).filter((b) => sync.attachable(b.attach.session) && !(attached.has(b.attach.session) && listed.has(b.attach.session)));
            for (const binding of refused) attached.delete(binding.attach.session);
            startWave(refused);
          });
        }, retryMs);
        attachHeld.unref?.();
      },
      onOpen: () => {
        // A new connection may reach another hub (a rollback): its roster says again whether it tracks activity.
        hubTracksActivity = false;
        hubLacksAck = false;
        touchResentAt.clear();
        attached.clear();
        lastAttach = null;
        clearWave();
        sync.opened();
        try {
          // Detach before attaching: on a full roster a freed slot is what lets a live session in.
          for (const session of detaching) hub.send({ t: "session_detach", session });
          const kept = store
            .channelBindings(channelSince())
            .filter((binding) => !pruneDeadBinding(binding, { requireDisconnected: false }) && !pruneIdle(binding));
          startWave(kept);
        } catch (err) {
          log.error("bus.store_failed", { error: errorName(err) });
        }
      },
      onChannelEvent: (frame) => {
        try {
          onChannelFrame(frame);
        } catch (err) {
          log.error("bus.store_failed", { c_seq: frame.c_seq, error: errorName(err) });
        }
      },
      onSessionEvent: (frame) => guarded(frame.seq, () => sync.onSessionEvent(frame)),
      onSessionHandover: ({ session }) => guarded(undefined, () => {
          if (!handingOver) sync.onHandover(session);
        }),
      onRoster: ({ sessions }) => {
        roster = { sessions, received_at: clock().toISOString() };
        const listed = new Set(sessions.map((s) => s.session));
        for (const session of detaching) if (!listed.has(session)) detaching.delete(session);
        guarded(undefined, () => sync.onRoster(listed));
        guarded(undefined, () => {
          if (!hubTracksActivity && sessions.some((s) => s.last_active_at !== undefined)) {
            hubTracksActivity = true;
            const hubAt = new Map(sessions.map((s) => [s.session as string, s.last_active_at]));
            for (const binding of store.channelBindings(channelSince())) {
              const theirs = hubAt.get(binding.attach.session);
              // One the hub has not listed yet was sent moments ago, so the hub's own stamp is newer than ours.
              if (theirs === undefined || !attached.has(binding.attach.session)) continue;
              if (binding.lastActiveAt !== null && Date.parse(binding.lastActiveAt) > Date.parse(theirs)) sendAttach(binding);
            }
          }
          if (attachProbing !== null && listed.has(attachProbing)) {
            attachProbing = null;
            attachHolds = 0;
          }
          if (awaitingRoster) {
            if (attachProbing !== null) return;
            awaitingRoster = false;
            sendWave(ATTACH_BATCH, ATTACH_BATCH_MS);
          }
        });
      },
    });

    log.info("bus.started", {});
    // A wake held or in flight when the last daemon stopped is not lost: re-drive every bound Claude
    // session with an unhandled wake (the waker resumes only a parked one).
    expireChannel();
    pruneDeadChannels();
    for (const binding of store.channelBindings(channelSince())) {
      const claude = claudeSession(binding);
      if (claude !== null && store.newestWake(claude) !== null) waker.wake(claude);
    }
    sweepTimer = setInterval(() => {
      if (stopped || handingOver) return;
      try {
        pruneDeadChannels();
        expireChannel();
      } catch (err) {
        log.error("bus.store_failed", { error: errorName(err) });
      }
    }, options.channelSweepIntervalMs ?? CHANNEL_SWEEP_INTERVAL_MS);
    sweepTimer.unref?.();

    let stopping: Promise<void> | null = null;
    return {
      socketPath: paths.socket,
      machineId,
      handedOver,
      sentCount: (ref) => sessions.sentCount(ref),
      stop() {
        stopping ??= (async () => {
          if (handingOver) {
            await hub.stop();
            await handedOver;
            return;
          }
          stopped = true;
          settleAllPublishes();
          guarded(undefined, () => void flushAck());
          clearChannelTimers();
          waker.stop();
          sync.stop();
          await hub.stop();
          server?.stop();
          store.close();
          rmSync(paths.socket, { force: true });
          lock.release();
          log.info("bus.stopped", {});
        })();
        return stopping;
      },
    };
  } catch (err) {
    clearChannelTimers();
    server?.stop();
    store.close();
    throw err;
  }
}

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
export const startBus = fn("Bus.start")(function* (options: StartBusOptions) {
  const paths = busPaths(options.dir);
  const socketBytes = Buffer.byteLength(paths.socket, "utf8");
  if (socketBytes > SOCKET_PATH_MAX) {
    return yield* ErisError.precondition("bus-socket-path", {
      what: `the bus socket path ${paths.socket} is ${socketBytes} bytes; a unix socket path is at most ${SOCKET_PATH_MAX}`,
      fix: "Use a shorter bus directory: the socket is <bus directory>/bus.sock, where the bus directory is $ERIS_BUS_DIR, else $HOME/.eris, for the default org, and orgs/<org id> under it for another org (docs/BUS.md#one-daemon-per-org).",
      docs: "docs/ERRORS.md#bus-socket-path",
    });
  }
  const lock = yield* takeLock(paths.dir, options.isBusHolder);
  return yield* Effect.suspend(() => {
    try {
      return Effect.succeed(run(options, paths, lock));
    } catch (err) {
      lock.release();
      if (ErisError.is(err)) return Effect.fail(err);
      return Effect.die(err);
    }
  });
});
