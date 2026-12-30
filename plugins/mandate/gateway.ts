/**
 * gateway.ts — the live `MandateAdapter`: the mandate API at
 * the `eris login` gateway host, over HeraHttp, signed in with the `eris login`
 * bearer.
 *
 *   POST /v1/mandates/use                 { handle, session, scope }  → 200 MandateUseGranted
 *   POST /v1/mandates/requests            MandateRequestCreate        → 200 MandateRequestCreated
 *   GET  /v1/mandates/requests/:id/claim  header mandate-claim-token  → 200 MandateMinted | MandateClaimPending
 *   POST /v1/mandates/children            MandateMintChildRequest     → 200 MandateMinted
 *   POST /v1/mandates/:id/revoke          { handle?, session? }       → 200 { revoked: string[] }
 *   GET  /v1/mandates/:id               ?session=                   → 200 MandateNodeRead
 *   POST /v1/mandates/leaf              { handle, session }         → 200 MandateNodeRead
 *   GET  /v1/mandates                   ?session=                   → 200 MandateList
 *
 * Invariants:
 *  - A handle or claim token stays `Redacted` until its single unwrap below: the use, mint and
 *    revoke request bodies, and the claim header (rule `mandate-handle-confined`). A handle
 *    or token the service returns is wrapped `Redacted` at the response edge.
 *  - Redirects are never followed (`redirect: "error"`): a 307/308 must never
 *    re-POST the raw handle or login bearer to another origin.
 *  - Never retried: a 429 stays a typed `RateLimitedError` until
 *    the consumer's edge; timeouts and 5xx fail immediately.
 *  - Every 200 body decodes against its contract schema and must not echo a bearer it was not
 *    built to return: not the submitted handle or claim token, whole or by its 43-character secret,
 *    and not the freshly minted handle outside its one field; any other body is
 *    `mandate-contract-mismatch`.
 *  - `problemCode` guards against non-object JSON (`null`, primitives, arrays)
 *    and accepts only closed contract/gateway error codes, falling back to
 *    `http_<status>` so an upstream error body can never reflect the handle or
 *    any slice of its secret into stderr.
 */

import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";
import { ErisError, HeraHttp, RateLimitedError } from "@sibylline-labs/hera/cli";
import { MemberId } from "@sibylline-labs/hera/schema";
import * as Schema from "effect/Schema";
import { bearerOriginProblem, loginUrlRefused } from "../../src/cli/gateway";
import {
  MANDATE_CLAIM_TOKEN_HEADER,
  MandateId,
  type MandatePrincipal,
  MandateClaimPending,
  MandateMinted,
  MandateList,
  MandateNodeRead,
  MandateRequestCreated,
  MandateUseGranted,
} from "./wire";
import { containsBearer, containsBearerShape, containsMandateHandle } from "./handle";
import {
  MANDATE_REQUEST_CODES,
  MANDATE_USE_CODES,
  authorization,
  isMandateRequestCode,
  isMandateUseCode,
  loginRequired,
  mandateContractMismatch,
  mandateForbidden,
  mandateRefused,
  mandateRequestRefused,
  mandateUnreachable,
  type MandateAuth,
  type MandateError,
  type MandateOp,
} from "./contract";
import { MandateAdapter, type MandateAdapterShape, type MandateClaimOutcome, type MandateUseInput } from "./service";

export const MANDATES_PATH = "/v1/mandates";
const TIMEOUT_MS = 20_000;
const REPLY_MAX_BYTES = 64 * 1024;
/** A node read carries up to 1000 uses. */
const NODE_REPLY_MAX_BYTES = 1024 * 1024;
/** A list carries every readable node and its uses. */
const LIST_REPLY_MAX_BYTES = 4 * 1024 * 1024;
/** Closed allow-list of gateway HTTP error codes so upstream error bodies can never reflect handle slices into stderr. */
const KNOWN_GATEWAY_CODES = new Set<string>([
  "invalid_token",
  "invalid_session",
  "unauthorized",
  "unauthenticated",
  "forbidden",
  "entitlement_required",
  "entitlement_lapsed",
  "no_seat",
  "feature_disabled",
  "signer_required",
  "insufficient_scope",
  "scope_denied",
  "origin_denied",
  "admin_required",
  "not_found",
  "method_not_allowed",
  "rate_limited",
  "rate_limiter_unavailable",
  "invalid_request",
  "bad_request",
  "payload_too_large",
  "accounts_unavailable",
  "flags_unavailable",
  "internal_error",
  "service_unavailable",
  "bad_gateway",
  "gateway_timeout",
]);

export interface GatewayMandateOptions {
  readonly baseUrl: string;
  readonly auth: MandateAuth;
  readonly fetch?: typeof globalThis.fetch | undefined;
}

type HttpFailure = RateLimitedError | Exclude<Parameters<typeof ErisError.fromHttpError>[0], RateLimitedError>;

const isRecord = (v: unknown): v is Readonly<Record<string, unknown>> => typeof v === "object" && v !== null && !Array.isArray(v);

/** The problem+json `code`, else router `error.code`, restricted to known contract/gateway codes, else `http_<status>`. */
function problemCode(body: string | undefined, status: number): string {
  const parsed = Result.try(() => JSON.parse(body ?? "") as unknown);
  if (Result.isSuccess(parsed) && isRecord(parsed.success)) {
    const errObj = isRecord(parsed.success.error) ? parsed.success.error : undefined;
    for (const code of [parsed.success.code, errObj?.code]) {
      if (typeof code === "string" && (isMandateUseCode(code) || isMandateRequestCode(code) || KNOWN_GATEWAY_CODES.has(code))) {
        return code;
      }
    }
  }
  return `http_${status}`;
}

function mapFailure(err: HttpFailure, op: MandateOp): MandateError {
  if (RateLimitedError.is(err)) return err;
  if (err.reason === "Timeout" || err.reason === "NetworkError" || err.reason === "RedirectRefused") {
    return mandateUnreachable(`cannot reach ${err.url} for the mandate ${op} (${err.reason})`);
  }
  if (err.reason !== "HttpStatusError") {
    return mandateContractMismatch(`${err.url} answered the mandate ${op} with a body mandate-contract/v1 does not describe (${err.reason})`);
  }
  const status = err.status ?? 0;
  const code = problemCode(err.body, status);
  if (isMandateUseCode(code) && MANDATE_USE_CODES[code].status === status) return mandateRefused(code, op);
  if (isMandateRequestCode(code) && MANDATE_REQUEST_CODES[code].status === status) return mandateRequestRefused(code, op);
  if (status === 401) return loginRequired(`the mandate API rejected the stored login token (${code})`);
  if (status === 402 || status === 403) return mandateForbidden(code);
  if (status === 404 && code === "not_found") return mandateRefused("mandate_unavailable", op);
  if (status >= 500) return mandateUnreachable(`the mandate API failed the mandate ${op} (HTTP ${status}, ${code})`);
  return mandateContractMismatch(`the mandate API refused the mandate ${op} (HTTP ${status}, ${code})`);
}

function leaksHandle(granted: MandateUseGranted, mandateHandle: Redacted.Redacted<string>): boolean {
  return Object.values(granted).some((v) => typeof v === "string" && containsMandateHandle(v, mandateHandle));
}

const RevokeAnswer = Schema.Struct({ revoked: Schema.Array(MandateId) });
/** `GET /v1/mandates/status`: the caller as a contract member (`mem_<ULID>`), for a user token only. */
const StatusAnswer = Schema.Struct({ has_owner: Schema.Boolean, me: Schema.Struct({ member_id: MemberId }) });

const echoed = () => mandateContractMismatch("the mandate API answered with a body that echoed a mandate bearer");

/** An answer may carry only the one bearer it exists to return, in `field`; anything else naming a bearer is refused. */
const withoutField = (data: object, field: string): unknown => Object.fromEntries(Object.entries(data).filter(([k]) => k !== field));

/**
 * The adapter over the mandate routes.
 *
 * @pragma:calls
 *   calls: srn:entrypoint:olympus-gateway/mandate
 *   gated_by: srn:contract:olympus/object/token
 */
export function gatewayMandateShape(opts: GatewayMandateOptions): MandateAdapterShape {
  const originProblem = bearerOriginProblem(opts.baseUrl, "the mandate gateway URL");
  if (originProblem !== null) {
    const refused = Effect.fail(loginUrlRefused(originProblem));
    return {
      callerPrincipal: () => refused,
      requestRoot: () => refused,
      claim: () => refused,
      mintChild: () => refused,
      revoke: () => refused,
      readNode: () => refused,
      listNodes: () => refused,
      use: () => refused,
    };
  }
  const base = `${opts.baseUrl.replace(/\/+$/, "")}${MANDATES_PATH}`;
  const url = `${base}/use`;
  const headers = { authorization: authorization(opts.auth), accept: "application/json, application/problem+json" };
  const common = { timeoutMs: TIMEOUT_MS, maxBytes: REPLY_MAX_BYTES, redirect: "error", fetch: opts.fetch } as const;

  return {
    callerPrincipal: (session) =>
      Effect.flatMap(Effect.result(HeraHttp.get(`${base}/status`, { headers, schema: StatusAnswer, ...common })), (res): Effect.Effect<MandatePrincipal, MandateError> => {
        if (Result.isFailure(res)) {
          const err = res.failure;
          // A service token is not a member: the service answers `signer_required` and pins its children to the session.
          if (!RateLimitedError.is(err) && err.reason === "HttpStatusError" && err.status === 403 && problemCode(err.body, 403) === "signer_required") {
            return Effect.succeed({ _tag: "session", session_id: session } as const);
          }
          return Effect.fail(mapFailure(err, "mint"));
        }
        return Effect.succeed({ _tag: "member", member_id: res.success.data.me.member_id } as const);
      }),
    requestRoot: (input) =>
      Effect.flatMap(
        Effect.mapError(
          HeraHttp.post(`${base}/requests`, {
            headers,
            body: {
              terms: input.terms,
              ...(input.ttlSeconds !== undefined ? { ttl_seconds: input.ttlSeconds } : {}),
              ...(input.context !== undefined ? { context: input.context } : {}),
            },
            schema: MandateRequestCreated,
            ...common,
          }),
          (e) => mapFailure(e, "request"),
        ),
        (r) => {
          const claimToken = Redacted.make(r.data.claim_token);
          return containsBearer(JSON.stringify(withoutField(r.data, "claim_token")), [claimToken])
            ? Effect.fail(echoed())
            : Effect.succeed({ requestId: r.data.request_id, signUrl: r.data.sign_url, claimToken, expiresAt: r.data.expires_at });
        },
      ),
    claim: (input) =>
      Effect.flatMap(
        Effect.mapError(
          HeraHttp.get(`${base}/requests/${encodeURIComponent(input.requestId)}/claim`, {
            // ast-grep-ignore: mandate-handle-confined
            headers: { ...headers, [MANDATE_CLAIM_TOKEN_HEADER]: Redacted.value(input.claimToken) },
            schema: Schema.Union([MandateMinted, MandateClaimPending]),
            ...common,
          }),
          (e) => mapFailure(e, "claim"),
        ),
        (r): Effect.Effect<MandateClaimOutcome, MandateError> => {
          if (r.data._tag === "pending") {
            return containsBearer(JSON.stringify(r.data), [input.claimToken])
              ? Effect.fail(echoed())
              : Effect.succeed({ _tag: "pending", expiresAt: r.data.expires_at } as const);
          }
          const mandateHandle = Redacted.make(r.data.handle);
          return containsBearer(JSON.stringify(withoutField(r.data, "handle")), [input.claimToken, mandateHandle])
            ? Effect.fail(echoed())
            : Effect.succeed({ _tag: "minted", mandateId: r.data.mandate_id, mandateHandle } as const);
        },
      ),
    mintChild: (input) =>
      Effect.flatMap(
        Effect.mapError(
          HeraHttp.post(`${base}/children`, {
            headers,
            body: {
              // ast-grep-ignore: mandate-handle-confined
              parent: Redacted.value(input.parentMandateHandle),
              session: input.session,
              child: input.child,
            },
            schema: MandateMinted,
            ...common,
          }),
          (e) => mapFailure(e, "mint"),
        ),
        (r) => {
          const mandateHandle = Redacted.make(r.data.handle);
          return containsBearer(JSON.stringify(withoutField(r.data, "handle")), [input.parentMandateHandle, mandateHandle])
            ? Effect.fail(echoed())
            : Effect.succeed({ mandateId: r.data.mandate_id, mandateHandle, claims: r.data.claims });
        },
      ),
    revoke: (input) =>
      Effect.flatMap(
        Effect.mapError(
          HeraHttp.post(`${base}/${encodeURIComponent(input.mandateId)}/revoke`, {
            headers,
            body:
              input.holder === undefined
                ? {}
                : {
                    // ast-grep-ignore: mandate-handle-confined
                    handle: Redacted.value(input.holder.mandateHandle),
                    session: input.holder.session,
                  },
            schema: RevokeAnswer,
            ...common,
          }),
          (e) => mapFailure(e, "revoke"),
        ),
        (r) =>
          input.holder !== undefined && containsBearer(JSON.stringify(r.data), [input.holder.mandateHandle])
            ? Effect.fail(echoed())
            : Effect.succeed(r.data.revoked),
      ),
    readNode: (input) => {
      if (input._tag === "id") {
        // A service token sees a mandate only through its session; a member's view ignores it.
        const query = input.session === null ? "" : `?session=${encodeURIComponent(input.session)}`;
        return Effect.mapBoth(HeraHttp.get(`${base}/${encodeURIComponent(input.mandateId)}${query}`, { headers, schema: MandateNodeRead, ...common, maxBytes: NODE_REPLY_MAX_BYTES }), {
          onFailure: (e) => mapFailure(e, "inspect"),
          onSuccess: (r) => r.data,
        });
      }
      return Effect.flatMap(
        Effect.mapError(
          HeraHttp.post(`${base}/leaf`, {
            headers,
            body: {
              // ast-grep-ignore: mandate-handle-confined
              handle: Redacted.value(input.mandateHandle),
              session: input.session,
            },
            schema: MandateNodeRead,
            ...common,
            maxBytes: NODE_REPLY_MAX_BYTES,
          }),
          (e) => mapFailure(e, "inspect"),
        ),
        (r) => (containsBearer(JSON.stringify(r.data), [input.mandateHandle]) ? Effect.fail(echoed()) : Effect.succeed(r.data)),
      );
    },
    listNodes: (input) => {
      const query = input.session === null ? "" : `?session=${encodeURIComponent(input.session)}`;
      return Effect.flatMap(
        Effect.mapError(HeraHttp.get(`${base}${query}`, { headers, schema: MandateList, ...common, maxBytes: LIST_REPLY_MAX_BYTES }), (e) => mapFailure(e, "list")),
        // No bearer was sent, so nothing in the reply may look like one.
        (r) => (containsBearerShape(JSON.stringify(r.data)) ? Effect.fail(echoed()) : Effect.succeed(r.data)),
      );
    },
    use: (input: MandateUseInput) =>
      Effect.flatMap(
        Effect.mapError(
          HeraHttp.post(url, {
            headers,
            body: {
              // ast-grep-ignore: mandate-handle-confined
              handle: Redacted.value(input.mandateHandle),
              session: input.session,
              scope: input.scope,
            },
            schema: MandateUseGranted,
            timeoutMs: TIMEOUT_MS,
            maxBytes: REPLY_MAX_BYTES,
            redirect: "error",
            fetch: opts.fetch,
          }),
          (e) => mapFailure(e, "use"),
        ),
        (r) =>
          leaksHandle(r.data, input.mandateHandle)
            ? Effect.fail(mandateContractMismatch("the mandate API answered with a body that echoed the mandate handle"))
            : Effect.succeed(r.data),
      ),
  };
}

/** The live layer over the mandate API. */
export function gatewayMandate(opts: GatewayMandateOptions): Layer.Layer<MandateAdapter> {
  return Layer.succeed(MandateAdapter, gatewayMandateShape(opts));
}
