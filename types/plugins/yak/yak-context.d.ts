/**
 * yak-context.ts — best-effort provenance gather for `eris yak`.
 *
 * Produces a `YakProvenance` record (`@sibylline-labs/yak-contract`) — six
 * optional categories, each a permissive record:
 * `execution`, `harness`, `device`, `process`, `repo`, `git`. NEVER a gate,
 * NEVER a delay a caller should notice: every individual probe is wrapped so
 * one failure drops exactly that key, and the WHOLE gather is time-capped so
 * a slow filesystem or a hung `git` cannot make `eris yak` itself hang.
 *
 * Explicitly OUT of this module, because a provenance probe must never spawn
 * work it cannot bound or reap, or prompt the user:
 *
 *   - no cloud CLI, no keychain read
 *   - no config merge (no root/leaf deep-merge, excludes or overrides) —
 *     `repo.service` below is a raw single-file peek at the nearest
 *     `eris.yaml`
 *   - no unbounded fan-out — exactly five bounded, individually-reaped `git`
 *     subprocesses (`gatherGit`), run in parallel, each capped at
 *     `GIT_PROBE_TIMEOUT_MS`
 *
 * `provenance` is redacted too: an origin URL can carry a token. That
 * redaction pass is `packages/outbound-scan/src/redact.ts`, applied by the submission
 * core (`yak-submit.ts`), which is where the whole payload — `summary`, `body`,
 * `evidence`, AND this provenance record — gets one redaction pass before
 * key derivation. This module only gathers; it does not redact.
 */
import type { YakProvenance } from "../../packages/yak-contract/src/index";
import { type Runner } from "./yak-identity";
export type ProvenanceOptions = {
    env?: Record<string, string | undefined>;
    cwd?: string;
    pid?: number;
    ppid?: number;
    run?: Runner;
};
/**
 * Gather best-effort provenance. Never throws, never exceeds
 * `OVERALL_GATHER_TIMEOUT_MS` in wall time regardless of how slow any single
 * probe is, and every category it returns has at least one key (an empty
 * category is omitted rather than emitted as `{}`: absent means nothing was
 * measured, so an empty object would claim a measurement that never happened).
 */
export declare function gatherProvenance(opts?: ProvenanceOptions): Promise<YakProvenance>;
