/**
 * verb-publish.ts — the one publish path `eris bus send` and `eris bus duck` share:
 * screen a `bus-channel@1` message, read the `eris login`, publish over the running daemon's hub
 * socket or `POST /v1/bus/publish`, and print the hub's answer.
 *
 * Invariants:
 *  - The message is screened (`screenPublish`: decoded under the vendored contract, then refused on
 *    any `BUS_SECRET_PREFIXES` token in the body) before the login is read or anything is sent: a
 *    credential never leaves the machine, and the refusal names the prefix, never the body.
 *  - Only the hub's `published` or 200 answer proves the write: any other answer, or none, exits non-zero.
 *  - The daemon is never started for a publish. Whenever it does not confirm (not running, older,
 *    offline, another login, an older hub, any refusal), the same id goes over HTTP, so every refusal
 *    a caller sees is the gateway's.
 *  - The publish id is the hub's dedupe key: a retry with the same id is answered `c_seq` 0 and
 *    delivered to nobody again.
 *  - An activity window (`--active-within`) rides the request as `active_within_seconds`,
 *    never the message: the hub drops each recipient not active within it.
 */
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { ErisError, RateLimitedError } from "@sibylline-labs/hera/cli";
import type { VerbContext } from "../../src/cli/gateway";
/** An activity window in whole seconds: `<n>s`, `<n>m` or `<n>h` (eris's `parseTimeout`) up to the hub's seven days; null otherwise. */
export declare function activeWithinSeconds(raw: string): number | null;
/** The `--active-within <dur>` flag as a verb's args schema reads it. */
export declare const ActiveWithinArg: Schema.String;
export declare const invalid: (what: string) => ErisError;
type HttpFailure = RateLimitedError | Exclude<Parameters<typeof ErisError.fromHttpError>[0], RateLimitedError>;
/** The refusal that names a failed publish's fix. */
export declare function sendRefusal(err: HttpFailure): ErisError;
/** The message a verb asks to publish; the publish screens it before anything is sent. */
export interface ChannelPublish {
    readonly to: string;
    readonly kind: string;
    readonly delivery: string;
    readonly body: string;
    readonly replyTo?: string | undefined;
    readonly id?: string | undefined;
    /** Deliver only to sessions active within this many seconds. */
    readonly activeWithinSeconds?: number | undefined;
}
/** The slice of the verb context a publish reads: the env for the login, stderr for the warning. */
export type PublishCtx = Pick<VerbContext, "env" | "stderr">;
/** The slice of the verb context a publish prints through. */
export interface PublishOut {
    readonly isJson: boolean;
    readonly stdout: (text: string) => void;
}
/**
 * Publish one channel message.
 *
 * @pragma:calls
 *   calls: srn:entrypoint:olympus-gateway/bus
 *   gated_by: srn:contract:olympus/object/token
 */
export declare const publishChannel: (ctx: PublishCtx, out: PublishOut, msg: ChannelPublish) => Effect.Effect<{
    c_seq: number;
    delivered: number;
}, ErisError, never>;
export {};
