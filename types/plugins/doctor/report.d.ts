/**
 * report.ts — the `eris doctor` payload (`eris.doctor` v1) and its JSON and
 * plain-text renderings.
 */
import * as Schema from "effect/Schema";
import type { Check, Finding, OrgFacts, OrgRef } from "./checks";
import type { UsageDigest } from "./usage";
export interface Outcome {
    readonly check: Check;
    readonly org: OrgFacts | null;
    readonly finding: Finding;
}
export interface AppliedRepair {
    readonly before: Outcome;
    readonly after: Outcome;
    readonly error: string | null;
}
export declare const DoctorReport: Schema.Struct<{
    readonly schema: Schema.Literal<"eris.doctor">;
    readonly version: Schema.Literal<1>;
    readonly orgs: Schema.$Array<Schema.Struct<{
        readonly id: import("@sibylline-labs/hera/schema").BrandedIdSchema<"OrgId">;
        readonly default: Schema.Boolean;
    }>>;
    readonly checks: Schema.$Array<Schema.Struct<{
        readonly id: Schema.String;
        readonly surface: Schema.String;
        readonly scope: Schema.Literals<readonly ["usage", "machine", "org", "repo"]>;
        readonly org: Schema.NullOr<import("@sibylline-labs/hera/schema").BrandedIdSchema<"OrgId">>;
        readonly status: Schema.Literals<readonly ["pass", "warn", "fail"]>;
        readonly summary: Schema.String;
        readonly evidence: Schema.$Array<Schema.String>;
        readonly fix: Schema.optionalKey<Schema.String>;
        readonly needs_input: Schema.optionalKey<Schema.Struct<{
            readonly action: Schema.String;
            readonly link: Schema.optionalKey<Schema.String>;
        }>>;
    }>>;
    readonly summary: Schema.Struct<{
        readonly pass: Schema.Number;
        readonly warn: Schema.Number;
        readonly fail: Schema.Number;
    }>;
    readonly usage: Schema.optionalKey<Schema.Struct<{
        readonly days: Schema.Number;
        readonly project_filter: Schema.NullOr<Schema.String>;
        readonly sessions_scanned: Schema.Number;
        readonly total_turns: Schema.Number;
        readonly total_human_prompts: Schema.Number;
        readonly total_quota_units: Schema.Number;
        readonly heavy_share_pct: Schema.Number;
        readonly heavy_routine_turns: Schema.Number;
        readonly fast_turns: Schema.Number;
        readonly marathon_sessions: Schema.Number;
        readonly marathon_share_pct: Schema.Number;
        readonly total_compactions: Schema.Number;
        readonly cold_cache_writes: Schema.Number;
        readonly cold_cache_share_pct: Schema.Number;
        readonly median_baseline_context: Schema.Number;
        readonly oversized_tool_results: Schema.Number;
        readonly tool_errors: Schema.Number;
        readonly tool_results: Schema.Number;
        readonly thrash_sessions: Schema.Number;
        readonly correction_prompts: Schema.Number;
        readonly remote_control_sessions: Schema.Number;
        readonly settings: Schema.Struct<{
            readonly path: Schema.String;
            readonly exists: Schema.Boolean;
            readonly default_model: Schema.NullOr<Schema.String>;
            readonly effort_level: Schema.NullOr<Schema.String>;
            readonly always_thinking: Schema.Boolean;
            readonly mcp_server_count: Schema.Number;
            readonly mcp_sources: Schema.$Array<Schema.String>;
            readonly has_session_guard_hook: Schema.Boolean;
        }>;
        readonly models: Schema.$Array<Schema.Struct<{
            readonly model: Schema.String;
            readonly tier: Schema.Literals<readonly ["heavy", "balanced", "light", "other"]>;
            readonly turns: Schema.Number;
            readonly quota_units: Schema.Number;
            readonly share_pct: Schema.Number;
            readonly fast_turns: Schema.Number;
            readonly thinking_tokens: Schema.Number;
        }>>;
        readonly top_sessions: Schema.$Array<Schema.Struct<{
            readonly session_id: Schema.String;
            readonly project: Schema.String;
            readonly project_path: Schema.NullOr<Schema.String>;
            readonly turns: Schema.Number;
            readonly human_prompts: Schema.Number;
            readonly quota_units: Schema.Number;
            readonly share_pct: Schema.Number;
            readonly peak_context: Schema.Number;
            readonly baseline_context: Schema.Number;
            readonly compactions: Schema.Number;
            readonly cold_cache_writes: Schema.Number;
            readonly heavy_turns: Schema.Number;
            readonly fast_turns: Schema.Number;
            readonly oversized_tool_results: Schema.Number;
            readonly tool_errors: Schema.Number;
            readonly tool_results: Schema.Number;
            readonly max_same_file_edits: Schema.Number;
            readonly thrashed_file: Schema.NullOr<Schema.String>;
            readonly correction_prompts: Schema.Number;
            readonly remote_control: Schema.Boolean;
            readonly models: Schema.$Array<Schema.String>;
            readonly sample_prompts: Schema.$Array<Schema.String>;
        }>>;
        readonly top_projects: Schema.$Array<Schema.Struct<{
            readonly name: Schema.String;
            readonly path: Schema.NullOr<Schema.String>;
            readonly sessions: Schema.Number;
            readonly quota_share_pct: Schema.Number;
            readonly has_claude_md: Schema.Boolean;
            readonly claude_md_lines: Schema.Number;
            readonly has_git: Schema.Boolean;
            readonly has_linter: Schema.Boolean;
            readonly has_typecheck: Schema.Boolean;
            readonly has_verify_script: Schema.Boolean;
            readonly largest_source_file: Schema.NullOr<Schema.String>;
            readonly largest_source_lines: Schema.Number;
        }>>;
    }>>;
    readonly fix: Schema.optionalKey<Schema.Struct<{
        readonly plan: Schema.$Array<Schema.Struct<{
            readonly id: Schema.String;
            readonly org: Schema.NullOr<import("@sibylline-labs/hera/schema").BrandedIdSchema<"OrgId">>;
            readonly repair: Schema.String;
        }>>;
        readonly applied: Schema.$Array<Schema.Struct<{
            readonly id: Schema.String;
            readonly org: Schema.NullOr<import("@sibylline-labs/hera/schema").BrandedIdSchema<"OrgId">>;
            readonly before: Schema.Literals<readonly ["pass", "warn", "fail"]>;
            readonly after: Schema.Literals<readonly ["pass", "warn", "fail"]>;
            readonly error: Schema.optionalKey<Schema.String>;
        }>>;
    }>>;
}>;
export type DoctorReport = typeof DoctorReport.Type;
export declare function buildReport(orgs: readonly OrgRef[], outcomes: readonly Outcome[], usage?: UsageDigest, fix?: {
    readonly plan: readonly Outcome[];
    readonly applied: readonly AppliedRepair[];
}): DoctorReport;
export declare const renderJson: (r: DoctorReport) => string;
/** Plain-text report: compact usage header, one line per check, evidence/fix indented, and summary counts. */
export declare function renderText(r: DoctorReport): string;
