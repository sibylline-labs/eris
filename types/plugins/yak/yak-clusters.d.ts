/**
 * yak-clusters.ts — `eris yak clusters` and `eris yak show`: the caller's org's
 * most-reported recent yak clusters, and one cluster or observation read in
 * full. Loaded only when one of them dispatches (the manifest is ./index.ts).
 *
 * The gateway answers `GET /v1/yaks/clusters?days=&limit=`, `GET
 * /v1/yaks/clusters/:id` and `GET /v1/yaks/observations/:id?detail=1` for any
 * authenticated bearer. `days` is 7 or 30 and `limit` 1..50: the server
 * refuses anything else with 400, so this refuses it first.
 *
 * Invariants:
 *   - The request goes only to the url and bearer `resolveEndpoint` returns
 *     for the directory's selected org, never to a url built here.
 *   - Every body is parsed against a schema that drops unknown keys, so a
 *     field the server adds is not re-printed in either rendering.
 *   - Fields the server omits when empty (a cluster's issue, a link's close time, an observation's error) are optional here and never defaulted. A summary, body or error is the reporter's text but arrives as data: it
 *     is printed with control characters removed (one line in a table).
 *   - `--min-sightings <n>` keeps the clusters whose `recent_count` is at least
 *     n; the server has no such parameter, so it filters after the read.
 *   - Every failure is the failure block on stderr, nothing on stdout, exit 1.
 */
import { type VerbContext } from "../../src/cli/plugin";
import { type AdminDeps } from "./yak-admin";
import type { ApplyHook, HookOutcome } from "./extension";
import plugin from "./index";
export type YakClustersSlug = "yak-clusters-invalid" | "yak-clusters-unavailable";
export type YakShowSlug = "yak-show-missing-id" | "yak-show-not-found" | "yak-show-unavailable";
export interface ClustersDeps extends AdminDeps {
    /** The rows to parse with, when an extension added to them. */
    rows?: typeof plugin.rows;
    /** The extension's hooks, bound to the flags this command line gave. */
    bind?: (flags: Readonly<Record<string, unknown>>) => Promise<HookOutcome<ApplyHook>>;
}
export declare function runClusters(args: string[], ctx: VerbContext, deps?: ClustersDeps): Promise<number>;
/** `eris yak metrics`: `GET /v1/yaks/metrics?days=` as the gateway answers it. */
export declare function runMetrics(args: string[], ctx: VerbContext, deps?: AdminDeps): Promise<number>;
export declare function runShow(args: string[], ctx: VerbContext, deps?: AdminDeps): Promise<number>;
