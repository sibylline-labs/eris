/**
 * `bus-wire@2` (replay): what crosses the Bus WebSocket and the headers the
 * gateway sets on the upgrade it forwards to the hub. eris vendors this file with
 * `bus-envelope.ts`, so it imports only `effect`, `@sibylline-labs/hera/core` and that
 * sibling.
 *
 * Design invariants it encodes:
 * - Every client-sent string is bounded by a pattern, a literal or a safe-integer range, and a
 * client frame is strict: an undeclared key is refused, so a client cannot park a field in the
 * hub's decode path. A client frame is also size-bounded (`BUS_FRAME_MAX_BYTES`), checked by the
 * reader before it decodes.
 * - A cursor is moved by a client `ack` frame and by nothing else. The hub's `event` frame never
 * moves it, so a pushed event that never reached local SQLite stays pending.
 * - `hello` reports the head, the cursor and the `floor` on connect: the highest seq the hub no
 * longer stores. A seq at or below the floor can never be replayed; every seq above it can.
 * - Replay is asked for, never pushed unasked: a client sends `replay {after}` and the hub answers
 * at most `BUS_REPLAY_PAGE` stored rows above `max(after, floor)` as ordinary `event` frames,
 * oldest first, then one `replayed {through, floor, more}`. `through` is the highest seq the page
 * covered (the head when it found no row); `more` is `through < head`. While `more` holds, the hub
 * pushes no live event to that socket: a row appended meanwhile arrives in a later page. A push
 * the hub sent before it read the `replay` (between `hello` and the request) can precede the
 * page that re-sends it, so a client holds every `event` while its replay is open and applies
 * the held seqs at or below `through` ascending at each `replayed`: then each seq is stored
 * once, in order. A client that never sends `replay` (a `bus-wire@1` client) gets every live
 * push, as before.
 * - A `replayed` page's `floor` is per socket: the retention floor, raised to the highest seq in the
 * page the hub withholds from that socket's member (a `gh:*` row their GitHub access does not
 * cover). A client acks a floor above its stored prefix as it acks a retention floor,
 * so a withheld seq never stalls its cursor.
 * - A `replay` never moves a cursor: only an `ack` does.
 * - The four identity headers come from the gateway's `ACCOUNTS.verify` answer (the org, the
 * member, and the id of the token that authenticated the connect) and the machine the client
 * names; the hub validates all four again and acts on its own object name, never on a header's
 * org. The token id is never the token: it is what a revocation
 * names.
 * - New required fields or removed frames are a new version. `@2` is one: a
 * `bus-wire@1` hub refuses `replay` (1008), and a `@2` client refuses a `hello` without `floor`.
 *
 * `bus-wire@3` adds the fleet channel beside the `@2` frames, as separate
 * exports so a `@2` hub keeps decoding with `decodeBusClientFrame` unchanged:
 * - Client frames `session_attach`, `session_detach`, `subscribe`, `publish` and `channel_ack`;
 * server frames `channel_event` and `roster`, and an `error` whose code vocabulary is the PRD's
 * channel refusals plus `session_unknown`. `decodeBusClientFrameV3` and `decodeBusServerFrameV3`
 * admit every `@1`/`@2` frame too. It is a version because a `@2` hub refuses the new client
 * frames and a `@2` client refuses the new server frames and codes.
 * - A channel frame is bounded by `BUS_CHANNEL_FRAME_MAX_BYTES`, not `BUS_FRAME_MAX_BYTES`: a
 * `publish` carries a body of up to 2048 UTF-8 bytes, which JSON can escape to six bytes each.
 * - A session is named on every frame that acts for one, because one socket (a developer's
 * `eris bus run`) multiplexes many sessions. A `publish` with no `session` is the operator's own,
 * admitted only on a member socket. `c_seq` is the channel log's position, separate from the
 * envelope `seq`, and moves a session's channel cursor only through `channel_ack`.
 * - A `roster` names sessions by id, agent slug, runtime and bindings, never a person.
 * - A session's event subscriptions live on the hub: `event_subscribe` and
 * `event_unsubscribe` change them, `session_event` carries one owed envelope to the socket that holds
 * the session, and `event_ack` settles every seq up to its own. They are separate from the machine's
 * `event`/`ack` cursor. Within one ownership `session_event` seqs ascend and an un-acked one can
 * repeat after a re-attach or an `event_subscribe` without `from_now`, so a client dedupes on `seq`.
 * The hub sends at most `BUS_REPLAY_PAGE` stored events before it waits for an `event_ack`.
 * - A session has one owner. A `session_attach` from another socket acting for the same member takes
 * it over, and the previous owner gets `session_handover`: it stops acting for the session and does
 * not attach it again unless its user brings the session back.
 * - A `publish` with `ack: true` is answered by `published` or by `error` naming its id. Without `ack`
 * success is silent, so a client that cannot decode `published` never receives it. A hub that does
 * not know `ack` refuses the frame as `bad_frame`.
 * - New frames are appended to the unions: a reader may index `BusServerFrameV3.members`.
 */

import * as Schema from "effect/Schema";
import type * as Result from "effect/Result";
import { HeraSchema } from "@sibylline-labs/hera/core";
import type { HeraSchemaError } from "@sibylline-labs/hera/core";
import { BUS_TYPES, BusEnvelope, ISO_UTC_DATETIME, SUBJECT_MAX, parseSubjectPattern } from "./envelope";
import {
  BUS_CHANNEL_SUBS_MAX,
  BUS_SESSION_RUNTIMES,
  BUS_SESSION_STATES,
  BusAgentName,
  BusChannelMessage,
  BusIssueKey,
  BusLaneSlug,
  BusRepo,
  BusSessionId,
  ChannelSubjectPattern,
} from "./channel";

export const BUS_WIRE_SCHEMA = "bus-wire@2";
/** The channel extension's version. `BUS_WIRE_SCHEMA` names what the hub speaks today. */
export const BUS_WIRE_V3_SCHEMA = "bus-wire@3";

/** The public route a machine client connects to: a GET with `Upgrade: websocket` and
 * the `eris login` Bearer token. */
export const BUS_CONNECT_PATH = "/v1/bus/connect";
/** Where a member mints an `obl_` sandbox lease: `POST`, and `DELETE <path>/<lease id>` revokes one. */
export const BUS_LEASES_PATH = "/v1/bus/leases";
/** Where a member publishes a channel message as the operator: `POST`. */
export const BUS_PUBLISH_PATH = "/v1/bus/publish";
/** Where a `bus:write` token reports a CI run: `POST` one `ci.run` `bus-envelope@1`. */
export const BUS_CI_EVENTS_PATH = "/v1/bus/ci-events";
/** Where a `bus:write` token emits a host notice: `POST` one `host.notice` `bus-envelope@1`. */
export const BUS_HOST_NOTICES_PATH = "/v1/bus/host-notices";
/** Canonical allowlisted `url` for `host.notice` envelopes. */
export const BUS_HOST_NOTICES_URL = "https://dash.sibylline.group/bus";
/** The query parameter carrying the client's `BusMachineId` on a connect. Not a header: the gateway
 * reads no client-sent `x-bus-*` header, and builds the four below from verify and this value. */
export const BUS_MACHINE_QUERY = "machine";
/** The connect query parameter that asks for an ephemeral read: exactly `1`. An ephemeral
 * connect gets the hello, pushes and replays but leaves no cursor row, so a one-shot reader
 * (`eris bus pull`, `eris doctor`) is not listed as a machine; its `ack` is refused. */
export const BUS_EPHEMERAL_QUERY = "ephemeral";

/** The bearer route that lists machines: a `GET` answers `BusMachinesResult`, a member's own or an
 * admin's whole org. It is also the prefix that removes one of the caller's machines:
 * `DELETE /v1/bus/machines/<machine_id>`, with `?member=<member ulid>` for an admin naming another member's. */
export const BUS_MACHINES_PATH = "/v1/bus/machines";
/** The bearer route that lists the org's newest log rows: `GET`, with `?limit=<1..BUS_RECENT_MAX>`. */
export const BUS_RECENT_PATH = "/v1/bus/recent";
/** The query parameter naming whose machine a `DELETE` removes; absent, the caller's own. */
export const BUS_MEMBER_QUERY = "member";

/** The identity headers on a forwarded upgrade. */
export const BUS_ORG_HEADER = "x-bus-org";
export const BUS_MEMBER_HEADER = "x-bus-member";
export const BUS_MACHINE_HEADER = "x-bus-machine";
/** The id (not the plaintext) of the user token `verify` admitted the connect with. */
export const BUS_TOKEN_ID_HEADER = "x-bus-token-id";
/** The ISO instant the admitted user token expires at; absent for a token that never expires. The
 * bus closes the socket then. */
export const BUS_TOKEN_EXPIRES_AT_HEADER = "x-bus-token-expires-at";
/** The id (never the plaintext) of the `obl_` lease the gateway admitted a channel connect with, sent
 * instead of the member and token headers. */
export const BUS_LEASE_ID_HEADER = "x-bus-lease-id";
/** The id (never the plaintext) of the `service` token the gateway admitted a connect with, sent instead of the
 * member and token headers. Beside any of those, or a lease's, the connect is refused. */
export const BUS_SERVICE_TOKEN_HEADER = "x-bus-service-token";
/** Set to `1` on a forwarded upgrade the gateway admitted with `ephemeral=1`; absent otherwise. */
export const BUS_EPHEMERAL_HEADER = "x-bus-ephemeral";
/** Set to `1` on a forwarded upgrade whose member's token `verify` admits at `bus:write`; absent
 * otherwise, and the hub then refuses that socket's `publish` frames `scope_denied`. */
export const BUS_WRITE_HEADER = "x-bus-write";

/** The largest client frame, in UTF-8 bytes. An ack is about thirty. */
export const BUS_FRAME_MAX_BYTES = 1024;
/** The most sockets one org's object holds at once. */
export const BUS_SOCKETS_MAX = 64;
/** The most rows one `replay` answers: about 550 KB at the envelope's 5.5 KB bound. */
export const BUS_REPLAY_PAGE = 100;
/** The largest `bus-wire@3` channel frame, in UTF-8 bytes: a 2048-byte body escaped at six bytes a
 * character, plus the frame's other fields. */
export const BUS_CHANNEL_FRAME_MAX_BYTES = 16_384;
/** The most sessions one `roster` lists: the `bus-max-sockets-per-org` fallback. */
export const BUS_ROSTER_MAX = 256;
/** The most event patterns one session holds on the hub. */
export const BUS_EVENT_SUBS_MAX = 32;
/** The most sessions with event subscriptions one member holds on the hub; one more drops their longest-parked. */
export const BUS_EVENT_SESSIONS_MAX = 256;
/** The most un-acked channel messages a session's new owner is sent, the newest of them. */
export const BUS_SESSION_INBOX_MAX = 500;
/** The named event filters a subscription may ask for; `bus-event-filter.ts` says what each drops. */
export const BUS_EVENT_PRESETS = ["tpm", "tpm-intake"] as const;
export type BusEventPreset = (typeof BUS_EVENT_PRESETS)[number];
/** The widest `active_within_seconds` a publish may ask for: seven days. */
export const BUS_ACTIVE_WITHIN_MAX_SECONDS = 604_800;

/** A machine id the client names: a bounded token, safe as a Durable Object tag and a SQL key. */
export const BusMachineId = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/, { expected: "a bus machine id" }),
);
export type BusMachineId = typeof BusMachineId.Type;

/** A log position: a positive safe integer. */
const Seq = Schema.Number.check(Schema.isInt(), Schema.isBetween({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER }));
/** A position that may be zero: an empty log's head, a cursor nothing has acked. */
const Position = Schema.Number.check(Schema.isInt(), Schema.isBetween({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER }));

const AckFrame = Schema.Struct({
  t: Schema.Literal("ack"),
  seq: Seq, // lint-unread: wire contract field; its reader is the Bus DO's ack path, read by name in the hub
});
const ReplayFrame = Schema.Struct({
  t: Schema.Literal("replay"),
  after: Position, // lint-unread: wire contract field; its reader is the Bus DO's replay path, read by name in the hub
});

/** Client to hub: an ack moves the cursor; a replay asks for the stored rows above `after`. */
export const BusClientFrame = Schema.Union([AckFrame, ReplayFrame]);
export type BusClientFrame = typeof BusClientFrame.Type;

const HelloFrame = Schema.Struct({
  t: Schema.Literal("hello"),
  seq_head: Position, // lint-unread: wire contract field; its reader is the bus client (eris hub.ts), outside this workspace
  cursor: Position, // lint-unread: wire contract field; its reader is the bus client (eris hub.ts), outside this workspace
  floor: Position,
});
const EventFrame = Schema.Struct({
  t: Schema.Literal("event"),
  seq: Seq, // lint-unread: wire contract field; its reader is the bus client (eris hub.ts), outside this workspace
  envelope: BusEnvelope, // lint-unread: wire contract field; its reader is the bus client (eris hub.ts), outside this workspace
});
const AckedFrame = Schema.Struct({
  t: Schema.Literal("acked"),
  cursor: Position, // lint-unread: wire contract field; its reader is the bus client (eris hub.ts), outside this workspace
});
const ReplayedFrame = Schema.Struct({
  t: Schema.Literal("replayed"),
  through: Position,
  floor: Position,
  more: Schema.Boolean, // lint-unread: wire contract field; its reader is the bus client (eris hub.ts), outside this workspace
});

/** Hub to client. */
export const BusServerFrame = Schema.Union([
  HelloFrame,
  EventFrame,
  AckedFrame,
  ReplayedFrame,
  Schema.Struct({ t: Schema.Literal("error"), code: Schema.Literals(["bad_frame", "ack_beyond_head"]) }),
]);
export type BusServerFrame = typeof BusServerFrame.Type;

// ---------------------------------------------------------------------------
// bus-wire@3: the fleet channel 
// ---------------------------------------------------------------------------

/** A client's id for one publish, the hub's per-session dedupe key. */
export const BusPublishId = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/, { expected: "a publish id" }));
export type BusPublishId = typeof BusPublishId.Type;
const Timestamp = Schema.String.check(Schema.isPattern(ISO_UTC_DATETIME, { expected: "an ISO 8601 UTC datetime" }));

/** A publish's activity window: deliver only to sessions whose `last_active_at` is this many seconds old or newer. */
export const BusActiveWithinSeconds = Schema.Number.check(Schema.isInt(), Schema.isBetween({ minimum: 1, maximum: BUS_ACTIVE_WITHIN_MAX_SECONDS }));
export type BusActiveWithinSeconds = typeof BusActiveWithinSeconds.Type;

/** Attach a session to this socket, or update an attached one (its liveness, its bindings). The
 * session joins `session:<id>` and each bound `agent:`, `issue:`, `repo:` and `lane:` subject. */
const SessionAttachFrame = Schema.Struct({
  t: Schema.Literal("session_attach"),
  session: BusSessionId,
  runtime: Schema.Literals(BUS_SESSION_RUNTIMES),
  agent: Schema.optionalKey(BusAgentName),
  repo: Schema.optionalKey(BusRepo),
  issue: Schema.optionalKey(BusIssueKey),
  lane: Schema.optionalKey(BusLaneSlug),
  caller_session: Schema.optionalKey(Schema.NullOr(BusSessionId)),
  state: Schema.optionalKey(Schema.Literals(BUS_SESSION_STATES)),
  /** The session's last real activity as its client recorded it; the hub keeps the later of this and its own, never past its clock. */
  last_active_at: Schema.optionalKey(Timestamp),
});
const SessionDetachFrame = Schema.Struct({
  t: Schema.Literal("session_detach"),
  session: BusSessionId,
});
const SubscribeFrame = Schema.Struct({
  t: Schema.Literal("subscribe"),
  session: BusSessionId,
  patterns: Schema.Array(ChannelSubjectPattern).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(BUS_CHANNEL_SUBS_MAX),
    Schema.isUnique(),
  ),
});
const PublishFrame = Schema.Struct({
  t: Schema.Literal("publish"),
  id: BusPublishId,
  session: Schema.optionalKey(BusSessionId),
  message: BusChannelMessage,
  active_within_seconds: Schema.optionalKey(BusActiveWithinSeconds),
  /** Ask the hub to confirm an admitted publish with a `published` frame. */
  ack: Schema.optionalKey(Schema.Literal(true)),
});
const ChannelAckFrame = Schema.Struct({
  t: Schema.Literal("channel_ack"),
  session: BusSessionId,
  c_seq: Seq,
});

/** An envelope subject or a prefix glob over the envelope forms (`linear:issue:*`), never a channel subject. */
export const EventSubjectPattern = Schema.String.check(
  Schema.isMaxLength(SUBJECT_MAX),
  Schema.isPattern(/^(?:gh|linear|logfire|yak|executor|demeter|gates|ci|mandate|host):[!-~]+$/, { expected: "an envelope subject form" }),
  Schema.makeFilter((raw: string) => parseSubjectPattern(raw) !== null, { expected: "a bus subject or a prefix glob" }),
);
const EventPatterns = Schema.Array(EventSubjectPattern).check(Schema.isMinLength(1), Schema.isMaxLength(BUS_EVENT_SUBS_MAX), Schema.isUnique());
/** Add event patterns to an attached session, or replace the filter of ones it has. `from_now` starts them
 * at the head; without it they start at the session's cursor (the log's floor for its first patterns). */
const EventSubscribeFrame = Schema.Struct({
  t: Schema.Literal("event_subscribe"),
  session: BusSessionId,
  patterns: EventPatterns,
  preset: Schema.optionalKey(Schema.Literals(BUS_EVENT_PRESETS)),
  exclude_types: Schema.optionalKey(Schema.Array(Schema.Literals(BUS_TYPES)).check(Schema.isMaxLength(BUS_TYPES.length), Schema.isUnique())),
  from_now: Schema.optionalKey(Schema.Boolean), // lint-unread: wire contract field; its reader is the Bus DO's session event steps, in the hub
});
/** Drop event patterns from an attached session; no `patterns` drops all of them and the session's cursor. */
const EventUnsubscribeFrame = Schema.Struct({
  t: Schema.Literal("event_unsubscribe"),
  session: BusSessionId,
  patterns: Schema.optionalKey(EventPatterns),
});
/** Settle every event up to `seq` for an attached session. */
const EventAckFrame = Schema.Struct({
  t: Schema.Literal("event_ack"),
  session: BusSessionId,
  seq: Seq, // lint-unread: wire contract field; its reader is the Bus DO's session event steps, in the hub
});

/** The channel half of the `@3` client frames. */
export const BusChannelClientFrame = Schema.Union([SessionAttachFrame, SessionDetachFrame, SubscribeFrame, PublishFrame, ChannelAckFrame, EventSubscribeFrame, EventUnsubscribeFrame, EventAckFrame]);
export type BusChannelClientFrame = typeof BusChannelClientFrame.Type;

/** Every `bus-wire@3` client frame: the `@2` frames and the channel frames. */
export const BusClientFrameV3 = Schema.Union([
  AckFrame,
  ReplayFrame,
  SessionAttachFrame,
  SessionDetachFrame,
  SubscribeFrame,
  PublishFrame,
  ChannelAckFrame,
  EventSubscribeFrame,
  EventUnsubscribeFrame,
  EventAckFrame,
]);
export type BusClientFrameV3 = typeof BusClientFrameV3.Type;

/** The `@3` refusal codes: the `@2` ones and the channel's ( error table), plus
 * `session_unknown` for a frame naming a session this socket has not attached. */
export const BUS_WIRE_V3_ERROR_CODES = [
  "bad_frame",
  "ack_beyond_head",
  "scope_denied",
  "wake_forbidden",
  "secret_in_payload",
  "payload_too_large",
  "rate_limited",
  "session_unknown",
] as const;
export type BusWireV3ErrorCode = (typeof BUS_WIRE_V3_ERROR_CODES)[number];

/** One channel message delivered to one attached session. `from` is the publishing session, or
 * `operator` for a member's own publish; `message.delivery` is the delivery the hub admitted. */
const ChannelEventFrame = Schema.Struct({
  t: Schema.Literal("channel_event"),
  c_seq: Seq,
  session: BusSessionId,
  from: Schema.Union([Schema.Literal("operator"), BusSessionId]),
  sent_at: Timestamp, // lint-unread: wire contract field; its reader is the bus client (the eris bridges), outside this workspace
  message: BusChannelMessage,
});

/** One live session, as `eris bus roster` shows it. */
const RosterEntry = Schema.Struct({
  session: BusSessionId,
  runtime: Schema.Literals(BUS_SESSION_RUNTIMES),
  agent: Schema.optionalKey(BusAgentName),
  repo: Schema.optionalKey(BusRepo),
  issue: Schema.optionalKey(BusIssueKey),
  lane: Schema.optionalKey(BusLaneSlug),
  caller_session: Schema.NullOr(BusSessionId),
  state: Schema.Literals(BUS_SESSION_STATES),
  attached_at: Timestamp,
  last_active_at: Schema.optionalKey(Timestamp),
});
export type BusRosterSession = typeof RosterEntry.Type;
const RosterFrame = Schema.Struct({
  t: Schema.Literal("roster"),
  sessions: Schema.Array(RosterEntry).check(Schema.isMaxLength(BUS_ROSTER_MAX)),
});
const ErrorFrameV3 = Schema.Struct({
  t: Schema.Literal("error"),
  code: Schema.Literals(BUS_WIRE_V3_ERROR_CODES),
  ref: Schema.optionalKey(BusPublishId),
});

/** One envelope owed to one attached session by its event subscriptions. */
const SessionEventFrame = Schema.Struct({
  t: Schema.Literal("session_event"),
  session: BusSessionId,
  seq: Seq, // lint-unread: wire contract field; its reader is the bus client (the eris daemon and bridges), outside this workspace
  envelope: BusEnvelope, // lint-unread: wire contract field; its reader is the bus client (the eris daemon and bridges), outside this workspace
});
/** Another socket of the same member took the session: this one no longer holds it. */
const SessionHandoverFrame = Schema.Struct({
  t: Schema.Literal("session_handover"),
  session: BusSessionId,
  new_owner_machine: BusMachineId,
});

/** The answer to a `publish` that set `ack`: its position in the channel log and how many sessions
 * took it, both 0 for a repeat `(sender, id)`. */
const PublishedFrame = Schema.Struct({
  t: Schema.Literal("published"),
  id: BusPublishId,
  c_seq: Schema.Union([Seq, Schema.Literal(0)]),
  delivered: Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0)),
});

/** Every `bus-wire@3` server frame: the `@2` frames, an error with the widened codes, and the channel frames. */
export const BusServerFrameV3 = Schema.Union([
  HelloFrame,
  EventFrame,
  AckedFrame,
  ReplayedFrame,
  ErrorFrameV3,
  ChannelEventFrame,
  RosterFrame,
  SessionEventFrame,
  SessionHandoverFrame,
  PublishedFrame,
]);
export type BusServerFrameV3 = typeof BusServerFrameV3.Type;

/** Decode a client frame, refusing any key the schema does not declare. Synchronous, so it runs
 * inside a Durable Object message handler; the error's issues are value-stripped. */
export function decodeBusClientFrame(raw: unknown): Result.Result<BusClientFrame, HeraSchemaError> {
  return HeraSchema.decodeResultStrict(BusClientFrame, raw);
}

/** Decode a `bus-wire@3` client frame (a `@1`/`@2` frame or a channel frame), refusing any key the
 * schema does not declare. The reader checks `BUS_CHANNEL_FRAME_MAX_BYTES` before it decodes. */
export function decodeBusClientFrameV3(raw: unknown): Result.Result<BusClientFrameV3, HeraSchemaError> {
  return HeraSchema.decodeResultStrict(BusClientFrameV3, raw);
}

/** Decode a `bus-wire@3` server frame strictly: what a `@3` client runs on every hub frame. */
export function decodeBusServerFrameV3(raw: unknown): Result.Result<BusServerFrameV3, HeraSchemaError> {
  return HeraSchema.decodeResultStrict(BusServerFrameV3, raw);
}
