/**
 * Where a connector's secret comes from: stdin when it is piped, else a prompt that echoes nothing. Never an argument,
 * which the shell history and the process list would keep.
 */
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import { ErisError } from "@sibylline-labs/hera/cli";
/** The secret, without the one line ending a pipe adds. A refusal never quotes it. */
export declare const readSecret: (read?: () => Promise<string | null>) => Effect.Effect<Redacted.Redacted<string>, ErisError>;
