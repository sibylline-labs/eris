/**
 * ask.ts — the doctrine `policy.ask` contract: whether a loop may ask the operator, how long a
 * two-way ask waits, how non-blocking asks are rolled up, and how many one session may hold open.
 * Apart from `policy.ts` so `GateDoctrinePolicy` (doctrine.ts) can carry it without an import cycle.
 */
import * as Schema from "effect/Schema";
/**
 * Ask volume controls: how long a two-way ask waits before the doctrine answers it with its
 * recommendation, how a non-blocking ask is rolled up, and how many asks one session may hold
 * open. An absent block means no timeout and the default budget, never a default-on timeout.
 */
export declare const ASK_TIMEOUT_FLOOR_HOURS = 4;
export declare const ASK_TIMEOUT_MAX_HOURS = 720;
export declare const SESSION_BUDGET_DEFAULT = 5;
export declare const SESSION_BUDGET_MAX = 20;
export declare const ASK_DIGESTS: readonly ["off", "hourly", "daily"];
export declare const AskDigest: Schema.Literals<readonly ["off", "hourly", "daily"]>;
export type AskDigest = typeof AskDigest.Type;
/** `"none"` is null, `"<n>h"` with n within the bounds is n, anything else is undefined. */
export declare function twoWayTimeoutHours(value: string): number | null | undefined;
export declare const ASK_MODES: readonly ["active", "paused"];
export declare const AskMode: Schema.Literals<readonly ["active", "paused"]>;
export type AskMode = typeof AskMode.Type;
export declare const AskPolicy: Schema.Struct<{
    readonly mode: Schema.optionalKey<Schema.Literals<readonly ["active", "paused"]>>;
    readonly two_way_timeout: Schema.optionalKey<Schema.String>;
    readonly digest: Schema.optionalKey<Schema.Literals<readonly ["off", "hourly", "daily"]>>;
    readonly session_budget: Schema.optionalKey<Schema.Number>;
}>;
export type AskPolicy = typeof AskPolicy.Type;
