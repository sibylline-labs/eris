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
/** The public id of a mandate, a use, or a root request: a ULID, never secret. */
export declare const MandateId: import("@sibylline-labs/hera/schema").BrandedIdSchema<"Ulid">;
export type MandateId = typeof MandateId.Type;
export declare const MandateDigest: Schema.String;
/** A harness session id (`session:<id>`, or a bare runtime id). */
export declare const MandateSessionId: Schema.String;
export type MandateSessionId = typeof MandateSessionId.Type;
/** Seconds since the epoch, as an integer. */
export declare const MandateNumericDate: Schema.Number;
/** Hops a mandate may still delegate; 0 is execute-only. */
export declare const MandateMaxDepth: Schema.Number;
/** Uses a mandate and its descendants may spend together. */
export declare const MandateMaxUses: Schema.Number;
/** The canonical form of a scope literal (`sr:us:mandate:<domain>:<action>[?k=v(&k=v)*]`, keys sorted), or null. */
export declare function canonicalMandateScope(raw: unknown): string | null;
/** A scope literal on the wire. Only the canonical form decodes. */
export declare const MandateScope: Schema.String;
export type MandateScope = typeof MandateScope.Type;
/** Split a raw handle into the org it claims and its secret, or null. Total over `unknown`. */
export declare function parseMandateHandle(raw: unknown): {
    readonly orgId: string;
    readonly secret: string;
} | null;
/** The header a claim presents its token in: never a URL, so it stays out of access logs. */
export declare const MANDATE_CLAIM_TOKEN_HEADER = "mandate-claim-token";
/** Who a mandate is pinned to: the member who signed or minted it, or the agent session that did. */
export declare const MandatePrincipal: Schema.Union<readonly [Schema.TaggedStruct<"member", {
    readonly member_id: import("@sibylline-labs/hera/schema").BrandedIdSchema<"MemberId">;
}>, Schema.TaggedStruct<"session", {
    readonly session_id: Schema.String;
}>]>;
export type MandatePrincipal = typeof MandatePrincipal.Type;
export declare const MandateNodeClaims: Schema.Struct<{
    readonly id: import("@sibylline-labs/hera/schema").BrandedIdSchema<"Ulid">;
    /** `null` on a root. */
    readonly parent: Schema.NullOr<Schema.Struct<{
        readonly id: import("@sibylline-labs/hera/schema").BrandedIdSchema<"Ulid">;
        readonly digest: Schema.String;
    }>>;
    readonly root_id: import("@sibylline-labs/hera/schema").BrandedIdSchema<"Ulid">;
    readonly iat: Schema.Number;
    readonly exp: Schema.Number;
    readonly max_depth: Schema.Number;
    readonly max_uses: Schema.Number;
    readonly scopes: Schema.NonEmptyArray<Schema.String>;
    readonly principal: Schema.Union<readonly [Schema.TaggedStruct<"member", {
        readonly member_id: import("@sibylline-labs/hera/schema").BrandedIdSchema<"MemberId">;
    }>, Schema.TaggedStruct<"session", {
        readonly session_id: Schema.String;
    }>]>;
    /** The one session allowed to present this mandate's handle; `null` until its first call. */
    readonly holder_session: Schema.NullOr<Schema.String>;
}>;
export type MandateNodeClaims = typeof MandateNodeClaims.Type;
/** What a parent holder asks for when minting a child. */
export declare const MandateChildTerms: Schema.Struct<{
    readonly exp: Schema.Number;
    readonly max_depth: Schema.Number;
    readonly max_uses: Schema.Number;
    readonly scopes: Schema.NonEmptyArray<Schema.String>;
    readonly principal: Schema.Union<readonly [Schema.TaggedStruct<"member", {
        readonly member_id: import("@sibylline-labs/hera/schema").BrandedIdSchema<"MemberId">;
    }>, Schema.TaggedStruct<"session", {
        readonly session_id: Schema.String;
    }>]>;
}>;
export type MandateChildTerms = typeof MandateChildTerms.Type;
/** A minted mandate, returned once to its holder: the only reply that carries a handle. */
export declare const MandateMinted: Schema.TaggedStruct<"minted", {
    readonly mandate_id: import("@sibylline-labs/hera/schema").BrandedIdSchema<"Ulid">;
    readonly handle: import("@sibylline-labs/hera/schema").BrandedIdSchema<"MandateHandle">;
    readonly digest: Schema.String;
    readonly claims: Schema.Struct<{
        readonly id: import("@sibylline-labs/hera/schema").BrandedIdSchema<"Ulid">;
        /** `null` on a root. */
        readonly parent: Schema.NullOr<Schema.Struct<{
            readonly id: import("@sibylline-labs/hera/schema").BrandedIdSchema<"Ulid">;
            readonly digest: Schema.String;
        }>>;
        readonly root_id: import("@sibylline-labs/hera/schema").BrandedIdSchema<"Ulid">;
        readonly iat: Schema.Number;
        readonly exp: Schema.Number;
        readonly max_depth: Schema.Number;
        readonly max_uses: Schema.Number;
        readonly scopes: Schema.NonEmptyArray<Schema.String>;
        readonly principal: Schema.Union<readonly [Schema.TaggedStruct<"member", {
            readonly member_id: import("@sibylline-labs/hera/schema").BrandedIdSchema<"MemberId">;
        }>, Schema.TaggedStruct<"session", {
            readonly session_id: Schema.String;
        }>]>;
        /** The one session allowed to present this mandate's handle; `null` until its first call. */
        readonly holder_session: Schema.NullOr<Schema.String>;
    }>;
}>;
/** `GET /v1/mandates/:id` and `POST /v1/mandates/leaf`: one mandate and what it has spent. */
export declare const MandateNodeRead: Schema.Struct<{
    readonly claims: Schema.Struct<{
        readonly id: import("@sibylline-labs/hera/schema").BrandedIdSchema<"Ulid">;
        /** `null` on a root. */
        readonly parent: Schema.NullOr<Schema.Struct<{
            readonly id: import("@sibylline-labs/hera/schema").BrandedIdSchema<"Ulid">;
            readonly digest: Schema.String;
        }>>;
        readonly root_id: import("@sibylline-labs/hera/schema").BrandedIdSchema<"Ulid">;
        readonly iat: Schema.Number;
        readonly exp: Schema.Number;
        readonly max_depth: Schema.Number;
        readonly max_uses: Schema.Number;
        readonly scopes: Schema.NonEmptyArray<Schema.String>;
        readonly principal: Schema.Union<readonly [Schema.TaggedStruct<"member", {
            readonly member_id: import("@sibylline-labs/hera/schema").BrandedIdSchema<"MemberId">;
        }>, Schema.TaggedStruct<"session", {
            readonly session_id: Schema.String;
        }>]>;
        /** The one session allowed to present this mandate's handle; `null` until its first call. */
        readonly holder_session: Schema.NullOr<Schema.String>;
    }>;
    readonly digest: Schema.String;
    readonly revoked: Schema.Boolean;
    readonly uses_spent: Schema.Number;
    /** Newest first, as the service bounds them. */
    readonly uses: Schema.$Array<Schema.Struct<{
        readonly use_id: import("@sibylline-labs/hera/schema").BrandedIdSchema<"Ulid">;
        readonly mandate_id: import("@sibylline-labs/hera/schema").BrandedIdSchema<"Ulid">;
        readonly scope: Schema.String;
        readonly used_at: Schema.String;
    }>>;
}>;
export type MandateNodeRead = typeof MandateNodeRead.Type;
/** One entry of `GET /v1/mandates`. The service also sends `jws`, the signed attestation; it is not decoded, so it is never printed. */
export declare const MandateNodeSummary: Schema.Struct<{
    readonly id: import("@sibylline-labs/hera/schema").BrandedIdSchema<"Ulid">;
    readonly parent_id: Schema.NullOr<import("@sibylline-labs/hera/schema").BrandedIdSchema<"Ulid">>;
    readonly root_id: import("@sibylline-labs/hera/schema").BrandedIdSchema<"Ulid">;
    readonly digest: Schema.String;
    readonly claims: Schema.Struct<{
        readonly id: import("@sibylline-labs/hera/schema").BrandedIdSchema<"Ulid">;
        /** `null` on a root. */
        readonly parent: Schema.NullOr<Schema.Struct<{
            readonly id: import("@sibylline-labs/hera/schema").BrandedIdSchema<"Ulid">;
            readonly digest: Schema.String;
        }>>;
        readonly root_id: import("@sibylline-labs/hera/schema").BrandedIdSchema<"Ulid">;
        readonly iat: Schema.Number;
        readonly exp: Schema.Number;
        readonly max_depth: Schema.Number;
        readonly max_uses: Schema.Number;
        readonly scopes: Schema.NonEmptyArray<Schema.String>;
        readonly principal: Schema.Union<readonly [Schema.TaggedStruct<"member", {
            readonly member_id: import("@sibylline-labs/hera/schema").BrandedIdSchema<"MemberId">;
        }>, Schema.TaggedStruct<"session", {
            readonly session_id: Schema.String;
        }>]>;
        /** The one session allowed to present this mandate's handle; `null` until its first call. */
        readonly holder_session: Schema.NullOr<Schema.String>;
    }>;
    readonly revoked: Schema.Boolean;
    readonly revoked_at: Schema.NullOr<Schema.String>;
    readonly uses_spent: Schema.Number;
    readonly signer_grant_id: Schema.NullOr<import("@sibylline-labs/hera/schema").BrandedIdSchema<"Ulid">>;
    readonly created_at: Schema.String;
}>;
/** `GET /v1/mandates`: the mandates the caller may read, and the uses recorded against them. */
export declare const MandateList: Schema.Struct<{
    readonly visibility: Schema.Literals<readonly ["org", "subtree", "leaf"]>;
    readonly nodes: Schema.$Array<Schema.Struct<{
        readonly id: import("@sibylline-labs/hera/schema").BrandedIdSchema<"Ulid">;
        readonly parent_id: Schema.NullOr<import("@sibylline-labs/hera/schema").BrandedIdSchema<"Ulid">>;
        readonly root_id: import("@sibylline-labs/hera/schema").BrandedIdSchema<"Ulid">;
        readonly digest: Schema.String;
        readonly claims: Schema.Struct<{
            readonly id: import("@sibylline-labs/hera/schema").BrandedIdSchema<"Ulid">;
            /** `null` on a root. */
            readonly parent: Schema.NullOr<Schema.Struct<{
                readonly id: import("@sibylline-labs/hera/schema").BrandedIdSchema<"Ulid">;
                readonly digest: Schema.String;
            }>>;
            readonly root_id: import("@sibylline-labs/hera/schema").BrandedIdSchema<"Ulid">;
            readonly iat: Schema.Number;
            readonly exp: Schema.Number;
            readonly max_depth: Schema.Number;
            readonly max_uses: Schema.Number;
            readonly scopes: Schema.NonEmptyArray<Schema.String>;
            readonly principal: Schema.Union<readonly [Schema.TaggedStruct<"member", {
                readonly member_id: import("@sibylline-labs/hera/schema").BrandedIdSchema<"MemberId">;
            }>, Schema.TaggedStruct<"session", {
                readonly session_id: Schema.String;
            }>]>;
            /** The one session allowed to present this mandate's handle; `null` until its first call. */
            readonly holder_session: Schema.NullOr<Schema.String>;
        }>;
        readonly revoked: Schema.Boolean;
        readonly revoked_at: Schema.NullOr<Schema.String>;
        readonly uses_spent: Schema.Number;
        readonly signer_grant_id: Schema.NullOr<import("@sibylline-labs/hera/schema").BrandedIdSchema<"Ulid">>;
        readonly created_at: Schema.String;
    }>>;
    readonly uses: Schema.$Array<Schema.Struct<{
        readonly use_id: import("@sibylline-labs/hera/schema").BrandedIdSchema<"Ulid">;
        readonly mandate_id: import("@sibylline-labs/hera/schema").BrandedIdSchema<"Ulid">;
        readonly scope: Schema.String;
        readonly used_at: Schema.String;
        readonly widened_by: Schema.$Array<import("@sibylline-labs/hera/schema").BrandedIdSchema<"Ulid">>;
    }>>;
}>;
export type MandateList = typeof MandateList.Type;
/** How long a request may wait to be signed and claimed, in seconds. */
export declare const MANDATE_REQUEST_TTL_DEFAULT = 3600;
export declare const MANDATE_REQUEST_TTL_MIN = 60;
export declare const MANDATE_REQUEST_TTL_MAX = 86400;
export declare const MandateRequestTtl: Schema.Number;
/** What a requested root grants: the signer sees exactly this. */
export declare const MandateRequestTerms: Schema.Struct<{
    readonly exp: Schema.Number;
    readonly max_depth: Schema.Number;
    readonly max_uses: Schema.Number;
    readonly scopes: Schema.NonEmptyArray<Schema.String>;
}>;
export type MandateRequestTerms = typeof MandateRequestTerms.Type;
export declare const MANDATE_REQUEST_CONTEXT_SUMMARY_MAX = 280;
/**
 * Short human-readable summary of what a pending root request asks for: 1-280 non-control
 * characters holding no bearer prefix.
 */
export declare const MandateRequestContextSummary: Schema.String;
export type MandateRequestContextSummary = typeof MandateRequestContextSummary.Type;
/** Requesting session identifier on request context: a `MandateSessionId` holding no bearer. */
export declare const MandateRequestContextSession: Schema.String;
export type MandateRequestContextSession = typeof MandateRequestContextSession.Type;
/**
 * Optional Rex focus target (`session:<id>` or `block:<id>`), never an arbitrary URL, so a
 * ceremony can return focus to the requesting terminal without accepting untrusted links.
 */
export declare const MandateRexTarget: Schema.String;
export type MandateRexTarget = typeof MandateRexTarget.Type;
/**
 * Optional bearer-free display and return-routing context attached to a root request.
 * Never included in the passkey-signed root request digest.
 */
export declare const MandateRequestContext: Schema.Struct<{
    readonly summary: Schema.optionalKey<Schema.String>;
    readonly session: Schema.optionalKey<Schema.String>;
    readonly rex_target: Schema.optionalKey<Schema.String>;
}>;
export type MandateRequestContext = typeof MandateRequestContext.Type;
export declare const MandateRequestCreate: Schema.Struct<{
    readonly terms: Schema.Struct<{
        readonly exp: Schema.Number;
        readonly max_depth: Schema.Number;
        readonly max_uses: Schema.Number;
        readonly scopes: Schema.NonEmptyArray<Schema.String>;
    }>;
    readonly ttl_seconds: Schema.optionalKey<Schema.Number>;
    readonly context: Schema.optionalKey<Schema.Struct<{
        readonly summary: Schema.optionalKey<Schema.String>;
        readonly session: Schema.optionalKey<Schema.String>;
        readonly rex_target: Schema.optionalKey<Schema.String>;
    }>>;
}>;
export type MandateRequestCreate = typeof MandateRequestCreate.Type;
/** Where a signer opens a request: an https origin and a plain path (port at most 65535, no `..` segment), holding no query, escape or bearer prefix. */
export declare const MandateSignUrl: Schema.String;
export type MandateSignUrl = typeof MandateSignUrl.Type;
export declare const MandateRequestCreated: Schema.Struct<{
    readonly request_id: import("@sibylline-labs/hera/schema").BrandedIdSchema<"Ulid">;
    readonly sign_url: Schema.String;
    readonly claim_token: import("@sibylline-labs/hera/schema").BrandedIdSchema<"MandateClaimToken">;
    readonly expires_at: Schema.Number;
}>;
/** A claim before the request is signed: poll again before `expires_at`. */
export declare const MandateClaimPending: Schema.TaggedStruct<"pending", {
    readonly request_id: import("@sibylline-labs/hera/schema").BrandedIdSchema<"Ulid">;
    readonly expires_at: Schema.Number;
}>;
/** A granted use: public ids, digests and the signed attestation, and when it was spent. */
export declare const MandateUseGranted: Schema.TaggedStruct<"granted", {
    readonly id: import("@sibylline-labs/hera/schema").BrandedIdSchema<"Ulid">;
    readonly use_id: import("@sibylline-labs/hera/schema").BrandedIdSchema<"Ulid">;
    readonly root_id: import("@sibylline-labs/hera/schema").BrandedIdSchema<"Ulid">;
    readonly scope: Schema.String;
    readonly chain_digest: Schema.String;
    readonly attestation: Schema.String;
    readonly used_at: Schema.Number;
}>;
export type MandateUseGranted = typeof MandateUseGranted.Type;
/** A non-secret resource id (signer grant id or break-glass id): 1-128 path-safe chars, no bearer prefix. */
export declare const MandateResourceId: Schema.String;
export type MandateResourceId = typeof MandateResourceId.Type;
/** A WebAuthn credential id passed to `POST /v1/mandates/passkeys/remove`: 1-1024 non-control chars, no bearer prefix. */
export declare const MandateCredentialId: Schema.String;
export type MandateCredentialId = typeof MandateCredentialId.Type;
export declare const MandatePasskeyView: Schema.Struct<{
    readonly credential_id: Schema.String;
    readonly created_at: Schema.String;
}>;
export type MandatePasskeyView = typeof MandatePasskeyView.Type;
export declare const BreakGlassView: Schema.Struct<{
    readonly id: Schema.String;
    readonly status: Schema.Literals<readonly ["pending", "vetoed", "completed"]>;
    readonly initiated_at: Schema.String;
    readonly completes_at: Schema.String;
    readonly notified_at: Schema.NullOr<Schema.String>;
    readonly vetoed_at: Schema.NullOr<Schema.String>;
    readonly vetoed_by: Schema.NullOr<Schema.String>;
    readonly completed_at: Schema.NullOr<Schema.String>;
    readonly target_member_ids: Schema.$Array<Schema.String>;
}>;
export type BreakGlassView = typeof BreakGlassView.Type;
export declare const MandateMeStatus: Schema.Struct<{
    readonly member_id: import("@sibylline-labs/hera/schema").BrandedIdSchema<"MemberId">;
    readonly owner: Schema.Boolean;
    readonly passkeys: Schema.Number;
    readonly keys: Schema.$Array<Schema.Struct<{
        readonly credential_id: Schema.String;
        readonly created_at: Schema.String;
    }>>;
    readonly pending_owner: Schema.Boolean;
    readonly admin_signer: Schema.Boolean;
    readonly auditor: Schema.Boolean;
    readonly break_glass_target: Schema.Boolean;
    readonly can_enrol: Schema.Boolean;
    readonly can_sign: Schema.Boolean;
    readonly can_veto_break_glass: Schema.Boolean;
}>;
export type MandateMeStatus = typeof MandateMeStatus.Type;
/** `GET /v1/mandates/status`: org governance state and the caller's signer capabilities. */
export declare const MandateStatus: Schema.Struct<{
    readonly has_owner: Schema.Boolean;
    readonly two_owner_ratchet: Schema.Boolean;
    readonly active_owner_count: Schema.Number;
    readonly frozen: Schema.Boolean;
    readonly break_glass: Schema.NullOr<Schema.Struct<{
        readonly id: Schema.String;
        readonly status: Schema.Literals<readonly ["pending", "vetoed", "completed"]>;
        readonly initiated_at: Schema.String;
        readonly completes_at: Schema.String;
        readonly notified_at: Schema.NullOr<Schema.String>;
        readonly vetoed_at: Schema.NullOr<Schema.String>;
        readonly vetoed_by: Schema.NullOr<Schema.String>;
        readonly completed_at: Schema.NullOr<Schema.String>;
        readonly target_member_ids: Schema.$Array<Schema.String>;
    }>>;
    readonly me: Schema.Struct<{
        readonly member_id: import("@sibylline-labs/hera/schema").BrandedIdSchema<"MemberId">;
        readonly owner: Schema.Boolean;
        readonly passkeys: Schema.Number;
        readonly keys: Schema.$Array<Schema.Struct<{
            readonly credential_id: Schema.String;
            readonly created_at: Schema.String;
        }>>;
        readonly pending_owner: Schema.Boolean;
        readonly admin_signer: Schema.Boolean;
        readonly auditor: Schema.Boolean;
        readonly break_glass_target: Schema.Boolean;
        readonly can_enrol: Schema.Boolean;
        readonly can_sign: Schema.Boolean;
        readonly can_veto_break_glass: Schema.Boolean;
    }>;
}>;
export type MandateStatus = typeof MandateStatus.Type;
/** One entry of `GET /v1/mandates/signers`. */
export declare const SignerGrantView: Schema.Struct<{
    readonly id: Schema.String;
    readonly kind: Schema.Literals<readonly ["owner", "admin", "auditor"]>;
    readonly grantor_member_id: Schema.String;
    readonly grantee_member_id: Schema.String;
    readonly ceiling: Schema.NullOr<Schema.$Array<Schema.String>>;
    readonly exp: Schema.Number;
    readonly status: Schema.Literals<readonly ["active", "revoked"]>;
    readonly active: Schema.Boolean;
    readonly created_at: Schema.String;
    readonly revoked_at: Schema.NullOr<Schema.String>;
    readonly revoked_by: Schema.NullOr<Schema.String>;
}>;
export type SignerGrantView = typeof SignerGrantView.Type;
/** `GET /v1/mandates/signers`. */
export declare const MandateSignersList: Schema.Struct<{
    readonly grants: Schema.$Array<Schema.Struct<{
        readonly id: Schema.String;
        readonly kind: Schema.Literals<readonly ["owner", "admin", "auditor"]>;
        readonly grantor_member_id: Schema.String;
        readonly grantee_member_id: Schema.String;
        readonly ceiling: Schema.NullOr<Schema.$Array<Schema.String>>;
        readonly exp: Schema.Number;
        readonly status: Schema.Literals<readonly ["active", "revoked"]>;
        readonly active: Schema.Boolean;
        readonly created_at: Schema.String;
        readonly revoked_at: Schema.NullOr<Schema.String>;
        readonly revoked_by: Schema.NullOr<Schema.String>;
    }>>;
}>;
export type MandateSignersList = typeof MandateSignersList.Type;
/** `POST /v1/mandates/signers/:id/revoke`. */
export declare const MandateSignerRevoked: Schema.Struct<{
    readonly id: Schema.String;
    readonly status: Schema.Literal<"revoked">;
    readonly ended: Schema.Number;
}>;
export type MandateSignerRevoked = typeof MandateSignerRevoked.Type;
/** `POST /v1/mandates/break-glass/:id/veto`. */
export declare const MandateBreakGlassVetoed: Schema.Struct<{
    readonly id: Schema.String;
    readonly status: Schema.Literal<"vetoed">;
    readonly vetoed_at: Schema.String;
}>;
export type MandateBreakGlassVetoed = typeof MandateBreakGlassVetoed.Type;
/** One entry of `GET /v1/mandates/requests`. */
export declare const MandateRequestView: Schema.Struct<{
    readonly request_id: import("@sibylline-labs/hera/schema").BrandedIdSchema<"Ulid">;
    readonly status: Schema.Literals<readonly ["pending", "signed", "claimed", "rejected", "expired"]>;
    readonly terms: Schema.Struct<{
        readonly exp: Schema.Number;
        readonly max_depth: Schema.Number;
        readonly max_uses: Schema.Number;
        readonly scopes: Schema.NonEmptyArray<Schema.String>;
    }>;
    readonly iat: Schema.Number;
    readonly expires_at: Schema.Number;
    readonly mandate_id: Schema.NullOr<import("@sibylline-labs/hera/schema").BrandedIdSchema<"Ulid">>;
    readonly context: Schema.optionalKey<Schema.NullOr<Schema.Struct<{
        readonly summary: Schema.optionalKey<Schema.String>;
        readonly session: Schema.optionalKey<Schema.String>;
        readonly rex_target: Schema.optionalKey<Schema.String>;
    }>>>;
}>;
export type MandateRequestView = typeof MandateRequestView.Type;
/** `GET /v1/mandates/requests`. */
export declare const MandateRequestsList: Schema.Struct<{
    readonly requests: Schema.$Array<Schema.Struct<{
        readonly request_id: import("@sibylline-labs/hera/schema").BrandedIdSchema<"Ulid">;
        readonly status: Schema.Literals<readonly ["pending", "signed", "claimed", "rejected", "expired"]>;
        readonly terms: Schema.Struct<{
            readonly exp: Schema.Number;
            readonly max_depth: Schema.Number;
            readonly max_uses: Schema.Number;
            readonly scopes: Schema.NonEmptyArray<Schema.String>;
        }>;
        readonly iat: Schema.Number;
        readonly expires_at: Schema.Number;
        readonly mandate_id: Schema.NullOr<import("@sibylline-labs/hera/schema").BrandedIdSchema<"Ulid">>;
        readonly context: Schema.optionalKey<Schema.NullOr<Schema.Struct<{
            readonly summary: Schema.optionalKey<Schema.String>;
            readonly session: Schema.optionalKey<Schema.String>;
            readonly rex_target: Schema.optionalKey<Schema.String>;
        }>>>;
    }>>;
}>;
export type MandateRequestsList = typeof MandateRequestsList.Type;
/** `POST /v1/mandates/requests/:id/reject`. */
export declare const MandateRequestRejected: Schema.TaggedStruct<"rejected", {
    readonly request_id: import("@sibylline-labs/hera/schema").BrandedIdSchema<"Ulid">;
}>;
export type MandateRequestRejected = typeof MandateRequestRejected.Type;
/** Positive integer expiry in seconds for org policy ceilings and defaults. */
export declare const MandatePolicyExpSeconds: Schema.Number;
export type MandatePolicyExpSeconds = typeof MandatePolicyExpSeconds.Type;
export declare const MandatePolicyBounds: Schema.Struct<{
    readonly exp_seconds: Schema.optionalKey<Schema.Number>;
    readonly max_depth: Schema.optionalKey<Schema.Number>;
    readonly max_uses: Schema.optionalKey<Schema.Number>;
}>;
export type MandatePolicyBounds = typeof MandatePolicyBounds.Type;
export declare const MandateBrowserMode: Schema.Literals<readonly ["off", "audit", "enforce"]>;
export type MandateBrowserMode = typeof MandateBrowserMode.Type;
export declare const MandateOrgPolicy: Schema.Struct<{
    readonly ceilings: Schema.Struct<{
        readonly exp_seconds: Schema.optionalKey<Schema.Number>;
        readonly max_depth: Schema.optionalKey<Schema.Number>;
        readonly max_uses: Schema.optionalKey<Schema.Number>;
    }>;
    readonly defaults: Schema.Struct<{
        readonly exp_seconds: Schema.optionalKey<Schema.Number>;
        readonly max_depth: Schema.optionalKey<Schema.Number>;
        readonly max_uses: Schema.optionalKey<Schema.Number>;
    }>;
    readonly browser_mode: Schema.Literals<readonly ["off", "audit", "enforce"]>;
    readonly browser_deny: Schema.$Array<Schema.String>;
}>;
export type MandateOrgPolicy = typeof MandateOrgPolicy.Type;
export declare const MandatePolicyVersion: Schema.Struct<{
    readonly version: Schema.Number;
    readonly saved_at: Schema.String;
    readonly saved_by: Schema.String;
    readonly widened: Schema.Boolean;
    readonly reasons: Schema.$Array<Schema.String>;
    readonly use_id: Schema.NullOr<Schema.String>;
}>;
export type MandatePolicyVersion = typeof MandatePolicyVersion.Type;
/** `GET /v1/mandates/policy`. */
export declare const MandatePolicyView: Schema.Struct<{
    readonly version: Schema.Number;
    readonly saved_at: Schema.NullOr<Schema.String>;
    readonly policy: Schema.Struct<{
        readonly ceilings: Schema.Struct<{
            readonly exp_seconds: Schema.optionalKey<Schema.Number>;
            readonly max_depth: Schema.optionalKey<Schema.Number>;
            readonly max_uses: Schema.optionalKey<Schema.Number>;
        }>;
        readonly defaults: Schema.Struct<{
            readonly exp_seconds: Schema.optionalKey<Schema.Number>;
            readonly max_depth: Schema.optionalKey<Schema.Number>;
            readonly max_uses: Schema.optionalKey<Schema.Number>;
        }>;
        readonly browser_mode: Schema.Literals<readonly ["off", "audit", "enforce"]>;
        readonly browser_deny: Schema.$Array<Schema.String>;
    }>;
    readonly history: Schema.$Array<Schema.Struct<{
        readonly version: Schema.Number;
        readonly saved_at: Schema.String;
        readonly saved_by: Schema.String;
        readonly widened: Schema.Boolean;
        readonly reasons: Schema.$Array<Schema.String>;
        readonly use_id: Schema.NullOr<Schema.String>;
    }>>;
}>;
export type MandatePolicyView = typeof MandatePolicyView.Type;
/** `PUT /v1/mandates/policy`. */
export declare const MandatePolicySaved: Schema.Struct<{
    readonly version: Schema.Number;
    readonly widened: Schema.Boolean;
    readonly reasons: Schema.$Array<Schema.String>;
    readonly use_id: Schema.NullOr<Schema.String>;
}>;
export type MandatePolicySaved = typeof MandatePolicySaved.Type;
/** `POST /v1/mandates/passkeys/remove`. */
export declare const MandatePasskeyRemoved: Schema.Struct<{
    readonly removed: Schema.Literal<true>;
}>;
export type MandatePasskeyRemoved = typeof MandatePasskeyRemoved.Type;
