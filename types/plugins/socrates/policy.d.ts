/**
 * policy.ts — the policy `eris socrates classify` and `submit` score under:
 * the org's policy, cached from the endpoint, merged with the stricter-only
 * layer the repo's nearest `eris.yaml` sets under `socrates.policy`.
 *
 * Invariants:
 *   - The repo layer is the contract's `SocratesRepoPolicy`: it turns a hard
 *     gate on, raises the threshold, pins auto-resolve off, and nothing else.
 *     Any other key under `socrates` or `socrates.policy` is refused, never
 *     dropped (`socrates-repo-policy-invalid`, naming the file).
 *   - A layer that would loosen the org policy is refused, never clamped
 *     (`mergeRepoPolicy`; `socrates-repo-policy-looser`).
 *   - The org policy is the cache's only when the cache was fetched for the
 *     rubric scoring; else the rubric's defaults. A cache that cannot be read
 *     or decoded is absent: reading it never fails a verb.
 *   - The cache is written whole (a temp file renamed over it), only from a
 *     reply decoded through the contract's `SocratesPolicyResponse`.
 *   - A stamp carries a policy hash at most `POLICY_CACHE_TTL_MS` old: a cache
 *     fetched longer ago (or in the future) is fetched again before it is read
 *     (`readFreshPolicy`). Scoring locally (`classify`) reads whatever is cached.
 */
import { type RubricDefinition, type ScoringPolicy } from "../../packages/socrates-core/src/index";
import * as Schema from "effect/Schema";
import { type VerbContext } from "../../src/cli/plugin";
import { type SocratesDeps, type SocratesEndpoint } from "./client";
import { SocratesRepoPolicy } from "./socrates-contract.v1";
/** How long a cached policy is stamped as it stands; older is fetched again first. */
export declare const POLICY_CACHE_TTL_MS: number;
/** What `~/.eris/socrates-policy.json` holds: the endpoint's policy answer and when it was fetched. */
export declare const PolicyCache: Schema.Struct<{
    readonly fetched_at: Schema.String;
    readonly rubric_version: Schema.String;
    readonly policy_hash: Schema.String;
    readonly policy: Schema.Struct<{
        readonly gates: Schema.$Record<Schema.String, Schema.Struct<{
            readonly enabled: Schema.Boolean;
            readonly weight: Schema.Finite;
        }>>;
        readonly threshold: Schema.Finite;
        readonly verbosity: Schema.Literals<readonly ["spine", "load_bearing", "considered", "chatty", "everything"]>;
        readonly escalation: Schema.Literals<readonly ["off", "evidence", "connected_repos"]>;
        readonly auto_resolve: Schema.Boolean;
        readonly reporting: Schema.Literals<readonly ["pulse", "epic_comment", "none"]>;
    }>;
    readonly contract_version: Schema.Literals<readonly ["1.0.0", "1.1.0"]>;
}>;
export type PolicyCache = typeof PolicyCache.Type;
/** The repo layer and the file it came from. */
export interface RepoLayer {
    readonly path: string;
    readonly policy: SocratesRepoPolicy;
}
/** The policy a verb scores under, and what it was made of. */
export interface LocalPolicy {
    readonly policy: ScoringPolicy;
    /** The org policy's hash when the cache's rubric is the one scoring; null for the rubric's defaults. */
    readonly policy_hash: string | null;
    readonly repo_policy: SocratesRepoPolicy | null;
}
export declare function policyCachePath(ctx: VerbContext, deps: SocratesDeps): string;
/** The nearest `eris.yaml`'s `socrates.policy`, or undefined when it sets none. */
export declare function readRepoPolicy(ctx: VerbContext, cwd: string): Promise<RepoLayer | undefined>;
/** The cached org policy, or undefined when the file is missing, unreadable or not a cache. */
export declare function readPolicyCache(ctx: VerbContext, deps: SocratesDeps): Promise<PolicyCache | undefined>;
/** A fetched policy, and the hash the cache held before it replaced it (absent when it held none). */
export interface RefreshedPolicy {
    readonly cache: PolicyCache;
    readonly previous_hash: string | undefined;
}
/** GET the org's current policy and cache it; the endpoint's refusals fail as every socrates call does. */
export declare function refreshPolicy(ctx: VerbContext, deps: SocratesDeps, endpoint: SocratesEndpoint): Promise<RefreshedPolicy>;
/** The cached policy when it was fetched within `POLICY_CACHE_TTL_MS`, else the endpoint's current one (cached). */
export declare function readFreshPolicy(ctx: VerbContext, deps: SocratesDeps, endpoint: SocratesEndpoint): Promise<PolicyCache>;
/**
 * `refreshPolicy` after the candidate is already sent: a failure must not fail
 * the submit, so its block is dropped and the stale cache removed (the next
 * stamped submit fetches the policy first). False when the refresh failed.
 */
export declare function refreshPolicyAfterSubmit(ctx: VerbContext, deps: SocratesDeps, endpoint: SocratesEndpoint): Promise<boolean>;
/** The org policy (cached, or the rubric's defaults) with the repo layer merged in; a looser layer fails. */
export declare function localPolicy(ctx: VerbContext, rubric: RubricDefinition, cache: PolicyCache | undefined, repo: RepoLayer | undefined): LocalPolicy;
/**
 * The hash the server gives `rubric`'s default policy when the org chose no Canon doc: sha256 of the
 * canonical `{rubric_version, policy}`. Stamped when the cached org policy belongs to another
 * rubric, so the server's rubric-keyed resolve agrees instead of reclassifying every submit.
 */
export declare function defaultPolicyHash(rubric: RubricDefinition): string;
/** The hash a stamp for `rubric` carries: the cached policy's when it belongs to `rubric`, else the rubric's own default. */
export declare function stampedPolicyHash(rubric: RubricDefinition, cache: PolicyCache | undefined): string;
/** One line naming the policy a verdict was scored under. */
export declare function policyLine(p: Pick<LocalPolicy, "policy_hash" | "repo_policy">): string;
