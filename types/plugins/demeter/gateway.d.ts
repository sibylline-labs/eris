/**
 * The live `DemeterAdapter`: the gateway's `/v1/demeter` rows over HeraHttp, signed in with
 * the `eris login` bearer, plus the label catalog on `/v1/yaks/discovery`.
 *
 * Invariants:
 *  - Redirects are never followed (`redirect: "error"`): the bearer reaches only the login's host.
 *  - One attempt per call.
 *  - Only a 2xx that decodes is a success.
 *  - The attach password is wrapped `Redacted` as it is decoded and never reaches a message.
 *  - A connector's secret is unwrapped into the create, replace or rotate body and nowhere else.
 */
import * as Layer from "effect/Layer";
import { type LoginBearer } from "../../src/cli/gateway";
import { DemeterAdapter, type DemeterAdapterShape } from "./service";
/**
 * The runs and connectors API.
 *
 * @pragma:calls
 *   calls: srn:entrypoint:olympus-gateway/demeter
 *   gated_by: srn:contract:olympus/object/token
 */
export declare const DEMETER_PATH = "/v1/demeter";
export interface GatewayDemeterOptions {
    readonly baseUrl: string;
    readonly auth: LoginBearer;
    readonly fetch?: typeof globalThis.fetch | undefined;
}
/**
 * The adapter's methods; the trigger and template routes are an org admin's.
 *
 * @pragma:calls
 *   calls: srn:entrypoint:olympus-gateway/demeter-admin
 *   gated_by: srn:contract:olympus/object/token
 */
export declare function gatewayShape(opts: GatewayDemeterOptions): DemeterAdapterShape;
/**
 * The live adapter, the GitHub connection routes included.
 *
 * @pragma:calls
 *   calls: srn:entrypoint:olympus-gateway/demeter-github
 *   gated_by: srn:contract:olympus/object/token
 */
export declare function gatewayDemeter(opts: GatewayDemeterOptions): Layer.Layer<DemeterAdapter>;
