/**
 * wire.ts — `mandate-contract/v1`, the part `eris mandate` sends and decodes.
 *
 * A vendored copy: the service's own contract is the source of truth, and this file mirrors its field
 * shapes. tests/mandate-wire.test.ts holds the required keys of every reply this client reads.
 *
 * Invariants:
 *  - A scope on the wire is canonical: params in key order, no wildcard, and no value holding a bearer
 *    prefix (`mnd_` or `mct_`, any case), since a scope is shown and stored where a bearer must not be.
 *  - The handle `mnd_<org ULID>_<43 base64url>` and the claim token `mct_<43 base64url>` are bearers.
 *    Nothing here echoes one into an error: malformed input answers `null`.
 *  - The org id inside a handle is a claim, so it stays a plain string.
 */

import * as Schema from "effect/Schema";
import { brandedId, MemberId, Ulid } from "@sibylline-labs/hera/schema";

/** The public id of a mandate, a use, or a root request: a ULID, never secret. */
export const MandateId = Ulid;
export type MandateId = typeof MandateId.Type;

export const MandateDigest = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9_-]{43}$/u, { identifier: "MandateDigest", expected: "43-character base64url SHA-256 digest" }),
);

/** A harness session id (`session:<id>`, or a bare runtime id). */
export const MandateSessionId = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9_:.-]{1,128}$/u, { identifier: "MandateSessionId", expected: "1-128 characters of [A-Za-z0-9_:.-]" }),
);
export type MandateSessionId = typeof MandateSessionId.Type;

/** Seconds since the epoch, as an integer. */
export const MandateNumericDate = Schema.Number.check(
  Schema.isInt({ identifier: "MandateNumericDate", expected: "integer seconds" }),
  Schema.isBetween({ minimum: 0, maximum: 253402300799 }),
);

/** Hops a mandate may still delegate; 0 is execute-only. */
export const MandateMaxDepth = Schema.Number.check(Schema.isInt(), Schema.isBetween({ minimum: 0, maximum: 16 }));
/** Uses a mandate and its descendants may spend together. */
export const MandateMaxUses = Schema.Number.check(Schema.isInt(), Schema.isBetween({ minimum: 1, maximum: 10_000 }));

// --- scopes --------------------------------------------------------------------------------------

const SCOPE_PREFIX = "sr:us:mandate:";
const SCOPE_MAX_LENGTH = 512;
const SCOPE_MAX_PARAMS = 16;
const SEGMENT_RE = /^[a-z][a-z0-9_]*$/;
const ACTION_RE = /^[a-z][a-z0-9_]*(?:@[1-9][0-9]*)?$/;
/** Values may hold `:`, `/` and `,` (a set's separator), but no `*`, `%`, `&`, `=`, `?` or space. */
const VALUE_RE = /^[A-Za-z0-9._:/,-]+$/;

/** The canonical form of a scope literal (`sr:us:mandate:<domain>:<action>[?k=v(&k=v)*]`, keys sorted), or null. */
export function canonicalMandateScope(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.length > SCOPE_MAX_LENGTH || !raw.startsWith(SCOPE_PREFIX)) return null;
  const rest = raw.slice(SCOPE_PREFIX.length);
  const q = rest.indexOf("?");
  const verb = q === -1 ? rest : rest.slice(0, q);
  const segments = verb.split(":");
  if (segments.length !== 2 || !SEGMENT_RE.test(segments[0]!) || !ACTION_RE.test(segments[1]!)) return null;
  if (q === -1) return `${SCOPE_PREFIX}${verb}`;
  const pairs = rest.slice(q + 1).split("&");
  if (pairs.length > SCOPE_MAX_PARAMS) return null;
  const params = new Map<string, string>();
  for (const pair of pairs) {
    const eq = pair.indexOf("=");
    if (eq === -1) return null;
    const key = pair.slice(0, eq);
    const value = pair.slice(eq + 1);
    if (!SEGMENT_RE.test(key) || !VALUE_RE.test(value) || /(?:mnd|mct)_/i.test(value) || params.has(key)) return null;
    params.set(key, value);
  }
  const sorted = [...params].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `${SCOPE_PREFIX}${verb}?${sorted.map(([k, v]) => `${k}=${v}`).join("&")}`;
}

/** A scope literal on the wire. Only the canonical form decodes. */
export const MandateScope = Schema.String.check(
  Schema.makeFilter((s: string) => canonicalMandateScope(s) === s, { identifier: "MandateScope", expected: "canonical sr:us:mandate:{domain}:{action}?{params} scope" }),
);
export type MandateScope = typeof MandateScope.Type;

/** One to sixteen canonical scopes. */
const MandateScopes = Schema.NonEmptyArray(MandateScope).check(Schema.isMaxLength(16, { identifier: "MandateScopes", expected: "at most 16 scopes" }));

// --- bearers -------------------------------------------------------------------------------------

const HANDLE_RE = /^mnd_([0-9A-HJKMNP-TV-Z]{26})_([A-Za-z0-9_-]{43})$/u;

const MandateHandle = brandedId("MandateHandle", HANDLE_RE, { title: "Mandate handle", description: "Bearer capability; never written to a receipt, event or log" });
const MandateClaimToken = brandedId("MandateClaimToken", /^mct_[A-Za-z0-9_-]{43}$/u, { title: "Mandate claim token", description: "One-time bearer; never written to a view, event or log" });

/** Split a raw handle into the org it claims and its secret, or null. Total over `unknown`. */
export function parseMandateHandle(raw: unknown): { readonly orgId: string; readonly secret: string } | null {
  const m = typeof raw === "string" ? HANDLE_RE.exec(raw) : null;
  return m === null ? null : { orgId: m[1]!, secret: m[2]! };
}

/** The header a claim presents its token in: never a URL, so it stays out of access logs. */
export const MANDATE_CLAIM_TOKEN_HEADER = "mandate-claim-token";

// --- nodes ---------------------------------------------------------------------------------------

/** Who a mandate is pinned to: the member who signed or minted it, or the agent session that did. */
export const MandatePrincipal = Schema.Union([
  Schema.TaggedStruct("member", { member_id: MemberId }),
  Schema.TaggedStruct("session", { session_id: MandateSessionId }),
]);
export type MandatePrincipal = typeof MandatePrincipal.Type;

export const MandateNodeClaims = Schema.Struct({
  id: MandateId,
  /** `null` on a root. */
  parent: Schema.NullOr(Schema.Struct({ id: MandateId, digest: MandateDigest })),
  root_id: MandateId,
  iat: MandateNumericDate,
  exp: MandateNumericDate,
  max_depth: MandateMaxDepth,
  max_uses: MandateMaxUses,
  scopes: MandateScopes,
  principal: MandatePrincipal,
  /** The one session allowed to present this mandate's handle; `null` until its first call. */
  holder_session: Schema.NullOr(MandateSessionId),
});
export type MandateNodeClaims = typeof MandateNodeClaims.Type;

/** What a parent holder asks for when minting a child. */
export const MandateChildTerms = Schema.Struct({
  exp: MandateNumericDate,
  max_depth: MandateMaxDepth,
  max_uses: MandateMaxUses,
  scopes: MandateScopes,
  principal: MandatePrincipal,
});
export type MandateChildTerms = typeof MandateChildTerms.Type;

/** A minted mandate, returned once to its holder: the only reply that carries a handle. */
export const MandateMinted = Schema.TaggedStruct("minted", { mandate_id: MandateId, handle: MandateHandle, digest: MandateDigest, claims: MandateNodeClaims });

/** `GET /v1/mandates/:id` and `POST /v1/mandates/leaf`: one mandate and what it has spent. */
export const MandateNodeRead = Schema.Struct({
  claims: MandateNodeClaims,
  digest: MandateDigest,
  revoked: Schema.Boolean,
  uses_spent: Schema.Number,
  /** Newest first, as the service bounds them. */
  uses: Schema.Array(Schema.Struct({ use_id: MandateId, mandate_id: MandateId, scope: Schema.String, used_at: Schema.String })),
});
export type MandateNodeRead = typeof MandateNodeRead.Type;

/** One entry of `GET /v1/mandates`. The service also sends `jws`, the signed attestation; it is not decoded, so it is never printed. */
export const MandateNodeSummary = Schema.Struct({
  id: MandateId,
  parent_id: Schema.NullOr(MandateId),
  root_id: MandateId,
  digest: MandateDigest,
  claims: MandateNodeClaims,
  revoked: Schema.Boolean,
  revoked_at: Schema.NullOr(Schema.String),
  uses_spent: Schema.Number,
  signer_grant_id: Schema.NullOr(MandateId),
  created_at: Schema.String,
});

/** `GET /v1/mandates`: the mandates the caller may read, and the uses recorded against them. */
export const MandateList = Schema.Struct({
  visibility: Schema.Literals(["org", "subtree", "leaf"]),
  nodes: Schema.Array(MandateNodeSummary),
  uses: Schema.Array(Schema.Struct({ use_id: MandateId, mandate_id: MandateId, scope: Schema.String, used_at: Schema.String, widened_by: Schema.Array(MandateId) })),
});
export type MandateList = typeof MandateList.Type;

// --- requests ------------------------------------------------------------------------------------

/** How long a request may wait to be signed and claimed, in seconds. */
export const MANDATE_REQUEST_TTL_DEFAULT = 3600;
export const MANDATE_REQUEST_TTL_MIN = 60;
export const MANDATE_REQUEST_TTL_MAX = 86_400;

export const MandateRequestTtl = Schema.Number.check(
  Schema.isInt(),
  Schema.isBetween({ minimum: MANDATE_REQUEST_TTL_MIN, maximum: MANDATE_REQUEST_TTL_MAX }),
);

/** What a requested root grants: the signer sees exactly this. */
export const MandateRequestTerms = Schema.Struct({ exp: MandateNumericDate, max_depth: MandateMaxDepth, max_uses: MandateMaxUses, scopes: MandateScopes });
export type MandateRequestTerms = typeof MandateRequestTerms.Type;

export const MANDATE_REQUEST_CONTEXT_SUMMARY_MAX = 280;

const NO_BEARER_RE = /^(?![\s\S]*(?:[mM][nN][dD]|[mM][cC][tT])_)/u;

/**
 * Short human-readable summary of what a pending root request asks for: 1-280 non-control
 * characters holding no bearer prefix.
 */
export const MandateRequestContextSummary = Schema.String.check(
  Schema.isPattern(
    /^(?![\s\S]*(?:[mM][nN][dD]|[mM][cC][tT])_)[^\u0000-\u001F\u007F-\u009F]{1,280}$/u,
    { identifier: "MandateRequestContextSummary", expected: "1-280 non-control characters holding no bearer" },
  ),
);
export type MandateRequestContextSummary = typeof MandateRequestContextSummary.Type;

/** Requesting session identifier on request context: a `MandateSessionId` holding no bearer. */
export const MandateRequestContextSession = MandateSessionId.check(
  Schema.isPattern(NO_BEARER_RE, {
    identifier: "MandateRequestContextSession",
    expected: "a session id holding no bearer",
  }),
);
export type MandateRequestContextSession = typeof MandateRequestContextSession.Type;

/**
 * Optional Rex focus target (`session:<id>` or `block:<id>`), never an arbitrary URL, so a
 * ceremony can return focus to the requesting terminal without accepting untrusted links.
 */
export const MandateRexTarget = Schema.String.check(
  Schema.isPattern(/^(?:session|block):[A-Za-z0-9-]{1,64}$/u, {
    identifier: "MandateRexTarget",
    expected: "session:<id> or block:<id> (1-64 alphanumeric or hyphen characters)",
  }),
);
export type MandateRexTarget = typeof MandateRexTarget.Type;

/**
 * Optional bearer-free display and return-routing context attached to a root request.
 * Never included in the passkey-signed root request digest.
 */
export const MandateRequestContext = Schema.Struct({
  summary: Schema.optionalKey(MandateRequestContextSummary),
  session: Schema.optionalKey(MandateRequestContextSession),
  rex_target: Schema.optionalKey(MandateRexTarget),
});
export type MandateRequestContext = typeof MandateRequestContext.Type;

export const MandateRequestCreate = Schema.Struct({
  terms: MandateRequestTerms,
  ttl_seconds: Schema.optionalKey(MandateRequestTtl),
  context: Schema.optionalKey(MandateRequestContext),
});
export type MandateRequestCreate = typeof MandateRequestCreate.Type;

/** An optional `:port`, 0 to 65535. */
const HTTPS_PORT_SOURCE = "(?::(?:[0-9]{1,4}|[1-5][0-9]{4}|6[0-4][0-9]{3}|65[0-4][0-9]{2}|655[0-2][0-9]|6553[0-5]))?";

/** Where a signer opens a request: an https origin and a plain path (port at most 65535, no `..` segment), holding no query, escape or bearer prefix. */
export const MandateSignUrl = Schema.String.check(
  Schema.isPattern(
    new RegExp(
      `^(?![\\s\\S]*(?:[mM][nN][dD]|[mM][cC][tT])_)(?![\\s\\S]*/\\.\\.(?:/|$))https://[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?${HTTPS_PORT_SOURCE}(?:/[A-Za-z0-9._~/-]*)?$`,
      "u",
    ),
    { identifier: "MandateSignUrl", expected: "an https origin and a plain path holding no bearer" },
  ),
  Schema.isMaxLength(2048),
);
export type MandateSignUrl = typeof MandateSignUrl.Type;

export const MandateRequestCreated = Schema.Struct({ request_id: MandateId, sign_url: MandateSignUrl, claim_token: MandateClaimToken, expires_at: MandateNumericDate });

/** A claim before the request is signed: poll again before `expires_at`. */
export const MandateClaimPending = Schema.TaggedStruct("pending", { request_id: MandateId, expires_at: MandateNumericDate });

// --- uses ----------------------------------------------------------------------------------------

/** A granted use: public ids, digests and the signed attestation, and when it was spent. */
export const MandateUseGranted = Schema.TaggedStruct("granted", {
  id: MandateId,
  use_id: MandateId,
  root_id: MandateId,
  scope: MandateScope,
  chain_digest: MandateDigest,
  attestation: Schema.String.check(
    Schema.isPattern(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/u, { expected: "compact JWS header.payload.signature" }),
    Schema.isMaxLength(4096),
  ),
  used_at: MandateNumericDate,
});
export type MandateUseGranted = typeof MandateUseGranted.Type;
