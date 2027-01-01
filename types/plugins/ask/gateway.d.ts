/**
 * gateway.ts — the live `AsksAdapter`: the asks API at the
 * `eris login` host, over HeraHttp, signed in with the `eris login` bearer.
 *
 *   POST /v1/asks                 AskCreate → 201 <ask>
 *   GET  /v1/asks/<id>            → 200 <ask> | 404 ask_not_found
 *   GET  /v1/asks?issue=&state=&blocking=&limit=&cursor=
 *                                 → 200 { asks: [<ask>], next }
 *   POST /v1/asks/<id>/withdraw   {note?} → 200 <ask> | 409 ask_not_open | 403 human_required
 *
 * A single ask
 * is served bare (with a `notice` this client ignores), a listing as `{ asks, next }`, read page by page
 * until `next` is null.
 *
 * Every reply is decoded against `ask@1` (contract.ts); a body it does not
 * describe is `asks-contract-mismatch`. Refusals map to one precondition slug
 * each (exit 3): 401 → eris-login-required; 402/403 → asks-store-forbidden;
 * 403 human_required → ask-human-required; 404 → ask-not-found; 409 → ask-closed; timeout, network, 5xx →
 * asks-store-unreachable; any other status → asks-contract-mismatch. A 429
 * stays a typed `RateLimitedError` until the consumer's edge. Nothing here
 * retries.
 */
import * as Layer from "effect/Layer";
import { type AsksAuth } from "./contract";
import { AsksAdapter } from "./service";
export declare const ASKS_PATH = "/v1/asks";
export interface GatewayAsksOptions {
    readonly baseUrl: string;
    readonly auth: AsksAuth;
    readonly fetch?: typeof globalThis.fetch | undefined;
}
/** The live layer over the asks API. */
export declare function gatewayAsks(opts: GatewayAsksOptions): Layer.Layer<AsksAdapter>;
