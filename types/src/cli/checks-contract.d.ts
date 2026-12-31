/**
 * checks-contract.ts — `checks/v1`, the wire shapes of `/v1/checks/*`: what one check run sends, and
 * the summary read back.
 *
 * Invariants:
 *  - A run is metadata only. A finding is a kebab-case slug and a count, so neither a message, a path
 *    nor a diff fits in one. The server refuses a body with any other key.
 *  - Every bound here is the server's own; a run outside one is never sent.
 */
import * as Schema from "effect/Schema";
export declare const CHECK_RUNS_PATH = "/v1/checks/runs";
export declare const CHECKS_SUMMARY_PATH = "/v1/checks/summary";
/** The most distinct slugs one run counts, and the largest count. */
export declare const CHECK_SLUGS_MAX = 64;
export declare const CHECK_COUNT_MAX = 1000000;
/** How long a run is kept, and so the widest window a summary covers. */
export declare const CHECK_DAYS_MAX = 90;
export declare const CHECK_DURATION_MAX_MS = 86400000;
export declare const CheckTool: Schema.String;
export declare const CheckRepo: Schema.String;
export declare const CheckSlug: Schema.String;
export declare const CheckVerdict: Schema.Literals<readonly ["pass", "fail"]>;
export type CheckVerdict = typeof CheckVerdict.Type;
export declare const CheckSource: Schema.Literals<readonly ["ci", "local-agent", "local-human"]>;
export type CheckSource = typeof CheckSource.Type;
/** The body of `POST /v1/checks/runs`. */
export declare const CheckRunSubmission: Schema.Struct<{
    readonly tool: Schema.String;
    readonly verdict: Schema.Literals<readonly ["pass", "fail"]>;
    readonly source: Schema.Literals<readonly ["ci", "local-agent", "local-human"]>;
    readonly repo: Schema.String;
    readonly ref: Schema.String;
    readonly commit_sha: Schema.optionalKey<Schema.String>;
    readonly duration_ms: Schema.Int;
    readonly finding_counts: Schema.$Record<Schema.String, Schema.Int>;
    readonly total_findings: Schema.Int;
}>;
export type CheckRunSubmission = typeof CheckRunSubmission.Type;
/** The reply of `GET /v1/checks/summary`. Each breakdown is largest first. */
export declare const ChecksSummary: Schema.Struct<{
    readonly contract: Schema.Literal<"checks/v1">;
    readonly days: Schema.Int;
    /** `pass_rate` is null when the window holds no run. */
    readonly totals: Schema.Struct<{
        readonly pass_rate: Schema.NullOr<Schema.Number>;
        readonly runs: Schema.Int;
        readonly passed: Schema.Int;
        readonly failed: Schema.Int;
    }>;
    readonly by_tool: Schema.$Array<Schema.Struct<{
        readonly runs: Schema.Int;
        readonly passed: Schema.Int;
        readonly failed: Schema.Int;
        readonly tool: Schema.String;
    }>>;
    readonly by_source: Schema.$Array<Schema.Struct<{
        readonly runs: Schema.Int;
        readonly passed: Schema.Int;
        readonly failed: Schema.Int;
        readonly source: Schema.Literals<readonly ["ci", "local-agent", "local-human"]>;
    }>>;
    /** Over failing runs alone: how many carried the slug, and how many findings they counted for it. */
    readonly top_slugs: Schema.$Array<Schema.Struct<{
        readonly slug: Schema.String;
        readonly runs: Schema.Int;
        readonly findings: Schema.Int;
    }>>;
    /** A catch: a failing run that carried the slug, then a pass of the same check on the same repo and ref within a day. */
    readonly catches: Schema.Struct<{
        readonly total: Schema.Int;
        readonly by_slug: Schema.$Array<Schema.Struct<{
            readonly slug: Schema.String;
            readonly catches: Schema.Int;
        }>>;
    }>;
}>;
export type ChecksSummary = typeof ChecksSummary.Type;
