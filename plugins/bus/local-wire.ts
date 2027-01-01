/**
 * The `bus.sock` protocol: one JSON object per line, between `eris bus run` and its
 * local clients (`eris bus subscribe`, `eris bus ack`, and the session shim that attaches).
 *
 * A session is `(pid, session_key)`: a host that runs several sessions under one PID
 * (`opencode serve`) attaches each under its own key. A line with no `session_key` names the PID's
 * keyless session, so a keyless client means what it always meant.
 *
 * Both sides are eris, so the protocol changes in place, but every line is still
 * `unknown` until it decodes: any local process can write to the socket. The
 * schemas are the source of truth; the request and reply types are their `Type`s. Decoding is
 * strict (an undeclared key at any depth is refused) and bounded by bytes before it parses.
 */

import { createHash } from "node:crypto";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { HeraSchema } from "@sibylline-labs/hera/core";
import { ANCESTRY_MAX } from "./ancestry";
import { BusEnvelope, SUBJECT_MAX } from "eris/bus-contract";
import { BUS_CHANNEL_SUBS_MAX, BUS_SESSION_RUNTIMES, BusActiveWithinSeconds, BusAgentName, BusChannelMessage, BusPublishId, BusIssueKey, BusLaneSlug, BusRepo, BusSessionId, ChannelSubjectPattern } from "eris/bus-contract";
import { BUS_EVENT_SESSIONS_MAX, BUS_ROSTER_MAX, BusServerFrameV3 } from "eris/bus-contract";

/** The longest request line, in UTF-8 bytes, newline excluded. */
export const LOCAL_LINE_MAX = 4096;
/** The longest reply line, in UTF-8 bytes: an `event` line carries a whole envelope. */
export const LOCAL_REPLY_MAX = 64 * 1024;
/** The most sessions a daemon may be set to hold: the most one member's event sessions the hub keeps. */
export const SESSIONS_CEILING = BUS_EVENT_SESSIONS_MAX;
/** The longest `status` reply line: up to `SESSIONS_CEILING` sessions of 32 patterns of 255 characters (and a key). */
export const LOCAL_STATUS_MAX = 4 * 1024 * 1024;
/** The longest `roster` reply line: `BUS_ROSTER_MAX` sessions at the widest legal fields are about 180 KB (a test pins it). */
export const LOCAL_ROSTER_MAX = 512 * 1024;
/** The most distinct patterns one session may hold at once. */
export const PATTERNS_PER_SESSION_MAX = 32;

/**
 * The most ids one `ack_many` request carries: 100 fifteen-digit ids are about 1.6 KB, which with the
 * widest ancestry and session key (1.2 KB) stays under `LOCAL_LINE_MAX` (a test pins the arithmetic).
 */
export const ACK_MANY_MAX = 100;

/** The most events one `pending` reply carries: 8 envelopes of about 5.5 KB stay under `LOCAL_REPLY_MAX`. */
export const PENDING_MAX = 8;

/** A PID or an event id (the hub `seq`): a positive safe integer. */
const PositiveId = Schema.Number.check(
  Schema.isInt(),
  Schema.isBetween({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER }),
);
const Ancestry = Schema.Array(PositiveId).check(Schema.isMinLength(1), Schema.isMaxLength(ANCESTRY_MAX));
/** A pattern as sent; `parseSubjectPattern` reads it after decode. */
const Pattern = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(SUBJECT_MAX));

/** The longest session key, in characters. */
export const SESSION_KEY_MAX = 128;
/** What a session key may hold: never empty, so the store's keyless `''` cannot collide with one. */
export const SESSION_KEY_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;
/** The id a multi-session host gives one of its sessions (an OpenCode `sessionID`). */
export const SessionKey = Schema.String.check(Schema.isPattern(SESSION_KEY_PATTERN), Schema.isMaxLength(SESSION_KEY_MAX));
const OptionalKey = Schema.optionalKey(SessionKey);

/** One session's identity: `key` is `null` for a keyless attach. */
export interface SessionRef {
  readonly pid: number;
  readonly key: string | null;
}

/** The ref a decoded line names: its `session_key`, or the keyless session. */
export function sessionRefOf(pid: number, key: string | undefined): SessionRef {
  return { pid, key: key ?? null };
}

/** `session_key` for a reply or a request: present only for a keyed session. */
export function keyField(key: string | null | undefined): { readonly session_key?: string } {
  return key === null || key === undefined ? {} : { session_key: key };
}

/** The longest working directory a channel binding records, in characters. */
export const CHANNEL_CWD_MAX = 1024;
const AbsolutePath = Schema.String.check(Schema.isPattern(/^\/[^\u0000-\u001f]*$/, { expected: "an absolute path" }), Schema.isMaxLength(CHANNEL_CWD_MAX));

/** Which of a session's channel frames a `channel_pending` lists: every unhandled one, only those no
 *  hook has shown yet (and marks them shown), or only the unhandled waking ones. */
export const ChannelPendingFilter = Schema.Literals(["all", "new", "wakes"]);
export type ChannelPendingFilter = typeof ChannelPendingFilter.Type;

/**
 * Bind a runtime session to the org's channel: the daemon attaches it on the hub socket
 * now and on every reconnect until the binding expires. With `ancestry` (and `session_key`) naming
 * an attached local session, that session's connection also gets each frame pushed.
 */
export const ChannelBindRequest = Schema.Struct({
  op: Schema.Literal("channel_bind"),
  session: BusSessionId,
  runtime: Schema.Literals(BUS_SESSION_RUNTIMES),
  cwd: Schema.optionalKey(AbsolutePath),
  agent: Schema.optionalKey(BusAgentName),
  repo: Schema.optionalKey(BusRepo),
  issue: Schema.optionalKey(BusIssueKey),
  lane: Schema.optionalKey(BusLaneSlug),
  caller_session: Schema.optionalKey(BusSessionId),
  ancestry: Schema.optionalKey(Ancestry),
  session_key: OptionalKey,
  /** With a live binding, keep its stored identity (agent, repo, issue, lane, caller) and only refresh it and its push target. */
  keep_identity: Schema.optionalKey(Schema.Literal(true)),
});
export type ChannelBindRequest = typeof ChannelBindRequest.Type;

/** A channel frame as the daemon stores and serves it: the hub's `channel_event` without its tag. */
const ChannelEventFields = BusServerFrameV3.members[5].fields;
export const LocalChannelFrame = Schema.Struct({
  c_seq: ChannelEventFields.c_seq,
  session: ChannelEventFields.session,
  from: ChannelEventFields.from,
  sent_at: ChannelEventFields.sent_at,
  message: ChannelEventFields.message,
});
export type LocalChannelFrame = typeof LocalChannelFrame.Type;

/** Names a login without carrying it: two processes hold the same gateway URL and token exactly when these match. */
export function loginDigest(url: string, token: string): string {
  return createHash("sha256").update(`${url.replace(/\/+$/, "")}\n${token}`).digest("hex");
}

/**
 * Publish one channel message as the operator on the daemon's hub socket. The daemon sends it only for
 * its own `login` (`loginDigest`), and answers `channel_publish_unsent` whenever it holds no
 * confirmation: the caller then publishes over HTTP with the same `id`, which the hub delivers once.
 */
const ChannelPublishRequest = Schema.Struct({
  op: Schema.Literal("channel_publish"),
  login: Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/)),
  id: BusPublishId,
  message: BusChannelMessage,
  active_within_seconds: Schema.optionalKey(BusActiveWithinSeconds),
});

const CSeqs = Schema.Array(PositiveId).check(Schema.isMinLength(1), Schema.isMaxLength(ACK_MANY_MAX));

export const LocalRequest = Schema.Union([
  Schema.Struct({ op: Schema.Literal("attach"), pid: PositiveId, session_key: OptionalKey }),
  Schema.Struct({
    op: Schema.Literal("subscribe"),
    ancestry: Ancestry,
    session_key: OptionalKey,
    pattern: Pattern,
    /** Mark every stored match handled for this session instead of catching it up: only events after the subscribe arrive. */
    from_now: Schema.optionalKey(Schema.Boolean),
  }),
  Schema.Struct({ op: Schema.Literal("unwatch"), ancestry: Ancestry, session_key: OptionalKey, pattern: Pattern }),
  Schema.Struct({ op: Schema.Literal("unwatch"), ancestry: Ancestry, session_key: OptionalKey, all: Schema.Literal(true) }),
  Schema.Struct({ op: Schema.Literal("ack"), ancestry: Ancestry, session_key: OptionalKey, id: PositiveId }),
  Schema.Struct({
    op: Schema.Literal("ack_many"),
    ancestry: Ancestry,
    session_key: OptionalKey,
    ids: Schema.Array(PositiveId).check(Schema.isMinLength(1), Schema.isMaxLength(ACK_MANY_MAX)),
  }),
  /** Mark every stored event the session's subjects select handled for it (`eris bus ack --all`); answered `acked_many`. */
  Schema.Struct({ op: Schema.Literal("ack_all"), ancestry: Ancestry, session_key: OptionalKey }),
  /** `shown_to` names a bound channel session: list only the events not yet shown to it, and mark those listed shown (`pending --new`). */
  Schema.Struct({ op: Schema.Literal("pending"), ancestry: Ancestry, session_key: OptionalKey, shown_to: Schema.optionalKey(BusSessionId) }),
  Schema.Struct({ op: Schema.Literal("status") }),
  Schema.Struct({ op: Schema.Literal("roster") }),
  ChannelBindRequest,
  ChannelPublishRequest,
  Schema.Struct({
    op: Schema.Literal("channel_subscribe"),
    session: BusSessionId,
    patterns: Schema.Array(ChannelSubjectPattern).check(Schema.isMinLength(1), Schema.isMaxLength(BUS_CHANNEL_SUBS_MAX)),
  }),
  Schema.Struct({ op: Schema.Literal("channel_pending"), session: BusSessionId, filter: ChannelPendingFilter }),
  Schema.Struct({ op: Schema.Literal("channel_ack"), session: BusSessionId, c_seqs: CSeqs }),
  /** Stop delivering to a bound session so another machine can take it, and take it back; both answered `session_state`. */
  Schema.Struct({ op: Schema.Literal("session_pause"), session: BusSessionId }),
  Schema.Struct({ op: Schema.Literal("session_resume"), session: BusSessionId }),
  Schema.Struct({ op: Schema.Literal("handover") }),
]);
export type LocalRequest = typeof LocalRequest.Type;

/** What `ack` did: marked the event, or found it already marked. */
export const LocalAckState = Schema.Literals(["handled", "already"]);
export type LocalAckState = typeof LocalAckState.Type;

export const LocalErrorCode = Schema.Literals([
  "no_session",
  "bad_pattern",
  "unknown_event",
  "bad_request",
  "too_many_sessions",
  "too_many_patterns",
  "unbound",
]);
export type LocalErrorCode = typeof LocalErrorCode.Type;

export const LocalEvent = Schema.Struct({ op: Schema.Literal("event"), id: PositiveId, envelope: BusEnvelope });
export type LocalEvent = typeof LocalEvent.Type;

/** Where the daemon's hub socket stands. */
export const LocalHubState = Schema.Literals(["connected", "connecting", "refused", "unsubscribed", "handing_over"]);
export type LocalHubState = typeof LocalHubState.Type;

/** A hub state the daemon never leaves: it does not reconnect, so a session must act. */
export const LocalHubTerminal = Schema.Literals(["refused", "unsubscribed"]);
export type LocalHubTerminal = typeof LocalHubTerminal.Type;

/** One attached session and the patterns it holds, as `status` reports it. */
export const LocalSessionStatus = Schema.Struct({
  pid: PositiveId,
  session_key: OptionalKey,
  patterns: Schema.Array(Pattern),
  /** How many stored events the session has not handled, and when the oldest arrived (both absent from an older daemon; the time absent when none is pending). */
  pending: Schema.optionalKey(Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0))),
  oldest_pending_at: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(64))),
});

/** How many items remain or wait (zero or more). */
const Remainder = Schema.Number.check(Schema.isInt(), Schema.isBetween({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER }));

/** One live channel binding, as `status` reports it. */
export const LocalChannelBindingStatus = Schema.Struct({
  session: BusSessionId,
  runtime: Schema.Literals(BUS_SESSION_RUNTIMES),
  /** Push target PID, or null when the binding records none (e.g. a Claude Code session); absent from an older daemon. */
  pid: Schema.optionalKey(Schema.NullOr(PositiveId)),
  /** Whether a live local push connection currently serves this binding; absent from an older daemon. */
  push_live: Schema.optionalKey(Schema.Boolean),
  /** Count of stored unhandled, unsurfaced waking (`queue` or `steer`) frames; absent from an older daemon. */
  unshown_wakes: Schema.optionalKey(Remainder),
});

/** Where a session stands between this machine and another: delivered here, held while it moves, or held elsewhere. */
export const LocalHandoffState = Schema.Literals(["local", "paused", "away"]);
/** One session that is not `local`, as `status` reports it. */
export const LocalHandoff = Schema.Struct({ session: BusSessionId, state: LocalHandoffState });

/** The refusal that stopped the hub retries (`refused`): the gateway's HTTP status, its problem `code` when it sent one, and when. */
export const LocalHubRefusal = Schema.Struct({
  status: PositiveId,
  code: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(64))),
  at: Schema.String.check(Schema.isMaxLength(64)),
});

/** The store refusing writes: the store error's code and when it first refused. */
export const LocalStoreFault = Schema.Struct({
  code: Schema.String.check(Schema.isMaxLength(64)),
  since: Schema.String.check(Schema.isMaxLength(64)),
});

/** What `eris bus status` and a starting `eris bus run` read about the running daemon. */
export const LocalStatus = Schema.Struct({
  op: Schema.Literal("status"),
  pid: PositiveId,
  version: Schema.String.check(Schema.isMaxLength(64)),
  build: Schema.NullOr(Schema.String.check(Schema.isMaxLength(128))),
  exe: Schema.String.check(Schema.isMaxLength(4096)),
  started_at: Schema.String.check(Schema.isMaxLength(64)),
  hub: LocalHubState,
  hub_refusal: Schema.optionalKey(LocalHubRefusal),
  /** Present while the store refuses events, so none arrive. */
  store_fault: Schema.optionalKey(LocalStoreFault),
  /** Present while another machine keeps taking this machine id's hub socket. */
  hub_contested: Schema.optionalKey(Schema.Struct({ since: Schema.String.check(Schema.isMaxLength(64)) })),
  sessions: Schema.Array(LocalSessionStatus),
  /** The most sessions the daemon holds; absent from an older daemon, which holds 64. */
  max_sessions: Schema.optionalKey(PositiveId),
  /** Absent from an older daemon: never read as "no bindings". */
  channel_sessions: Schema.optionalKey(Schema.Array(LocalChannelBindingStatus)),
  /** The paused and away sessions; absent when there are none, and from an older daemon. */
  handoffs: Schema.optionalKey(Schema.Array(LocalHandoff)),
});
export type LocalStatus = typeof LocalStatus.Type;

/**
 * One live channel session as the hub's `roster` frame lists it: the vendored contract's own entry
 * schema (the `roster` member of `BusServerFrameV3`), so the local line can never admit what the hub
 * frame refuses.
 */
export const LocalRosterEntry = BusServerFrameV3.members[6].fields.sessions.value;
export type LocalRosterEntry = typeof LocalRosterEntry.Type;

/**
 * What `eris bus roster` reads: the hub link's state, and the last roster the hub pushed on the
 * current connection with when it arrived (`received_at`/`sessions` null until one has).
 */
export const LocalRoster = Schema.Struct({
  op: Schema.Literal("roster"),
  hub: LocalHubState,
  received_at: Schema.NullOr(Schema.String.check(Schema.isMaxLength(64))),
  sessions: Schema.NullOr(Schema.Array(LocalRosterEntry).check(Schema.isMaxLength(BUS_ROSTER_MAX))),
});
export type LocalRoster = typeof LocalRoster.Type;

export const LocalReply = Schema.Union([
  Schema.Struct({ op: Schema.Literal("attached"), pid: PositiveId, session_key: OptionalKey }),
  Schema.Struct({
    op: Schema.Literal("subscribed"),
    pid: PositiveId,
    session_key: OptionalKey,
    pattern: Pattern,
    /** How many stored events the subscribe replayed into the session (absent from an older daemon). */
    replayed: Schema.optionalKey(Remainder),
    stale_ms: Schema.optionalKey(PositiveId),
    hub_terminal: Schema.optionalKey(LocalHubTerminal),
  }),
  Schema.Struct({
    op: Schema.Literal("unwatched"),
    pid: PositiveId,
    session_key: OptionalKey,
    removed: Schema.Array(Pattern).check(Schema.isMaxLength(PATTERNS_PER_SESSION_MAX)),
    stale_ms: Schema.optionalKey(PositiveId),
    hub_terminal: Schema.optionalKey(LocalHubTerminal),
  }),
  Schema.Struct({ op: Schema.Literal("acked"), id: PositiveId, state: LocalAckState }),
  Schema.Struct({
    op: Schema.Literal("acked_many"),
    handled: Remainder,
    already: Remainder,
    unknown: Schema.Array(PositiveId).check(Schema.isMaxLength(ACK_MANY_MAX)),
  }),
  LocalEvent,
  Schema.Struct({
    op: Schema.Literal("pending"),
    events: Schema.Array(Schema.Struct({ id: PositiveId, envelope: BusEnvelope })).check(Schema.isMaxLength(PENDING_MAX)),
    more: Remainder,
    stale_ms: Schema.optionalKey(PositiveId),
    hub_terminal: Schema.optionalKey(LocalHubTerminal),
  }),
  LocalStatus,
  LocalRoster,
  Schema.Struct({ op: Schema.Literal("handing_over"), pid: PositiveId }),
  Schema.Struct({ op: Schema.Literal("channel_bound"), session: BusSessionId }),
  Schema.Struct({ op: Schema.Literal("session_state"), ...LocalHandoff.fields }),
  Schema.Struct({
    op: Schema.Literal("channel_subscribed"),
    session: BusSessionId,
    patterns: Schema.Array(ChannelSubjectPattern).check(Schema.isMaxLength(BUS_CHANNEL_SUBS_MAX)),
  }),
  Schema.Struct({
    op: Schema.Literal("channel_pending"),
    frames: Schema.Array(LocalChannelFrame).check(Schema.isMaxLength(PENDING_MAX)),
    more: Remainder,
  }),
  Schema.Struct({
    op: Schema.Literal("channel_acked"),
    handled: Remainder,
    already: Remainder,
    unknown: Schema.Array(PositiveId).check(Schema.isMaxLength(ACK_MANY_MAX)),
  }),
  Schema.Struct({ op: Schema.Literal("channel_event"), ...LocalChannelFrame.fields }),
  Schema.Struct({ op: Schema.Literal("channel_published"), id: BusPublishId, c_seq: Remainder, delivered: Remainder }),
  Schema.Struct({ op: Schema.Literal("channel_publish_unsent"), id: BusPublishId }),
  Schema.Struct({ op: Schema.Literal("error"), code: LocalErrorCode }),
]);
export type LocalReply = typeof LocalReply.Type;

/** Why a line was refused: too long, not JSON, or not a declared message. */
export type LocalLineError = "oversize" | "not_json" | "schema";

const strictRequest = HeraSchema.decodeResultStrict(LocalRequest);
const strictReply = HeraSchema.decodeResultStrict(LocalReply);

function decodeLine<A>(
  line: string,
  maxBytes: number,
  decode: (input: unknown) => Result.Result<A, unknown>,
): Result.Result<A, LocalLineError> {
  if (Buffer.byteLength(line, "utf8") > maxBytes) return Result.fail("oversize");
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return Result.fail("not_json");
  }
  return Result.mapError(decode(parsed), (): LocalLineError => "schema");
}

/** Decode one request line (without its newline). */
export function decodeLocalRequest(line: string): Result.Result<LocalRequest, LocalLineError> {
  return decodeLine(line, LOCAL_LINE_MAX, strictRequest);
}

/** Decode one reply line (without its newline), at most `maxBytes` long. */
export function decodeLocalReply(line: string, maxBytes: number = LOCAL_REPLY_MAX): Result.Result<LocalReply, LocalLineError> {
  return decodeLine(line, maxBytes, strictReply);
}

/** One message as a line, newline included. */
export function encodeLocal(message: LocalRequest | LocalReply): string {
  return `${JSON.stringify(message)}\n`;
}
