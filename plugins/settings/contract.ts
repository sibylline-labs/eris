/**
 * contract.ts — the wire shapes of `/v1/doorbell/preferences`, as the gateway serves them to a
 * member's own Bearer. The reply is read only through `DoorbellPreferences`; a refusal through
 * `DoorbellProblem`, which keeps no field it does not print.
 */

import * as Schema from "effect/Schema";

export const PREFERENCES_PATH = "/v1/doorbell/preferences";

/** Which channels ring the member, how many of their devices take Web Push, and whether the deployment has push at all. */
export const DoorbellPreferences = Schema.Struct({
  push: Schema.Boolean,
  slack: Schema.Boolean,
  email: Schema.Boolean,
  devices: Schema.Number,
  push_configured: Schema.Boolean,
});
export type DoorbellPreferences = typeof DoorbellPreferences.Type;

/** A refusal: problem+json with a status, and a machine code and a sentence when it names them. */
export const DoorbellProblem = Schema.Struct({
  status: Schema.Number,
  code: Schema.optional(Schema.String),
  detail: Schema.optional(Schema.String),
});
export type DoorbellProblem = typeof DoorbellProblem.Type;

/** The channels a PUT may name, in the order `--help` lists them. */
export const CHANNELS = ["push", "slack", "email"] as const;
export type Channel = (typeof CHANNELS)[number];
