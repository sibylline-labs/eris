/**
 * contract.ts — the `mandate-contract/v1` refusals and the error edge for `MandateAdapter`. The wire
 * schemas are wire.ts.
 *
 * Errors: `RateLimitedError` (never auto-retried) stays typed inside the layer; every other refusal is
 * an `ErisError` precondition (exit 3) with fixed text that never echoes a handle or a claim token.
 */

import { ErisError, RateLimitedError } from "@sibylline-labs/hera/cli";
import { rateLimitedText } from "../../src/cli/gateway";

/** The `eris login` credential and its refusal are shared by every gateway client. */
export { authorization, loginBearer, loginRequired, type LoginBearer as MandateAuth } from "../../src/cli/gateway";

export type MandateError = RateLimitedError | ErisError;

const docs = (slug: string) => `docs/ERRORS.md#${slug}`;

/** The refusal codes the mandate service answers with, at their exact HTTP statuses. Every `what` is fixed text. */
export const MANDATE_USE_CODES = {
  agent_root: { status: 403, what: "a root mandate needs a member's passkey; an agent cannot mint one" },
  widened: { status: 403, what: "the child mandate is not inside its parent" },
  mandate_out_of_path: { status: 403, what: "the mandate is bound to another session" },
  expired: { status: 403, what: "the mandate has expired" },
  not_covered: { status: 403, what: "no scope on the mandate covers this act" },
  exhausted: { status: 403, what: "the mandate has no uses left" },
  role_version_unadopted: { status: 403, what: "the role version is wider than the organisation has adopted" },
  unknown_mandate: { status: 404, what: "no mandate matches, or this login may not see it" },
  revoked: { status: 401, what: "the mandate was revoked" },
  org_mismatch: { status: 401, what: "the handle belongs to another org than this login" },
  mandate_unavailable: { status: 503, what: "the mandate service is unavailable, so nothing was spent" },
} as const satisfies Record<string, { readonly status: number; readonly what: string }>;

export type MandateUseCode = keyof typeof MANDATE_USE_CODES;

export const isMandateUseCode = (code: string): code is MandateUseCode => Object.hasOwn(MANDATE_USE_CODES, code);

/** `mandate-` plus the kebab-case code; a code that already starts `mandate_` is only kebab-cased. */
export function mandateUseRefusalSlug(code: MandateUseCode): string {
  const kebab = code.replaceAll("_", "-");
  return kebab.startsWith("mandate-") ? kebab : `mandate-${kebab}`;
}

/** What a refused call was doing, for the refusal's `what` line. */
export type MandateOp =
  | "use"
  | "mint"
  | "revoke"
  | "request"
  | "claim"
  | "inspect"
  | "list"
  | "status"
  | "signers"
  | "signer revoke"
  | "break-glass veto"
  | "requests"
  | "request reject"
  | "policy get"
  | "policy set"
  | "passkey remove";

/** A refused mandate call (exit 3): nothing was granted, minted or ended. */
export function mandateRefused(code: MandateUseCode, op: MandateOp): ErisError {
  const slug = mandateUseRefusalSlug(code);
  return ErisError.precondition(slug, {
    what: `the mandate service refused the ${op} (${code}): ${MANDATE_USE_CODES[code].what}`,
    fix:
      code === "mandate_unavailable"
        ? "Re-run once the mandate service answers."
        : code === "unknown_mandate" && (op === "inspect" || op === "revoke")
          ? "Check the mandate id, and sign in as its signer or an owner, or present its handle from its bound session."
        : "Present a live mandate handle covering this scope from its bound session, or request a new mandate.",
    docs: docs(slug),
  });
}

/** A refused mandate use (exit 3): nothing was granted. */
export const mandateUseRefused = (code: MandateUseCode): ErisError => mandateRefused(code, "use");

/** The refusals of a root request and its claim, at their exact statuses; the two 422s are the create refusals. */
export const MANDATE_REQUEST_CODES = {
  unknown_request: { status: 404, what: "no such request, or the claim token does not match it" },
  request_expired: { status: 409, what: "the request was not signed and claimed before it expired" },
  request_rejected: { status: 409, what: "the request was rejected by a signer" },
  already_signed: { status: 409, what: "the request was already signed" },
  already_claimed: { status: 409, what: "the request was already claimed; its handle is not shown twice" },
  scope_unregistered: { status: 422, what: "a scope names a verb the mandate service does not mint" },
  root_request_stale: { status: 422, what: "the request's expiry is outside the lifetime a root may have" },
  root_terms_exceeded: { status: 422, what: "a root that reveals a secret (the secret read verb) must be execute-only (max_depth 0), single-use and expire within 15 minutes" },
} as const satisfies Record<string, { readonly status: number; readonly what: string }>;

export type MandateRequestCode = keyof typeof MANDATE_REQUEST_CODES;

export const isMandateRequestCode = (code: string): code is MandateRequestCode => Object.hasOwn(MANDATE_REQUEST_CODES, code);

/** `mandate-` plus the kebab-case code (`unknown_request` is `mandate-unknown-request`). */
export function mandateRequestRefusalSlug(code: MandateRequestCode): string {
  return `mandate-${code.replaceAll("_", "-")}`;
}

/** A refused request or claim (exit 3). */
export function mandateRequestRefused(code: MandateRequestCode, op: MandateOp): ErisError {
  const slug = mandateRequestRefusalSlug(code);
  return ErisError.precondition(slug, {
    what: `the mandate service refused the ${op} (${code}): ${MANDATE_REQUEST_CODES[code].what}`,
    fix:
      code === "already_claimed"
        ? "Request a new mandate; a claimed handle is never shown again."
        : code === "request_expired"
          ? "Run 'eris mandate request' again and have the signer approve it before it expires."
          : code === "scope_unregistered"
            ? "Request scopes the service mints (for example sr:us:mandate:gate:skip?gate=<gate>&work_ref=linear:<KEY>)."
            : code === "root_request_stale"
              ? "Shorten --expires (a root lives at most 30 days) and run the request again."
              : code === "root_terms_exceeded"
                ? "Request the secret read scope alone with --max-depth 0 --max-uses 1 --expires 15m, and run the request again."
              : code === "request_rejected"
                ? "Request a new mandate if it is still needed; a rejected request cannot be signed or claimed."
              : "Check the request id and the claim token printed by 'eris mandate request'.",
    docs: docs(slug),
  });
}

/** The refusals of the signer, break-glass, policy and passkey actions, at their exact HTTP statuses. */
export const MANDATE_ACTION_CODES = {
  signer_grant_not_found: { status: 404, what: "no signer grant matches that id in this org" },
  last_owner_passkey: { status: 409, what: "this would leave the org with no active owner passkey" },
  member_inactive: { status: 403, what: "this member is inactive and may not perform mandate actions" },
  break_glass_not_found: { status: 404, what: "no break-glass request matches that id in this org" },
  break_glass_not_pending: { status: 409, what: "the break-glass request is no longer pending" },
  policy_invalid: { status: 422, what: "the mandate policy failed validation" },
  policy_widening_requires_passkey: { status: 403, what: "widening the mandate policy requires passkey approval" },
  policy_version_conflict: { status: 409, what: "the mandate policy changed since expected_version was read" },
  passkey_not_found: { status: 404, what: "no enrolled passkey matches that credential id for this member" },
} as const satisfies Record<string, { readonly status: number; readonly what: string }>;

export type MandateActionCode = keyof typeof MANDATE_ACTION_CODES;

export const isMandateActionCode = (code: string): code is MandateActionCode => Object.hasOwn(MANDATE_ACTION_CODES, code);

/** `mandate-` plus the kebab-case code (`policy_invalid` is `mandate-policy-invalid`). */
export function mandateActionRefusalSlug(code: MandateActionCode): string {
  return `mandate-${code.replaceAll("_", "-")}`;
}

/** A refused signer, break-glass, policy or passkey call (exit 3). */
export function mandateActionRefused(code: MandateActionCode, op: MandateOp): ErisError {
  const slug = mandateActionRefusalSlug(code);
  const fixByCode: Record<MandateActionCode, string> = {
    signer_grant_not_found: "Run 'eris mandate signers list' to verify the signer grant id.",
    last_owner_passkey: "Enrol another owner passkey before revoking this signer grant or removing this passkey.",
    member_inactive: "Sign in with an active org member account ('eris login').",
    break_glass_not_found: "Run 'eris mandate status' to verify the active break-glass id.",
    break_glass_not_pending: "Run 'eris mandate status' to inspect the current break-glass state.",
    policy_invalid: "Check ceilings, defaults (defaults must fit within ceilings), browser_mode (off|audit|enforce) and browser_deny, then re-run.",
    policy_widening_requires_passkey:
      "Re-run without --no-wait to approve with a passkey in the browser, or pass --mandate <handle> covering sr:us:mandate:org:configure?surface=mandate.",
    policy_version_conflict: "Run 'eris mandate policy get' to read the latest version and re-apply your change.",
    passkey_not_found: "Run 'eris mandate status' to list your enrolled passkey credential ids.",
  };
  return ErisError.precondition(slug, {
    what: `the mandate service refused the ${op} (${code}): ${MANDATE_ACTION_CODES[code].what}`,
    fix: fixByCode[code],
    docs: docs(slug),
  });
}

/** `--invalidate` has no server mode to call: refused before anything is sent. */
export function mandateInvalidateUnsupported(): ErisError {
  return ErisError.precondition("mandate-invalidate-unsupported", {
    what: "revoke --invalidate: the mandate service has no invalidate mode, so nothing was sent",
    fix: "Run 'eris mandate revoke <mandate_id>' without --invalidate; it ends the mandate and every live child.",
    docs: docs("mandate-invalidate-unsupported"),
  });
}

/** `--wait` ran past its deadline with the request still unsigned (exit 124, as `eris ask wait`). */
export function mandateRequestTimeout(requestId: string): ErisError {
  return ErisError.timeout("mandate-request-timeout", {
    what: `request ${requestId} was not signed before the wait ended`,
    fix: "Have the signer open the sign URL and approve it, then run the request again; an unsigned request expires on its own.",
    docs: docs("mandate-request-timeout"),
  });
}

export function mandateForbidden(code: string): ErisError {
  return ErisError.precondition("mandate-store-forbidden", {
    what: `the mandate API refused the login token (${code})`,
    fix: "Sign in with an account whose org is entitled to mandate ('eris login'), or use a token carrying mandate:write.",
    docs: docs("mandate-store-forbidden"),
  });
}

export function mandateUnreachable(what: string): ErisError {
  return ErisError.precondition("mandate-store-unreachable", {
    what,
    fix: "Re-run once the gateway answers. A timed-out use may already have spent one use on the chain.",
    docs: docs("mandate-store-unreachable"),
  });
}

export function mandateContractMismatch(what: string): ErisError {
  return ErisError.precondition("mandate-contract-mismatch", {
    what,
    fix: "Update eris ('eris update'); if it persists, the service and this client disagree on mandate-contract/v1.",
    docs: docs("mandate-contract-mismatch"),
  });
}

/** Consumer's edge: a 429 becomes `mandate-rate-limited` (exit 3; never auto-retried). */
export function toErisError(err: MandateError): ErisError {
  if (!RateLimitedError.is(err)) return err;
  const retryAfterMs = err.retryAfterMs ?? (err.retryAfterSeconds !== null ? err.retryAfterSeconds * 1000 : null);
  const wait = retryAfterMs !== null ? `Wait ${Math.ceil(retryAfterMs / 1000)}s and re-run.` : "Wait a minute and re-run.";
  return ErisError.precondition("mandate-rate-limited", {
    what: `the mandate API rate-limited the call (HTTP 429, ${rateLimitedText({ retryAfterMs })})`,
    fix: wait,
    docs: docs("mandate-rate-limited"),
    cause: err,
  });
}
