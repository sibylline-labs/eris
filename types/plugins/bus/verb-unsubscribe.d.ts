/**
 * verb-unsubscribe.ts — `eris bus unsubscribe <machine> [--member <id>]`: ask the hub to delete
 * a machine's subscriber row and close its sockets (`DELETE /v1/bus/machines/<machine>[?member=<id>]`).
 * It authenticates with the `eris login` bearer and needs no daemon, session or `bus.sock`.
 *
 * stdout is `<machine>\t<removed|not_found>\t<closed>`, or with `--output json` one object with the
 * same three fields; diagnostics go to stderr.
 */
import { ErisError, RateLimitedError } from "@sibylline-labs/hera/cli";
import type { VerbContext } from "../../src/cli/gateway";
/** The request path and query for `machine` (and `member`) under a login URL. */
export declare function unsubscribeUrl(url: string, machine: string, member?: string): string;
type HttpFailure = RateLimitedError | Exclude<Parameters<typeof ErisError.fromHttpError>[0], RateLimitedError>;
/** The refusal that names a failed unsubscribe's fix. */
export declare function unsubscribeRefusal(err: HttpFailure): ErisError;
/**
 * Remove a machine's subscriber row.
 *
 * @pragma:calls
 *   calls: srn:entrypoint:olympus-gateway/bus
 *   gated_by: srn:contract:olympus/object/token
 */
export declare function runBusUnsubscribe(args: string[], ctx: VerbContext): Promise<number>;
export {};
