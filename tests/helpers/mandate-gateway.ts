/**
 * The loopback gateway over the in-memory mandate service (`mandate-fake.ts`): routes, statuses and
 * problem+json codes as the hosted service answers them, plus the hostile replies a client must refuse.
 * This file is `POST /v1/mandates/use`; the other routes are in `mandate-gateway-issue.ts`.
 *
 * Plug `mandateGatewayAnswer(state)` into `startRegistry`.
 */

import * as Schema from "effect/Schema";
import {
  type BreakGlassView,
  type MandatePasskeyView,
  type MandatePolicyView,
  MandateScope,
  MandateSessionId,
  type SignerGrantView,
  parseMandateHandle,
} from "../../plugins/mandate/wire";
import { pathAndQuery, type Answer, type Recorded } from "./loopback";
import type { MandateFake, RefusalCode } from "./mandate-fake";
import { issueRoutes } from "./mandate-gateway-issue";

const decodeScope = Schema.decodeUnknownSync(MandateScope);
const decodeSession = Schema.decodeUnknownSync(MandateSessionId);

export const REFUSAL_STATUS: Record<RefusalCode, number> = {
  widened: 403,
  mandate_out_of_path: 403,
  revoked: 401,
  expired: 403,
  not_covered: 403,
  exhausted: 403,
  unknown_mandate: 404,
};

export interface MandateGatewayState {
  /** Bearer token admitted by the gateway (`Authorization: Bearer <token>`). */
  token: string;
  /** Bare 26-char org ULID for org-prefix routing. */
  orgId: string;
  /** The in-memory Mandate fake; undefined simulates a missing/unavailable service (503). */
  mandate?: MandateFake | undefined;
  /** Recorded use attempts (session + scope only; never stores the handle). */
  uses: Array<{ readonly session: string; readonly scope: string }>;
  /** Force a problem+json failure on every authenticated request. */
  fail: { status: number; code: string; detail?: string } | null;
  /** Force a raw HTTP response with arbitrary status and body (e.g. JSON `"null"`). */
  rawFailure: { status: number; body: string; contentType?: string } | null;
  /**
   * Answer with a 307/308 redirect to another host (to verify `redirect: "error"`): on the routes whose
   * path matches `path`, so a verb's earlier calls are served and its later one is reached, or on every route.
   */
  redirectTo: { status: 307 | 308; location: string; path?: RegExp } | null;
  /** Answer with 429 `rate_limited` + `Retry-After: 30`. */
  rateLimited: boolean;
  /** Answer 200 with this raw body instead of `MandateUseGranted`. */
  rawSuccess: string | null;
  /** Hostile server simulation: echo the submitted handle inside a 403 error code and detail. */
  echoHandleInError: boolean;
  /** Hostile server simulation: echo the submitted handle's 43-char secret segment in a 403 `code`. */
  echoSecretInCode: boolean;
  /** Hostile server simulation: embed the submitted handle or its 43-char secret inside a 200 `attestation`. */
  echoHandleInAttestation: "full" | "secret" | null;
  /** Destroy the socket with no response (transport error). */
  dropConnection: boolean;
  /** Hostile server simulation: answer every request/claim/mint/revoke with the submitted bearer as the error `code`. */
  echoBearerInIssueError: boolean;
  /**
   * Who the login token is. `member`: an `eris login` user token, which the service reads as the
   * member `memberId` and pins a minted child to. `agent`: a service token, which has no member
   * (`GET /status` answers `403 signer_required`) and whose children are pinned to a session.
   */
  callerKind: "member" | "agent";
  /** The member's contract id (`mem_<ULID>`) a `member` caller is. */
  memberId: string;
  /** Force a problem+json failure on the claim route only (the four request refusals). */
  failClaim: { status: number; code: string } | null;
  /** Hostile server simulation: answer 200 with a schema-valid body that carries a submitted or minted bearer's secret. */
  tamper:
    | "revoke-ids"
    | "leaf-claims"
    | "mint-claims"
    | "request-sign-url"
    | "claim-digest"
    | "list-use-bearer"
    | "status-bearer"
    | "signers-bearer"
    | "policy-bearer"
    | null;
  /** Each claim the gateway saw, and whether the token came in a header or a query string. */
  claims: Array<{ readonly requestId: string; readonly viaHeader: boolean; readonly viaQuery: boolean }>;
  /** Each holder revoke (`{handle, session}` body) the gateway saw. */
  holderRevokes: Array<{ readonly id: string; readonly handle: string; readonly session: string }>;
  /** Simulate an inactive member (`403 member_inactive`). */
  memberInactive: boolean;
  /** Whether the signed-in member is an org admin for `PUT /v1/mandates/policy`. */
  isAdmin: boolean;
  /** Current break-glass state served by `GET /status` and `POST /break-glass/:id/veto`. */
  breakGlass: BreakGlassView | null;
  /** Signer grants served by `GET /signers` and mutated by `POST /signers/:id/revoke`. */
  signers: SignerGrantView[];
  /** Signer grant id that triggers `409 last_owner_passkey` on revoke. */
  lastOwnerSignerId: string | null;
  /** Number of mandates ended when revoking a signer grant. */
  signerRevokeEnded: number;
  /** Passkeys enrolled for the caller (`GET /status` + `POST /passkeys/remove`). */
  passkeys: MandatePasskeyView[];
  /** Credential id that triggers `409 last_owner_passkey` on removal. */
  lastOwnerCredentialId: string | null;
  /** Org mandate policy state served by `GET /policy` and mutated by `PUT /policy`. */
  policyView: MandatePolicyView;
  /** Auto-sign newly created root requests on the Nth claim poll (0 = sign immediately on create). */
  autoSignAfterClaims: number | null;
  /** Override `sign_url` returned by `POST /requests` (e.g. hostile origin test). */
  overrideSignUrl: string | null;
  /** Recorded policy PUT payloads. */
  policyPuts: Array<{ readonly body: Record<string, unknown> }>;
}

export function mandateGatewayState(orgId: string, mandate?: MandateFake, token = "tok"): MandateGatewayState {
  const memberId = "mem_01JZ8K3M4N5P6Q7R8S9T0V1W2Y";
  return {
    token,
    orgId,
    mandate,
    uses: [],
    fail: null,
    rawFailure: null,
    redirectTo: null,
    rateLimited: false,
    rawSuccess: null,
    echoHandleInError: false,
    echoSecretInCode: false,
    echoHandleInAttestation: null,
    dropConnection: false,
    echoBearerInIssueError: false,
    callerKind: "member",
    memberId,
    failClaim: null,
    tamper: null,
    claims: [],
    holderRevokes: [],
    memberInactive: false,
    isAdmin: true,
    breakGlass: null,
    signers: [
      {
        id: "sg_01JZ8K3M4N5P6Q7R8S9T0V1W21",
        kind: "owner",
        grantor_member_id: memberId,
        grantee_member_id: memberId,
        ceiling: null,
        exp: 1_893_456_000,
        status: "active",
        active: true,
        created_at: "2026-12-01T00:00:00.000Z",
        revoked_at: null,
        revoked_by: null,
      },
      {
        id: "sg_01JZ8K3M4N5P6Q7R8S9T0V1W22",
        kind: "admin",
        grantor_member_id: memberId,
        grantee_member_id: "mem_01JZ8K3M4N5P6Q7R8S9T0V1W2Z",
        ceiling: ["sr:us:mandate:gate:skip"],
        exp: 1_893_456_000,
        status: "active",
        active: true,
        created_at: "2026-12-02T00:00:00.000Z",
        revoked_at: null,
        revoked_by: null,
      },
    ],
    lastOwnerSignerId: "sg_01JZ8K3M4N5P6Q7R8S9T0V1W21",
    signerRevokeEnded: 2,
    passkeys: [
      { credential_id: "cred_owner_primary", created_at: "2026-12-01T00:00:00.000Z" },
      { credential_id: "cred_backup_yubikey", created_at: "2026-12-02T00:00:00.000Z" },
    ],
    lastOwnerCredentialId: "cred_owner_primary",
    policyView: {
      version: 1,
      saved_at: "2026-12-01T00:00:00.000Z",
      policy: {
        ceilings: { exp_seconds: 86_400, max_depth: 2, max_uses: 10 },
        defaults: { exp_seconds: 3_600, max_depth: 0, max_uses: 1 },
        browser_mode: "enforce",
        browser_deny: ["checkout.example.com"],
      },
      history: [
        {
          version: 1,
          saved_at: "2026-12-01T00:00:00.000Z",
          saved_by: memberId,
          widened: false,
          reasons: [],
          use_id: null,
        },
      ],
    },
    autoSignAfterClaims: null,
    overrideSignUrl: null,
    policyPuts: [],
  };
}

const problem = (status: number, code: string, headers?: Record<string, string>, detail?: string): Answer => ({
  status,
  body: JSON.stringify({
    type: `urn:hera:error:${code}`,
    title: code,
    status,
    code,
    ...(detail !== undefined ? { detail } : {}),
  }),
  headers: { "content-type": "application/problem+json", ...(headers ?? {}) },
});

export function mandateGatewayAnswer(state: MandateGatewayState): (r: Recorded) => Promise<Answer | null> {
  return async (r) => {
    if (state.dropConnection) return null;
    const { path } = pathAndQuery(r);
    if (state.redirectTo !== null && (state.redirectTo.path?.test(path) ?? true)) {
      return {
        status: state.redirectTo.status,
        body: "",
        headers: { location: state.redirectTo.location },
      };
    }
    if (path !== "/v1/mandates/use") return issueRoutes(state, r, path);
    if (r.method !== "POST") return problem(405, "method_not_allowed");
    if (r.authorization !== `Bearer ${state.token}`) return problem(401, "invalid_token");
    if (state.rateLimited) return problem(429, "rate_limited", { "retry-after": "30" });
    if (state.rawFailure !== null) {
      return {
        status: state.rawFailure.status,
        body: state.rawFailure.body,
        headers: { "content-type": state.rawFailure.contentType ?? "application/problem+json" },
      };
    }
    if (state.fail !== null) return problem(state.fail.status, state.fail.code, undefined, state.fail.detail);
    if (state.rawSuccess !== null) return { status: 200, body: state.rawSuccess };

    let parsedBody: { handle?: unknown; session?: unknown; scope?: unknown };
    try {
      parsedBody = JSON.parse(r.body) as { handle?: unknown; session?: unknown; scope?: unknown };
    } catch {
      return problem(400, "invalid_request");
    }

    if (state.echoHandleInError && typeof parsedBody.handle === "string") {
      return {
        status: 403,
        body: JSON.stringify({
          type: "about:blank",
          status: 403,
          code: parsedBody.handle,
          detail: `echoed ${parsedBody.handle}`,
        }),
        headers: { "content-type": "application/problem+json" },
      };
    }

    if (state.echoSecretInCode && typeof parsedBody.handle === "string") {
      const parsed = parseMandateHandle(parsedBody.handle);
      if (parsed !== null) {
        return {
          status: 403,
          body: JSON.stringify({
            type: "about:blank",
            status: 403,
            code: parsed.secret,
          }),
          headers: { "content-type": "application/problem+json" },
        };
      }
    }

    if (state.mandate === undefined) return problem(503, "mandate_unavailable");

    const parsedHandle = parseMandateHandle(parsedBody.handle);
    if (parsedHandle === null) return problem(404, "unknown_mandate");
    if (parsedHandle.orgId !== state.orgId) return problem(401, "org_mismatch");

    let session: MandateSessionId;
    let scope: MandateScope;
    try {
      session = decodeSession(parsedBody.session);
      scope = decodeScope(parsedBody.scope);
    } catch {
      return problem(400, "invalid_request");
    }

    state.uses.push({ session, scope });
    const res = state.mandate.use(String(parsedBody.handle), session, scope);
    if (res._tag === "refused") return problem(REFUSAL_STATUS[res.code], res.code);
    const bodyObj =
      state.echoHandleInAttestation === "full"
        ? { ...res, attestation: `hdr.${String(parsedBody.handle)}.sig` }
        : state.echoHandleInAttestation === "secret"
          ? { ...res, attestation: `hdr.${parsedHandle.secret}.sig` }
          : res;
    return {
      status: 200,
      body: JSON.stringify(bodyObj),
      headers: { "cache-control": "no-store" },
    };
  };
}
