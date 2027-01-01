/** service.ts — `MandateAdapter`, the mandate API as the `eris mandate` verbs call it. Every mandate-route call is a method here. */
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import type * as Redacted from "effect/Redacted";
import type { MandateBreakGlassVetoed, MandateChildTerms, MandateCredentialId, MandateId, MandateList, MandateNodeClaims, MandateNodeRead, MandateOrgPolicy, MandatePasskeyRemoved, MandatePolicySaved, MandatePolicyView, MandatePrincipal, MandateRequestContext, MandateRequestRejected, MandateRequestsList, MandateRequestTerms, MandateResourceId, MandateScope, MandateSessionId, MandateSignerRevoked, MandateSignersList, MandateSignUrl, MandateStatus, MandateUseGranted } from "./wire";
import type { MandateError } from "./contract";
export interface MandateUseInput {
    /** The `mnd_<org>_<secret>` bearer handle, held `Redacted` until the single request-body unwrap. */
    readonly mandateHandle: Redacted.Redacted<string>;
    /** The presenting session id (`session:<id>` or explicit CI session id). */
    readonly session: MandateSessionId;
    /** The canonical `sr:us:mandate:{domain}:{action}[?k=v]` scope to spend. */
    readonly scope: MandateScope;
}
export interface MandateRequestInput {
    /** What the requested root grants; the signer sees exactly this. */
    readonly terms: MandateRequestTerms;
    /** Optional pending-request lifetime in seconds (`60..86400`); defaults to the service default. */
    readonly ttlSeconds?: number | undefined;
    /** Optional bearer-free display and return-routing metadata (never enters the signed root digest). */
    readonly context?: MandateRequestContext | undefined;
}
/** An opened request: the claim token comes back once, `Redacted`. */
export interface MandateRequestOpened {
    readonly requestId: MandateId;
    readonly signUrl: MandateSignUrl;
    /** The one-time `mct_` bearer that retrieves the handle after the signer approves. */
    readonly claimToken: Redacted.Redacted<string>;
    readonly expiresAt: number;
}
export interface MandateClaimInput {
    readonly requestId: MandateId;
    readonly claimToken: Redacted.Redacted<string>;
}
/** A claim answers `pending` until the signer approves, then the handle once. */
export type MandateClaimOutcome = {
    readonly _tag: "pending";
    readonly expiresAt: number;
} | {
    readonly _tag: "minted";
    readonly mandateId: MandateId;
    readonly mandateHandle: Redacted.Redacted<string>;
};
export interface MandateMintInput {
    /** The parent's `mnd_` handle, `Redacted` until the single request-body unwrap. */
    readonly parentMandateHandle: Redacted.Redacted<string>;
    /** The session presenting the parent; the child is pinned to it. */
    readonly session: MandateSessionId;
    readonly child: MandateChildTerms;
}
export interface MandateMintedChild {
    readonly mandateId: MandateId;
    readonly mandateHandle: Redacted.Redacted<string>;
    readonly claims: MandateNodeClaims;
}
export interface MandateRevokeInput {
    readonly mandateId: MandateId;
    /** A holder revoke presents the handle and its session; absent, the login's member revokes. */
    readonly holder?: {
        readonly mandateHandle: Redacted.Redacted<string>;
        readonly session: MandateSessionId;
    };
}
/** Which mandate to read: by public id, as the login (and its session) may see it, or the one a handle holds. */
export type MandateInspectInput = {
    readonly _tag: "id";
    readonly mandateId: MandateId;
    readonly session: MandateSessionId | null;
} | {
    readonly _tag: "handle";
    readonly mandateHandle: Redacted.Redacted<string>;
    readonly session: MandateSessionId;
};
/** Which mandates to list: those the login sees, or, for a service token, those its session holds. */
export interface MandateListInput {
    readonly session: MandateSessionId | null;
}
/** Save the org's mandate policy (`PUT /v1/mandates/policy`); widening requires a passkey-signed handle + session. */
export interface MandateSavePolicyInput {
    readonly policy: MandateOrgPolicy;
    readonly expectedVersion?: number | undefined;
    readonly approval?: {
        readonly mandateHandle: Redacted.Redacted<string>;
        readonly session: MandateSessionId;
    } | undefined;
}
export interface MandateAdapterShape {
    /** Read the org's mandate status and the caller's signer capabilities (`GET /status`); spends nothing. */
    readonly getStatus: () => Effect.Effect<MandateStatus, MandateError>;
    /** List the mandates the login may read (`GET /`); spends nothing. */
    readonly listNodes: (input: MandateListInput) => Effect.Effect<MandateList, MandateError>;
    /** Read one mandate (`GET /:id`, `POST /leaf`); spends nothing. */
    readonly readNode: (input: MandateInspectInput) => Effect.Effect<MandateNodeRead, MandateError>;
    /** Spend one use of `input.mandateHandle` for `input.scope` from `input.session`; never retried. */
    readonly use: (input: MandateUseInput) => Effect.Effect<MandateUseGranted, MandateError>;
    /** Open a root request (`POST /requests`); never retried. */
    readonly requestRoot: (input: MandateRequestInput) => Effect.Effect<MandateRequestOpened, MandateError>;
    /** Claim a request once (`GET /requests/:id/claim`); `pending` until signed. A poll is a fresh call. */
    readonly claim: (input: MandateClaimInput) => Effect.Effect<MandateClaimOutcome, MandateError>;
    /**
     * The principal a child minted with this login is pinned to (`pinChildPrincipal`): the
     * member behind a user token (`GET /status`), or `session` for a service token, which is no member.
     */
    readonly callerPrincipal: (session: MandateSessionId) => Effect.Effect<MandatePrincipal, MandateError>;
    /** Mint an attenuated child (`POST /children`); never retried. */
    readonly mintChild: (input: MandateMintInput) => Effect.Effect<MandateMintedChild, MandateError>;
    /** End a mandate and its live children (`POST /:id/revoke`, `mode=end`); answers the ids ended. */
    readonly revoke: (input: MandateRevokeInput) => Effect.Effect<ReadonlyArray<string>, MandateError>;
    /** List signer grants (`GET /signers`); spends nothing. */
    readonly listSigners: () => Effect.Effect<MandateSignersList, MandateError>;
    /** Revoke a signer grant (`POST /signers/:id/revoke`, no body); never retried. */
    readonly revokeSigner: (grantId: MandateResourceId) => Effect.Effect<MandateSignerRevoked, MandateError>;
    /** Veto a pending break-glass (`POST /break-glass/:id/veto`, no body); never retried. */
    readonly vetoBreakGlass: (breakGlassId: MandateResourceId) => Effect.Effect<MandateBreakGlassVetoed, MandateError>;
    /** List pending/historical root requests (`GET /requests`); spends nothing. */
    readonly listRequests: () => Effect.Effect<MandateRequestsList, MandateError>;
    /** Reject a pending root request (`POST /requests/:id/reject`, no body); never retried. */
    readonly rejectRequest: (requestId: MandateId) => Effect.Effect<MandateRequestRejected, MandateError>;
    /** Read the org's mandate policy and version history (`GET /policy`); spends nothing. */
    readonly getPolicy: () => Effect.Effect<MandatePolicyView, MandateError>;
    /** Save the org's mandate policy (`PUT /policy`); never retried. */
    readonly savePolicy: (input: MandateSavePolicyInput) => Effect.Effect<MandatePolicySaved, MandateError>;
    /** Remove one of the caller's enrolled passkeys (`POST /passkeys/remove`); never retried. */
    readonly removePasskey: (credentialId: MandateCredentialId) => Effect.Effect<MandatePasskeyRemoved, MandateError>;
}
declare const MandateAdapter_base: Context.ServiceClass<MandateAdapter, "eris/adapters/MandateAdapter", MandateAdapterShape>;
export declare class MandateAdapter extends MandateAdapter_base {
    static get current(): Effect.Effect<MandateAdapterShape, never, MandateAdapter>;
}
export {};
