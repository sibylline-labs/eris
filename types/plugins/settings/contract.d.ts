/**
 * contract.ts — the wire shapes of `/v1/doorbell/preferences`, as the gateway serves them to a
 * member's own Bearer. The reply is read only through `DoorbellPreferences`; a refusal through
 * `DoorbellProblem`, which keeps no field it does not print.
 */
import * as Schema from "effect/Schema";
export declare const PREFERENCES_PATH = "/v1/doorbell/preferences";
/** Which channels ring the member, how many of their devices take Web Push, and whether the deployment has push at all. */
export declare const DoorbellPreferences: Schema.Struct<{
    readonly push: Schema.Boolean;
    readonly slack: Schema.Boolean;
    readonly email: Schema.Boolean;
    readonly devices: Schema.Number;
    readonly push_configured: Schema.Boolean;
}>;
export type DoorbellPreferences = typeof DoorbellPreferences.Type;
/** A refusal: problem+json with a status, and a machine code and a sentence when it names them. */
export declare const DoorbellProblem: Schema.Struct<{
    readonly status: Schema.Number;
    readonly code: Schema.optional<Schema.String>;
    readonly detail: Schema.optional<Schema.String>;
}>;
export type DoorbellProblem = typeof DoorbellProblem.Type;
/** The channels a PUT may name, in the order `--help` lists them. */
export declare const CHANNELS: readonly ["push", "slack", "email"];
export type Channel = (typeof CHANNELS)[number];
