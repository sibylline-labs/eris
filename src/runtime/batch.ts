/**
 * batch.ts — how many tasks a batch runs at once, how long each may take, and the bounded fan-out.
 *
 * `ERIS_BATCH_CONCURRENCY` caps how many tasks run at once and `ERIS_BATCH_TIMEOUT` (seconds) bounds
 * each one. An unset, non-numeric, zero or negative value clamps to the default and never disables the
 * bound: a typo in an env var must not turn a large batch into an unbounded fan-out.
 *
 * This module is on the start-up path (the plugin SDK re-exports it), so Hera loads on the first batch.
 */

/** A positive whole number, or `fallback` for anything else (a sign, a decimal point, an empty value). */
function positive(raw: string | undefined, fallback: number): number {
  const n = raw !== undefined && /^[0-9]+$/.test(raw) ? Number(raw) : 0;
  return n > 0 ? n : fallback;
}

/** `ERIS_BATCH_CONCURRENCY`: 8 when unset or invalid. */
// lift-candidate: positive-int-env — a whole-number env value that clamps to its default
export const resolveConcurrency = (raw: string | undefined): number => positive(raw, 8);

/** `ERIS_BATCH_TIMEOUT`, whole seconds, in milliseconds: 60 s when unset or invalid. */
// lift-candidate: positive-int-env — the same clamp, seconds to milliseconds
export const resolveDeadlineMs = (raw: string | undefined): number => positive(raw, 60) * 1000;

/**
 * Run `worker` over `items`, at most `concurrency` in flight, results in input order. A worker that
 * rejects rejects the whole batch with its own error, and no further item starts; a caller that wants
 * per-item outcomes puts them in `R`.
 */
// lift-candidate: promise-pool — forEachBounded for a Promise worker, behind an entry light enough for a start-up path
export async function runPool<T, R>(items: readonly T[], concurrency: number, worker: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const [Effect, { forEachBounded }] = await Promise.all([import("effect/Effect"), import("@sibylline-labs/hera/cli/runtime")]);
  const each = (item: T, index: number) => Effect.tryPromise({ try: () => worker(item, index), catch: (err) => err });
  return Effect.runPromise(forEachBounded(items, each, { concurrency, maxConcurrency: concurrency }));
}
