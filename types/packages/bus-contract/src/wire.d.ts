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
import type { HeraSchemaError } from "@sibylline-labs/hera/core";
export declare const BUS_WIRE_SCHEMA = "bus-wire@2";
/** The channel extension's version. `BUS_WIRE_SCHEMA` names what the hub speaks today. */
export declare const BUS_WIRE_V3_SCHEMA = "bus-wire@3";
/** The public route a machine client connects to: a GET with `Upgrade: websocket` and
 * the `eris login` Bearer token. */
export declare const BUS_CONNECT_PATH = "/v1/bus/connect";
/** Where a member mints an `obl_` sandbox lease: `POST`, and `DELETE <path>/<lease id>` revokes one. */
export declare const BUS_LEASES_PATH = "/v1/bus/leases";
/** Where a member publishes a channel message as the operator: `POST`. */
export declare const BUS_PUBLISH_PATH = "/v1/bus/publish";
/** Where a `bus:write` token reports a CI run: `POST` one `ci.run` `bus-envelope@1`. */
export declare const BUS_CI_EVENTS_PATH = "/v1/bus/ci-events";
/** Where a `bus:write` token emits a host notice: `POST` one `host.notice` `bus-envelope@1`. */
export declare const BUS_HOST_NOTICES_PATH = "/v1/bus/host-notices";
/** Canonical allowlisted `url` for `host.notice` envelopes. */
export declare const BUS_HOST_NOTICES_URL = "https://dash.sibylline.group/bus";
/** The query parameter carrying the client's `BusMachineId` on a connect. Not a header: the gateway
 * reads no client-sent `x-bus-*` header, and builds the four below from verify and this value. */
export declare const BUS_MACHINE_QUERY = "machine";
/** The connect query parameter that asks for an ephemeral read: exactly `1`. An ephemeral
 * connect gets the hello, pushes and replays but leaves no cursor row, so a one-shot reader
 * (`eris bus pull`, `eris doctor`) is not listed as a machine; its `ack` is refused. */
export declare const BUS_EPHEMERAL_QUERY = "ephemeral";
/** The bearer route that lists machines: a `GET` answers `BusMachinesResult`, a member's own or an
 * admin's whole org. It is also the prefix that removes one of the caller's machines:
 * `DELETE /v1/bus/machines/<machine_id>`, with `?member=<member ulid>` for an admin naming another member's. */
export declare const BUS_MACHINES_PATH = "/v1/bus/machines";
/** The bearer route that lists the org's newest log rows: `GET`, with `?limit=<1..BUS_RECENT_MAX>`. */
export declare const BUS_RECENT_PATH = "/v1/bus/recent";
/** The query parameter naming whose machine a `DELETE` removes; absent, the caller's own. */
export declare const BUS_MEMBER_QUERY = "member";
/** The identity headers on a forwarded upgrade. */
export declare const BUS_ORG_HEADER = "x-bus-org";
export declare const BUS_MEMBER_HEADER = "x-bus-member";
export declare const BUS_MACHINE_HEADER = "x-bus-machine";
/** The id (not the plaintext) of the user token `verify` admitted the connect with. */
export declare const BUS_TOKEN_ID_HEADER = "x-bus-token-id";
/** The ISO instant the admitted user token expires at; absent for a token that never expires. The
 * bus closes the socket then. */
export declare const BUS_TOKEN_EXPIRES_AT_HEADER = "x-bus-token-expires-at";
/** The id (never the plaintext) of the `obl_` lease the gateway admitted a channel connect with, sent
 * instead of the member and token headers. */
export declare const BUS_LEASE_ID_HEADER = "x-bus-lease-id";
/** The id (never the plaintext) of the `service` token the gateway admitted a connect with, sent instead of the
 * member and token headers. Beside any of those, or a lease's, the connect is refused. */
export declare const BUS_SERVICE_TOKEN_HEADER = "x-bus-service-token";
/** Set to `1` on a forwarded upgrade the gateway admitted with `ephemeral=1`; absent otherwise. */
export declare const BUS_EPHEMERAL_HEADER = "x-bus-ephemeral";
/** Set to `1` on a forwarded upgrade whose member's token `verify` admits at `bus:write`; absent
 * otherwise, and the hub then refuses that socket's `publish` frames `scope_denied`. */
export declare const BUS_WRITE_HEADER = "x-bus-write";
/** The largest client frame, in UTF-8 bytes. An ack is about thirty. */
export declare const BUS_FRAME_MAX_BYTES = 1024;
/** The most sockets one org's object holds at once. */
export declare const BUS_SOCKETS_MAX = 64;
/** The most rows one `replay` answers: about 550 KB at the envelope's 5.5 KB bound. */
export declare const BUS_REPLAY_PAGE = 100;
/** The largest `bus-wire@3` channel frame, in UTF-8 bytes: a 2048-byte body escaped at six bytes a
 * character, plus the frame's other fields. */
export declare const BUS_CHANNEL_FRAME_MAX_BYTES = 16384;
/** The most sessions one `roster` lists: the `bus-max-sockets-per-org` fallback. */
export declare const BUS_ROSTER_MAX = 256;
/** The most event patterns one session holds on the hub. */
export declare const BUS_EVENT_SUBS_MAX = 32;
/** The most sessions with event subscriptions one member holds on the hub; one more drops their longest-parked. */
export declare const BUS_EVENT_SESSIONS_MAX = 256;
/** The most un-acked channel messages a session's new owner is sent, the newest of them. */
export declare const BUS_SESSION_INBOX_MAX = 500;
/** The named event filters a subscription may ask for; `bus-event-filter.ts` says what each drops. */
export declare const BUS_EVENT_PRESETS: readonly ["tpm", "tpm-intake"];
export type BusEventPreset = (typeof BUS_EVENT_PRESETS)[number];
/** The widest `active_within_seconds` a publish may ask for: seven days. */
export declare const BUS_ACTIVE_WITHIN_MAX_SECONDS = 604800;
/** A machine id the client names: a bounded token, safe as a Durable Object tag and a SQL key. */
export declare const BusMachineId: Schema.String;
export type BusMachineId = typeof BusMachineId.Type;
/** Client to hub: an ack moves the cursor; a replay asks for the stored rows above `after`. */
export declare const BusClientFrame: Schema.Union<readonly [Schema.Struct<{
    readonly t: Schema.Literal<"ack">;
    readonly seq: Schema.Number;
}>, Schema.Struct<{
    readonly t: Schema.Literal<"replay">;
    readonly after: Schema.Number;
}>]>;
export type BusClientFrame = typeof BusClientFrame.Type;
/** Hub to client. */
export declare const BusServerFrame: Schema.Union<readonly [Schema.Struct<{
    readonly t: Schema.Literal<"hello">;
    readonly seq_head: Schema.Number;
    readonly cursor: Schema.Number;
    readonly floor: Schema.Number;
}>, Schema.Struct<{
    readonly t: Schema.Literal<"event">;
    readonly seq: Schema.Number;
    readonly envelope: Schema.Struct<{
        readonly envelope: Schema.Literal<"bus-envelope@1">;
        readonly type: Schema.Literals<readonly ("ask" | "linear.issue" | "logfire.alert" | "gh.issue_comment" | "gh.pull_request" | "linear.comment" | "linear.document" | "gh.pull_request_review" | "gh.pull_request_review_comment" | "gh.check_suite" | "gh.workflow_run" | "gh.push" | "executor.event" | "yak.checkpoint" | "demeter.run" | "demeter.template" | "linear.agent_session" | "gates.policy" | "ci.run" | "mandate.request" | "mandate.node" | "host.notice")[]>;
        readonly action: Schema.Literals<readonly ("update" | "fixed" | "edited" | "released" | "revoked" | "answered" | "withdrawn" | "held" | "deleted" | "cleared" | "running" | "in_progress" | "queued" | "completed" | "stopped" | "waiting_human" | "budget_exceeded" | "cancelled" | "succeeded" | "failed" | "create" | "fired" | "passed" | "closed" | "opened" | "updated" | "remove" | "assigned" | "auto_merge_disabled" | "auto_merge_enabled" | "converted_to_draft" | "demilestoned" | "dequeued" | "enqueued" | "labeled" | "locked" | "milestoned" | "ready_for_review" | "reopened" | "review_request_removed" | "review_requested" | "stacked" | "synchronize" | "unassigned" | "unlabeled" | "unlocked" | "dismissed" | "submitted" | "created" | "pinned" | "unpinned" | "requested" | "rerequested" | "pushed" | "errored" | "emitted" | "triaged" | "fix-started" | "pr-open" | "merged" | "wont-fix" | "exported" | "warmed" | "prompted" | "signed")[]>;
        readonly subjects: Schema.$Array<Schema.brand<Schema.String, "BusSubject">>;
        readonly actor: Schema.String;
        readonly actor_trust: Schema.Literals<readonly ["operator", "ours", "external"]>;
        readonly url: Schema.String;
        readonly occurred_at: Schema.String;
        readonly delivery_id: Schema.String;
        readonly facts: Schema.Struct<{
            readonly state_type: Schema.optionalKey<Schema.Literals<readonly ["triage", "backlog", "unstarted", "started", "completed", "canceled"]>>;
            readonly from_state_type: Schema.optionalKey<Schema.Literals<readonly ["triage", "backlog", "unstarted", "started", "completed", "canceled"]>>;
            readonly changed: Schema.optionalKey<Schema.$Array<Schema.Literals<readonly ["assignee", "cycle", "delegate", "description", "due_date", "estimate", "labels", "parent", "priority", "project", "project_milestone", "state", "title", "other"]>>>;
            readonly priority: Schema.optionalKey<Schema.Number>;
            readonly merged: Schema.optionalKey<Schema.Boolean>;
            readonly draft: Schema.optionalKey<Schema.Boolean>;
            readonly head_sha: Schema.optionalKey<Schema.String>;
            readonly status: Schema.optionalKey<Schema.Literals<readonly ["queued", "in_progress", "completed", "requested", "waiting", "pending"]>>;
            readonly conclusion: Schema.optionalKey<Schema.Literals<readonly ["success", "failure", "neutral", "cancelled", "skipped", "timed_out", "action_required", "stale", "startup_failure"]>>;
            readonly review_state: Schema.optionalKey<Schema.Literals<readonly ["approved", "changes_requested", "commented", "dismissed"]>>;
            readonly review_request: Schema.optionalKey<Schema.Literals<readonly ["comment", "reviewer"]>>;
            readonly ask_id: Schema.optionalKey<Schema.String>;
            readonly option: Schema.optionalKey<Schema.String>;
            readonly door: Schema.optionalKey<Schema.Literals<readonly ["one-way", "two-way"]>>;
            readonly blocking: Schema.optionalKey<Schema.Boolean>;
            readonly via: Schema.optionalKey<Schema.Literals<readonly ["slack", "cli", "dash", "timeout"]>>;
            readonly comment_kind: Schema.optionalKey<Schema.Literals<readonly ["gate_receipt", "doctrine", "close_ledger", "claim_notice", "deploy_wait", "review_verdict", "handback", "socrates_bot", "ask_mirror", "evidence", "train_hold"]>>;
            readonly gate_verdict: Schema.optionalKey<Schema.Literals<readonly ["pass", "fail", "blocking"]>>;
            readonly rows: Schema.optionalKey<Schema.Number>;
            readonly app: Schema.optionalKey<Schema.String>;
            readonly event: Schema.optionalKey<Schema.String>;
            readonly event_id: Schema.optionalKey<Schema.String>;
            readonly subscription_id: Schema.optionalKey<Schema.String>;
            readonly label_ids: Schema.optionalKey<Schema.$Array<Schema.String>>;
            readonly run_id: Schema.optionalKey<Schema.String>;
            readonly template_id: Schema.optionalKey<Schema.String>;
            readonly exported: Schema.optionalKey<Schema.Boolean>;
            readonly has_pr: Schema.optionalKey<Schema.Boolean>;
            readonly error_code: Schema.optionalKey<Schema.String>;
            readonly bundle_sha: Schema.optionalKey<Schema.String>;
            readonly ref: Schema.optionalKey<Schema.String>;
            readonly failed_gate: Schema.optionalKey<Schema.String>;
            readonly runner_size: Schema.optionalKey<Schema.String>;
            readonly request_id: Schema.optionalKey<Schema.String>;
            readonly mandate_id: Schema.optionalKey<Schema.String>;
            readonly root_id: Schema.optionalKey<Schema.String>;
            readonly document_id: Schema.optionalKey<Schema.String>;
            readonly container: Schema.optionalKey<Schema.Literals<readonly ["project", "team", "initiative", "issue", "workspace"]>>;
            readonly container_id: Schema.optionalKey<Schema.String>;
            readonly actor_type: Schema.optionalKey<Schema.Literals<readonly ["user", "oauth_client", "integration", "external_user", "unknown"]>>;
            readonly actor_kind: Schema.optionalKey<Schema.Literals<readonly ["human", "bot"]>>;
            readonly source: Schema.optionalKey<Schema.String>;
            readonly tag: Schema.optionalKey<Schema.String>;
        }>;
    }>;
}>, Schema.Struct<{
    readonly t: Schema.Literal<"acked">;
    readonly cursor: Schema.Number;
}>, Schema.Struct<{
    readonly t: Schema.Literal<"replayed">;
    readonly through: Schema.Number;
    readonly floor: Schema.Number;
    readonly more: Schema.Boolean;
}>, Schema.Struct<{
    readonly t: Schema.Literal<"error">;
    readonly code: Schema.Literals<readonly ["bad_frame", "ack_beyond_head"]>;
}>]>;
export type BusServerFrame = typeof BusServerFrame.Type;
/** A client's id for one publish, the hub's per-session dedupe key. */
export declare const BusPublishId: Schema.String;
export type BusPublishId = typeof BusPublishId.Type;
/** A publish's activity window: deliver only to sessions whose `last_active_at` is this many seconds old or newer. */
export declare const BusActiveWithinSeconds: Schema.Number;
export type BusActiveWithinSeconds = typeof BusActiveWithinSeconds.Type;
/** An envelope subject or a prefix glob over the envelope forms (`linear:issue:*`), never a channel subject. */
export declare const EventSubjectPattern: Schema.String;
/** The channel half of the `@3` client frames. */
export declare const BusChannelClientFrame: Schema.Union<readonly [Schema.Struct<{
    readonly t: Schema.Literal<"session_attach">;
    readonly session: Schema.String;
    readonly runtime: Schema.Literals<readonly ["claude-code", "opencode", "sdk"]>;
    readonly agent: Schema.optionalKey<Schema.String>;
    readonly repo: Schema.optionalKey<Schema.String>;
    readonly issue: Schema.optionalKey<Schema.String>;
    readonly lane: Schema.optionalKey<Schema.String>;
    readonly caller_session: Schema.optionalKey<Schema.NullOr<Schema.String>>;
    readonly state: Schema.optionalKey<Schema.Literals<readonly ["busy", "idle", "wedged"]>>;
    /** The session's last real activity as its client recorded it; the hub keeps the later of this and its own, never past its clock. */
    readonly last_active_at: Schema.optionalKey<Schema.String>;
}>, Schema.Struct<{
    readonly t: Schema.Literal<"session_detach">;
    readonly session: Schema.String;
}>, Schema.Struct<{
    readonly t: Schema.Literal<"subscribe">;
    readonly session: Schema.String;
    readonly patterns: Schema.$Array<Schema.String>;
}>, Schema.Struct<{
    readonly t: Schema.Literal<"publish">;
    readonly id: Schema.String;
    readonly session: Schema.optionalKey<Schema.String>;
    readonly message: Schema.Struct<{
        readonly channel: Schema.Literal<"bus-channel@1">;
        readonly kind: Schema.Literals<readonly ["agent.steer", "agent.nudge", "agent.handback", "duck.context"]>;
        readonly to: Schema.brand<Schema.String, "ChannelSubject">;
        readonly delivery: Schema.Literals<readonly ["queue", "steer", "context"]>;
        readonly body: Schema.String;
        readonly reply_to: Schema.withDecodingDefaultKey<Schema.optionalKey<Schema.NullOr<Schema.String>>, never>;
    }>;
    readonly active_within_seconds: Schema.optionalKey<Schema.Number>;
    /** Ask the hub to confirm an admitted publish with a `published` frame. */
    readonly ack: Schema.optionalKey<Schema.Literal<true>>;
}>, Schema.Struct<{
    readonly t: Schema.Literal<"channel_ack">;
    readonly session: Schema.String;
    readonly c_seq: Schema.Number;
}>, Schema.Struct<{
    readonly t: Schema.Literal<"event_subscribe">;
    readonly session: Schema.String;
    readonly patterns: Schema.$Array<Schema.String>;
    readonly preset: Schema.optionalKey<Schema.Literals<readonly ["tpm", "tpm-intake"]>>;
    readonly exclude_types: Schema.optionalKey<Schema.$Array<Schema.Literals<readonly ("ask" | "linear.issue" | "logfire.alert" | "gh.issue_comment" | "gh.pull_request" | "linear.comment" | "linear.document" | "gh.pull_request_review" | "gh.pull_request_review_comment" | "gh.check_suite" | "gh.workflow_run" | "gh.push" | "executor.event" | "yak.checkpoint" | "demeter.run" | "demeter.template" | "linear.agent_session" | "gates.policy" | "ci.run" | "mandate.request" | "mandate.node" | "host.notice")[]>>>;
    readonly from_now: Schema.optionalKey<Schema.Boolean>;
}>, Schema.Struct<{
    readonly t: Schema.Literal<"event_unsubscribe">;
    readonly session: Schema.String;
    readonly patterns: Schema.optionalKey<Schema.$Array<Schema.String>>;
}>, Schema.Struct<{
    readonly t: Schema.Literal<"event_ack">;
    readonly session: Schema.String;
    readonly seq: Schema.Number;
}>]>;
export type BusChannelClientFrame = typeof BusChannelClientFrame.Type;
/** Every `bus-wire@3` client frame: the `@2` frames and the channel frames. */
export declare const BusClientFrameV3: Schema.Union<readonly [Schema.Struct<{
    readonly t: Schema.Literal<"ack">;
    readonly seq: Schema.Number;
}>, Schema.Struct<{
    readonly t: Schema.Literal<"replay">;
    readonly after: Schema.Number;
}>, Schema.Struct<{
    readonly t: Schema.Literal<"session_attach">;
    readonly session: Schema.String;
    readonly runtime: Schema.Literals<readonly ["claude-code", "opencode", "sdk"]>;
    readonly agent: Schema.optionalKey<Schema.String>;
    readonly repo: Schema.optionalKey<Schema.String>;
    readonly issue: Schema.optionalKey<Schema.String>;
    readonly lane: Schema.optionalKey<Schema.String>;
    readonly caller_session: Schema.optionalKey<Schema.NullOr<Schema.String>>;
    readonly state: Schema.optionalKey<Schema.Literals<readonly ["busy", "idle", "wedged"]>>;
    /** The session's last real activity as its client recorded it; the hub keeps the later of this and its own, never past its clock. */
    readonly last_active_at: Schema.optionalKey<Schema.String>;
}>, Schema.Struct<{
    readonly t: Schema.Literal<"session_detach">;
    readonly session: Schema.String;
}>, Schema.Struct<{
    readonly t: Schema.Literal<"subscribe">;
    readonly session: Schema.String;
    readonly patterns: Schema.$Array<Schema.String>;
}>, Schema.Struct<{
    readonly t: Schema.Literal<"publish">;
    readonly id: Schema.String;
    readonly session: Schema.optionalKey<Schema.String>;
    readonly message: Schema.Struct<{
        readonly channel: Schema.Literal<"bus-channel@1">;
        readonly kind: Schema.Literals<readonly ["agent.steer", "agent.nudge", "agent.handback", "duck.context"]>;
        readonly to: Schema.brand<Schema.String, "ChannelSubject">;
        readonly delivery: Schema.Literals<readonly ["queue", "steer", "context"]>;
        readonly body: Schema.String;
        readonly reply_to: Schema.withDecodingDefaultKey<Schema.optionalKey<Schema.NullOr<Schema.String>>, never>;
    }>;
    readonly active_within_seconds: Schema.optionalKey<Schema.Number>;
    /** Ask the hub to confirm an admitted publish with a `published` frame. */
    readonly ack: Schema.optionalKey<Schema.Literal<true>>;
}>, Schema.Struct<{
    readonly t: Schema.Literal<"channel_ack">;
    readonly session: Schema.String;
    readonly c_seq: Schema.Number;
}>, Schema.Struct<{
    readonly t: Schema.Literal<"event_subscribe">;
    readonly session: Schema.String;
    readonly patterns: Schema.$Array<Schema.String>;
    readonly preset: Schema.optionalKey<Schema.Literals<readonly ["tpm", "tpm-intake"]>>;
    readonly exclude_types: Schema.optionalKey<Schema.$Array<Schema.Literals<readonly ("ask" | "linear.issue" | "logfire.alert" | "gh.issue_comment" | "gh.pull_request" | "linear.comment" | "linear.document" | "gh.pull_request_review" | "gh.pull_request_review_comment" | "gh.check_suite" | "gh.workflow_run" | "gh.push" | "executor.event" | "yak.checkpoint" | "demeter.run" | "demeter.template" | "linear.agent_session" | "gates.policy" | "ci.run" | "mandate.request" | "mandate.node" | "host.notice")[]>>>;
    readonly from_now: Schema.optionalKey<Schema.Boolean>;
}>, Schema.Struct<{
    readonly t: Schema.Literal<"event_unsubscribe">;
    readonly session: Schema.String;
    readonly patterns: Schema.optionalKey<Schema.$Array<Schema.String>>;
}>, Schema.Struct<{
    readonly t: Schema.Literal<"event_ack">;
    readonly session: Schema.String;
    readonly seq: Schema.Number;
}>]>;
export type BusClientFrameV3 = typeof BusClientFrameV3.Type;
/** The `@3` refusal codes: the `@2` ones and the channel's ( error table), plus
 * `session_unknown` for a frame naming a session this socket has not attached. */
export declare const BUS_WIRE_V3_ERROR_CODES: readonly ["bad_frame", "ack_beyond_head", "scope_denied", "wake_forbidden", "secret_in_payload", "payload_too_large", "rate_limited", "session_unknown"];
export type BusWireV3ErrorCode = (typeof BUS_WIRE_V3_ERROR_CODES)[number];
/** One live session, as `eris bus roster` shows it. */
declare const RosterEntry: Schema.Struct<{
    readonly session: Schema.String;
    readonly runtime: Schema.Literals<readonly ["claude-code", "opencode", "sdk"]>;
    readonly agent: Schema.optionalKey<Schema.String>;
    readonly repo: Schema.optionalKey<Schema.String>;
    readonly issue: Schema.optionalKey<Schema.String>;
    readonly lane: Schema.optionalKey<Schema.String>;
    readonly caller_session: Schema.NullOr<Schema.String>;
    readonly state: Schema.Literals<readonly ["busy", "idle", "wedged"]>;
    readonly attached_at: Schema.String;
    readonly last_active_at: Schema.optionalKey<Schema.String>;
}>;
export type BusRosterSession = typeof RosterEntry.Type;
/** Every `bus-wire@3` server frame: the `@2` frames, an error with the widened codes, and the channel frames. */
export declare const BusServerFrameV3: Schema.Union<readonly [Schema.Struct<{
    readonly t: Schema.Literal<"hello">;
    readonly seq_head: Schema.Number;
    readonly cursor: Schema.Number;
    readonly floor: Schema.Number;
}>, Schema.Struct<{
    readonly t: Schema.Literal<"event">;
    readonly seq: Schema.Number;
    readonly envelope: Schema.Struct<{
        readonly envelope: Schema.Literal<"bus-envelope@1">;
        readonly type: Schema.Literals<readonly ("ask" | "linear.issue" | "logfire.alert" | "gh.issue_comment" | "gh.pull_request" | "linear.comment" | "linear.document" | "gh.pull_request_review" | "gh.pull_request_review_comment" | "gh.check_suite" | "gh.workflow_run" | "gh.push" | "executor.event" | "yak.checkpoint" | "demeter.run" | "demeter.template" | "linear.agent_session" | "gates.policy" | "ci.run" | "mandate.request" | "mandate.node" | "host.notice")[]>;
        readonly action: Schema.Literals<readonly ("update" | "fixed" | "edited" | "released" | "revoked" | "answered" | "withdrawn" | "held" | "deleted" | "cleared" | "running" | "in_progress" | "queued" | "completed" | "stopped" | "waiting_human" | "budget_exceeded" | "cancelled" | "succeeded" | "failed" | "create" | "fired" | "passed" | "closed" | "opened" | "updated" | "remove" | "assigned" | "auto_merge_disabled" | "auto_merge_enabled" | "converted_to_draft" | "demilestoned" | "dequeued" | "enqueued" | "labeled" | "locked" | "milestoned" | "ready_for_review" | "reopened" | "review_request_removed" | "review_requested" | "stacked" | "synchronize" | "unassigned" | "unlabeled" | "unlocked" | "dismissed" | "submitted" | "created" | "pinned" | "unpinned" | "requested" | "rerequested" | "pushed" | "errored" | "emitted" | "triaged" | "fix-started" | "pr-open" | "merged" | "wont-fix" | "exported" | "warmed" | "prompted" | "signed")[]>;
        readonly subjects: Schema.$Array<Schema.brand<Schema.String, "BusSubject">>;
        readonly actor: Schema.String;
        readonly actor_trust: Schema.Literals<readonly ["operator", "ours", "external"]>;
        readonly url: Schema.String;
        readonly occurred_at: Schema.String;
        readonly delivery_id: Schema.String;
        readonly facts: Schema.Struct<{
            readonly state_type: Schema.optionalKey<Schema.Literals<readonly ["triage", "backlog", "unstarted", "started", "completed", "canceled"]>>;
            readonly from_state_type: Schema.optionalKey<Schema.Literals<readonly ["triage", "backlog", "unstarted", "started", "completed", "canceled"]>>;
            readonly changed: Schema.optionalKey<Schema.$Array<Schema.Literals<readonly ["assignee", "cycle", "delegate", "description", "due_date", "estimate", "labels", "parent", "priority", "project", "project_milestone", "state", "title", "other"]>>>;
            readonly priority: Schema.optionalKey<Schema.Number>;
            readonly merged: Schema.optionalKey<Schema.Boolean>;
            readonly draft: Schema.optionalKey<Schema.Boolean>;
            readonly head_sha: Schema.optionalKey<Schema.String>;
            readonly status: Schema.optionalKey<Schema.Literals<readonly ["queued", "in_progress", "completed", "requested", "waiting", "pending"]>>;
            readonly conclusion: Schema.optionalKey<Schema.Literals<readonly ["success", "failure", "neutral", "cancelled", "skipped", "timed_out", "action_required", "stale", "startup_failure"]>>;
            readonly review_state: Schema.optionalKey<Schema.Literals<readonly ["approved", "changes_requested", "commented", "dismissed"]>>;
            readonly review_request: Schema.optionalKey<Schema.Literals<readonly ["comment", "reviewer"]>>;
            readonly ask_id: Schema.optionalKey<Schema.String>;
            readonly option: Schema.optionalKey<Schema.String>;
            readonly door: Schema.optionalKey<Schema.Literals<readonly ["one-way", "two-way"]>>;
            readonly blocking: Schema.optionalKey<Schema.Boolean>;
            readonly via: Schema.optionalKey<Schema.Literals<readonly ["slack", "cli", "dash", "timeout"]>>;
            readonly comment_kind: Schema.optionalKey<Schema.Literals<readonly ["gate_receipt", "doctrine", "close_ledger", "claim_notice", "deploy_wait", "review_verdict", "handback", "socrates_bot", "ask_mirror", "evidence", "train_hold"]>>;
            readonly gate_verdict: Schema.optionalKey<Schema.Literals<readonly ["pass", "fail", "blocking"]>>;
            readonly rows: Schema.optionalKey<Schema.Number>;
            readonly app: Schema.optionalKey<Schema.String>;
            readonly event: Schema.optionalKey<Schema.String>;
            readonly event_id: Schema.optionalKey<Schema.String>;
            readonly subscription_id: Schema.optionalKey<Schema.String>;
            readonly label_ids: Schema.optionalKey<Schema.$Array<Schema.String>>;
            readonly run_id: Schema.optionalKey<Schema.String>;
            readonly template_id: Schema.optionalKey<Schema.String>;
            readonly exported: Schema.optionalKey<Schema.Boolean>;
            readonly has_pr: Schema.optionalKey<Schema.Boolean>;
            readonly error_code: Schema.optionalKey<Schema.String>;
            readonly bundle_sha: Schema.optionalKey<Schema.String>;
            readonly ref: Schema.optionalKey<Schema.String>;
            readonly failed_gate: Schema.optionalKey<Schema.String>;
            readonly runner_size: Schema.optionalKey<Schema.String>;
            readonly request_id: Schema.optionalKey<Schema.String>;
            readonly mandate_id: Schema.optionalKey<Schema.String>;
            readonly root_id: Schema.optionalKey<Schema.String>;
            readonly document_id: Schema.optionalKey<Schema.String>;
            readonly container: Schema.optionalKey<Schema.Literals<readonly ["project", "team", "initiative", "issue", "workspace"]>>;
            readonly container_id: Schema.optionalKey<Schema.String>;
            readonly actor_type: Schema.optionalKey<Schema.Literals<readonly ["user", "oauth_client", "integration", "external_user", "unknown"]>>;
            readonly actor_kind: Schema.optionalKey<Schema.Literals<readonly ["human", "bot"]>>;
            readonly source: Schema.optionalKey<Schema.String>;
            readonly tag: Schema.optionalKey<Schema.String>;
        }>;
    }>;
}>, Schema.Struct<{
    readonly t: Schema.Literal<"acked">;
    readonly cursor: Schema.Number;
}>, Schema.Struct<{
    readonly t: Schema.Literal<"replayed">;
    readonly through: Schema.Number;
    readonly floor: Schema.Number;
    readonly more: Schema.Boolean;
}>, Schema.Struct<{
    readonly t: Schema.Literal<"error">;
    readonly code: Schema.Literals<readonly ["bad_frame", "ack_beyond_head", "scope_denied", "wake_forbidden", "secret_in_payload", "payload_too_large", "rate_limited", "session_unknown"]>;
    readonly ref: Schema.optionalKey<Schema.String>;
}>, Schema.Struct<{
    readonly t: Schema.Literal<"channel_event">;
    readonly c_seq: Schema.Number;
    readonly session: Schema.String;
    readonly from: Schema.Union<readonly [Schema.Literal<"operator">, Schema.String]>;
    readonly sent_at: Schema.String;
    readonly message: Schema.Struct<{
        readonly channel: Schema.Literal<"bus-channel@1">;
        readonly kind: Schema.Literals<readonly ["agent.steer", "agent.nudge", "agent.handback", "duck.context"]>;
        readonly to: Schema.brand<Schema.String, "ChannelSubject">;
        readonly delivery: Schema.Literals<readonly ["queue", "steer", "context"]>;
        readonly body: Schema.String;
        readonly reply_to: Schema.withDecodingDefaultKey<Schema.optionalKey<Schema.NullOr<Schema.String>>, never>;
    }>;
}>, Schema.Struct<{
    readonly t: Schema.Literal<"roster">;
    readonly sessions: Schema.$Array<Schema.Struct<{
        readonly session: Schema.String;
        readonly runtime: Schema.Literals<readonly ["claude-code", "opencode", "sdk"]>;
        readonly agent: Schema.optionalKey<Schema.String>;
        readonly repo: Schema.optionalKey<Schema.String>;
        readonly issue: Schema.optionalKey<Schema.String>;
        readonly lane: Schema.optionalKey<Schema.String>;
        readonly caller_session: Schema.NullOr<Schema.String>;
        readonly state: Schema.Literals<readonly ["busy", "idle", "wedged"]>;
        readonly attached_at: Schema.String;
        readonly last_active_at: Schema.optionalKey<Schema.String>;
    }>>;
}>, Schema.Struct<{
    readonly t: Schema.Literal<"session_event">;
    readonly session: Schema.String;
    readonly seq: Schema.Number;
    readonly envelope: Schema.Struct<{
        readonly envelope: Schema.Literal<"bus-envelope@1">;
        readonly type: Schema.Literals<readonly ("ask" | "linear.issue" | "logfire.alert" | "gh.issue_comment" | "gh.pull_request" | "linear.comment" | "linear.document" | "gh.pull_request_review" | "gh.pull_request_review_comment" | "gh.check_suite" | "gh.workflow_run" | "gh.push" | "executor.event" | "yak.checkpoint" | "demeter.run" | "demeter.template" | "linear.agent_session" | "gates.policy" | "ci.run" | "mandate.request" | "mandate.node" | "host.notice")[]>;
        readonly action: Schema.Literals<readonly ("update" | "fixed" | "edited" | "released" | "revoked" | "answered" | "withdrawn" | "held" | "deleted" | "cleared" | "running" | "in_progress" | "queued" | "completed" | "stopped" | "waiting_human" | "budget_exceeded" | "cancelled" | "succeeded" | "failed" | "create" | "fired" | "passed" | "closed" | "opened" | "updated" | "remove" | "assigned" | "auto_merge_disabled" | "auto_merge_enabled" | "converted_to_draft" | "demilestoned" | "dequeued" | "enqueued" | "labeled" | "locked" | "milestoned" | "ready_for_review" | "reopened" | "review_request_removed" | "review_requested" | "stacked" | "synchronize" | "unassigned" | "unlabeled" | "unlocked" | "dismissed" | "submitted" | "created" | "pinned" | "unpinned" | "requested" | "rerequested" | "pushed" | "errored" | "emitted" | "triaged" | "fix-started" | "pr-open" | "merged" | "wont-fix" | "exported" | "warmed" | "prompted" | "signed")[]>;
        readonly subjects: Schema.$Array<Schema.brand<Schema.String, "BusSubject">>;
        readonly actor: Schema.String;
        readonly actor_trust: Schema.Literals<readonly ["operator", "ours", "external"]>;
        readonly url: Schema.String;
        readonly occurred_at: Schema.String;
        readonly delivery_id: Schema.String;
        readonly facts: Schema.Struct<{
            readonly state_type: Schema.optionalKey<Schema.Literals<readonly ["triage", "backlog", "unstarted", "started", "completed", "canceled"]>>;
            readonly from_state_type: Schema.optionalKey<Schema.Literals<readonly ["triage", "backlog", "unstarted", "started", "completed", "canceled"]>>;
            readonly changed: Schema.optionalKey<Schema.$Array<Schema.Literals<readonly ["assignee", "cycle", "delegate", "description", "due_date", "estimate", "labels", "parent", "priority", "project", "project_milestone", "state", "title", "other"]>>>;
            readonly priority: Schema.optionalKey<Schema.Number>;
            readonly merged: Schema.optionalKey<Schema.Boolean>;
            readonly draft: Schema.optionalKey<Schema.Boolean>;
            readonly head_sha: Schema.optionalKey<Schema.String>;
            readonly status: Schema.optionalKey<Schema.Literals<readonly ["queued", "in_progress", "completed", "requested", "waiting", "pending"]>>;
            readonly conclusion: Schema.optionalKey<Schema.Literals<readonly ["success", "failure", "neutral", "cancelled", "skipped", "timed_out", "action_required", "stale", "startup_failure"]>>;
            readonly review_state: Schema.optionalKey<Schema.Literals<readonly ["approved", "changes_requested", "commented", "dismissed"]>>;
            readonly review_request: Schema.optionalKey<Schema.Literals<readonly ["comment", "reviewer"]>>;
            readonly ask_id: Schema.optionalKey<Schema.String>;
            readonly option: Schema.optionalKey<Schema.String>;
            readonly door: Schema.optionalKey<Schema.Literals<readonly ["one-way", "two-way"]>>;
            readonly blocking: Schema.optionalKey<Schema.Boolean>;
            readonly via: Schema.optionalKey<Schema.Literals<readonly ["slack", "cli", "dash", "timeout"]>>;
            readonly comment_kind: Schema.optionalKey<Schema.Literals<readonly ["gate_receipt", "doctrine", "close_ledger", "claim_notice", "deploy_wait", "review_verdict", "handback", "socrates_bot", "ask_mirror", "evidence", "train_hold"]>>;
            readonly gate_verdict: Schema.optionalKey<Schema.Literals<readonly ["pass", "fail", "blocking"]>>;
            readonly rows: Schema.optionalKey<Schema.Number>;
            readonly app: Schema.optionalKey<Schema.String>;
            readonly event: Schema.optionalKey<Schema.String>;
            readonly event_id: Schema.optionalKey<Schema.String>;
            readonly subscription_id: Schema.optionalKey<Schema.String>;
            readonly label_ids: Schema.optionalKey<Schema.$Array<Schema.String>>;
            readonly run_id: Schema.optionalKey<Schema.String>;
            readonly template_id: Schema.optionalKey<Schema.String>;
            readonly exported: Schema.optionalKey<Schema.Boolean>;
            readonly has_pr: Schema.optionalKey<Schema.Boolean>;
            readonly error_code: Schema.optionalKey<Schema.String>;
            readonly bundle_sha: Schema.optionalKey<Schema.String>;
            readonly ref: Schema.optionalKey<Schema.String>;
            readonly failed_gate: Schema.optionalKey<Schema.String>;
            readonly runner_size: Schema.optionalKey<Schema.String>;
            readonly request_id: Schema.optionalKey<Schema.String>;
            readonly mandate_id: Schema.optionalKey<Schema.String>;
            readonly root_id: Schema.optionalKey<Schema.String>;
            readonly document_id: Schema.optionalKey<Schema.String>;
            readonly container: Schema.optionalKey<Schema.Literals<readonly ["project", "team", "initiative", "issue", "workspace"]>>;
            readonly container_id: Schema.optionalKey<Schema.String>;
            readonly actor_type: Schema.optionalKey<Schema.Literals<readonly ["user", "oauth_client", "integration", "external_user", "unknown"]>>;
            readonly actor_kind: Schema.optionalKey<Schema.Literals<readonly ["human", "bot"]>>;
            readonly source: Schema.optionalKey<Schema.String>;
            readonly tag: Schema.optionalKey<Schema.String>;
        }>;
    }>;
}>, Schema.Struct<{
    readonly t: Schema.Literal<"session_handover">;
    readonly session: Schema.String;
    readonly new_owner_machine: Schema.String;
}>, Schema.Struct<{
    readonly t: Schema.Literal<"published">;
    readonly id: Schema.String;
    readonly c_seq: Schema.Union<readonly [Schema.Number, Schema.Literal<0>]>;
    readonly delivered: Schema.Number;
}>]>;
export type BusServerFrameV3 = typeof BusServerFrameV3.Type;
/** Decode a client frame, refusing any key the schema does not declare. Synchronous, so it runs
 * inside a Durable Object message handler; the error's issues are value-stripped. */
export declare function decodeBusClientFrame(raw: unknown): Result.Result<BusClientFrame, HeraSchemaError>;
/** Decode a `bus-wire@3` client frame (a `@1`/`@2` frame or a channel frame), refusing any key the
 * schema does not declare. The reader checks `BUS_CHANNEL_FRAME_MAX_BYTES` before it decodes. */
export declare function decodeBusClientFrameV3(raw: unknown): Result.Result<BusClientFrameV3, HeraSchemaError>;
/** Decode a `bus-wire@3` server frame strictly: what a `@3` client runs on every hub frame. */
export declare function decodeBusServerFrameV3(raw: unknown): Result.Result<BusServerFrameV3, HeraSchemaError>;
export {};
