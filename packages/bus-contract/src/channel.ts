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

import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as Result from "effect/Result";
import { HeraSchema } from "@sibylline-labs/hera/core";
import type { HeraSchemaError } from "@sibylline-labs/hera/core";
import { GH_REPO_PATTERN, ISO_UTC_DATETIME, type SubjectPattern, SUBJECT_MAX, matchSubject } from "./envelope";

export const BUS_CHANNEL_SCHEMA = "bus-channel@1";

// ---------------------------------------------------------------------------
// Vocabularies and bounds
// ---------------------------------------------------------------------------

/** What a channel message is for. */
export const BUS_CHANNEL_KINDS = ["agent.steer", "agent.nudge", "agent.handback", "duck.context"] as const;
export type BusChannelKind = (typeof BUS_CHANNEL_KINDS)[number];

/** How a recipient runtime takes a message: `queue` and `steer` wake a session, `context` never does. */
export const BUS_CHANNEL_DELIVERIES = ["queue", "steer", "context"] as const;
export type BusChannelDelivery = (typeof BUS_CHANNEL_DELIVERIES)[number];

/** The runtimes a session attaches from. */
export const BUS_SESSION_RUNTIMES = ["claude-code", "opencode", "sdk"] as const;

/** A session's runtime-owned liveness. */
export const BUS_SESSION_STATES = ["busy", "idle", "wedged"] as const;

/** The largest message body, in UTF-8 bytes. The `bus-message-max-bytes` dial may only lower it. */
export const BUS_CHANNEL_BODY_MAX_BYTES = 2048;
/** The most patterns one subscribe, or one lease grant, names (up to 32 `sub:` tags per socket). */
export const BUS_CHANNEL_SUBS_MAX = 32;
/** The lease TTL when the mint names none, and the most it may name, in seconds. */
export const BUS_LEASE_TTL_DEFAULT_SECONDS = 28_800;
export const BUS_LEASE_TTL_MAX_SECONDS = 86_400;
/** The shortest lease a mint may ask for, in seconds. */
export const BUS_LEASE_TTL_MIN_SECONDS = 60;

// ---------------------------------------------------------------------------
// Subject grammar
// ---------------------------------------------------------------------------

/** A session id as runtimes mint it (a Claude Code UUID, an OpenCode `ses_…`, a ULID, an eris
 *  `pid:<n>` key: eris `SESSION_KEY_PATTERN` admits `:`). `operator` is reserved: it is the `from` of
 *  a member's own publish, so no session may take it. */
const SESSION_ID = "(?!operator(?![A-Za-z0-9._:-]))[A-Za-z0-9][A-Za-z0-9._:-]{0,127}";
const AGENT_NAME = "[a-z0-9][a-z0-9._-]{0,63}";
const ISSUE_KEY = "[A-Z0-9]{2,10}-[1-9][0-9]{0,9}";
const LANE_SLUG = "(?=[a-z0-9-]{1,64}$)[a-z0-9]+(?:-[a-z0-9]+)*";

const SESSION_RE = new RegExp(`^session:(${SESSION_ID})$`);
const AGENT_RE = new RegExp(`^agent:(${AGENT_NAME})$`);
const ISSUE_RE = new RegExp(`^issue:(${ISSUE_KEY})$`);
const REPO_RE = new RegExp(`^repo:(${GH_REPO_PATTERN})$`);
const LANE_RE = new RegExp(`^lane:(${LANE_SLUG})$`);

const CHANNEL_SUBJECT_RE = new RegExp(
  [SESSION_RE, AGENT_RE, ISSUE_RE, REPO_RE, LANE_RE].map((re) => `(?:${re.source})`).join("|"),
);

export type ParsedChannelSubject =
  | { readonly kind: "session"; readonly id: string }
  | { readonly kind: "agent"; readonly name: string }
  | { readonly kind: "issue"; readonly key: string }
  | { readonly kind: "repo"; readonly repo: string }
  | { readonly kind: "lane"; readonly slug: string };

/** Read a channel subject into its parts, or `null` when it is not exactly one of the five forms. Total over `unknown`. */
export function parseChannelSubject(raw: unknown): ParsedChannelSubject | null {
  if (typeof raw !== "string" || raw.length > SUBJECT_MAX) return null;
  let m: RegExpExecArray | null;
  if ((m = SESSION_RE.exec(raw))) return { kind: "session", id: m[1]! };
  if ((m = AGENT_RE.exec(raw))) return { kind: "agent", name: m[1]! };
  if ((m = ISSUE_RE.exec(raw))) return { kind: "issue", key: m[1]! };
  if ((m = REPO_RE.exec(raw))) return { kind: "repo", repo: m[1]! };
  if ((m = LANE_RE.exec(raw))) return { kind: "lane", slug: m[1]! };
  return null;
}

/** The subject string for its parts; `parseChannelSubject(formatChannelSubject(p))` equals `p`. */
export function formatChannelSubject(subject: ParsedChannelSubject): string {
  switch (subject.kind) {
    case "session":
      return `session:${subject.id}`;
    case "agent":
      return `agent:${subject.name}`;
    case "issue":
      return `issue:${subject.key}`;
    case "repo":
      return `repo:${subject.repo}`;
    case "lane":
      return `lane:${subject.slug}`;
  }
}

/** A glob's prefix: a channel form and its colon, then printable ASCII with no whitespace and no `*`. */
const CHANNEL_PREFIX_RE = /^(?:session|agent|issue|repo|lane):[!-)+-~]*$/;
const CHANNEL_PATTERN_RE = new RegExp(`${CHANNEL_SUBJECT_RE.source}|^(?:session|agent|issue|repo|lane):[!-)+-~]*\\*$`);

/** Read a lease or subscribe pattern, or `null`: an exact channel subject, or a form-rooted prefix ending in the only `*`. */
export function parseChannelSubjectPattern(raw: unknown): SubjectPattern | null {
  if (typeof raw !== "string" || raw.length > SUBJECT_MAX) return null;
  if (raw.endsWith("*")) {
    const prefix = raw.slice(0, -1);
    return CHANNEL_PREFIX_RE.test(prefix) ? { kind: "prefix", prefix } : null;
  }
  return parseChannelSubject(raw) ? { kind: "exact", subject: raw } : null;
}

/** Whether every subject `requested` selects is also selected by `grant`: the subset check behind a
 *  lease mint and a lease's subscribe or publish. */
export function patternCovers(grant: SubjectPattern, requested: SubjectPattern): boolean {
  if (requested.kind === "exact") return matchSubject(grant, requested.subject);
  return grant.kind === "prefix" && requested.prefix.startsWith(grant.prefix);
}

// ---------------------------------------------------------------------------
// Secret guard
// ---------------------------------------------------------------------------

/** Credential prefixes a channel body may never carry. `sib_` is the member bearer,
 *  `sibdc_` its device code, `sor_` the OAuth refresh token, `soc_` its authorization code,
 *  and `oly_` an older spelling of the bearer. */
export const BUS_SECRET_PREFIXES = ["github_pat_", "lin_api_", "sibdc_", "ghp_", "gho_", "ghu_", "ghs_", "ghr_", "obl_", "oly_", "sib_", "sk_", "sor_", "soc_"] as const;
export type BusSecretPrefix = (typeof BUS_SECRET_PREFIXES)[number];

/** The fewest credential characters after a prefix that count as a secret: `sk_` alone, or a prose
 *  mention such as `obl_ leases`, is admitted. */
const SECRET_TAIL_MIN = 8;
/** A token starts at the text's start or after a non-alphanumeric: `_` does not shield a prefix, so a
 *  credential in Markdown `_..._` or after `FOO_` is still refused. */
const SECRET_RE = new RegExp(`(?:^|[^A-Za-z0-9])(${BUS_SECRET_PREFIXES.join("|")})[A-Za-z0-9_-]{${SECRET_TAIL_MIN},}`);

export type SecretVerdict =
  | { readonly ok: true }
  | { readonly ok: false; readonly code: "secret_in_payload"; readonly prefix: BusSecretPrefix };

/** Refuse text that holds a credential: a declared prefix at a token boundary followed by at least
 *  eight credential characters. The refusal names the prefix and never the matched text. */
export function refuseSecretPrefixes(text: string): SecretVerdict {
  const m = SECRET_RE.exec(text);
  return m === null ? { ok: true } : { ok: false, code: "secret_in_payload", prefix: m[1] as BusSecretPrefix };
}

// ---------------------------------------------------------------------------
// obl_ leases
// ---------------------------------------------------------------------------

export const LEASE_PREFIX = "obl_";
/** A Crockford ULID, as `ids.ts` reads one (not imported: this file vendors with the bus contracts). */
const ULID = "[0-9A-HJKMNP-TV-Z]{26}";
const SECRET = "[A-Za-z0-9_-]{43}";
const LEASE_RE = new RegExp(`^${LEASE_PREFIX}(${ULID})_(${SECRET})$`);
const ULID_RE = new RegExp(`^${ULID}$`);
const SECRET_PART_RE = new RegExp(`^${SECRET}$`);

/** Assemble a lease, or `null` for parts `parseLease` would reject, so a minter cannot issue a lease
 *  that never authenticates. */
export function formatLease(orgUlid: string, secret: string): string | null {
  if (!ULID_RE.test(orgUlid) || !SECRET_PART_RE.test(secret)) return null;
  return `${LEASE_PREFIX}${orgUlid}_${secret}`;
}

/** Split a raw lease into its claimed org and secret, or `null` for anything that is not exactly
 *  `obl_<ULID>_<43 base64url>`. Total over `unknown`. */
export function parseLease(raw: unknown): { orgId: string; secret: string } | null {
  if (typeof raw !== "string") return null;
  const m = LEASE_RE.exec(raw);
  return m === null ? null : { orgId: m[1]!, secret: m[2]! };
}

/** A lease as the gateway presents it to the bus: the org its prefix claims (the object it routes to) and its hash, never the plaintext. */
export interface PresentedLease {
  readonly claimedOrgId: string;
  readonly leaseHash: string;
}

/** Lowercase hex SHA-256 of the whole lease string, the only form the hub stores. */
// lift-candidate: sha256-hex — WebCrypto digest to lowercase hex
export async function hashLease(raw: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(raw));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

// ---------------------------------------------------------------------------
// Schemas
// ---------------------------------------------------------------------------

/** A runtime session id, bare (no `session:`): a roster key and a lease's caller. */
export const BusSessionId = Schema.String.check(
  Schema.isPattern(new RegExp(`^${SESSION_ID}$`), { expected: "a bus session id" }),
);
export type BusSessionId = typeof BusSessionId.Type;

export const BusAgentName = Schema.String.check(Schema.isPattern(new RegExp(`^${AGENT_NAME}$`), { expected: "an agent name" }));
export const BusIssueKey = Schema.String.check(Schema.isPattern(new RegExp(`^${ISSUE_KEY}$`), { expected: "a Linear issue key" }));
export const BusRepo = Schema.String.check(Schema.isPattern(new RegExp(`^${GH_REPO_PATTERN}$`, "u"), { expected: "a lowercase owner/repo" }));
export const BusLaneSlug = Schema.String.check(Schema.isPattern(new RegExp(`^${LANE_SLUG}$`), { expected: "a lane slug" }));

export const ChannelSubject = Schema.String.check(
  Schema.isMaxLength(SUBJECT_MAX),
  Schema.isPattern(CHANNEL_SUBJECT_RE, { expected: "a channel subject" }),
).pipe(Schema.brand("ChannelSubject"));
export type ChannelSubject = typeof ChannelSubject.Type;

export const ChannelSubjectPattern = Schema.String.check(
  Schema.isMaxLength(SUBJECT_MAX),
  Schema.isPattern(CHANNEL_PATTERN_RE, { expected: "a channel subject or a form-rooted prefix glob" }),
);

/** The correlation token a sender sets to invite one reply. */
export const BusReplyToken = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/, { expected: "a reply token" }),
);

/** UTF-8 byte length of a body, the unit `BUS_CHANNEL_BODY_MAX_BYTES` counts. */
export function channelBodyBytes(body: string): number {
  return new TextEncoder().encode(body).byteLength;
}

const withinBodyBytes = Schema.makeFilter((s: string) => channelBodyBytes(s) <= BUS_CHANNEL_BODY_MAX_BYTES, {
  expected: `at most ${BUS_CHANNEL_BODY_MAX_BYTES} UTF-8 bytes`,
});

/** A message body: plaintext with no C0 control other than tab, newline and return, no DEL, and no
 *  C1 control (U+0080..U+009F, where the 8-bit CSI and OSC terminal escapes live). */
export const ChannelBody = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isPattern(/^[^\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]*$/, { expected: "text with no control characters" }),
  withinBodyBytes,
);

const contextOnlyDuck = Schema.makeFilter(
  (m: { readonly kind: BusChannelKind; readonly delivery: BusChannelDelivery }) => m.kind !== "duck.context" || m.delivery === "context",
  { expected: "a duck.context message delivered as context" },
);

export const BusChannelMessage = Schema.Struct({
  channel: Schema.Literal(BUS_CHANNEL_SCHEMA),
  kind: Schema.Literals(BUS_CHANNEL_KINDS),
  to: ChannelSubject,
  delivery: Schema.Literals(BUS_CHANNEL_DELIVERIES),
  body: ChannelBody,
  reply_to: Schema.optionalKey(Schema.NullOr(BusReplyToken)).pipe(Schema.withDecodingDefaultKey(Effect.succeed(null))),
}).check(contextOnlyDuck);
export type BusChannelMessage = typeof BusChannelMessage.Type;

const Timestamp = Schema.String.check(Schema.isPattern(ISO_UTC_DATETIME, { expected: "an ISO 8601 UTC datetime" }));
const LeaseString = Schema.String.check(Schema.isPattern(LEASE_RE, { expected: "an obl_ lease" }));
const UlidString = Schema.String.check(Schema.isPattern(ULID_RE, { expected: "a ULID" }));

/** The SHA-256 of a lease, as the hub stores it. */
export const LeaseHash = Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/, { expected: "a lowercase hex SHA-256" }));

const PatternList = (min: number) =>
  Schema.Array(ChannelSubjectPattern).check(Schema.isMinLength(min), Schema.isMaxLength(BUS_CHANNEL_SUBS_MAX), Schema.isUnique());

/** What a lease acts as. `sandbox`, the default, hears and says only its channel grant.
 *  `member_session` acts for its issuer inside the sessions `can_subscribe` names exactly: it may take
 *  them over, subscribe them to events and read the roster, and never exceeds the issuer. */
export const BUS_LEASE_MODES = ["sandbox", "member_session"] as const;
export type BusLeaseMode = (typeof BUS_LEASE_MODES)[number];

/** A `member_session` lease that names no exact `session:<id>` could attach nothing, so its mint is refused. */
const namesItsSession = Schema.makeFilter(
  (input: { readonly mode?: BusLeaseMode; readonly can_subscribe: readonly string[] }) =>
    input.mode !== "member_session" || input.can_subscribe.some((pattern) => parseChannelSubject(pattern)?.kind === "session"),
  { expected: "a member_session lease naming its session exactly" },
);

/** A member's request for a lease: the subjects it may subscribe to and publish on, the
 *  session it reports to, a TTL the hub caps with its dials, and its mode. */
export const BusLeaseMintInput = Schema.Struct({
  can_subscribe: PatternList(1),
  can_publish: PatternList(0),
  caller_session: Schema.optionalKey(Schema.NullOr(BusSessionId)).pipe(Schema.withDecodingDefaultKey(Effect.succeed(null))),
  ttl_seconds: Schema.optionalKey(
    Schema.Number.check(Schema.isInt(), Schema.isBetween({ minimum: BUS_LEASE_TTL_MIN_SECONDS, maximum: BUS_LEASE_TTL_MAX_SECONDS })),
  ),
  mode: Schema.optionalKey(Schema.Literals(BUS_LEASE_MODES)),
}).check(namesItsSession);
export type BusLeaseMintInput = typeof BusLeaseMintInput.Type;

/** The mint's answer: the plaintext lease, returned once and never stored. */
export const BusLeaseMinted = Schema.Struct({
  lease_id: UlidString,
  lease: LeaseString,
  expires_at: Timestamp,
});
export type BusLeaseMinted = typeof BusLeaseMinted.Type;

/** Decode a channel message strictly (an undeclared key at any depth is refused); `reply_to` absent reads `null`. */
export function decodeBusChannelMessage(raw: unknown): Result.Result<BusChannelMessage, HeraSchemaError> {
  return HeraSchema.decodeResultStrict(BusChannelMessage, raw);
}

export function decodeBusLeaseMintInput(raw: unknown): Result.Result<BusLeaseMintInput, HeraSchemaError> {
  return HeraSchema.decodeResultStrict(BusLeaseMintInput, raw);
}

export function decodeBusLeaseMinted(raw: unknown): Result.Result<BusLeaseMinted, HeraSchemaError> {
  return HeraSchema.decodeResultStrict(BusLeaseMinted, raw);
}
