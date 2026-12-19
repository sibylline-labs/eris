/**
 * report.ts — the `eris doctor` payload (`eris.doctor` v1) and its JSON and
 * plain-text renderings.
 */

import * as Schema from "effect/Schema";
import { HeraSchema } from "@sibylline-labs/hera/core";
import type { Check, Finding, OrgFacts, OrgRef, Status } from "./checks";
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

const StatusSchema = Schema.Literals(["pass", "warn", "fail"]);

const ReportCheck = Schema.Struct({
  id: Schema.String,
  surface: Schema.String,
  scope: Schema.Literals(["usage", "machine", "org", "repo"]),
  org: Schema.NullOr(HeraSchema.OrgId),
  status: StatusSchema,
  summary: Schema.String,
  evidence: Schema.Array(Schema.String),
  fix: Schema.optionalKey(Schema.String),
  needs_input: Schema.optionalKey(Schema.Struct({ action: Schema.String, link: Schema.optionalKey(Schema.String) })),
});

const FixSection = Schema.Struct({
  plan: Schema.Array(Schema.Struct({ id: Schema.String, org: Schema.NullOr(HeraSchema.OrgId), repair: Schema.String })),
  applied: Schema.Array(
    Schema.Struct({ id: Schema.String, org: Schema.NullOr(HeraSchema.OrgId), before: StatusSchema, after: StatusSchema, error: Schema.optionalKey(Schema.String) }),
  ),
});

const ModelBucketSchema = Schema.Struct({
  model: Schema.String,
  tier: Schema.Literals(["heavy", "balanced", "light", "other"]),
  turns: Schema.Number,
  quota_units: Schema.Number,
  share_pct: Schema.Number,
  fast_turns: Schema.Number,
  thinking_tokens: Schema.Number,
});

const SessionSummarySchema = Schema.Struct({
  session_id: Schema.String,
  project: Schema.String,
  project_path: Schema.NullOr(Schema.String),
  turns: Schema.Number,
  human_prompts: Schema.Number,
  quota_units: Schema.Number,
  share_pct: Schema.Number,
  peak_context: Schema.Number,
  baseline_context: Schema.Number,
  compactions: Schema.Number,
  cold_cache_writes: Schema.Number,
  heavy_turns: Schema.Number,
  fast_turns: Schema.Number,
  oversized_tool_results: Schema.Number,
  tool_errors: Schema.Number,
  tool_results: Schema.Number,
  max_same_file_edits: Schema.Number,
  thrashed_file: Schema.NullOr(Schema.String),
  correction_prompts: Schema.Number,
  remote_control: Schema.Boolean,
  models: Schema.Array(Schema.String),
  sample_prompts: Schema.Array(Schema.String),
});

const ProjectScaffoldSchema = Schema.Struct({
  name: Schema.String,
  path: Schema.NullOr(Schema.String),
  sessions: Schema.Number,
  quota_share_pct: Schema.Number,
  has_claude_md: Schema.Boolean,
  claude_md_lines: Schema.Number,
  has_git: Schema.Boolean,
  has_linter: Schema.Boolean,
  has_typecheck: Schema.Boolean,
  has_verify_script: Schema.Boolean,
  largest_source_file: Schema.NullOr(Schema.String),
  largest_source_lines: Schema.Number,
});

const UsageSection = Schema.Struct({
  days: Schema.Number,
  project_filter: Schema.NullOr(Schema.String),
  sessions_scanned: Schema.Number,
  total_turns: Schema.Number,
  total_human_prompts: Schema.Number,
  total_quota_units: Schema.Number,
  heavy_share_pct: Schema.Number,
  heavy_routine_turns: Schema.Number,
  fast_turns: Schema.Number,
  marathon_sessions: Schema.Number,
  marathon_share_pct: Schema.Number,
  total_compactions: Schema.Number,
  cold_cache_writes: Schema.Number,
  cold_cache_share_pct: Schema.Number,
  median_baseline_context: Schema.Number,
  oversized_tool_results: Schema.Number,
  tool_errors: Schema.Number,
  tool_results: Schema.Number,
  thrash_sessions: Schema.Number,
  correction_prompts: Schema.Number,
  remote_control_sessions: Schema.Number,
  settings: Schema.Struct({
    path: Schema.String,
    exists: Schema.Boolean,
    default_model: Schema.NullOr(Schema.String),
    effort_level: Schema.NullOr(Schema.String),
    always_thinking: Schema.Boolean,
    mcp_server_count: Schema.Number,
    mcp_sources: Schema.Array(Schema.String),
    has_session_guard_hook: Schema.Boolean,
  }),
  models: Schema.Array(ModelBucketSchema),
  top_sessions: Schema.Array(SessionSummarySchema),
  top_projects: Schema.Array(ProjectScaffoldSchema),
});

export const DoctorReport = Schema.Struct({
  schema: Schema.Literal("eris.doctor"),
  version: Schema.Literal(1),
  orgs: Schema.Array(Schema.Struct({ id: HeraSchema.OrgId, default: Schema.Boolean })),
  checks: Schema.Array(ReportCheck),
  summary: Schema.Struct({ pass: Schema.Number, warn: Schema.Number, fail: Schema.Number }),
  usage: Schema.optionalKey(UsageSection),
  fix: Schema.optionalKey(FixSection),
});

export type DoctorReport = typeof DoctorReport.Type;
type ReportCheck = typeof ReportCheck.Type;

function encodeUsage(u: UsageDigest): typeof UsageSection.Type {
  return {
    days: u.days,
    project_filter: u.projectFilter,
    sessions_scanned: u.sessionsScanned,
    total_turns: u.totalTurns,
    total_human_prompts: u.totalHumanPrompts,
    total_quota_units: u.totalQuotaUnits,
    heavy_share_pct: u.heavySharePct,
    heavy_routine_turns: u.heavyRoutineTurns,
    fast_turns: u.fastTurns,
    marathon_sessions: u.marathonSessions,
    marathon_share_pct: u.marathonSharePct,
    total_compactions: u.totalCompactions,
    cold_cache_writes: u.coldCacheWrites,
    cold_cache_share_pct: u.coldCacheSharePct,
    median_baseline_context: u.medianBaselineContext,
    oversized_tool_results: u.oversizedToolResults,
    tool_errors: u.toolErrors,
    tool_results: u.toolResults,
    thrash_sessions: u.thrashSessions,
    correction_prompts: u.correctionPrompts,
    remote_control_sessions: u.remoteControlSessions,
    settings: {
      path: u.settings.path,
      exists: u.settings.exists,
      default_model: u.settings.defaultModel,
      effort_level: u.settings.effortLevel,
      always_thinking: u.settings.alwaysThinking,
      mcp_server_count: u.settings.mcpServerCount,
      mcp_sources: [...u.settings.mcpSources],
      has_session_guard_hook: u.settings.hasSessionGuardHook,
    },
    models: u.models.map((m) => ({
      model: m.model,
      tier: m.tier,
      turns: m.turns,
      quota_units: m.quotaUnits,
      share_pct: m.sharePct,
      fast_turns: m.fastTurns,
      thinking_tokens: m.thinkingTokens,
    })),
    top_sessions: u.topSessions.map((s) => ({
      session_id: s.sessionId,
      project: s.project,
      project_path: s.projectPath,
      turns: s.turns,
      human_prompts: s.humanPrompts,
      quota_units: s.quotaUnits,
      share_pct: s.sharePct,
      peak_context: s.peakContext,
      baseline_context: s.baselineContext,
      compactions: s.compactions,
      cold_cache_writes: s.coldCacheWrites,
      heavy_turns: s.heavyTurns,
      fast_turns: s.fastTurns,
      oversized_tool_results: s.oversizedToolResults,
      tool_errors: s.toolErrors,
      tool_results: s.toolResults,
      max_same_file_edits: s.maxSameFileEdits,
      thrashed_file: s.thrashedFile,
      correction_prompts: s.correctionPrompts,
      remote_control: s.remoteControl,
      models: [...s.models],
      sample_prompts: [...s.samplePrompts],
    })),
    top_projects: u.topProjects.map((p) => ({
      name: p.name,
      path: p.path,
      sessions: p.sessions,
      quota_share_pct: p.quotaSharePct,
      has_claude_md: p.hasClaudeMd,
      claude_md_lines: p.claudeMdLines,
      has_git: p.hasGit,
      has_linter: p.hasLinter,
      has_typecheck: p.hasTypecheck,
      has_verify_script: p.hasVerifyScript,
      largest_source_file: p.largestSourceFile,
      largest_source_lines: p.largestSourceLines,
    })),
  };
}

const checkOf = (o: Outcome): ReportCheck => ({
  id: o.check.id,
  surface: o.check.surface,
  scope: o.check.scope,
  org: o.org?.id ?? null,
  status: o.finding.status,
  summary: o.finding.summary,
  evidence: [...o.finding.evidence],
  ...(o.finding.fix !== undefined ? { fix: o.finding.fix } : {}),
  ...(o.finding.needsInput !== undefined
    ? { needs_input: { action: o.finding.needsInput.action, ...(o.finding.needsInput.link !== undefined ? { link: o.finding.needsInput.link } : {}) } }
    : {}),
});

export function buildReport(
  orgs: readonly OrgRef[],
  outcomes: readonly Outcome[],
  usage?: UsageDigest,
  fix?: { readonly plan: readonly Outcome[]; readonly applied: readonly AppliedRepair[] },
): DoctorReport {
  const count = (s: Status) => outcomes.filter((o) => o.finding.status === s).length;
  return {
    schema: "eris.doctor",
    version: 1,
    orgs: orgs.map((o) => ({ id: o.id, default: o.isDefault })),
    checks: outcomes.map(checkOf),
    summary: { pass: count("pass"), warn: count("warn"), fail: count("fail") },
    ...(usage !== undefined ? { usage: encodeUsage(usage) } : {}),
    ...(fix !== undefined
      ? {
          fix: {
            plan: fix.plan.map((o) => ({ id: o.check.id, org: o.org?.id ?? null, repair: o.check.repair!.describe(o.finding) })),
            applied: fix.applied.map((a) => ({
              id: a.before.check.id,
              org: a.before.org?.id ?? null,
              before: a.before.finding.status,
              after: a.after.finding.status,
              ...(a.error !== null ? { error: a.error } : {}),
            })),
          },
        }
      : {}),
  };
}

const encode = Schema.encodeSync(DoctorReport);
export const renderJson = (r: DoctorReport): string => `${JSON.stringify(encode(r))}\n`;

const where = (c: ReportCheck) => c.org ?? c.scope;

/** Plain-text report: compact usage header, one line per check, evidence/fix indented, and summary counts. */
export function renderText(r: DoctorReport): string {
  const lines: string[] = [];
  if (r.usage !== undefined) {
    const u = r.usage;
    lines.push(
      `Usage (last ${u.days}d${u.project_filter ? `, project ~ "${u.project_filter}"` : ""}): ${u.sessions_scanned} session(s), ${u.total_turns} turns, ${u.heavy_share_pct}% heavy-model burn, ${u.marathon_sessions} marathon session(s)`,
    );
    lines.push("");
  }

  const width = Math.max(...r.checks.map((c) => where(c).length), 7);
  const idWidth = Math.max(...r.checks.map((c) => c.id.length), 0);
  for (const c of r.checks) {
    lines.push(`${c.status}  ${where(c).padEnd(width)}  ${c.id.padEnd(idWidth)}  ${c.summary}`);
    for (const e of c.evidence) lines.push(`    ${e}`);
    if (c.fix !== undefined) lines.push(`    fix: ${c.fix}`);
  }

  const asks = r.checks.filter((c) => c.needs_input !== undefined);
  if (asks.length > 0) lines.push("");
  for (const c of asks) {
    lines.push(
      `needs input: ${c.needs_input!.action}${c.needs_input!.link !== undefined ? ` (${c.needs_input!.link})` : ""}  [${c.id}${c.org !== null ? ` ${c.org}` : ""}]`,
    );
  }
  lines.push("", `${r.summary.pass} pass, ${r.summary.warn} warn, ${r.summary.fail} fail`);
  return `${lines.join("\n")}\n`;
}
