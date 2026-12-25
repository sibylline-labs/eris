/**
 * `bus-channel@1`: the fleet channel message that rides
 * `bus-wire@3`, the five channel subject forms and the lease patterns over them, the `obl_` sandbox
 * lease, and the shared credential-prefix guard. eris vendors this file with `bus-wire.ts` and
 * `bus-envelope.ts`, so it imports only `effect`, `@sibylline-labs/hera/core` and that sibling.
 *
 * Design invariants it encodes:
 *  - A channel subject is one of five forms: `session:<id>`, `agent:<name>`, `issue:<KEY>`,
 *    `repo:<owner/name>`, `lane:<slug>`. None overlaps the envelope forms (`gh:`, `linear:`,
 *    `logfire:`, `yak:`), so a channel publish can never be mistaken for an envelope's subject.
 *  - A lease or subscribe pattern is an exact subject, or a prefix rooted at one of the five forms
 *    followed by the only `*`. `patternCovers` is the subset check a lease mint runs, so a lease
 *    never selects a subject its issuer's grant does not.
 *  - A message body is the only prose field: 1 to `BUS_CHANNEL_BODY_MAX_BYTES` UTF-8 bytes, no C0
 *    control character other than tab, newline and return, no DEL and no C1 control. It is stored for 24h in
 *    the hub's SQLite and never reaches the event archive.
 *  - `reply_to` decodes to `null` when absent: no reply is invited unless a sender sets a token.
 *  - A `duck.context` message is non-waking: its delivery is `context`.
 *  - `refuseSecretPrefixes` refuses text holding a credential: a declared prefix at a token boundary
 *    followed by at least `SECRET_TAIL_MIN` credential characters. It runs in the CLI before a
 *    publish and in the hub before a write, and its answer names the prefix, never the match.
 *  - A lease is `obl_<orgId>_<secret>`, the `sib_` bearer's shape (`token.ts`). The org id in it is a
 *    claim; the hub stores only `hashLease` of the whole string and decides the org by hash.
 *  - A new required field, a removed field or a removed literal is `bus-channel@2`.
 */
import * as Schema from "effect/Schema";
import type * as Result from "effect/Result";
import type { HeraSchemaError } from "@sibylline-labs/hera/core";
import { type SubjectPattern } from "./envelope";
export declare const BUS_CHANNEL_SCHEMA = "bus-channel@1";
/** What a channel message is for. */
export declare const BUS_CHANNEL_KINDS: readonly ["agent.steer", "agent.nudge", "agent.handback", "duck.context"];
export type BusChannelKind = (typeof BUS_CHANNEL_KINDS)[number];
/** How a recipient runtime takes a message: `queue` and `steer` wake a session, `context` never does. */
export declare const BUS_CHANNEL_DELIVERIES: readonly ["queue", "steer", "context"];
export type BusChannelDelivery = (typeof BUS_CHANNEL_DELIVERIES)[number];
/** The runtimes a session attaches from. */
export declare const BUS_SESSION_RUNTIMES: readonly ["claude-code", "opencode", "sdk"];
/** A session's runtime-owned liveness. */
export declare const BUS_SESSION_STATES: readonly ["busy", "idle", "wedged"];
/** The largest message body, in UTF-8 bytes. The `bus-message-max-bytes` dial may only lower it. */
export declare const BUS_CHANNEL_BODY_MAX_BYTES = 2048;
/** The most patterns one subscribe, or one lease grant, names (up to 32 `sub:` tags per socket). */
export declare const BUS_CHANNEL_SUBS_MAX = 32;
/** The lease TTL when the mint names none, and the most it may name, in seconds. */
export declare const BUS_LEASE_TTL_DEFAULT_SECONDS = 28800;
export declare const BUS_LEASE_TTL_MAX_SECONDS = 86400;
/** The shortest lease a mint may ask for, in seconds. */
export declare const BUS_LEASE_TTL_MIN_SECONDS = 60;
export type ParsedChannelSubject = {
    readonly kind: "session";
    readonly id: string;
} | {
    readonly kind: "agent";
    readonly name: string;
} | {
    readonly kind: "issue";
    readonly key: string;
} | {
    readonly kind: "repo";
    readonly repo: string;
} | {
    readonly kind: "lane";
    readonly slug: string;
};
/** Read a channel subject into its parts, or `null` when it is not exactly one of the five forms. Total over `unknown`. */
export declare function parseChannelSubject(raw: unknown): ParsedChannelSubject | null;
/** The subject string for its parts; `parseChannelSubject(formatChannelSubject(p))` equals `p`. */
export declare function formatChannelSubject(subject: ParsedChannelSubject): string;
/** Read a lease or subscribe pattern, or `null`: an exact channel subject, or a form-rooted prefix ending in the only `*`. */
export declare function parseChannelSubjectPattern(raw: unknown): SubjectPattern | null;
/** Whether every subject `requested` selects is also selected by `grant`: the subset check behind a
 *  lease mint and a lease's subscribe or publish. */
export declare function patternCovers(grant: SubjectPattern, requested: SubjectPattern): boolean;
/** Credential prefixes a channel body may never carry. `sib_` is the member bearer,
 *  `sibdc_` its device code, `sor_` the OAuth refresh token, `soc_` its authorization code,
 *  and `oly_` an older spelling of the bearer. */
export declare const BUS_SECRET_PREFIXES: readonly ["github_pat_", "lin_api_", "sibdc_", "ghp_", "gho_", "ghu_", "ghs_", "ghr_", "obl_", "oly_", "sib_", "sk_", "sor_", "soc_"];
export type BusSecretPrefix = (typeof BUS_SECRET_PREFIXES)[number];
export type SecretVerdict = {
    readonly ok: true;
} | {
    readonly ok: false;
    readonly code: "secret_in_payload";
    readonly prefix: BusSecretPrefix;
};
/** Refuse text that holds a credential: a declared prefix at a token boundary followed by at least
 *  eight credential characters. The refusal names the prefix and never the matched text. */
export declare function refuseSecretPrefixes(text: string): SecretVerdict;
export declare const LEASE_PREFIX = "obl_";
/** Assemble a lease, or `null` for parts `parseLease` would reject, so a minter cannot issue a lease
 *  that never authenticates. */
export declare function formatLease(orgUlid: string, secret: string): string | null;
/** Split a raw lease into its claimed org and secret, or `null` for anything that is not exactly
 *  `obl_<ULID>_<43 base64url>`. Total over `unknown`. */
export declare function parseLease(raw: unknown): {
    orgId: string;
    secret: string;
} | null;
/** A lease as the gateway presents it to the bus: the org its prefix claims (the object it routes to) and its hash, never the plaintext. */
export interface PresentedLease {
    readonly claimedOrgId: string;
    readonly leaseHash: string;
}
/** Lowercase hex SHA-256 of the whole lease string, the only form the hub stores. */
export declare function hashLease(raw: string): Promise<string>;
/** A runtime session id, bare (no `session:`): a roster key and a lease's caller. */
export declare const BusSessionId: Schema.String;
export type BusSessionId = typeof BusSessionId.Type;
export declare const BusAgentName: Schema.String;
export declare const BusIssueKey: Schema.String;
export declare const BusRepo: Schema.String;
export declare const BusLaneSlug: Schema.String;
export declare const ChannelSubject: Schema.brand<Schema.String, "ChannelSubject">;
export type ChannelSubject = typeof ChannelSubject.Type;
export declare const ChannelSubjectPattern: Schema.String;
/** The correlation token a sender sets to invite one reply. */
export declare const BusReplyToken: Schema.String;
/** UTF-8 byte length of a body, the unit `BUS_CHANNEL_BODY_MAX_BYTES` counts. */
export declare function channelBodyBytes(body: string): number;
/** A message body: plaintext with no C0 control other than tab, newline and return, no DEL, and no
 *  C1 control (U+0080..U+009F, where the 8-bit CSI and OSC terminal escapes live). */
export declare const ChannelBody: Schema.String;
export declare const BusChannelMessage: Schema.Struct<{
    readonly channel: Schema.Literal<"bus-channel@1">;
    readonly kind: Schema.Literals<readonly ["agent.steer", "agent.nudge", "agent.handback", "duck.context"]>;
    readonly to: Schema.brand<Schema.String, "ChannelSubject">;
    readonly delivery: Schema.Literals<readonly ["queue", "steer", "context"]>;
    readonly body: Schema.String;
    readonly reply_to: Schema.withDecodingDefaultKey<Schema.optionalKey<Schema.NullOr<Schema.String>>, never>;
}>;
export type BusChannelMessage = typeof BusChannelMessage.Type;
/** The SHA-256 of a lease, as the hub stores it. */
export declare const LeaseHash: Schema.String;
/** What a lease acts as. `sandbox`, the default, hears and says only its channel grant.
 *  `member_session` acts for its issuer inside the sessions `can_subscribe` names exactly: it may take
 *  them over, subscribe them to events and read the roster, and never exceeds the issuer. */
export declare const BUS_LEASE_MODES: readonly ["sandbox", "member_session"];
export type BusLeaseMode = (typeof BUS_LEASE_MODES)[number];
/** A member's request for a lease: the subjects it may subscribe to and publish on, the
 *  session it reports to, a TTL the hub caps with its dials, and its mode. */
export declare const BusLeaseMintInput: Schema.Struct<{
    readonly can_subscribe: Schema.$Array<Schema.String>;
    readonly can_publish: Schema.$Array<Schema.String>;
    readonly caller_session: Schema.withDecodingDefaultKey<Schema.optionalKey<Schema.NullOr<Schema.String>>, never>;
    readonly ttl_seconds: Schema.optionalKey<Schema.Number>;
    readonly mode: Schema.optionalKey<Schema.Literals<readonly ["sandbox", "member_session"]>>;
}>;
export type BusLeaseMintInput = typeof BusLeaseMintInput.Type;
/** The mint's answer: the plaintext lease, returned once and never stored. */
export declare const BusLeaseMinted: Schema.Struct<{
    readonly lease_id: Schema.String;
    readonly lease: Schema.String;
    readonly expires_at: Schema.String;
}>;
export type BusLeaseMinted = typeof BusLeaseMinted.Type;
/** Decode a channel message strictly (an undeclared key at any depth is refused); `reply_to` absent reads `null`. */
export declare function decodeBusChannelMessage(raw: unknown): Result.Result<BusChannelMessage, HeraSchemaError>;
export declare function decodeBusLeaseMintInput(raw: unknown): Result.Result<BusLeaseMintInput, HeraSchemaError>;
export declare function decodeBusLeaseMinted(raw: unknown): Result.Result<BusLeaseMinted, HeraSchemaError>;
