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

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join, relative } from "node:path";
import { redact } from "eris/outbound-scan";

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

const MAX_FILES = 400;
const MAX_PROMPT_EXCERPT = 240;
const COLD_CACHE_THRESHOLD = 15_000;
const OVERSIZED_TOOL_RESULT_CHARS = 12_000;
const MARATHON_TURNS = 30;
const MARATHON_GROWTH = 80_000;
const MARATHON_PEAK_CONTEXT = 150_000;
const THRASH_FILE_EDITS = 5;

const CORRECTION_RE =
  /\b(still broken|still not working|doesn't work|does not work|didn't work|did not work|not working|try again|undo|revert|you broke|broke it|that's wrong|that is wrong|no,\s*i meant|nope|wrong file|still failing|same error|fix that|fix it)\b/i;

/** Classify a model string into relative quota tier. */
export function modelTier(model: string): ModelTier {
  const m = model.toLowerCase();
  if (m.includes("opus") || m.includes("fable") || m.includes("ultra")) return "heavy";
  if (m.includes("sonnet")) return "balanced";
  if (m.includes("haiku")) return "light";
  return "other";
}

function tierMultiplier(tier: ModelTier): number {
  if (tier === "heavy") return 5;
  if (tier === "light") return 0.25;
  return 1;
}

interface RawUsage {
  input_tokens?: number;
  cache_creation_input_tokens?: number;
  cache_read_input_tokens?: number;
  output_tokens?: number;
  output_tokens_details?: { thinking_tokens?: number };
  cache_creation?: { ephemeral_5m_input_tokens?: number; ephemeral_1h_input_tokens?: number };
  speed?: string;
}

/**
 * Relative quota units for one deduplicated API turn.
 * Normalized to 1,000 standard Sonnet input tokens = 1.0 Q-unit.
 */
export function turnQuotaUnits(model: string, u: RawUsage): { readonly total: number; readonly cacheCreate: number; readonly context: number; readonly thinking: number; readonly fast: boolean } {
  const input = Math.max(0, u.input_tokens ?? 0);
  const cacheCreate = Math.max(0, u.cache_creation_input_tokens ?? 0);
  const cacheRead = Math.max(0, u.cache_read_input_tokens ?? 0);
  const output = Math.max(0, u.output_tokens ?? 0);
  const thinking = Math.max(0, u.output_tokens_details?.thinking_tokens ?? 0);
  const fast = u.speed === "fast";

  const create1h = Math.max(0, u.cache_creation?.ephemeral_1h_input_tokens ?? 0);
  const create5m = Math.max(0, u.cache_creation?.ephemeral_5m_input_tokens ?? Math.max(0, cacheCreate - create1h));
  const weightedCreate = create1h > 0 || create5m > 0 ? create5m * 1.25 + create1h * 2.0 : cacheCreate * 1.25;

  const mult = tierMultiplier(modelTier(model)) * (fast ? 2 : 1);
  const baseTokens = input * 1.0 + weightedCreate + cacheRead * 0.1 + output * 5.0;
  return {
    total: (baseTokens * mult) / 1000,
    cacheCreate: (weightedCreate * mult) / 1000,
    context: input + cacheCreate + cacheRead,
    thinking,
    fast,
  };
}

interface TranscriptFile {
  readonly path: string;
  readonly sessionId: string;
  readonly projectHint: string;
  readonly mtimeMs: number;
}

function safeReaddir(dir: string): string[] {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

function safeStat(path: string): { readonly isDir: boolean; readonly isFile: boolean; readonly mtimeMs: number; readonly size: number } | null {
  try {
    const s = statSync(path);
    return { isDir: s.isDirectory(), isFile: s.isFile(), mtimeMs: s.mtimeMs, size: s.size };
  } catch {
    return null;
  }
}

function collectProjectsRoot(projectsDir: string, cutoffMs: number, out: Map<string, TranscriptFile>): void {
  for (const projEntry of safeReaddir(projectsDir)) {
    const projPath = join(projectsDir, projEntry);
    const pst = safeStat(projPath);
    if (!pst?.isDir) continue;
    for (const entry of safeReaddir(projPath)) {
      if (!entry.endsWith(".jsonl")) continue;
      const full = join(projPath, entry);
      const st = safeStat(full);
      if (!st?.isFile || st.size === 0 || st.mtimeMs < cutoffMs) continue;
      const sessionId = entry.slice(0, -".jsonl".length);
      const prev = out.get(sessionId);
      if (prev === undefined || st.mtimeMs > prev.mtimeMs) {
        out.set(sessionId, { path: full, sessionId, projectHint: projEntry, mtimeMs: st.mtimeMs });
      }
    }
  }
}

/** Walk Claude Desktop's `local-agent-mode-sessions/<org>/<acct>/<session>/.claude/projects`. */
function collectDesktopLocalSessions(claudeAppDir: string, cutoffMs: number, out: Map<string, TranscriptFile>): void {
  const root = join(claudeAppDir, "local-agent-mode-sessions");
  if (!existsSync(root)) return;
  for (const a of safeReaddir(root)) {
    const aDir = join(root, a);
    if (!safeStat(aDir)?.isDir) continue;
    for (const b of safeReaddir(aDir)) {
      const bDir = join(aDir, b);
      if (!safeStat(bDir)?.isDir) continue;
      for (const sess of safeReaddir(bDir)) {
        const projRoot = join(bDir, sess, ".claude", "projects");
        if (safeStat(projRoot)?.isDir) collectProjectsRoot(projRoot, cutoffMs, out);
      }
    }
  }
}

/** Discover recent Claude Code & Claude Desktop transcript files, newest first, capped at `MAX_FILES`. */
export function discoverTranscripts(home: string, claudeConfigDir: string | undefined, cutoffMs: number): TranscriptFile[] {
  const byId = new Map<string, TranscriptFile>();
  const claudeDir = claudeConfigDir && claudeConfigDir.trim() !== "" ? claudeConfigDir : join(home, ".claude");
  collectProjectsRoot(join(claudeDir, "projects"), cutoffMs, byId);
  collectDesktopLocalSessions(join(home, "Library", "Application Support", "Claude"), cutoffMs, byId);
  collectDesktopLocalSessions(join(home, ".config", "Claude"), cutoffMs, byId);
  return [...byId.values()].sort((a, b) => b.mtimeMs - a.mtimeMs).slice(0, MAX_FILES);
}

function readJsonFile(path: string): Record<string, unknown> | null {
  try {
    const raw = readFileSync(path, "utf8");
    const parsed: unknown = JSON.parse(raw);
    return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function countMcpServers(obj: Record<string, unknown> | null): string[] {
  if (obj === null) return [];
  const servers = obj.mcpServers;
  if (servers === null || typeof servers !== "object" || Array.isArray(servers)) return [];
  return Object.keys(servers);
}

function hasGuardHook(settings: Record<string, unknown> | null): boolean {
  const hooks = settings?.hooks;
  if (hooks === null || typeof hooks !== "object" || Array.isArray(hooks)) return false;
  const serialized = JSON.stringify(hooks);
  return serialized.includes("eris-doctor-guard") || serialized.includes("eris doctor");
}

/** Inspect `~/.claude/settings.json`, `~/.claude.json` and Claude Desktop MCP config. */
export function readClaudeSettings(home: string, claudeConfigDir: string | undefined): ClaudeSettingsSummary {
  const claudeDir = claudeConfigDir && claudeConfigDir.trim() !== "" ? claudeConfigDir : join(home, ".claude");
  const settingsPath = join(claudeDir, "settings.json");
  const settings = readJsonFile(settingsPath);
  const rootCfg = readJsonFile(join(home, ".claude.json"));
  const desktopMac = readJsonFile(join(home, "Library", "Application Support", "Claude", "claude_desktop_config.json"));
  const desktopLinux = readJsonFile(join(home, ".config", "Claude", "claude_desktop_config.json"));

  const mcpNames = new Set<string>();
  const mcpSources: string[] = [];
  const addMcp = (label: string, names: readonly string[]) => {
    if (names.length === 0) return;
    mcpSources.push(`${label} (${names.length})`);
    for (const n of names) mcpNames.add(n);
  };
  addMcp("~/.claude/settings.json", countMcpServers(settings));
  addMcp("~/.claude.json", countMcpServers(rootCfg));
  addMcp("claude_desktop_config.json", [...countMcpServers(desktopMac), ...countMcpServers(desktopLinux)]);

  const defaultModel = typeof settings?.model === "string" && settings.model.trim() !== "" ? settings.model.trim() : null;
  const effortLevel = typeof settings?.effortLevel === "string" && settings.effortLevel.trim() !== "" ? settings.effortLevel.trim() : null;
  const alwaysThinking = settings?.alwaysThinkingEnabled === true;

  return {
    path: settingsPath,
    exists: settings !== null,
    defaultModel,
    effortLevel,
    alwaysThinking,
    mcpServerCount: mcpNames.size,
    mcpSources,
    hasSessionGuardHook: hasGuardHook(settings),
  };
}

function cleanExcerpt(raw: string): string | null {
  const trimmed = raw.replace(/\s+/g, " ").trim();
  if (trimmed.length < 4) return null;
  // Skip machine-injected harness/command wrappers so we show real human prompts.
  if (trimmed.startsWith("<command-") || trimmed.startsWith("<local-command-") || trimmed.startsWith("<system-")) return null;
  const scrubbed = redact(trimmed).text;
  return scrubbed.length <= MAX_PROMPT_EXCERPT ? scrubbed : `${scrubbed.slice(0, MAX_PROMPT_EXCERPT - 1)}…`;
}

function friendlyProjectName(cwd: string | null, projectHint: string): string {
  if (cwd !== null && cwd.trim() !== "") return basename(cwd) || cwd;
  const parts = projectHint.split("-").filter((p) => p !== "");
  return parts.length >= 2 ? parts.slice(-2).join("/") : projectHint;
}

interface TurnAcc {
  model: string;
  usage: RawUsage;
  order: number;
  toolUses: Array<{ name: string; filePath: string | null }>;
}

interface ParsedSession {
  readonly summary: SessionSummary;
  readonly turnsByModel: Map<string, { turns: number; quotaUnits: number; fastTurns: number; thinkingTokens: number }>;
  readonly heavyRoutineTurns: number;
}

function parseTranscript(file: TranscriptFile): ParsedSession | null {
  let raw: string;
  try {
    raw = readFileSync(file.path, "utf8");
  } catch {
    return null;
  }

  let cwd: string | null = null;
  let compactions = 0;
  let remoteControl = false;
  let humanPrompts = 0;
  let correctionPrompts = 0;
  let toolResults = 0;
  let toolErrors = 0;
  let oversizedToolResults = 0;
  const promptSamples: string[] = [];

  // Deduplicate streaming assistant records by message.id while preserving turn order.
  const turns = new Map<string, TurnAcc>();
  let seq = 0;
  let anonSeq = 0;
  const seenToolUseIds = new Set<string>();
  const fileEdits = new Map<string, number>();

  for (const line of raw.split("\n")) {
    if (line.length < 2) continue;
    let rec: Record<string, unknown>;
    try {
      rec = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }

    const type = rec.type;
    if (cwd === null && typeof rec.cwd === "string" && rec.cwd.trim() !== "") cwd = rec.cwd.trim();
    if (type === "bridge-session") remoteControl = true;

    if (type === "system") {
      if (rec.subtype === "compact_boundary") compactions += 1;
      continue;
    }

    if (type === "user") {
      if (rec.isMeta === true) continue;
      const msg = rec.message as { content?: unknown } | undefined;
      const content = msg?.content;
      if (typeof content === "string") {
        const text = cleanExcerpt(content);
        if (text !== null) {
          humanPrompts += 1;
          if (CORRECTION_RE.test(text)) correctionPrompts += 1;
          if (promptSamples.length < 3) promptSamples.push(text);
        }
      } else if (Array.isArray(content)) {
        let hasToolResult = false;
        const textParts: string[] = [];
        for (const block of content) {
          if (block === null || typeof block !== "object") continue;
          const b = block as Record<string, unknown>;
          if (b.type === "tool_result") {
            hasToolResult = true;
            toolResults += 1;
            if (b.is_error === true) toolErrors += 1;
            const c = b.content;
            const len = typeof c === "string" ? c.length : Array.isArray(c) ? JSON.stringify(c).length : 0;
            if (len >= OVERSIZED_TOOL_RESULT_CHARS) oversizedToolResults += 1;
          } else if (b.type === "text" && typeof b.text === "string") {
            textParts.push(b.text);
          }
        }
        if (!hasToolResult && textParts.length > 0) {
          const text = cleanExcerpt(textParts.join(" "));
          if (text !== null) {
            humanPrompts += 1;
            if (CORRECTION_RE.test(text)) correctionPrompts += 1;
            if (promptSamples.length < 3) promptSamples.push(text);
          }
        }
      }
      continue;
    }

    if (type === "assistant") {
      const msg = rec.message as { id?: unknown; model?: unknown; usage?: RawUsage; content?: unknown } | undefined;
      if (msg === undefined || typeof msg !== "object") continue;
      const model = typeof msg.model === "string" && msg.model !== "<synthetic>" ? msg.model : null;
      const usage = msg.usage;
      const id = typeof msg.id === "string" && msg.id !== "" ? msg.id : `anon-${++anonSeq}`;

      let acc = turns.get(id);
      if (acc === undefined && model !== null && usage !== undefined) {
        acc = { model, usage, order: ++seq, toolUses: [] };
        turns.set(id, acc);
      } else if (acc !== undefined && usage !== undefined) {
        // Keep the latest/highest output_tokens snapshot for this streamed message.id.
        if ((usage.output_tokens ?? 0) >= (acc.usage.output_tokens ?? 0)) acc.usage = usage;
      }

      if (Array.isArray(msg.content)) {
        for (const block of msg.content) {
          if (block === null || typeof block !== "object") continue;
          const b = block as Record<string, unknown>;
          if (b.type !== "tool_use") continue;
          const tid = typeof b.id === "string" ? b.id : null;
          if (tid !== null) {
            if (seenToolUseIds.has(tid)) continue;
            seenToolUseIds.add(tid);
          }
          const name = typeof b.name === "string" ? b.name : "";
          const input = b.input as Record<string, unknown> | undefined;
          const filePath =
            (name === "Edit" || name === "Write" || name === "MultiEdit" || name === "NotebookEdit") &&
            typeof input?.file_path === "string"
              ? input.file_path
              : null;
          if (filePath !== null) fileEdits.set(filePath, (fileEdits.get(filePath) ?? 0) + 1);
          acc?.toolUses.push({ name, filePath });
        }
      }
    }
  }

  const ordered = [...turns.values()].sort((a, b) => a.order - b.order);
  if (ordered.length === 0) return null;

  let totalQ = 0;
  let peakContext = 0;
  let baselineContext = 0;
  let coldCacheWrites = 0;
  let coldCacheQuotaUnits = 0;
  let heavyTurns = 0;
  let heavyRoutineTurns = 0;
  let fastTurns = 0;
  const turnsByModel = new Map<string, { turns: number; quotaUnits: number; fastTurns: number; thinkingTokens: number }>();

  ordered.forEach((turn, idx) => {
    const q = turnQuotaUnits(turn.model, turn.usage);
    totalQ += q.total;
    if (idx === 0) baselineContext = q.context;
    if (q.context > peakContext) peakContext = q.context;
    if (idx > 0 && (turn.usage.cache_creation_input_tokens ?? 0) >= COLD_CACHE_THRESHOLD) {
      coldCacheWrites += 1;
      coldCacheQuotaUnits += q.cacheCreate;
    }
    const tier = modelTier(turn.model);
    if (tier === "heavy") {
      heavyTurns += 1;
      // Short/routine turn on a heavy model: modest output & thinking (<600 output tokens).
      if ((turn.usage.output_tokens ?? 0) < 600) heavyRoutineTurns += 1;
    }
    if (q.fast) fastTurns += 1;

    const bucket = turnsByModel.get(turn.model) ?? { turns: 0, quotaUnits: 0, fastTurns: 0, thinkingTokens: 0 };
    bucket.turns += 1;
    bucket.quotaUnits += q.total;
    if (q.fast) bucket.fastTurns += 1;
    bucket.thinkingTokens += q.thinking;
    turnsByModel.set(turn.model, bucket);
  });

  let maxSameFileEdits = 0;
  let thrashedFile: string | null = null;
  for (const [fp, count] of fileEdits.entries()) {
    if (count > maxSameFileEdits) {
      maxSameFileEdits = count;
      thrashedFile = basename(fp);
    }
  }

  return {
    summary: {
      sessionId: file.sessionId,
      project: friendlyProjectName(cwd, file.projectHint),
      projectPath: cwd,
      turns: ordered.length,
      humanPrompts,
      quotaUnits: round1(totalQ),
      sharePct: 0,
      peakContext,
      baselineContext,
      compactions,
      coldCacheWrites,
      coldCacheQuotaUnits: round1(coldCacheQuotaUnits),
      heavyTurns,
      fastTurns,
      oversizedToolResults,
      toolErrors,
      toolResults,
      maxSameFileEdits,
      thrashedFile,
      correctionPrompts,
      remoteControl,
      models: [...turnsByModel.keys()].sort(),
      samplePrompts: promptSamples,
      lastModifiedMs: file.mtimeMs,
    },
    turnsByModel,
    heavyRoutineTurns,
  };
}

const round1 = (n: number): number => Math.round(n * 10) / 10;
const pct = (part: number, whole: number): number => (whole <= 0 ? 0 : round1((part / whole) * 100));

const SKIP_DIRS = new Set(["node_modules", ".git", "dist", "build", ".next", ".venv", "venv", "target", "vendor", ".turbo", "coverage"]);
const SOURCE_EXTS = [".ts", ".tsx", ".js", ".jsx", ".mjs", ".py", ".rs", ".go", ".cs", ".gd", ".swift", ".java", ".cpp", ".c"];
const LINT_CONFIGS = [
  "biome.json",
  "biome.jsonc",
  "oxlint.json",
  ".oxlintrc.json",
  "eslint.config.js",
  "eslint.config.mjs",
  "eslint.config.ts",
  ".eslintrc.json",
  ".eslintrc.js",
  "ruff.toml",
  ".ruff.toml",
  "sgconfig.yml",
];
const TYPECHECK_CONFIGS = ["tsconfig.json", "pyrightconfig.json", "mypy.ini", "Cargo.toml", "go.mod"];
const MAX_SOURCE_SCAN = 150;

function findLargestSourceFile(root: string): { readonly file: string | null; readonly lines: number } {
  let largestFile: string | null = null;
  let largestLines = 0;
  let scanned = 0;
  const queue: string[] = [root];

  while (queue.length > 0 && scanned < MAX_SOURCE_SCAN) {
    const dir = queue.shift()!;
    for (const entry of safeReaddir(dir)) {
      if (scanned >= MAX_SOURCE_SCAN) break;
      if (entry.startsWith(".") || SKIP_DIRS.has(entry)) continue;
      const full = join(dir, entry);
      const st = safeStat(full);
      if (st === null) continue;
      if (st.isDir) {
        queue.push(full);
        continue;
      }
      if (!st.isFile || !SOURCE_EXTS.some((ext) => entry.endsWith(ext))) continue;
      scanned += 1;
      try {
        const lines = readFileSync(full, "utf8").split("\n").length;
        if (lines > largestLines) {
          largestLines = lines;
          largestFile = relative(root, full);
        }
      } catch {
        // Ignore unreadable source files.
      }
    }
  }
  return { file: largestFile, lines: largestLines };
}

function inspectProjectScaffold(name: string, path: string | null, sessions: number, quotaSharePct: number): ProjectScaffold {
  if (path === null || !existsSync(path)) {
    return {
      name,
      path,
      sessions,
      quotaSharePct,
      hasClaudeMd: false,
      claudeMdLines: 0,
      hasGit: false,
      hasLinter: false,
      hasTypecheck: false,
      hasVerifyScript: false,
      largestSourceFile: null,
      largestSourceLines: 0,
    };
  }

  let hasClaudeMd = false;
  let claudeMdLines = 0;
  for (const c of [join(path, "CLAUDE.md"), join(path, "AGENTS.md"), join(path, ".claude", "CLAUDE.md")]) {
    if (!existsSync(c)) continue;
    hasClaudeMd = true;
    try {
      claudeMdLines = readFileSync(c, "utf8").split("\n").length;
    } catch {
      claudeMdLines = 0;
    }
    break;
  }

  const hasGit = existsSync(join(path, ".git"));
  let hasLinter = LINT_CONFIGS.some((f) => existsSync(join(path, f)));
  let hasTypecheck = TYPECHECK_CONFIGS.some((f) => existsSync(join(path, f)));
  let hasVerifyScript = existsSync(join(path, "Makefile"));

  const pkg = readJsonFile(join(path, "package.json"));
  const scripts = pkg?.scripts;
  if (scripts !== null && typeof scripts === "object" && !Array.isArray(scripts)) {
    const keys = Object.keys(scripts);
    if (keys.some((k) => k === "check" || k === "verify" || k === "lint" || k === "typecheck" || k === "test")) {
      hasVerifyScript = true;
    }
  }

  const pyprojectPath = join(path, "pyproject.toml");
  if (existsSync(pyprojectPath)) {
    try {
      const txt = readFileSync(pyprojectPath, "utf8");
      if (txt.includes("[tool.ruff]")) hasLinter = true;
      if (txt.includes("[tool.mypy]") || txt.includes("[tool.pyright]") || txt.includes("[tool.ty]")) hasTypecheck = true;
      if (txt.includes("[tool.pytest")) hasVerifyScript = true;
    } catch {
      // Ignore unreadable pyproject.toml.
    }
  }

  const largest = findLargestSourceFile(path);
  return {
    name,
    path,
    sessions,
    quotaSharePct,
    hasClaudeMd,
    claudeMdLines,
    hasGit,
    hasLinter,
    hasTypecheck,
    hasVerifyScript,
    largestSourceFile: largest.file,
    largestSourceLines: largest.lines,
  };
}

export interface AnalyzeUsageOpts {
  readonly home: string;
  readonly claudeConfigDir?: string | undefined;
  readonly days: number;
  readonly projectFilter?: string | undefined;
  readonly now: Date;
}

/** Run the deterministic local usage scan and return a compact digest. */
export function analyzeUsage(opts: AnalyzeUsageOpts): UsageDigest {
  const cutoffMs = opts.now.getTime() - opts.days * 86_400_000;
  const settings = readClaudeSettings(opts.home, opts.claudeConfigDir);
  const files = discoverTranscripts(opts.home, opts.claudeConfigDir, cutoffMs);
  const filter = opts.projectFilter?.trim().toLowerCase() || null;

  const parsed: ParsedSession[] = [];
  for (const f of files) {
    const p = parseTranscript(f);
    if (p === null) continue;
    if (filter !== null) {
      const hay = `${p.summary.project} ${p.summary.projectPath ?? ""} ${f.projectHint}`.toLowerCase();
      if (!hay.includes(filter)) continue;
    }
    parsed.push(p);
  }

  let totalTurns = 0;
  let totalHumanPrompts = 0;
  let totalQuotaUnits = 0;
  let heavyQuotaUnits = 0;
  let heavyRoutineTurns = 0;
  let fastTurns = 0;
  let marathonSessions = 0;
  let marathonQuotaUnits = 0;
  let totalCompactions = 0;
  let coldCacheWrites = 0;
  let coldCacheQuotaUnits = 0;
  let oversizedToolResults = 0;
  let toolErrors = 0;
  let toolResults = 0;
  let thrashSessions = 0;
  let correctionPrompts = 0;
  let remoteControlSessions = 0;
  const baselines: number[] = [];

  const modelTotals = new Map<string, { turns: number; quotaUnits: number; fastTurns: number; thinkingTokens: number }>();
  const projectTotals = new Map<string, { name: string; path: string | null; sessions: number; quotaUnits: number }>();

  for (const p of parsed) {
    const s = p.summary;
    totalTurns += s.turns;
    totalHumanPrompts += s.humanPrompts;
    totalQuotaUnits += s.quotaUnits;
    heavyRoutineTurns += p.heavyRoutineTurns;
    fastTurns += s.fastTurns;
    totalCompactions += s.compactions;
    coldCacheWrites += s.coldCacheWrites;
    coldCacheQuotaUnits += s.coldCacheQuotaUnits;
    oversizedToolResults += s.oversizedToolResults;
    toolErrors += s.toolErrors;
    toolResults += s.toolResults;
    correctionPrompts += s.correctionPrompts;
    if (s.remoteControl) remoteControlSessions += 1;
    if (s.baselineContext > 0) baselines.push(s.baselineContext);

    const contextGrowth = Math.max(0, s.peakContext - s.baselineContext);
    const isMarathon =
      s.turns >= MARATHON_TURNS ||
      s.compactions >= 1 ||
      contextGrowth >= MARATHON_GROWTH ||
      (s.peakContext >= MARATHON_PEAK_CONTEXT && s.turns >= 10);
    if (isMarathon) {
      marathonSessions += 1;
      marathonQuotaUnits += s.quotaUnits;
    }
    const isThrash = s.maxSameFileEdits >= THRASH_FILE_EDITS || (s.correctionPrompts >= 3 && s.humanPrompts >= 4);
    if (isThrash) thrashSessions += 1;

    for (const [model, b] of p.turnsByModel.entries()) {
      const agg = modelTotals.get(model) ?? { turns: 0, quotaUnits: 0, fastTurns: 0, thinkingTokens: 0 };
      agg.turns += b.turns;
      agg.quotaUnits += b.quotaUnits;
      agg.fastTurns += b.fastTurns;
      agg.thinkingTokens += b.thinkingTokens;
      modelTotals.set(model, agg);
      if (modelTier(model) === "heavy") heavyQuotaUnits += b.quotaUnits;
    }

    const pKey = s.projectPath ?? s.project;
    const proj = projectTotals.get(pKey) ?? { name: s.project, path: s.projectPath, sessions: 0, quotaUnits: 0 };
    proj.sessions += 1;
    proj.quotaUnits += s.quotaUnits;
    projectTotals.set(pKey, proj);
  }

  baselines.sort((a, b) => a - b);
  const medianBaselineContext = baselines.length === 0 ? 0 : baselines[Math.floor(baselines.length / 2)]!;

  const models: ModelBucket[] = [...modelTotals.entries()]
    .map(([model, b]) => ({
      model,
      tier: modelTier(model),
      turns: b.turns,
      quotaUnits: round1(b.quotaUnits),
      sharePct: pct(b.quotaUnits, totalQuotaUnits),
      fastTurns: b.fastTurns,
      thinkingTokens: b.thinkingTokens,
    }))
    .sort((a, b) => b.quotaUnits - a.quotaUnits);

  const topSessions: SessionSummary[] = parsed
    .map((p) => ({ ...p.summary, sharePct: pct(p.summary.quotaUnits, totalQuotaUnits) }))
    .sort((a, b) => b.quotaUnits - a.quotaUnits)
    .slice(0, 5);

  const topProjects: ProjectScaffold[] = [...projectTotals.values()]
    .sort((a, b) => b.quotaUnits - a.quotaUnits)
    .slice(0, 5)
    .map((p) => inspectProjectScaffold(p.name, p.path, p.sessions, pct(p.quotaUnits, totalQuotaUnits)));

  return {
    days: opts.days,
    projectFilter: filter,
    sessionsScanned: parsed.length,
    totalTurns,
    totalHumanPrompts,
    totalQuotaUnits: round1(totalQuotaUnits),
    heavySharePct: pct(heavyQuotaUnits, totalQuotaUnits),
    heavyRoutineTurns,
    fastTurns,
    marathonSessions,
    marathonSharePct: pct(marathonQuotaUnits, totalQuotaUnits),
    totalCompactions,
    coldCacheWrites,
    coldCacheSharePct: pct(coldCacheQuotaUnits, totalQuotaUnits),
    medianBaselineContext,
    oversizedToolResults,
    toolErrors,
    toolResults,
    thrashSessions,
    correctionPrompts,
    remoteControlSessions,
    models,
    topSessions,
    topProjects,
    settings,
  };
}
