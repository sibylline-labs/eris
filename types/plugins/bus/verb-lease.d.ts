/**
 * verb-lease.ts — `eris bus lease --subscribe <patterns> [--publish <patterns>] [--caller <session>]
 * [--ttl <seconds>]`: mint one `obl_` sandbox lease for your org's bus
 * (`POST /v1/bus/leases`), scoped to the subjects it may subscribe to and publish on. It
 * authenticates with the `eris login` bearer and needs no daemon, session or `bus.sock`.
 *
 * stdout is the lease alone (the only time its plaintext exists: the hub stores a hash), or with
 * `--output json` one object with `lease_id`, `lease` and `expires_at`; the lease id and expiry go to
 * stderr as an INFO line. The patterns are sent exactly as typed once they decode under the vendored
 * `bus-channel@1` grammar: the gateway and the hub, not this client, hold a lease to its issuer's grant.
 */
import * as Effect from "effect/Effect";
import { ErisError, RateLimitedError } from "@sibylline-labs/hera/cli";
import type { VerbContext } from "../../src/cli/gateway";
type HttpFailure = RateLimitedError | Exclude<Parameters<typeof ErisError.fromHttpError>[0], RateLimitedError>;
/** The refusal that names a failed mint's fix. */
export declare function leaseRefusal(err: HttpFailure): ErisError;
/**
 * Mint one lease on the `eris login` bearer (`POST /v1/bus/leases`): the minted lease, its id and
 * expiry, and the gateway origin it was minted against (the only origin it may be
 * sent to).
 *
 * @pragma:calls
 *   calls: srn:entrypoint:olympus-gateway/bus
 *   gated_by: srn:contract:olympus/object/token
 */
export declare const mintLease: (env: Readonly<Record<string, string | undefined>>, home: string, input: {
    readonly can_subscribe: readonly string[];
    readonly can_publish: readonly string[];
    readonly mode?: "sandbox" | "member_session" | undefined;
    readonly caller_session?: string | null | undefined;
    readonly ttl_seconds?: number | undefined;
}) => Effect.Effect<{
    url: string;
    lease_id: string;
    lease: string;
    expires_at: string;
}, ErisError, never>;
export declare function runBusLease(args: string[], ctx: VerbContext): Promise<number>;
export {};
