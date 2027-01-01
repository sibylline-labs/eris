/**
 * contract.ts — the `mandate-contract/v1` refusals and the error edge for `MandateAdapter`. The wire
 * schemas are wire.ts.
 *
 * Errors: `RateLimitedError` (never auto-retried) stays typed inside the layer; every other refusal is
 * an `ErisError` precondition (exit 3) with fixed text that never echoes a handle or a claim token.
 */
import { ErisError, RateLimitedError } from "@sibylline-labs/hera/cli";
/** The `eris login` credential and its refusal are shared by every gateway client. */
export { authorization, loginBearer, loginRequired, type LoginBearer as MandateAuth } from "../../src/cli/gateway";
export type MandateError = RateLimitedError | ErisError;
/** The refusal codes the mandate service answers with, at their exact HTTP statuses. Every `what` is fixed text. */
export declare const MANDATE_USE_CODES: {
    readonly agent_root: {
        readonly status: 403;
        readonly what: "a root mandate needs a member's passkey; an agent cannot mint one";
    };
    readonly widened: {
        readonly status: 403;
        readonly what: "the child mandate is not inside its parent";
    };
    readonly mandate_out_of_path: {
        readonly status: 403;
        readonly what: "the mandate is bound to another session";
    };
    readonly expired: {
        readonly status: 403;
        readonly what: "the mandate has expired";
    };
    readonly not_covered: {
        readonly status: 403;
        readonly what: "no scope on the mandate covers this act";
    };
    readonly exhausted: {
        readonly status: 403;
        readonly what: "the mandate has no uses left";
    };
    readonly role_version_unadopted: {
        readonly status: 403;
        readonly what: "the role version is wider than the organisation has adopted";
    };
    readonly unknown_mandate: {
        readonly status: 404;
        readonly what: "no mandate matches, or this login may not see it";
    };
    readonly revoked: {
        readonly status: 401;
        readonly what: "the mandate was revoked";
    };
    readonly org_mismatch: {
        readonly status: 401;
        readonly what: "the handle belongs to another org than this login";
    };
    readonly mandate_unavailable: {
        readonly status: 503;
        readonly what: "the mandate service is unavailable, so nothing was spent";
    };
};
export type MandateUseCode = keyof typeof MANDATE_USE_CODES;
export declare const isMandateUseCode: (code: string) => code is MandateUseCode;
/** `mandate-` plus the kebab-case code; a code that already starts `mandate_` is only kebab-cased. */
export declare function mandateUseRefusalSlug(code: MandateUseCode): string;
/** What a refused call was doing, for the refusal's `what` line. */
export type MandateOp = "use" | "mint" | "revoke" | "request" | "claim" | "inspect" | "list" | "status" | "signers" | "signer revoke" | "break-glass veto" | "requests" | "request reject" | "policy get" | "policy set" | "passkey remove";
/** A refused mandate call (exit 3): nothing was granted, minted or ended. */
export declare function mandateRefused(code: MandateUseCode, op: MandateOp): ErisError;
/** A refused mandate use (exit 3): nothing was granted. */
export declare const mandateUseRefused: (code: MandateUseCode) => ErisError;
/** The refusals of a root request and its claim, at their exact statuses; the two 422s are the create refusals. */
export declare const MANDATE_REQUEST_CODES: {
    readonly unknown_request: {
        readonly status: 404;
        readonly what: "no such request, or the claim token does not match it";
    };
    readonly request_expired: {
        readonly status: 409;
        readonly what: "the request was not signed and claimed before it expired";
    };
    readonly request_rejected: {
        readonly status: 409;
        readonly what: "the request was rejected by a signer";
    };
    readonly already_signed: {
        readonly status: 409;
        readonly what: "the request was already signed";
    };
    readonly already_claimed: {
        readonly status: 409;
        readonly what: "the request was already claimed; its handle is not shown twice";
    };
    readonly scope_unregistered: {
        readonly status: 422;
        readonly what: "a scope names a verb the mandate service does not mint";
    };
    readonly root_request_stale: {
        readonly status: 422;
        readonly what: "the request's expiry is outside the lifetime a root may have";
    };
    readonly root_terms_exceeded: {
        readonly status: 422;
        readonly what: "a root that reveals a secret (the secret read verb) must be execute-only (max_depth 0), single-use and expire within 15 minutes";
    };
};
export type MandateRequestCode = keyof typeof MANDATE_REQUEST_CODES;
export declare const isMandateRequestCode: (code: string) => code is MandateRequestCode;
/** `mandate-` plus the kebab-case code (`unknown_request` is `mandate-unknown-request`). */
export declare function mandateRequestRefusalSlug(code: MandateRequestCode): string;
/** A refused request or claim (exit 3). */
export declare function mandateRequestRefused(code: MandateRequestCode, op: MandateOp): ErisError;
/** The refusals of the signer, break-glass, policy and passkey actions, at their exact HTTP statuses. */
export declare const MANDATE_ACTION_CODES: {
    readonly signer_grant_not_found: {
        readonly status: 404;
        readonly what: "no signer grant matches that id in this org";
    };
    readonly last_owner_passkey: {
        readonly status: 409;
        readonly what: "this would leave the org with no active owner passkey";
    };
    readonly member_inactive: {
        readonly status: 403;
        readonly what: "this member is inactive and may not perform mandate actions";
    };
    readonly break_glass_not_found: {
        readonly status: 404;
        readonly what: "no break-glass request matches that id in this org";
    };
    readonly break_glass_not_pending: {
        readonly status: 409;
        readonly what: "the break-glass request is no longer pending";
    };
    readonly policy_invalid: {
        readonly status: 422;
        readonly what: "the mandate policy failed validation";
    };
    readonly policy_widening_requires_passkey: {
        readonly status: 403;
        readonly what: "widening the mandate policy requires passkey approval";
    };
    readonly policy_version_conflict: {
        readonly status: 409;
        readonly what: "the mandate policy changed since expected_version was read";
    };
    readonly passkey_not_found: {
        readonly status: 404;
        readonly what: "no enrolled passkey matches that credential id for this member";
    };
};
export type MandateActionCode = keyof typeof MANDATE_ACTION_CODES;
export declare const isMandateActionCode: (code: string) => code is MandateActionCode;
/** `mandate-` plus the kebab-case code (`policy_invalid` is `mandate-policy-invalid`). */
export declare function mandateActionRefusalSlug(code: MandateActionCode): string;
/** A refused signer, break-glass, policy or passkey call (exit 3). */
export declare function mandateActionRefused(code: MandateActionCode, op: MandateOp): ErisError;
/** `--invalidate` has no server mode to call: refused before anything is sent. */
export declare function mandateInvalidateUnsupported(): ErisError;
/** `--wait` ran past its deadline with the request still unsigned (exit 124, as `eris ask wait`). */
export declare function mandateRequestTimeout(requestId: string): ErisError;
export declare function mandateForbidden(code: string): ErisError;
export declare function mandateUnreachable(what: string): ErisError;
export declare function mandateContractMismatch(what: string): ErisError;
/** Consumer's edge: a 429 becomes `mandate-rate-limited` (exit 3; never auto-retried). */
export declare function toErisError(err: MandateError): ErisError;
