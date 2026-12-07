/**
 * The asks API client. `/v1/asks` is reached only from these modules, and Slack is never reached
 * from eris: the service delivers an ask and records its answer.
 *
 *   AsksAdapter          the service: create, get, list, withdraw, metrics
 *   gatewayAsks(opts)    the live Layer over the asks API
 */

export * from "./contract";
export { AsksAdapter, type AsksAdapterShape } from "./service";
export { ASKS_PATH, gatewayAsks, type GatewayAsksOptions } from "./gateway";
