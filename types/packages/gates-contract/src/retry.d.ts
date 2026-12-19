/**
 * retry.ts — the one bounded retry of a rate-limited gateway call, shared by every verb that reaches
 * the gates client (docs/dev/GATES-CLIENT.md: the client tries each call once; a retry is the verb's).
 *
 * Only a failure carrying `retryAfterMs` (an HTTP 429, shed before the route ran) is retried, so a call
 * that reached the route is never doubled. Pass only calls that are safe to repeat: a read, or a write
 * keyed by an id the caller chose, which the gateway dedupes on.
 */
import type { Outcome } from "./failure";
export interface RetryOpts {
    /** Fallback waits (ms) per retry when the reply names no `Retry-After`; the length is the retry bound. */
    readonly delaysMs: ReadonlyArray<number>;
    /** Upper bound (ms) on any single wait before jitter. */
    readonly maxWaitMs: number;
    /** How a wait is slept (tests pass one that returns at once). */
    readonly sleep: (ms: number) => Promise<void>;
    /** A source of numbers in [0, 1) for the jitter. */
    readonly jitter: () => number;
    /** Told of each retry before it sleeps: the unjittered wait and the 1-based attempt. */
    readonly onRetry?: ((waitMs: number, attempt: number) => void) | undefined;
}
/** Run `op`, retrying a rate-limited failure up to `delaysMs.length` times; any other failure, or the last, is returned as it is. */
export declare function retryRateLimited<A>(op: () => Promise<Outcome<A>>, o: RetryOpts): Promise<Outcome<A>>;
