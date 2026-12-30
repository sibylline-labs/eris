/**
 * The hub side of a keyed session: its event patterns and cursor mirrored to the hub, and the handoff
 * that moves it to another machine of the same member and back (`eris bus pause`, `eris bus resume`).
 * `run` (daemon.ts) owns the sockets and the log; this module decides what a session is owed.
 *
 * A session here is one whose local key is its bus session id (an OpenCode session). Its states:
 *   local   delivered here. A session that never left is delivered from the log.
 *   paused  delivered nowhere. Its user is moving it; the hub still lists it here until the new owner attaches.
 *   away    another machine holds it. Nothing is sent, stored or delivered for it.
 *
 * Invariants:
 *  - Any `session_attach` takes the session from its owner, so `attachable` is false while it is paused or
 *    away, whatever asks (a bind, an ack, a reconnect). Only `resume` changes that.
 *  - The hub's `session_handover` moves it to away. A daemon whose socket was down when it was sent learns
 *    it from the next roster: a paused session this connection did not attach and the hub lists is held elsewhere.
 *  - `event_ack` settles everything up to its seq and local acks come in any order, so the ack sent is the
 *    highest seq with no unsettled event below it. An event is settled when the session handled it, its
 *    filter drops it, none of its subjects select it, or it is older than every pattern that selects it.
 *  - A session that has been away is driven: only the hub knows what the other owner acked, so only what
 *    arrives as `session_event` is delivered. A stored match that did not is settled by the hub, and a
 *    later `session_event` for it reopens it, so neither frame has to come first.
 *  - Patterns go to the hub with `from_now` the first time and never again: a second one would move the cursor.
 *  - The owed set is per connection: the hub re-sends what was not acked after each attach.
 *  - A pause whose mover died ends after `PAUSE_MAX_MS`, but only while this connection has held the
 *    session throughout. After a lost connection another machine may hold it.
 */

import * as Result from "effect/Result";
import { HeraSchema } from "@sibylline-labs/hera/core";
import { EventSubjectPattern, decodeBusClientFrameV3 } from "eris/bus-contract";
import type { BusClientFrameV3, BusEnvelope } from "eris/bus-contract";
import type { SessionTable } from "./daemon";
import type { SessionEventFrame } from "./hub";
import type { SessionRef } from "./local-wire";
import type { BusLog } from "./log-events";
import type { BusStore, HandoffState, SessionSync as StoredSync } from "./store";
import { formatTerm, holdsPreset, parseTerm, passes, presetIncludesOf, subjectPatternsOf, subscribed } from "./subscription-filter";
import type { SubscriptionTerm } from "./subscription-filter";

/** How long a pause waits for another machine to take the session. */
export const PAUSE_MAX_MS = 15 * 60_000;

export interface SessionSyncOptions<C> {
  readonly store: BusStore;
  readonly sessions: SessionTable<C>;
  readonly log: BusLog;
  readonly send: (frame: BusClientFrameV3) => boolean;
  /** The local session under `session`'s key, attached or kept in the store; null when neither. */
  readonly refOf: (session: string) => SessionRef | null;
  /** Whether the session has a live channel binding to attach. */
  readonly bound: (session: string) => boolean;
  /** Attach the session's binding on the hub now. */
  readonly attach: (session: string) => void;
  /** Deliver what the local session was not sent while it was paused. */
  readonly catchUp: (session: string, ref: SessionRef) => void;
  /** The log cursor: no `event` frame at or below it is read again. */
  readonly logCursor: () => number;
  readonly push: (conn: C, seq: number, envelope: BusEnvelope) => void;
  readonly now: () => Date;
  readonly pauseMaxMs?: number | undefined;
}

export interface SessionSync {
  state(session: string): HandoffState;
  /** Whether a `session_attach` may be sent for the session. */
  attachable(session: string): boolean;
  /** Whether the log path must leave `ref` alone: it is paused, away or driven. */
  quiet(ref: SessionRef): boolean;
  /** A hub connection opened: nothing is attached on it yet. */
  opened(): void;
  /** This connection attached the session. */
  attached(session: string): void;
  /** Bring the hub's patterns and filter for `ref`'s session in line with the local ones. */
  mirror(ref: SessionRef): void;
  /** Drop patterns a driven session may hold only on the hub; all of them when `patterns` is undefined. */
  dropOnHub(ref: SessionRef, patterns?: readonly string[]): void;
  /** `ref` attached locally: settle what the hub does not owe it, then deliver what it does. */
  reattached(ref: SessionRef): void;
  /** The log stored `seq` and dispatched it. */
  stored(seq: number, envelope: BusEnvelope): void;
  /** Send the hub the session's event ack when it moved. */
  settle(ref: SessionRef): void;
  onSessionEvent(frame: SessionEventFrame): void;
  onHandover(session: string): void;
  onRoster(listed: ReadonlySet<string>): void;
  pause(session: string): HandoffState;
  resume(session: string): HandoffState;
  stop(): void;
}

const decodePattern = HeraSchema.decodeResult(EventSubjectPattern);
const formatSubjectPattern = (pattern: ReturnType<typeof presetIncludesOf>[number]): string =>
  pattern.kind === "prefix" ? `${pattern.prefix}*` : formatTerm({ kind: "subject", pattern });

const hubSubjects = (terms: readonly SubscriptionTerm[], preset: "tpm" | "tpm-intake" | undefined): string[] => {
  const covered = new Set(preset === undefined ? [] : presetIncludesOf(preset).map(formatSubjectPattern));
  const all = terms
    .filter((term) => term.kind === "subject")
    .map(formatTerm)
    .filter((written) => Result.isSuccess(decodePattern(written)));
  const uncovered = all.filter((written) => !covered.has(written));
  return uncovered.length > 0 ? uncovered : all;
};

/** The part of a session's filter the hub can apply: the preset it holds whole (in any expansion it was subscribed under;
 *  `tpm-intake` when held, since it holds `tpm`'s terms too), and the types it excludes outright. When a session holds a
 *  preset that includes `host:notice:*` but muted (`!host:notice:*`) or unwatched all `host:notice:` subjects locally,
 *  `host.notice` is added to `exclude_types` so hub handoff matches the local daemon. Every other term is applied here,
 *  as an event is dispatched and when a session restores. */
function hubFilter(terms: readonly SubscriptionTerm[]): { readonly preset?: "tpm" | "tpm-intake"; readonly exclude_types?: string[] } {
  const written = new Set(terms.map(formatTerm));
  const types: string[] = terms.flatMap((term) => {
    if (term.kind !== "exclude" || term.unless.length > 0 || term.unlessSubscribed !== undefined) return [];
    const [only] = term.clause;
    return term.clause.length === 1 && only !== undefined && only.field === "type" && !only.none ? [...only.values] : [];
  });
  const preset = (["tpm-intake", "tpm"] as const).find((name) => holdsPreset(name, written));
  if (preset !== undefined) {
    const includesHostNotices = presetIncludesOf(preset).some((p) => formatSubjectPattern(p) === "host:notice:*");
    const hasHostNoticeSubject = terms.some((term) => term.kind === "subject" && formatTerm(term).startsWith("host:notice:"));
    if (includesHostNotices && (written.has("!host:notice:*") || !hasHostNoticeSubject)) {
      types.push("host.notice");
    }
  }
  return {
    ...(preset === undefined ? {} : { preset }),
    ...(types.length === 0 ? {} : { exclude_types: [...new Set(types)] }),
  };
}

const ascending = (owed: ReadonlyMap<number, BusEnvelope>): [number, BusEnvelope][] => [...owed].sort(([a], [b]) => a - b);

export function createSessionSync<C>(options: SessionSyncOptions<C>): SessionSync {
  const { store, sessions, log, refOf } = options;
  const cache = new Map<string, StoredSync>();
  const driven = new Set(store.drivenSessions());
  const held = new Set<string>();
  const owed = new Map<string, Map<number, BusEnvelope>>();
  const expiries = new Map<string, ReturnType<typeof setTimeout>>();

  const syncOf = (session: string): StoredSync => {
    const known = cache.get(session) ?? store.sessionSync(session);
    cache.set(session, known);
    return known;
  };
  const change = (session: string, next: Partial<StoredSync>): void => {
    store.setSessionSync(session, next);
    cache.delete(session);
    if (next.driven === true) driven.add(session);
  };
  const clearExpiry = (session: string): void => {
    clearTimeout(expiries.get(session));
    expiries.delete(session);
  };
  /** Send `frame` when the hub's strict decoder would take it and this connection holds its session. */
  const sendHeld = (session: string, frame: Record<string, unknown>): boolean => {
    if (!held.has(session)) return false;
    const decoded = decodeBusClientFrameV3({ ...frame, session });
    return Result.isSuccess(decoded) && options.send(decoded.success);
  };

  const mirrorPatterns = (session: string, ref: SessionRef, resend: boolean): void => {
    if (!held.has(session) || sessions.connectionOf(ref) === null) return;
    const terms = sessions.termsOf(ref);
    const filter = hubFilter(terms);
    const wanted = hubSubjects(terms, filter.preset);
    const known = [...store.hubPatterns(session).keys()];
    const gone = known.filter((pattern) => !wanted.includes(pattern));
    const added = wanted.filter((pattern) => !known.includes(pattern));
    const kept = wanted.filter((pattern) => known.includes(pattern));
    const written = JSON.stringify(filter);
    if (gone.length > 0 && sendHeld(session, { t: "event_unsubscribe", patterns: gone })) store.dropHubPatterns(session, gone);
    const refiltered = syncOf(session).filter !== written;
    const sentKept = kept.length === 0 || (!resend && !refiltered) || sendHeld(session, { t: "event_subscribe", patterns: kept, ...filter });
    const sentAdded = added.length === 0 || sendHeld(session, { t: "event_subscribe", patterns: added, ...filter, from_now: true });
    if (sentAdded && added.length > 0) store.saveHubPatterns(session, added, store.newestSeq());
    if (refiltered && sentKept && sentAdded) change(session, { filter: written });
  };

  const isSettled = (session: string, ref: SessionRef, seq: number, envelope: BusEnvelope): boolean => {
    if (store.isHandled(seq, ref)) return true;
    // A session that is not attached has no terms in the table: nothing says it is done with the event.
    if (driven.has(session) || sessions.connectionOf(ref) === null) return false;
    const terms = sessions.termsOf(ref);
    if (!subscribed(terms, envelope) || !passes(terms, envelope)) return true;
    const selecting = [...store.hubPatterns(session)].filter(([written]) => {
      const term = parseTerm(written);
      return term !== null && subscribed([term], envelope);
    });
    return selecting.length > 0 && selecting.every(([, from]) => from >= seq);
  };
  const settleSession = (session: string): void => {
    const events = owed.get(session);
    const ref = refOf(session);
    if (events === undefined || ref === null || syncOf(session).state === "away") return;
    let last: number | null = null;
    for (const [seq, envelope] of ascending(events)) {
      if (!isSettled(session, ref, seq, envelope)) break;
      last = seq;
    }
    if (last === null || !sendHeld(session, { t: "event_ack", seq: last })) return;
    for (const seq of [...events.keys()]) if (seq <= last) events.delete(seq);
  };

  /** Deliver an event the hub owes a driven session, unless it was handled or sent here already. */
  const deliver = (session: string, ref: SessionRef, seq: number, envelope: BusEnvelope): void => {
    if (syncOf(session).state !== "local") return;
    if (!store.hasEvent(seq)) {
      // The log path still brings it, or will never bring it again.
      if (seq > options.logCursor()) return;
      store.insert(seq, envelope);
    }
    if (store.isHandled(seq, ref)) {
      if (!store.reopen(session, ref, seq)) return;
      sessions.acked(ref, seq);
    }
    if (!passes(sessions.termsOf(ref), envelope)) {
      store.markHandled(seq, ref);
      return;
    }
    const conn = sessions.offer(ref, seq);
    if (conn !== null) options.push(conn, seq, envelope);
  };
  const deliverOwed = (session: string, ref: SessionRef): void => {
    for (const [seq, envelope] of ascending(owed.get(session) ?? new Map<number, BusEnvelope>())) deliver(session, ref, seq, envelope);
    settleSession(session);
  };
  /** Settle every stored match the hub has not said it owes; `session_event` reopens one it does. */
  const settleUnowed = (session: string, ref: SessionRef, patterns: ReturnType<typeof subjectPatternsOf>): void => {
    const events = owed.get(session);
    const seqs = store.unhandledMatching(patterns, Number.MAX_SAFE_INTEGER, ref).map((event) => event.seq).filter((seq) => events?.has(seq) !== true);
    store.settleByHub(session, ref, seqs);
    for (const seq of seqs) sessions.acked(ref, seq);
  };

  const handOver = (session: string): void => {
    change(session, { state: "away" });
    clearExpiry(session);
    held.delete(session);
    owed.delete(session);
    log.info("bus.session_handed_over", { session });
  };
  /** Take the session back: forget what this daemon thought it was owed, restore its patterns, attach. */
  const takeBack = (session: string): void => {
    const known = refOf(session);
    const ref = known ?? { pid: process.pid, key: session };
    const live = sessions.connectionOf(ref) !== null;
    const patterns = [...store.hubPatterns(session).keys()].flatMap((written) => parseTerm(written) ?? []);
    for (const term of patterns) {
      store.savePattern(ref, formatTerm(term));
      if (live) sessions.subscribe(ref, term);
    }
    owed.delete(session);
    settleUnowed(session, ref, subjectPatternsOf([...patterns, ...sessions.termsOf(ref)]));
    if (!live) store.orphanSession(ref, options.now().toISOString());
    store.dropUnhandledFrames(session);
    change(session, { state: "local", driven: true });
    options.attach(session);
  };
  const resume = (session: string): HandoffState => {
    const { state } = syncOf(session);
    clearExpiry(session);
    if (state === "local") {
      // Nothing known here: the session came from another machine, so the hub decides what it is owed.
      if (!options.bound(session) && refOf(session) === null) change(session, { driven: true });
      return "local";
    }
    if (state === "paused" && held.has(session)) {
      change(session, { state: "local" });
      const ref = refOf(session);
      if (ref !== null) {
        options.catchUp(session, ref);
        if (driven.has(session)) deliverOwed(session, ref);
        mirrorPatterns(session, ref, false);
      }
    } else takeBack(session);
    log.info("bus.session_resumed", { session, from: state });
    return "local";
  };

  return {
    state: (session) => syncOf(session).state,
    attachable: (session) => syncOf(session).state === "local",
    quiet: (ref) => ref.key !== null && (driven.has(ref.key) || syncOf(ref.key).state !== "local"),

    opened() {
      held.clear();
      owed.clear();
    },

    attached(session) {
      held.add(session);
      const ref = refOf(session);
      if (ref !== null) mirrorPatterns(session, ref, false);
    },

    mirror(ref) {
      if (ref.key !== null && syncOf(ref.key).state === "local") mirrorPatterns(ref.key, ref, false);
    },

    dropOnHub(ref, patterns) {
      if (ref.key === null || !driven.has(ref.key) || syncOf(ref.key).state !== "local") return;
      sendHeld(ref.key, { t: "event_unsubscribe", ...(patterns === undefined ? {} : { patterns: [...patterns] }) });
      store.dropHubPatterns(ref.key, patterns ?? [...store.hubPatterns(ref.key).keys()]);
    },

    reattached(ref) {
      if (ref.key === null || !driven.has(ref.key) || syncOf(ref.key).state !== "local") return;
      settleUnowed(ref.key, ref, sessions.patternsOf(ref));
      deliverOwed(ref.key, ref);
    },

    stored(seq, envelope) {
      for (const session of driven) {
        const ref = refOf(session);
        if (ref === null || syncOf(session).state === "away") continue;
        if (owed.get(session)?.has(seq) === true) deliver(session, ref, seq, envelope);
        else if (subscribed(sessions.termsOf(ref), envelope)) store.settleByHub(session, ref, [seq]);
      }
      for (const [session, events] of owed) if (events.has(seq)) settleSession(session);
    },

    settle(ref) {
      if (ref.key !== null) settleSession(ref.key);
    },

    onSessionEvent({ session, seq, envelope }) {
      if (!held.has(session) || syncOf(session).state === "away") return;
      const events = owed.get(session) ?? new Map<number, BusEnvelope>();
      owed.set(session, events.set(seq, envelope));
      const ref = refOf(session);
      if (ref !== null && driven.has(session)) deliver(session, ref, seq, envelope);
      settleSession(session);
    },

    onHandover(session) {
      if (options.bound(session) && syncOf(session).state !== "away") handOver(session);
    },

    onRoster(listed) {
      for (const { session, state } of store.handoffs()) if (state === "paused" && !held.has(session) && listed.has(session)) handOver(session);
    },

    pause(session) {
      const { state } = syncOf(session);
      if (state !== "local") return state;
      const ref = refOf(session);
      // A pattern frame lost with an earlier connection is sent again; one the hub has changes nothing.
      if (ref !== null) mirrorPatterns(session, ref, true);
      change(session, { state: "paused" });
      const expiry = setTimeout(() => {
        if (held.has(session) && syncOf(session).state === "paused") resume(session);
      }, options.pauseMaxMs ?? PAUSE_MAX_MS);
      expiry.unref?.();
      expiries.set(session, expiry);
      log.info("bus.session_paused", { session });
      return "paused";
    },

    resume,

    stop() {
      for (const session of [...expiries.keys()]) clearExpiry(session);
    },
  };
}
