/**
 * store.ts — how the gate verbs reach the gates store: the gates client's endpoint on the `eris login`
 * bearer of the org this directory acts as.
 *
 * The client tries each call once and returns a 429 as a failure carrying `retryAfterMs`. Only calls
 * that are safe to repeat go through the client's `retryRateLimited` (eris/gates-contract): a receipt
 * listing, and a receipt write keyed by a comment id the caller chose, which the gateway dedupes on. An
 * asset upload is never retried (the store keeps every upload as a new asset).
 */
import { type GatesEndpoint } from "../../packages/gates-contract/src/index";
export interface StoreOptions {
    readonly home: string;
    readonly env: Record<string, string | undefined>;
    readonly cwd: string;
    readonly fetch?: typeof globalThis.fetch | undefined;
    readonly policySha?: string | undefined;
    readonly onStale?: ((liveSha: string | null) => void) | undefined;
}
/** The gates endpoint on the directory's `eris login` bearer; no login stops with `eris-login-required`. */
export declare function storeEndpoint(o: StoreOptions): Promise<GatesEndpoint>;
