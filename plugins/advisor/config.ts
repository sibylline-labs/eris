/**
 * config.ts — persistent local configuration for `eris advisor` at `~/.eris/advisor.json`.
 *
 * Invariants:
 *  - Zero Eris/Olympus login required; no secrets or API keys are ever stored in this file.
 *  - Written atomically (write temp + rename) with mode `0600`.
 *  - Unknown or malformed config fails explicitly with `advisor-config-invalid` instead of
 *    silently resetting user settings.
 *  - Friendly model aliases (`opus`, `fable`, `sonnet`, `haiku`) map cleanly to concrete IDs
 *    for direct HTTP APIs while passing through verbatim for CLIs that resolve aliases natively.
 */

import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import * as Schema from "effect/Schema";
import { bearerOriginProblem } from "../../src/cli/gateway";

export const ADVISOR_BACKENDS = ["auto", "anthropic", "openai", "openrouter", "gemini", "claude", "opencode", "codex"] as const;
export type AdvisorBackend = (typeof ADVISOR_BACKENDS)[number];
export type ConcreteBackend = Exclude<AdvisorBackend, "auto">;

export const CONCRETE_BACKENDS: readonly ConcreteBackend[] = ["anthropic", "openai", "openrouter", "gemini", "claude", "opencode", "codex"];

export const DEFAULT_MODEL = "opus";
export const DEFAULT_MAX_TOKENS = 4096;
export const MIN_MAX_TOKENS = 128;
export const MAX_MAX_TOKENS = 64_000;

export const AdvisorBackendSchema = Schema.Literals(ADVISOR_BACKENDS);

export const AdvisorConfigSchema = Schema.Struct({
  enabled: Schema.optionalKey(Schema.Boolean),
  model: Schema.optionalKey(Schema.String),
  backend: Schema.optionalKey(AdvisorBackendSchema),
  limit: Schema.optionalKey(Schema.Number),
  maxTokens: Schema.optionalKey(Schema.Number),
  allowSubagents: Schema.optionalKey(Schema.Boolean),
  baseUrl: Schema.optionalKey(Schema.NullOr(Schema.String)),
});

export interface AdvisorConfig {
  readonly enabled: boolean;
  readonly model: string;
  readonly backend: AdvisorBackend;
  readonly limit: number;
  readonly maxTokens: number;
  readonly allowSubagents: boolean;
  readonly baseUrl: string | null;
}

export const DEFAULT_ADVISOR_CONFIG: AdvisorConfig = {
  enabled: true,
  model: DEFAULT_MODEL,
  backend: "auto",
  limit: 0,
  maxTokens: DEFAULT_MAX_TOKENS,
  allowSubagents: false,
  baseUrl: null,
};

export function advisorConfigPath(home: string): string {
  return join(home, ".eris", "advisor.json");
}

export type ConfigLoadResult =
  | { readonly ok: true; readonly config: AdvisorConfig; readonly exists: boolean; readonly path: string }
  | { readonly ok: false; readonly path: string; readonly reason: string };

/** Read `~/.eris/advisor.json`, falling back to defaults only when the file does not exist. */
export function loadAdvisorConfig(home: string): ConfigLoadResult {
  const path = advisorConfigPath(home);
  if (!existsSync(path)) {
    return { ok: true, config: DEFAULT_ADVISOR_CONFIG, exists: false, path };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, "utf8"));
  } catch (err) {
    return { ok: false, path, reason: `${path} is not valid JSON (${err instanceof Error ? err.message : String(err)})` };
  }
  const decoded = Schema.decodeUnknownExit(AdvisorConfigSchema)(raw);
  if (decoded._tag !== "Success") {
    return { ok: false, path, reason: `${path} does not match the advisor config schema` };
  }
  const v = decoded.value;
  if (v.limit !== undefined && (!Number.isInteger(v.limit) || v.limit < 0)) {
    return { ok: false, path, reason: `${path}: limit must be a non-negative integer` };
  }
  if (v.maxTokens !== undefined && (!Number.isInteger(v.maxTokens) || v.maxTokens < MIN_MAX_TOKENS || v.maxTokens > MAX_MAX_TOKENS)) {
    return { ok: false, path, reason: `${path}: maxTokens must be an integer between ${MIN_MAX_TOKENS} and ${MAX_MAX_TOKENS}` };
  }
  if (v.baseUrl !== undefined && v.baseUrl !== null && v.baseUrl !== "") {
    const problem = bearerOriginProblem(v.baseUrl, "advisor baseUrl");
    if (problem !== null) return { ok: false, path, reason: `${path}: ${problem}` };
  }
  return {
    ok: true,
    exists: true,
    path,
    config: {
      enabled: v.enabled ?? DEFAULT_ADVISOR_CONFIG.enabled,
      model: v.model !== undefined && v.model.trim() !== "" ? v.model.trim() : DEFAULT_ADVISOR_CONFIG.model,
      backend: v.backend ?? DEFAULT_ADVISOR_CONFIG.backend,
      limit: v.limit ?? DEFAULT_ADVISOR_CONFIG.limit,
      maxTokens: v.maxTokens ?? DEFAULT_ADVISOR_CONFIG.maxTokens,
      allowSubagents: v.allowSubagents ?? DEFAULT_ADVISOR_CONFIG.allowSubagents,
      baseUrl: v.baseUrl !== undefined && v.baseUrl !== null && v.baseUrl.trim() !== "" ? v.baseUrl.trim() : null,
    },
  };
}

/** Write `~/.eris/advisor.json` atomically with mode 0600. */
export function saveAdvisorConfig(home: string, config: AdvisorConfig): string {
  const path = advisorConfigPath(home);
  const dir = dirname(path);
  mkdirSync(dir, { recursive: true });
  const tmp = join(dir, `.advisor.${process.pid}.${Date.now()}.tmp`);
  const payload = `${JSON.stringify(
    {
      enabled: config.enabled,
      model: config.model,
      backend: config.backend,
      limit: config.limit,
      maxTokens: config.maxTokens,
      allowSubagents: config.allowSubagents,
      ...(config.baseUrl !== null ? { baseUrl: config.baseUrl } : {}),
    },
    null,
    2,
  )}\n`;
  writeFileSync(tmp, payload, { mode: 0o600 });
  try {
    chmodSync(tmp, 0o600);
  } catch {
    // Best-effort on non-POSIX filesystems.
  }
  renameSync(tmp, path);
  return path;
}

/** Validate a backend name string. */
export function parseBackend(raw: string): AdvisorBackend | null {
  const lower = raw.trim().toLowerCase();
  return (ADVISOR_BACKENDS as readonly string[]).includes(lower) ? (lower as AdvisorBackend) : null;
}

/** Validate an integer within [min, max]. */
export function parseBoundedInt(raw: string, min: number, max: number): number | null {
  if (!/^\d+$/.test(raw.trim())) return null;
  const n = Number(raw.trim());
  if (!Number.isSafeInteger(n) || n < min || n > max) return null;
  return n;
}

const ANTHROPIC_ALIASES: Readonly<Record<string, string>> = {
  fable: "claude-fable-5-2",
  opus: "claude-opus-5-6",
  sonnet: "claude-sonnet-5-6",
  haiku: "claude-haiku-5-5",
};

const OPENROUTER_ALIASES: Readonly<Record<string, string>> = {
  fable: "anthropic/claude-fable-5-2",
  opus: "anthropic/claude-opus-5-6",
  sonnet: "anthropic/claude-sonnet-5-6",
  haiku: "anthropic/claude-haiku-5-5",
};

const OPENAI_ALIASES: Readonly<Record<string, string>> = {
  opus: "o3",
  fable: "o3",
  sonnet: "gpt-4.1",
  haiku: "gpt-4.1-mini",
};

const GEMINI_ALIASES: Readonly<Record<string, string>> = {
  opus: "gemini-pro-latest",
  fable: "gemini-pro-latest",
  sonnet: "gemini-flash-latest",
  haiku: "gemini-flash-latest",
};

/** Resolve a user-facing alias or full model ID for a concrete backend. */
export function resolveModelForBackend(model: string, backend: ConcreteBackend): string {
  const trimmed = model.trim();
  const lower = trimmed.toLowerCase();
  if (backend === "claude") {
    // Claude Code natively resolves `fable`, `opus`, `sonnet`, `haiku` and full model IDs.
    return trimmed;
  }
  if (backend === "anthropic") {
    const mapped = ANTHROPIC_ALIASES[lower];
    if (mapped !== undefined) return mapped;
    return trimmed.startsWith("anthropic/") ? trimmed.slice("anthropic/".length) : trimmed;
  }
  if (backend === "openrouter") {
    const mapped = OPENROUTER_ALIASES[lower];
    if (mapped !== undefined) return mapped;
    if (trimmed.includes("/")) return trimmed;
    if (lower.startsWith("claude")) return `anthropic/${trimmed}`;
    if (lower.startsWith("gpt-") || lower.startsWith("o1") || lower.startsWith("o3") || lower.startsWith("o4")) return `openai/${trimmed}`;
    if (lower.startsWith("gemini")) return `google/${trimmed}`;
    return trimmed;
  }
  if (backend === "openai") {
    const mapped = OPENAI_ALIASES[lower];
    if (mapped !== undefined) return mapped;
    return trimmed.startsWith("openai/") ? trimmed.slice("openai/".length) : trimmed;
  }
  if (backend === "gemini") {
    const mapped = GEMINI_ALIASES[lower];
    if (mapped !== undefined) return mapped;
    return trimmed.startsWith("google/") ? trimmed.slice("google/".length) : trimmed;
  }
  if (backend === "opencode") {
    if (trimmed.includes("/")) return trimmed;
    const mapped = OPENROUTER_ALIASES[lower];
    if (mapped !== undefined) return mapped;
    if (lower.startsWith("claude")) return `anthropic/${trimmed}`;
    if (lower.startsWith("gpt-") || lower.startsWith("o1") || lower.startsWith("o3") || lower.startsWith("o4")) return `openai/${trimmed}`;
    if (lower.startsWith("gemini")) return `google/${trimmed}`;
    return trimmed;
  }
  // codex
  const mapped = OPENAI_ALIASES[lower];
  return mapped ?? trimmed;
}

/** Check whether a user-supplied model string is safe to pass as an identifier. */
export function isValidModelName(raw: string): boolean {
  const trimmed = raw.trim();
  return trimmed.length > 0 && trimmed.length <= 160 && /^[A-Za-z0-9._:/@#+-]+$/.test(trimmed);
}
