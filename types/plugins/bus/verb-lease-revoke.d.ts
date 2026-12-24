/**
 * verb-lease-revoke.ts — `eris bus lease revoke <lease id>`: end one sandbox lease before it
 * expires (`DELETE /v1/bus/leases/<id>`). It authenticates with the `eris login` bearer and needs no
 * daemon, session or `bus.sock`. The gateway lets only the lease's issuer or an org admin revoke it.
 *
 * stdout is `<lease id>\t<closed>` (the sockets the revoke closed), or with `--output json` one
 * object with `lease_id` and `closed`; diagnostics go to stderr.
 */
import { ErisError, RateLimitedError } from "@sibylline-labs/hera/cli";
import type { VerbContext } from "../../src/cli/gateway";
/** The request URL that revokes `id` under a login URL. */
export declare function revokeUrl(url: string, id: string): string;
type HttpFailure = RateLimitedError | Exclude<Parameters<typeof ErisError.fromHttpError>[0], RateLimitedError>;
/** The refusal that names a failed revoke's fix. */
export declare function revokeRefusal(err: HttpFailure): ErisError;
/**
 * End one lease.
 *
 * @pragma:calls
 *   calls: srn:entrypoint:olympus-gateway/bus
 *   gated_by: srn:contract:olympus/object/token
 */
export declare function runBusLeaseRevoke(args: string[], ctx: VerbContext): Promise<number>;
export {};
