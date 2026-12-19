/**
 * usage.ts — pure, offline analyzer for local Claude Code and Claude Desktop
 * transcripts (`~/.claude/projects/` and Claude Desktop local-agent-mode
 * sessions), settings, MCP servers, and project `CLAUDE.md` scaffolding.
 *
 * Invariants:
 *  - Read-only and zero-network: never calls an LLM or modifies any file.
 *  - Deduplicates streaming assistant rows by `message.id`, keeping the
 *    highest token counts and unioning tool_use blocks across chunks so usage
 *    is never double-counted.
 *  - Computes relative quota units (Q-units, normalized to 1,000 standard
 *    Sonnet input tokens) rather than inventing dollar figures for flat-rate
 *    subscriptions.
 *  - Every user-prompt excerpt returned in the digest passes through
 *    `redact` from `eris/outbound-scan` and is capped at 240 chars.
 */
export type ModelTier = "heavy" | "balanced" | "light" | "other";
export interface ModelBucket {
    readonly model: string;
    readonly tier: ModelTier;
    readonly turns: number;
    readonly quotaUnits: number;
    readonly sharePct: number;
    readonly fastTurns: number;
    readonly thinkingTokens: number;
}
export interface SessionSummary {
    readonly sessionId: string;
    readonly project: string;
    readonly projectPath: string | null;
    readonly turns: number;
    readonly humanPrompts: number;
    readonly quotaUnits: number;
    readonly sharePct: number;
    readonly peakContext: number;
    readonly baselineContext: number;
    readonly compactions: number;
    readonly coldCacheWrites: number;
    readonly coldCacheQuotaUnits: number;
    readonly heavyTurns: number;
    readonly fastTurns: number;
    readonly oversizedToolResults: number;
    readonly toolErrors: number;
    readonly toolResults: number;
    readonly maxSameFileEdits: number;
    readonly thrashedFile: string | null;
    readonly correctionPrompts: number;
    readonly remoteControl: boolean;
    readonly models: readonly string[];
    readonly samplePrompts: readonly string[];
    readonly lastModifiedMs: number;
}
export interface ProjectScaffold {
    readonly name: string;
    readonly path: string | null;
    readonly sessions: number;
    readonly quotaSharePct: number;
    readonly hasClaudeMd: boolean;
    readonly claudeMdLines: number;
    readonly hasGit: boolean;
    readonly hasLinter: boolean;
    readonly hasTypecheck: boolean;
    readonly hasVerifyScript: boolean;
    readonly largestSourceFile: string | null;
    readonly largestSourceLines: number;
}
export interface ClaudeSettingsSummary {
    readonly path: string;
    readonly exists: boolean;
    readonly defaultModel: string | null;
    readonly effortLevel: string | null;
    readonly alwaysThinking: boolean;
    readonly mcpServerCount: number;
    readonly mcpSources: readonly string[];
    readonly hasSessionGuardHook: boolean;
}
export interface UsageDigest {
    readonly days: number;
    readonly projectFilter: string | null;
    readonly sessionsScanned: number;
    readonly totalTurns: number;
    readonly totalHumanPrompts: number;
    readonly totalQuotaUnits: number;
    readonly heavySharePct: number;
    readonly heavyRoutineTurns: number;
    readonly fastTurns: number;
    readonly marathonSessions: number;
    readonly marathonSharePct: number;
    readonly totalCompactions: number;
    readonly coldCacheWrites: number;
    readonly coldCacheSharePct: number;
    readonly medianBaselineContext: number;
    readonly oversizedToolResults: number;
    readonly toolErrors: number;
    readonly toolResults: number;
    readonly thrashSessions: number;
    readonly correctionPrompts: number;
    readonly remoteControlSessions: number;
    readonly models: readonly ModelBucket[];
    readonly topSessions: readonly SessionSummary[];
    readonly topProjects: readonly ProjectScaffold[];
    readonly settings: ClaudeSettingsSummary;
}
/** Classify a model string into relative quota tier. */
export declare function modelTier(model: string): ModelTier;
interface RawUsage {
    input_tokens?: number;
    cache_creation_input_tokens?: number;
    cache_read_input_tokens?: number;
    output_tokens?: number;
    output_tokens_details?: {
        thinking_tokens?: number;
    };
    cache_creation?: {
        ephemeral_5m_input_tokens?: number;
        ephemeral_1h_input_tokens?: number;
    };
    speed?: string;
}
/**
 * Relative quota units for one deduplicated API turn.
 * Normalized to 1,000 standard Sonnet input tokens = 1.0 Q-unit.
 */
export declare function turnQuotaUnits(model: string, u: RawUsage): {
    readonly total: number;
    readonly cacheCreate: number;
    readonly context: number;
    readonly thinking: number;
    readonly fast: boolean;
};
interface TranscriptFile {
    readonly path: string;
    readonly sessionId: string;
    readonly projectHint: string;
    readonly mtimeMs: number;
}
/** Discover recent Claude Code & Claude Desktop transcript files, newest first, capped at `MAX_FILES`. */
export declare function discoverTranscripts(home: string, claudeConfigDir: string | undefined, cutoffMs: number): TranscriptFile[];
/** Inspect `~/.claude/settings.json`, `~/.claude.json` and Claude Desktop MCP config. */
export declare function readClaudeSettings(home: string, claudeConfigDir: string | undefined): ClaudeSettingsSummary;
export interface AnalyzeUsageOpts {
    readonly home: string;
    readonly claudeConfigDir?: string | undefined;
    readonly days: number;
    readonly projectFilter?: string | undefined;
    readonly now: Date;
}
/** Run the deterministic local usage scan and return a compact digest. */
export declare function analyzeUsage(opts: AnalyzeUsageOpts): UsageDigest;
export {};
