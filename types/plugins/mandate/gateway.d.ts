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
import * as Layer from "effect/Layer";
import { type MandateAuth } from "./contract";
import { MandateAdapter, type MandateAdapterShape } from "./service";
export declare const MANDATES_PATH = "/v1/mandates";
export interface GatewayMandateOptions {
    readonly baseUrl: string;
    readonly auth: MandateAuth;
    readonly fetch?: typeof globalThis.fetch | undefined;
}
/**
 * The adapter over the mandate routes.
 *
 * @pragma:calls
 *   calls: srn:entrypoint:olympus-gateway/mandate
 *   gated_by: srn:contract:olympus/object/token
 */
export declare function gatewayMandateShape(opts: GatewayMandateOptions): MandateAdapterShape;
/** The live layer over the mandate API. */
export declare function gatewayMandate(opts: GatewayMandateOptions): Layer.Layer<MandateAdapter>;
