/**
 * ci-verb.ts — `eris gate ci`: the one required check a repo's CI runs on a pull request. The routing
 * and its pure parts are ci.ts; this file wires the I/O.
 *
 * It reads the `pull_request` event (`--event`, default `$GITHUB_EVENT_PATH`), the hosted policy that
 * governs the PR's issue and repo (`fetchResolvedPolicy`) and the org's settings on the `eris login` bearer (`ERIS_YAKS_TOKEN` + `ERIS_YAKS_URL` on a runner), and decides
 * under the live hosted posture: a locally pulled tree is never read. One endpoint is built per run, on
 * `getOnlyFetch`, and every gateway call goes through it, so the verb writes nothing: an `off` gate
 * prints `skipped` (`CheckInput.readOnly`), never a receipt. A refused non-GET is held and stops the
 * verb with `gate-ci-write-refused`, before any failure the client made of it.
 *
 * Each leg runs and prints `@ci\t<leg>\t<pass|fail|skipped>` after its rows; the verb then fails with
 * the first failing leg's failure, so one run names every gap.
 */
import { type GatesEndpoint } from "../../packages/gates-contract/src/index";
import { type VerbContext } from "../../src/cli/plugin";
import { type GateDefaults } from "./index";
import { type StoreOptions } from "./store";
/** What the verb takes from the caller in a test; the process's own when absent. */
export interface CiDeps {
    readonly home?: string;
    readonly cwd?: string;
    readonly fetch?: typeof globalThis.fetch;
    readonly now?: () => Date;
    readonly sleep?: (ms: number) => Promise<void>;
    readonly jitter?: () => number;
}
/**
 * The gates endpoint on the directory's login, its fetch GET-only, and `held`, which stops with
 * `gate-ci-write-refused` once any request was refused. The client reads a refused request as
 * unreachable, so `held` runs after every call and before any client failure is reported.
 */
export declare function getOnlyEndpoint(o: Omit<StoreOptions, "fetch" | "policySha" | "onStale"> & {
    readonly fetch?: typeof globalThis.fetch | undefined;
}): Promise<{
    readonly ep: GatesEndpoint;
    readonly held: () => void;
}>;
/** `eris gate ci`. */
export declare function runCi(args: string[], ctx: VerbContext, defaults?: GateDefaults, deps?: CiDeps): Promise<number>;
