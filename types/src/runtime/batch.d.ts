/**
 * batch.ts — how many tasks a batch runs at once, how long each may take, and the bounded fan-out.
 *
 * `ERIS_BATCH_CONCURRENCY` caps how many tasks run at once and `ERIS_BATCH_TIMEOUT` (seconds) bounds
 * each one. An unset, non-numeric, zero or negative value clamps to the default and never disables the
 * bound: a typo in an env var must not turn a large batch into an unbounded fan-out.
 *
 * This module is on the start-up path (the plugin SDK re-exports it), so Hera loads on the first batch.
 */
/** `ERIS_BATCH_CONCURRENCY`: 8 when unset or invalid. */
export declare const resolveConcurrency: (raw: string | undefined) => number;
/** `ERIS_BATCH_TIMEOUT`, whole seconds, in milliseconds: 60 s when unset or invalid. */
export declare const resolveDeadlineMs: (raw: string | undefined) => number;
/**
 * Run `worker` over `items`, at most `concurrency` in flight, results in input order. A worker that
 * rejects rejects the whole batch with its own error, and no further item starts; a caller that wants
 * per-item outcomes puts them in `R`.
 */
export declare function runPool<T, R>(items: readonly T[], concurrency: number, worker: (item: T, index: number) => Promise<R>): Promise<R[]>;
