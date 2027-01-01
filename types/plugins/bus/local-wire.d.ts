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
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
/** The longest request line, in UTF-8 bytes, newline excluded. */
export declare const LOCAL_LINE_MAX = 4096;
/** The longest reply line, in UTF-8 bytes: an `event` line carries a whole envelope. */
export declare const LOCAL_REPLY_MAX: number;
/** The most sessions a daemon may be set to hold: the most one member's event sessions the hub keeps. */
export declare const SESSIONS_CEILING = 256;
/** The longest `status` reply line: up to `SESSIONS_CEILING` sessions of 32 patterns of 255 characters (and a key). */
export declare const LOCAL_STATUS_MAX: number;
/** The longest `roster` reply line: `BUS_ROSTER_MAX` sessions at the widest legal fields are about 180 KB (a test pins it). */
export declare const LOCAL_ROSTER_MAX: number;
/** The most distinct patterns one session may hold at once. */
export declare const PATTERNS_PER_SESSION_MAX = 32;
/**
 * The most ids one `ack_many` request carries: 100 fifteen-digit ids are about 1.6 KB, which with the
 * widest ancestry and session key (1.2 KB) stays under `LOCAL_LINE_MAX` (a test pins the arithmetic).
 */
export declare const ACK_MANY_MAX = 100;
/** The most events one `pending` reply carries: 8 envelopes of about 5.5 KB stay under `LOCAL_REPLY_MAX`. */
export declare const PENDING_MAX = 8;
/** The longest session key, in characters. */
export declare const SESSION_KEY_MAX = 128;
/** What a session key may hold: never empty, so the store's keyless `''` cannot collide with one. */
export declare const SESSION_KEY_PATTERN: RegExp;
/** The id a multi-session host gives one of its sessions (an OpenCode `sessionID`). */
export declare const SessionKey: Schema.String;
/** One session's identity: `key` is `null` for a keyless attach. */
export interface SessionRef {
    readonly pid: number;
    readonly key: string | null;
}
/** The ref a decoded line names: its `session_key`, or the keyless session. */
export declare function sessionRefOf(pid: number, key: string | undefined): SessionRef;
/** `session_key` for a reply or a request: present only for a keyed session. */
export declare function keyField(key: string | null | undefined): {
    readonly session_key?: string;
};
/** The longest working directory a channel binding records, in characters. */
export declare const CHANNEL_CWD_MAX = 1024;
/** Which of a session's channel frames a `channel_pending` lists: every unhandled one, only those no
 *  hook has shown yet (and marks them shown), or only the unhandled waking ones. */
export declare const ChannelPendingFilter: Schema.Literals<readonly ["all", "new", "wakes"]>;
export type ChannelPendingFilter = typeof ChannelPendingFilter.Type;
/**
 * Bind a runtime session to the org's channel: the daemon attaches it on the hub socket
 * now and on every reconnect until the binding expires. With `ancestry` (and `session_key`) naming
 * an attached local session, that session's connection also gets each frame pushed.
 */
export declare const ChannelBindRequest: Schema.Struct<{
    readonly op: Schema.Literal<"channel_bind">;
    readonly session: Schema.String;
    readonly runtime: Schema.Literals<readonly ["claude-code", "opencode", "sdk"]>;
    readonly cwd: Schema.optionalKey<Schema.String>;
    readonly agent: Schema.optionalKey<Schema.String>;
    readonly repo: Schema.optionalKey<Schema.String>;
    readonly issue: Schema.optionalKey<Schema.String>;
    readonly lane: Schema.optionalKey<Schema.String>;
    readonly caller_session: Schema.optionalKey<Schema.String>;
    readonly ancestry: Schema.optionalKey<Schema.$Array<Schema.Number>>;
    readonly session_key: Schema.optionalKey<Schema.String>;
    /** With a live binding, keep its stored identity (agent, repo, issue, lane, caller) and only refresh it and its push target. */
    readonly keep_identity: Schema.optionalKey<Schema.Literal<true>>;
}>;
export type ChannelBindRequest = typeof ChannelBindRequest.Type;
export declare const LocalChannelFrame: Schema.Struct<{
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
}>;
export type LocalChannelFrame = typeof LocalChannelFrame.Type;
/** Names a login without carrying it: two processes hold the same gateway URL and token exactly when these match. */
export declare function loginDigest(url: string, token: string): string;
export declare const LocalRequest: Schema.Union<readonly [Schema.Struct<{
    readonly op: Schema.Literal<"attach">;
    readonly pid: Schema.Number;
    readonly session_key: Schema.optionalKey<Schema.String>;
}>, Schema.Struct<{
    readonly op: Schema.Literal<"subscribe">;
    readonly ancestry: Schema.$Array<Schema.Number>;
    readonly session_key: Schema.optionalKey<Schema.String>;
    readonly pattern: Schema.String;
    /** Mark every stored match handled for this session instead of catching it up: only events after the subscribe arrive. */
    readonly from_now: Schema.optionalKey<Schema.Boolean>;
}>, Schema.Struct<{
    readonly op: Schema.Literal<"unwatch">;
    readonly ancestry: Schema.$Array<Schema.Number>;
    readonly session_key: Schema.optionalKey<Schema.String>;
    readonly pattern: Schema.String;
}>, Schema.Struct<{
    readonly op: Schema.Literal<"unwatch">;
    readonly ancestry: Schema.$Array<Schema.Number>;
    readonly session_key: Schema.optionalKey<Schema.String>;
    readonly all: Schema.Literal<true>;
}>, Schema.Struct<{
    readonly op: Schema.Literal<"ack">;
    readonly ancestry: Schema.$Array<Schema.Number>;
    readonly session_key: Schema.optionalKey<Schema.String>;
    readonly id: Schema.Number;
}>, Schema.Struct<{
    readonly op: Schema.Literal<"ack_many">;
    readonly ancestry: Schema.$Array<Schema.Number>;
    readonly session_key: Schema.optionalKey<Schema.String>;
    readonly ids: Schema.$Array<Schema.Number>;
}>, Schema.Struct<{
    readonly op: Schema.Literal<"ack_all">;
    readonly ancestry: Schema.$Array<Schema.Number>;
    readonly session_key: Schema.optionalKey<Schema.String>;
}>, Schema.Struct<{
    readonly op: Schema.Literal<"pending">;
    readonly ancestry: Schema.$Array<Schema.Number>;
    readonly session_key: Schema.optionalKey<Schema.String>;
    readonly shown_to: Schema.optionalKey<Schema.String>;
}>, Schema.Struct<{
    readonly op: Schema.Literal<"status">;
}>, Schema.Struct<{
    readonly op: Schema.Literal<"roster">;
}>, Schema.Struct<{
    readonly op: Schema.Literal<"channel_bind">;
    readonly session: Schema.String;
    readonly runtime: Schema.Literals<readonly ["claude-code", "opencode", "sdk"]>;
    readonly cwd: Schema.optionalKey<Schema.String>;
    readonly agent: Schema.optionalKey<Schema.String>;
    readonly repo: Schema.optionalKey<Schema.String>;
    readonly issue: Schema.optionalKey<Schema.String>;
    readonly lane: Schema.optionalKey<Schema.String>;
    readonly caller_session: Schema.optionalKey<Schema.String>;
    readonly ancestry: Schema.optionalKey<Schema.$Array<Schema.Number>>;
    readonly session_key: Schema.optionalKey<Schema.String>;
    /** With a live binding, keep its stored identity (agent, repo, issue, lane, caller) and only refresh it and its push target. */
    readonly keep_identity: Schema.optionalKey<Schema.Literal<true>>;
}>, Schema.Struct<{
    readonly op: Schema.Literal<"channel_publish">;
    readonly login: Schema.String;
    readonly id: Schema.String;
    readonly message: Schema.Struct<{
        readonly channel: Schema.Literal<"bus-channel@1">;
        readonly kind: Schema.Literals<readonly ["agent.steer", "agent.nudge", "agent.handback", "duck.context"]>;
        readonly to: Schema.brand<Schema.String, "ChannelSubject">;
        readonly delivery: Schema.Literals<readonly ["queue", "steer", "context"]>;
        readonly body: Schema.String;
        readonly reply_to: Schema.withDecodingDefaultKey<Schema.optionalKey<Schema.NullOr<Schema.String>>, never>;
    }>;
    readonly active_within_seconds: Schema.optionalKey<Schema.Number>;
}>, Schema.Struct<{
    readonly op: Schema.Literal<"channel_subscribe">;
    readonly session: Schema.String;
    readonly patterns: Schema.$Array<Schema.String>;
}>, Schema.Struct<{
    readonly op: Schema.Literal<"channel_pending">;
    readonly session: Schema.String;
    readonly filter: Schema.Literals<readonly ["all", "new", "wakes"]>;
}>, Schema.Struct<{
    readonly op: Schema.Literal<"channel_ack">;
    readonly session: Schema.String;
    readonly c_seqs: Schema.$Array<Schema.Number>;
}>, Schema.Struct<{
    readonly op: Schema.Literal<"session_pause">;
    readonly session: Schema.String;
}>, Schema.Struct<{
    readonly op: Schema.Literal<"session_resume">;
    readonly session: Schema.String;
}>, Schema.Struct<{
    readonly op: Schema.Literal<"handover">;
}>]>;
export type LocalRequest = typeof LocalRequest.Type;
/** What `ack` did: marked the event, or found it already marked. */
export declare const LocalAckState: Schema.Literals<readonly ["handled", "already"]>;
export type LocalAckState = typeof LocalAckState.Type;
export declare const LocalErrorCode: Schema.Literals<readonly ["no_session", "bad_pattern", "unknown_event", "bad_request", "too_many_sessions", "too_many_patterns", "unbound"]>;
export type LocalErrorCode = typeof LocalErrorCode.Type;
export declare const LocalEvent: Schema.Struct<{
    readonly op: Schema.Literal<"event">;
    readonly id: Schema.Number;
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
}>;
export type LocalEvent = typeof LocalEvent.Type;
/** Where the daemon's hub socket stands. */
export declare const LocalHubState: Schema.Literals<readonly ["connected", "connecting", "refused", "unsubscribed", "handing_over"]>;
export type LocalHubState = typeof LocalHubState.Type;
/** A hub state the daemon never leaves: it does not reconnect, so a session must act. */
export declare const LocalHubTerminal: Schema.Literals<readonly ["refused", "unsubscribed"]>;
export type LocalHubTerminal = typeof LocalHubTerminal.Type;
/** One attached session and the patterns it holds, as `status` reports it. */
export declare const LocalSessionStatus: Schema.Struct<{
    readonly pid: Schema.Number;
    readonly session_key: Schema.optionalKey<Schema.String>;
    readonly patterns: Schema.$Array<Schema.String>;
    /** How many stored events the session has not handled, and when the oldest arrived (both absent from an older daemon; the time absent when none is pending). */
    readonly pending: Schema.optionalKey<Schema.Number>;
    readonly oldest_pending_at: Schema.optionalKey<Schema.String>;
}>;
/** One live channel binding, as `status` reports it. */
export declare const LocalChannelBindingStatus: Schema.Struct<{
    readonly session: Schema.String;
    readonly runtime: Schema.Literals<readonly ["claude-code", "opencode", "sdk"]>;
    /** Push target PID, or null when the binding records none (e.g. a Claude Code session); absent from an older daemon. */
    readonly pid: Schema.optionalKey<Schema.NullOr<Schema.Number>>;
    /** Whether a live local push connection currently serves this binding; absent from an older daemon. */
    readonly push_live: Schema.optionalKey<Schema.Boolean>;
    /** Count of stored unhandled, unsurfaced waking (`queue` or `steer`) frames; absent from an older daemon. */
    readonly unshown_wakes: Schema.optionalKey<Schema.Number>;
}>;
/** Where a session stands between this machine and another: delivered here, held while it moves, or held elsewhere. */
export declare const LocalHandoffState: Schema.Literals<readonly ["local", "paused", "away"]>;
/** One session that is not `local`, as `status` reports it. */
export declare const LocalHandoff: Schema.Struct<{
    readonly session: Schema.String;
    readonly state: Schema.Literals<readonly ["local", "paused", "away"]>;
}>;
/** The refusal that stopped the hub retries (`refused`): the gateway's HTTP status, its problem `code` when it sent one, and when. */
export declare const LocalHubRefusal: Schema.Struct<{
    readonly status: Schema.Number;
    readonly code: Schema.optionalKey<Schema.String>;
    readonly at: Schema.String;
}>;
/** The store refusing writes: the store error's code and when it first refused. */
export declare const LocalStoreFault: Schema.Struct<{
    readonly code: Schema.String;
    readonly since: Schema.String;
}>;
/** What `eris bus status` and a starting `eris bus run` read about the running daemon. */
export declare const LocalStatus: Schema.Struct<{
    readonly op: Schema.Literal<"status">;
    readonly pid: Schema.Number;
    readonly version: Schema.String;
    readonly build: Schema.NullOr<Schema.String>;
    readonly exe: Schema.String;
    readonly started_at: Schema.String;
    readonly hub: Schema.Literals<readonly ["connected", "connecting", "refused", "unsubscribed", "handing_over"]>;
    readonly hub_refusal: Schema.optionalKey<Schema.Struct<{
        readonly status: Schema.Number;
        readonly code: Schema.optionalKey<Schema.String>;
        readonly at: Schema.String;
    }>>;
    /** Present while the store refuses events, so none arrive. */
    readonly store_fault: Schema.optionalKey<Schema.Struct<{
        readonly code: Schema.String;
        readonly since: Schema.String;
    }>>;
    /** Present while another machine keeps taking this machine id's hub socket. */
    readonly hub_contested: Schema.optionalKey<Schema.Struct<{
        readonly since: Schema.String;
    }>>;
    readonly sessions: Schema.$Array<Schema.Struct<{
        readonly pid: Schema.Number;
        readonly session_key: Schema.optionalKey<Schema.String>;
        readonly patterns: Schema.$Array<Schema.String>;
        /** How many stored events the session has not handled, and when the oldest arrived (both absent from an older daemon; the time absent when none is pending). */
        readonly pending: Schema.optionalKey<Schema.Number>;
        readonly oldest_pending_at: Schema.optionalKey<Schema.String>;
    }>>;
    /** The most sessions the daemon holds; absent from an older daemon, which holds 64. */
    readonly max_sessions: Schema.optionalKey<Schema.Number>;
    /** Absent from an older daemon: never read as "no bindings". */
    readonly channel_sessions: Schema.optionalKey<Schema.$Array<Schema.Struct<{
        readonly session: Schema.String;
        readonly runtime: Schema.Literals<readonly ["claude-code", "opencode", "sdk"]>;
        /** Push target PID, or null when the binding records none (e.g. a Claude Code session); absent from an older daemon. */
        readonly pid: Schema.optionalKey<Schema.NullOr<Schema.Number>>;
        /** Whether a live local push connection currently serves this binding; absent from an older daemon. */
        readonly push_live: Schema.optionalKey<Schema.Boolean>;
        /** Count of stored unhandled, unsurfaced waking (`queue` or `steer`) frames; absent from an older daemon. */
        readonly unshown_wakes: Schema.optionalKey<Schema.Number>;
    }>>>;
    /** The paused and away sessions; absent when there are none, and from an older daemon. */
    readonly handoffs: Schema.optionalKey<Schema.$Array<Schema.Struct<{
        readonly session: Schema.String;
        readonly state: Schema.Literals<readonly ["local", "paused", "away"]>;
    }>>>;
}>;
export type LocalStatus = typeof LocalStatus.Type;
/**
 * One live channel session as the hub's `roster` frame lists it: the vendored contract's own entry
 * schema (the `roster` member of `BusServerFrameV3`), so the local line can never admit what the hub
 * frame refuses.
 */
export declare const LocalRosterEntry: Schema.Struct<{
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
export type LocalRosterEntry = typeof LocalRosterEntry.Type;
/**
 * What `eris bus roster` reads: the hub link's state, and the last roster the hub pushed on the
 * current connection with when it arrived (`received_at`/`sessions` null until one has).
 */
export declare const LocalRoster: Schema.Struct<{
    readonly op: Schema.Literal<"roster">;
    readonly hub: Schema.Literals<readonly ["connected", "connecting", "refused", "unsubscribed", "handing_over"]>;
    readonly received_at: Schema.NullOr<Schema.String>;
    readonly sessions: Schema.NullOr<Schema.$Array<Schema.Struct<{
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
    }>>>;
}>;
export type LocalRoster = typeof LocalRoster.Type;
export declare const LocalReply: Schema.Union<readonly [Schema.Struct<{
    readonly op: Schema.Literal<"attached">;
    readonly pid: Schema.Number;
    readonly session_key: Schema.optionalKey<Schema.String>;
}>, Schema.Struct<{
    readonly op: Schema.Literal<"subscribed">;
    readonly pid: Schema.Number;
    readonly session_key: Schema.optionalKey<Schema.String>;
    readonly pattern: Schema.String;
    /** How many stored events the subscribe replayed into the session (absent from an older daemon). */
    readonly replayed: Schema.optionalKey<Schema.Number>;
    readonly stale_ms: Schema.optionalKey<Schema.Number>;
    readonly hub_terminal: Schema.optionalKey<Schema.Literals<readonly ["refused", "unsubscribed"]>>;
}>, Schema.Struct<{
    readonly op: Schema.Literal<"unwatched">;
    readonly pid: Schema.Number;
    readonly session_key: Schema.optionalKey<Schema.String>;
    readonly removed: Schema.$Array<Schema.String>;
    readonly stale_ms: Schema.optionalKey<Schema.Number>;
    readonly hub_terminal: Schema.optionalKey<Schema.Literals<readonly ["refused", "unsubscribed"]>>;
}>, Schema.Struct<{
    readonly op: Schema.Literal<"acked">;
    readonly id: Schema.Number;
    readonly state: Schema.Literals<readonly ["handled", "already"]>;
}>, Schema.Struct<{
    readonly op: Schema.Literal<"acked_many">;
    readonly handled: Schema.Number;
    readonly already: Schema.Number;
    readonly unknown: Schema.$Array<Schema.Number>;
}>, Schema.Struct<{
    readonly op: Schema.Literal<"event">;
    readonly id: Schema.Number;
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
    readonly op: Schema.Literal<"pending">;
    readonly events: Schema.$Array<Schema.Struct<{
        readonly id: Schema.Number;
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
    }>>;
    readonly more: Schema.Number;
    readonly stale_ms: Schema.optionalKey<Schema.Number>;
    readonly hub_terminal: Schema.optionalKey<Schema.Literals<readonly ["refused", "unsubscribed"]>>;
}>, Schema.Struct<{
    readonly op: Schema.Literal<"status">;
    readonly pid: Schema.Number;
    readonly version: Schema.String;
    readonly build: Schema.NullOr<Schema.String>;
    readonly exe: Schema.String;
    readonly started_at: Schema.String;
    readonly hub: Schema.Literals<readonly ["connected", "connecting", "refused", "unsubscribed", "handing_over"]>;
    readonly hub_refusal: Schema.optionalKey<Schema.Struct<{
        readonly status: Schema.Number;
        readonly code: Schema.optionalKey<Schema.String>;
        readonly at: Schema.String;
    }>>;
    /** Present while the store refuses events, so none arrive. */
    readonly store_fault: Schema.optionalKey<Schema.Struct<{
        readonly code: Schema.String;
        readonly since: Schema.String;
    }>>;
    /** Present while another machine keeps taking this machine id's hub socket. */
    readonly hub_contested: Schema.optionalKey<Schema.Struct<{
        readonly since: Schema.String;
    }>>;
    readonly sessions: Schema.$Array<Schema.Struct<{
        readonly pid: Schema.Number;
        readonly session_key: Schema.optionalKey<Schema.String>;
        readonly patterns: Schema.$Array<Schema.String>;
        /** How many stored events the session has not handled, and when the oldest arrived (both absent from an older daemon; the time absent when none is pending). */
        readonly pending: Schema.optionalKey<Schema.Number>;
        readonly oldest_pending_at: Schema.optionalKey<Schema.String>;
    }>>;
    /** The most sessions the daemon holds; absent from an older daemon, which holds 64. */
    readonly max_sessions: Schema.optionalKey<Schema.Number>;
    /** Absent from an older daemon: never read as "no bindings". */
    readonly channel_sessions: Schema.optionalKey<Schema.$Array<Schema.Struct<{
        readonly session: Schema.String;
        readonly runtime: Schema.Literals<readonly ["claude-code", "opencode", "sdk"]>;
        /** Push target PID, or null when the binding records none (e.g. a Claude Code session); absent from an older daemon. */
        readonly pid: Schema.optionalKey<Schema.NullOr<Schema.Number>>;
        /** Whether a live local push connection currently serves this binding; absent from an older daemon. */
        readonly push_live: Schema.optionalKey<Schema.Boolean>;
        /** Count of stored unhandled, unsurfaced waking (`queue` or `steer`) frames; absent from an older daemon. */
        readonly unshown_wakes: Schema.optionalKey<Schema.Number>;
    }>>>;
    /** The paused and away sessions; absent when there are none, and from an older daemon. */
    readonly handoffs: Schema.optionalKey<Schema.$Array<Schema.Struct<{
        readonly session: Schema.String;
        readonly state: Schema.Literals<readonly ["local", "paused", "away"]>;
    }>>>;
}>, Schema.Struct<{
    readonly op: Schema.Literal<"roster">;
    readonly hub: Schema.Literals<readonly ["connected", "connecting", "refused", "unsubscribed", "handing_over"]>;
    readonly received_at: Schema.NullOr<Schema.String>;
    readonly sessions: Schema.NullOr<Schema.$Array<Schema.Struct<{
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
    }>>>;
}>, Schema.Struct<{
    readonly op: Schema.Literal<"handing_over">;
    readonly pid: Schema.Number;
}>, Schema.Struct<{
    readonly op: Schema.Literal<"channel_bound">;
    readonly session: Schema.String;
}>, Schema.Struct<{
    readonly session: Schema.String;
    readonly state: Schema.Literals<readonly ["local", "paused", "away"]>;
    readonly op: Schema.Literal<"session_state">;
}>, Schema.Struct<{
    readonly op: Schema.Literal<"channel_subscribed">;
    readonly session: Schema.String;
    readonly patterns: Schema.$Array<Schema.String>;
}>, Schema.Struct<{
    readonly op: Schema.Literal<"channel_pending">;
    readonly frames: Schema.$Array<Schema.Struct<{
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
    }>>;
    readonly more: Schema.Number;
}>, Schema.Struct<{
    readonly op: Schema.Literal<"channel_acked">;
    readonly handled: Schema.Number;
    readonly already: Schema.Number;
    readonly unknown: Schema.$Array<Schema.Number>;
}>, Schema.Struct<{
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
    readonly op: Schema.Literal<"channel_event">;
}>, Schema.Struct<{
    readonly op: Schema.Literal<"channel_published">;
    readonly id: Schema.String;
    readonly c_seq: Schema.Number;
    readonly delivered: Schema.Number;
}>, Schema.Struct<{
    readonly op: Schema.Literal<"channel_publish_unsent">;
    readonly id: Schema.String;
}>, Schema.Struct<{
    readonly op: Schema.Literal<"error">;
    readonly code: Schema.Literals<readonly ["no_session", "bad_pattern", "unknown_event", "bad_request", "too_many_sessions", "too_many_patterns", "unbound"]>;
}>]>;
export type LocalReply = typeof LocalReply.Type;
/** Why a line was refused: too long, not JSON, or not a declared message. */
export type LocalLineError = "oversize" | "not_json" | "schema";
/** Decode one request line (without its newline). */
export declare function decodeLocalRequest(line: string): Result.Result<LocalRequest, LocalLineError>;
/** Decode one reply line (without its newline), at most `maxBytes` long. */
export declare function decodeLocalReply(line: string, maxBytes?: number): Result.Result<LocalReply, LocalLineError>;
/** One message as a line, newline included. */
export declare function encodeLocal(message: LocalRequest | LocalReply): string;
