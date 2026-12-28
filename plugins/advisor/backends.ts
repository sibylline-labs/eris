/**
 * backends.ts — model execution backends for `eris advisor`.
 *
 * Zero Eris/Olympus authentication is ever used. Every call uses either:
 *  - the user's own provider API key via `httpAnswer` (HeraHttp):
 *      `anthropic` (with ephemeral prompt caching), `openai` (or any OpenAI-compatible
 *      `OPENAI_BASE_URL` / `--base-url`), `openrouter`, `gemini`; or
 *  - the user's own local coding-agent CLI subscription via `nodeRunner` (`withoutBearers`):
 *      `claude` (`claude -p --tools "" --strict-mcp-config --no-session-persistence`),
 *      `opencode` (`opencode run --format json --archived`),
 *      `codex` (`codex exec --sandbox read-only`).
 *
 * Invariants:
 *  - No raw `fetch()` calls: every HTTP call goes through `httpAnswer` (`HeraHttp`).
 *  - Every custom `baseUrl` is checked with `bearerOriginProblem` (`https:` or loopback `http:` only).
 *  - Every API key is read via `readEnv` and never logged, printed, or written to disk.
 *  - Subprocess backends run with `withoutBearers(env)` and without `CLAUDECODE` so nested
 *    consultations from inside Claude Code succeed cleanly and never inherit Eris bearers.
 */

import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import { bearerOriginProblem, httpAnswer, jsonOf, nodeRunner, readEnv, withoutBearers, type Runner } from "../../src/cli/gateway";
import { type AdvisorBackend, type ConcreteBackend, resolveModelForBackend } from "./config";
import { type AdvisorPromptParts, flattenUserPrompt } from "./prompt";

type Env = Readonly<Record<string, string | undefined>>;

export const ADVISOR_TIMEOUT_MS = 180_000;
export const ADVISOR_MAX_BYTES = 2 * 1024 * 1024;

export interface BackendDeps {
  readonly env: Env;
  readonly cwd: string;
  readonly fetch?: typeof globalThis.fetch | undefined;
  readonly runner?: Runner | undefined;
  readonly which?: ((bin: string) => string | null) | undefined;
  readonly timeoutMs?: number | undefined;
}

export interface AdvisorUsage {
  readonly inputTokens?: number | undefined;
  readonly outputTokens?: number | undefined;
  readonly cacheReadTokens?: number | undefined;
  readonly cacheCreationTokens?: number | undefined;
  readonly costUsd?: number | undefined;
}

export interface AdvisorCallResult {
  readonly backend: ConcreteBackend;
  readonly model: string;
  readonly advice: string;
  readonly usage: AdvisorUsage;
  readonly cached: boolean;
}

export type AdvisorCallOutcome =
  | { readonly ok: true; readonly result: AdvisorCallResult }
  | { readonly ok: false; readonly slug: "advisor-backend-missing" | "advisor-call-failed" | "advisor-usage"; readonly what: string; readonly fix: string };

export interface BackendProbe {
  readonly backend: ConcreteBackend;
  readonly available: boolean;
  readonly via: string;
}

const DEFAULT_ANTHROPIC_BASE_URL = "https://api.anthropic.com";
const DEFAULT_OPENAI_BASE_URL = "https://api.openai.com/v1";
const DEFAULT_OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1";
const DEFAULT_GEMINI_BASE_URL = "https://generativelanguage.googleapis.com/v1beta";

function searchPath(env: Env): string {
  const home = readEnv(env, "HOME") ?? homedir();
  const dirs = [
    readEnv(env, "PATH") ?? "",
    join(home, ".local", "bin"),
    join(home, ".opencode", "bin"),
    join(home, ".bun", "bin"),
    join(home, ".npm-global", "bin"),
    "/opt/homebrew/bin",
    "/usr/local/bin",
  ];
  return dirs.filter((d) => d !== "").join(delimiter);
}

function findBin(bin: string, deps: Pick<BackendDeps, "env" | "which">): string | null {
  if (deps.which !== undefined) return deps.which(bin);
  return Bun.which(bin, { PATH: searchPath(deps.env) });
}

function nonEmptyEnv(env: Env, name: string): string | null {
  const v = readEnv(env, name)?.trim();
  return v !== undefined && v !== "" ? v : null;
}

/** Detect which backends are currently ready on this machine (no network calls). */
export function detectBackends(deps: Pick<BackendDeps, "env" | "which">): readonly BackendProbe[] {
  const anthropicKey = nonEmptyEnv(deps.env, "ANTHROPIC_API_KEY");
  const openaiKey = nonEmptyEnv(deps.env, "OPENAI_API_KEY");
  const openrouterKey = nonEmptyEnv(deps.env, "OPENROUTER_API_KEY");
  const geminiKey = nonEmptyEnv(deps.env, "GEMINI_API_KEY") ?? nonEmptyEnv(deps.env, "GOOGLE_API_KEY");
  const claudeBin = findBin("claude", deps);
  const opencodeBin = findBin("opencode", deps);
  const codexBin = findBin("codex", deps);

  return [
    { backend: "anthropic", available: anthropicKey !== null, via: anthropicKey !== null ? "ANTHROPIC_API_KEY" : "set ANTHROPIC_API_KEY" },
    { backend: "claude", available: claudeBin !== null, via: claudeBin ?? "install Claude Code (`claude`)" },
    { backend: "openai", available: openaiKey !== null, via: openaiKey !== null ? "OPENAI_API_KEY" : "set OPENAI_API_KEY" },
    { backend: "openrouter", available: openrouterKey !== null, via: openrouterKey !== null ? "OPENROUTER_API_KEY" : "set OPENROUTER_API_KEY" },
    { backend: "gemini", available: geminiKey !== null, via: geminiKey !== null ? "GEMINI_API_KEY" : "set GEMINI_API_KEY" },
    { backend: "opencode", available: opencodeBin !== null, via: opencodeBin ?? "install OpenCode (`opencode`)" },
    { backend: "codex", available: codexBin !== null, via: codexBin ?? "install Codex CLI (`codex`)" },
  ];
}

function preferredOrderForModel(model: string): readonly ConcreteBackend[] {
  const lower = model.trim().toLowerCase();
  if (lower.includes("/")) {
    return ["openrouter", "opencode", "anthropic", "openai", "gemini", "claude", "codex"];
  }
  if (lower === "opus" || lower === "fable" || lower === "sonnet" || lower === "haiku" || lower.startsWith("claude") || lower.startsWith("mythos")) {
    return ["anthropic", "claude", "openrouter", "opencode", "openai", "gemini", "codex"];
  }
  if (lower.startsWith("gpt-") || lower.startsWith("o1") || lower.startsWith("o3") || lower.startsWith("o4") || lower.startsWith("codex")) {
    return ["openai", "codex", "openrouter", "opencode", "anthropic", "claude", "gemini"];
  }
  if (lower.startsWith("gemini")) {
    return ["gemini", "opencode", "openrouter", "openai", "anthropic", "claude", "codex"];
  }
  return ["anthropic", "openai", "openrouter", "gemini", "claude", "opencode", "codex"];
}

/** Resolve which concrete backend to run for `(requested, model)`. */
export function resolveBackend(
  requested: AdvisorBackend,
  model: string,
  deps: Pick<BackendDeps, "env" | "which">,
): { readonly ok: true; readonly backend: ConcreteBackend } | { readonly ok: false; readonly what: string; readonly fix: string } {
  const probes = detectBackends(deps);
  const byName = new Map(probes.map((p) => [p.backend, p]));

  if (requested !== "auto") {
    const probe = byName.get(requested)!;
    if (!probe.available) {
      return {
        ok: false,
        what: `advisor backend '${requested}' is not ready (${probe.via})`,
        fix: `${probe.via}, or pick another backend with 'eris advisor set --backend <name>' (available: ${probes.filter((p) => p.available).map((p) => p.backend).join(", ") || "none"}).`,
      };
    }
    return { ok: true, backend: requested };
  }

  for (const candidate of preferredOrderForModel(model)) {
    if (byName.get(candidate)?.available) {
      return { ok: true, backend: candidate };
    }
  }

  return {
    ok: false,
    what: "no advisor backend is available on this machine (no provider API key and no claude/opencode/codex CLI found)",
    fix: "Set ANTHROPIC_API_KEY, OPENAI_API_KEY, OPENROUTER_API_KEY, or GEMINI_API_KEY — or install and sign in to Claude Code (`claude`), OpenCode (`opencode`), or Codex (`codex`). No Eris account is required.",
  };
}

function stripTrailingSlash(url: string): string {
  return url.replace(/\/+$/, "");
}

function validateBaseUrl(url: string, label: string): string | null {
  return bearerOriginProblem(url, label);
}

function extractApiErrorMessage(bodyText: string, status: number): string {
  const parsed = jsonOf(bodyText);
  if (typeof parsed === "object" && parsed !== null) {
    const obj = parsed as Record<string, unknown>;
    const err = obj.error;
    if (typeof err === "object" && err !== null && typeof (err as Record<string, unknown>).message === "string") {
      return `HTTP ${status}: ${(err as Record<string, unknown>).message}`;
    }
    if (typeof obj.message === "string") return `HTTP ${status}: ${obj.message}`;
  }
  const snippet = bodyText.trim().slice(0, 240);
  return snippet !== "" ? `HTTP ${status}: ${snippet}` : `HTTP ${status}`;
}

async function callAnthropic(
  model: string,
  parts: AdvisorPromptParts,
  maxTokens: number,
  baseUrlOverride: string | null,
  deps: BackendDeps,
): Promise<AdvisorCallOutcome> {
  const apiKey = nonEmptyEnv(deps.env, "ANTHROPIC_API_KEY");
  if (apiKey === null) {
    return { ok: false, slug: "advisor-backend-missing", what: "ANTHROPIC_API_KEY is not set", fix: "Export ANTHROPIC_API_KEY, or use '--backend claude' with your Claude subscription." };
  }
  const rawBase = baseUrlOverride ?? nonEmptyEnv(deps.env, "ANTHROPIC_BASE_URL") ?? DEFAULT_ANTHROPIC_BASE_URL;
  const originProblem = validateBaseUrl(rawBase, "Anthropic base URL");
  if (originProblem !== null) {
    return { ok: false, slug: "advisor-usage", what: originProblem, fix: "Use an https:// URL (or http://localhost for a local proxy)." };
  }
  const base = stripTrailingSlash(rawBase);
  const url = base.endsWith("/v1/messages") ? base : base.endsWith("/v1") ? `${base}/messages` : `${base}/v1/messages`;

  const userContent: Array<Record<string, unknown>> = [];
  if (parts.cachedPrefix !== null && parts.cachedPrefix !== "") {
    userContent.push({ type: "text", text: parts.cachedPrefix, cache_control: { type: "ephemeral" } });
  }
  userContent.push({ type: "text", text: parts.dynamicBody });

  const body = JSON.stringify({
    model,
    max_tokens: maxTokens,
    system: [{ type: "text", text: parts.system, cache_control: { type: "ephemeral" } }],
    messages: [{ role: "user", content: userContent }],
  });

  const ans = await httpAnswer({
    method: "POST",
    url,
    headers: {
      "content-type": "application/json",
      "x-api-key": apiKey,
      "anthropic-version": "2023-06-01",
    },
    body,
    timeoutMs: deps.timeoutMs ?? ADVISOR_TIMEOUT_MS,
    maxBytes: ADVISOR_MAX_BYTES,
    fetch: deps.fetch,
  });

  if (ans.kind === "timeout") {
    return { ok: false, slug: "advisor-call-failed", what: `Anthropic advisor call (${model}) timed out`, fix: "Retry, narrow attached context, or choose a faster advisor model." };
  }
  if (ans.kind === "unreachable") {
    return { ok: false, slug: "advisor-call-failed", what: `Anthropic advisor endpoint could not be reached: ${ans.message}`, fix: "Check network connectivity and ANTHROPIC_BASE_URL." };
  }
  if (ans.status < 200 || ans.status >= 300) {
    return { ok: false, slug: "advisor-call-failed", what: `Anthropic advisor call (${model}) failed: ${extractApiErrorMessage(ans.text, ans.status)}`, fix: "Verify ANTHROPIC_API_KEY, model availability, and account credits." };
  }

  const parsed = jsonOf(ans.text) as Record<string, unknown> | undefined;
  const content = Array.isArray(parsed?.content) ? parsed.content : [];
  const text = content
    .filter((b): b is { type: "text"; text: string } => typeof b === "object" && b !== null && (b as Record<string, unknown>).type === "text" && typeof (b as Record<string, unknown>).text === "string")
    .map((b) => b.text)
    .join("\n")
    .trim();

  if (text === "") {
    return { ok: false, slug: "advisor-call-failed", what: `Anthropic advisor (${model}) returned an empty response`, fix: "Retry the consultation or check the model ID." };
  }

  const u = (typeof parsed?.usage === "object" && parsed.usage !== null ? parsed.usage : {}) as Record<string, unknown>;
  const cacheRead = typeof u.cache_read_input_tokens === "number" ? u.cache_read_input_tokens : 0;
  const cacheCreate = typeof u.cache_creation_input_tokens === "number" ? u.cache_creation_input_tokens : 0;
  const inputTokens = (typeof u.input_tokens === "number" ? u.input_tokens : 0) + cacheRead + cacheCreate;
  const outputTokens = typeof u.output_tokens === "number" ? u.output_tokens : undefined;

  return {
    ok: true,
    result: {
      backend: "anthropic",
      model: typeof parsed?.model === "string" ? parsed.model : model,
      advice: text,
      usage: {
        inputTokens,
        outputTokens,
        cacheReadTokens: cacheRead,
        cacheCreationTokens: cacheCreate,
      },
      cached: cacheRead > 0,
    },
  };
}

async function callOpenAiCompatible(
  backend: "openai" | "openrouter",
  model: string,
  parts: AdvisorPromptParts,
  maxTokens: number,
  baseUrlOverride: string | null,
  deps: BackendDeps,
): Promise<AdvisorCallOutcome> {
  const envKeyName = backend === "openrouter" ? "OPENROUTER_API_KEY" : "OPENAI_API_KEY";
  const apiKey = nonEmptyEnv(deps.env, envKeyName);
  if (apiKey === null) {
    return { ok: false, slug: "advisor-backend-missing", what: `${envKeyName} is not set`, fix: `Export ${envKeyName} or pick another backend with '--backend'.` };
  }
  const rawBase = baseUrlOverride ?? (backend === "openrouter" ? DEFAULT_OPENROUTER_BASE_URL : nonEmptyEnv(deps.env, "OPENAI_BASE_URL") ?? DEFAULT_OPENAI_BASE_URL);
  const originProblem = validateBaseUrl(rawBase, `${backend} base URL`);
  if (originProblem !== null) {
    return { ok: false, slug: "advisor-usage", what: originProblem, fix: "Use an https:// URL (or http://localhost for a local proxy)." };
  }
  const base = stripTrailingSlash(rawBase);
  const url = base.endsWith("/chat/completions") ? base : `${base}/chat/completions`;

  const lower = model.toLowerCase();
  const usesCompletionTokens = backend === "openai" && /^(o1|o3|o4|gpt-5)/.test(lower);
  const payload: Record<string, unknown> = {
    model,
    messages: [
      { role: "system", content: parts.system },
      { role: "user", content: flattenUserPrompt(parts) },
    ],
    ...(usesCompletionTokens ? { max_completion_tokens: maxTokens } : { max_tokens: maxTokens }),
  };

  const headers: Record<string, string> = {
    "content-type": "application/json",
    authorization: `Bearer ${apiKey}`,
    ...(backend === "openrouter" ? { "http-referer": "https://github.com/sibylline-labs/eris", "x-title": "eris advisor" } : {}),
  };

  const ans = await httpAnswer({
    method: "POST",
    url,
    headers,
    body: JSON.stringify(payload),
    timeoutMs: deps.timeoutMs ?? ADVISOR_TIMEOUT_MS,
    maxBytes: ADVISOR_MAX_BYTES,
    fetch: deps.fetch,
  });

  if (ans.kind === "timeout") {
    return { ok: false, slug: "advisor-call-failed", what: `${backend} advisor call (${model}) timed out`, fix: "Retry, narrow attached context, or choose a faster advisor model." };
  }
  if (ans.kind === "unreachable") {
    return { ok: false, slug: "advisor-call-failed", what: `${backend} advisor endpoint could not be reached: ${ans.message}`, fix: "Check network connectivity and base URL." };
  }
  if (ans.status < 200 || ans.status >= 300) {
    return { ok: false, slug: "advisor-call-failed", what: `${backend} advisor call (${model}) failed: ${extractApiErrorMessage(ans.text, ans.status)}`, fix: `Verify ${envKeyName} and model ID '${model}'.` };
  }

  const parsed = jsonOf(ans.text) as Record<string, unknown> | undefined;
  const choices = Array.isArray(parsed?.choices) ? parsed.choices : [];
  const first = choices[0] as Record<string, unknown> | undefined;
  const message = (typeof first?.message === "object" && first.message !== null ? first.message : {}) as Record<string, unknown>;
  const content = message.content;
  const text = typeof content === "string"
    ? content.trim()
    : Array.isArray(content)
      ? content
          .filter((p): p is { text: string } => typeof p === "object" && p !== null && typeof (p as Record<string, unknown>).text === "string")
          .map((p) => p.text)
          .join("\n")
          .trim()
      : "";

  if (text === "") {
    return { ok: false, slug: "advisor-call-failed", what: `${backend} advisor (${model}) returned an empty response`, fix: "Retry the consultation or check the model ID." };
  }

  const u = (typeof parsed?.usage === "object" && parsed.usage !== null ? parsed.usage : {}) as Record<string, unknown>;
  const promptDetails = (typeof u.prompt_tokens_details === "object" && u.prompt_tokens_details !== null ? u.prompt_tokens_details : {}) as Record<string, unknown>;
  const cachedTokens = typeof promptDetails.cached_tokens === "number" ? promptDetails.cached_tokens : 0;

  return {
    ok: true,
    result: {
      backend,
      model: typeof parsed?.model === "string" ? parsed.model : model,
      advice: text,
      usage: {
        inputTokens: typeof u.prompt_tokens === "number" ? u.prompt_tokens : undefined,
        outputTokens: typeof u.completion_tokens === "number" ? u.completion_tokens : undefined,
        cacheReadTokens: cachedTokens > 0 ? cachedTokens : undefined,
      },
      cached: cachedTokens > 0,
    },
  };
}

async function callGemini(
  model: string,
  parts: AdvisorPromptParts,
  maxTokens: number,
  baseUrlOverride: string | null,
  deps: BackendDeps,
): Promise<AdvisorCallOutcome> {
  const apiKey = nonEmptyEnv(deps.env, "GEMINI_API_KEY") ?? nonEmptyEnv(deps.env, "GOOGLE_API_KEY");
  if (apiKey === null) {
    return { ok: false, slug: "advisor-backend-missing", what: "GEMINI_API_KEY (or GOOGLE_API_KEY) is not set", fix: "Export GEMINI_API_KEY or pick another backend with '--backend'." };
  }
  const rawBase = baseUrlOverride ?? DEFAULT_GEMINI_BASE_URL;
  const originProblem = validateBaseUrl(rawBase, "Gemini base URL");
  if (originProblem !== null) {
    return { ok: false, slug: "advisor-usage", what: originProblem, fix: "Use an https:// URL (or http://localhost for a local proxy)." };
  }
  const url = `${stripTrailingSlash(rawBase)}/models/${encodeURIComponent(model)}:generateContent`;

  const body = JSON.stringify({
    systemInstruction: { parts: [{ text: parts.system }] },
    contents: [{ role: "user", parts: [{ text: flattenUserPrompt(parts) }] }],
    generationConfig: { maxOutputTokens: maxTokens },
  });

  const ans = await httpAnswer({
    method: "POST",
    url,
    headers: {
      "content-type": "application/json",
      "x-goog-api-key": apiKey,
    },
    body,
    timeoutMs: deps.timeoutMs ?? ADVISOR_TIMEOUT_MS,
    maxBytes: ADVISOR_MAX_BYTES,
    fetch: deps.fetch,
  });

  if (ans.kind === "timeout") {
    return { ok: false, slug: "advisor-call-failed", what: `Gemini advisor call (${model}) timed out`, fix: "Retry, narrow attached context, or choose a faster advisor model." };
  }
  if (ans.kind === "unreachable") {
    return { ok: false, slug: "advisor-call-failed", what: `Gemini advisor endpoint could not be reached: ${ans.message}`, fix: "Check network connectivity." };
  }
  if (ans.status < 200 || ans.status >= 300) {
    return { ok: false, slug: "advisor-call-failed", what: `Gemini advisor call (${model}) failed: ${extractApiErrorMessage(ans.text, ans.status)}`, fix: `Verify GEMINI_API_KEY and model ID '${model}'.` };
  }

  const parsed = jsonOf(ans.text) as Record<string, unknown> | undefined;
  const candidates = Array.isArray(parsed?.candidates) ? parsed.candidates : [];
  const first = candidates[0] as Record<string, unknown> | undefined;
  const content = (typeof first?.content === "object" && first.content !== null ? first.content : {}) as Record<string, unknown>;
  const replyParts = Array.isArray(content.parts) ? content.parts : [];
  const text = replyParts
    .filter((p): p is { text: string } => typeof p === "object" && p !== null && typeof (p as Record<string, unknown>).text === "string")
    .map((p) => p.text)
    .join("\n")
    .trim();

  if (text === "") {
    return { ok: false, slug: "advisor-call-failed", what: `Gemini advisor (${model}) returned an empty response`, fix: "Retry the consultation or check the model ID." };
  }

  const meta = (typeof parsed?.usageMetadata === "object" && parsed.usageMetadata !== null ? parsed.usageMetadata : {}) as Record<string, unknown>;
  const cachedTokens = typeof meta.cachedContentTokenCount === "number" ? meta.cachedContentTokenCount : 0;

  return {
    ok: true,
    result: {
      backend: "gemini",
      model,
      advice: text,
      usage: {
        inputTokens: typeof meta.promptTokenCount === "number" ? meta.promptTokenCount : undefined,
        outputTokens: typeof meta.candidatesTokenCount === "number" ? meta.candidatesTokenCount : undefined,
        cacheReadTokens: cachedTokens > 0 ? cachedTokens : undefined,
      },
      cached: cachedTokens > 0,
    },
  };
}

/** Child environment for local agent CLIs: strips Eris bearers and Claude nested-session guards. */
function localCliEnv(env: Env): Record<string, string | undefined> {
  const clean = withoutBearers(env);
  delete clean.CLAUDECODE;
  delete clean.CLAUDE_CODE_ENTRYPOINT;
  delete clean.CLAUDE_CODE_SESSION_ID;
  return clean;
}

/** Parse the final JSON result object emitted by `claude -p --output-format json` (tolerating leading warning lines). */
export function parseClaudePrintJson(stdout: string): Record<string, unknown> | null {
  const trimmed = stdout.trim();
  if (trimmed === "") return null;
  const whole = jsonOf(trimmed);
  if (typeof whole === "object" && whole !== null) return whole as Record<string, unknown>;
  const lines = trimmed.split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]!.trim();
    if (!line.startsWith("{")) continue;
    const obj = jsonOf(line);
    if (typeof obj === "object" && obj !== null) return obj as Record<string, unknown>;
  }
  return null;
}

async function callClaudeCli(model: string, parts: AdvisorPromptParts, deps: BackendDeps): Promise<AdvisorCallOutcome> {
  const bin = findBin("claude", deps);
  if (bin === null) {
    return { ok: false, slug: "advisor-backend-missing", what: "Claude Code (`claude`) was not found on PATH", fix: "Install Claude Code or set ANTHROPIC_API_KEY." };
  }
  const runner = deps.runner ?? nodeRunner;
  const res = await runner.run(
    [
      bin,
      "-p",
      "--model",
      model,
      "--tools",
      "",
      "--strict-mcp-config",
      "--no-session-persistence",
      "--output-format",
      "json",
      "--system-prompt",
      parts.system,
    ],
    {
      cwd: deps.cwd,
      env: localCliEnv(deps.env),
      timeoutMs: deps.timeoutMs ?? ADVISOR_TIMEOUT_MS,
      input: flattenUserPrompt(parts),
    },
  );

  if (res.kind === "timeout") {
    return { ok: false, slug: "advisor-call-failed", what: `claude advisor call (${model}) timed out`, fix: "Retry, narrow attached context, or pick a faster model." };
  }
  const stdout = res.stdout.toString("utf8");
  const stderr = res.stderr.toString("utf8").trim();
  const parsed = parseClaudePrintJson(stdout);
  if (parsed !== null) {
    if (parsed.is_error === true) {
      const msg = typeof parsed.result === "string" && parsed.result.trim() !== "" ? parsed.result.trim() : stderr || "claude returned an error";
      return { ok: false, slug: "advisor-call-failed", what: `claude advisor (${model}) failed: ${msg}`, fix: "Check your Claude sign-in (`claude`), model alias, or API credits." };
    }
    const text = typeof parsed.result === "string" ? parsed.result.trim() : "";
    if (text === "") {
      return { ok: false, slug: "advisor-call-failed", what: `claude advisor (${model}) returned an empty response`, fix: "Retry the consultation or check the model alias." };
    }
    const u = (typeof parsed.usage === "object" && parsed.usage !== null ? parsed.usage : {}) as Record<string, unknown>;
    const cacheRead = typeof u.cache_read_input_tokens === "number" ? u.cache_read_input_tokens : 0;
    const cacheCreate = typeof u.cache_creation_input_tokens === "number" ? u.cache_creation_input_tokens : 0;
    const inputTokens = (typeof u.input_tokens === "number" ? u.input_tokens : 0) + cacheRead + cacheCreate;
    const outputTokens = typeof u.output_tokens === "number" ? u.output_tokens : undefined;
    const costUsd = typeof parsed.total_cost_usd === "number" ? parsed.total_cost_usd : undefined;
    const modelKeys = typeof parsed.modelUsage === "object" && parsed.modelUsage !== null ? Object.keys(parsed.modelUsage as Record<string, unknown>) : [];
    return {
      ok: true,
      result: {
        backend: "claude",
        model: modelKeys[0] ?? model,
        advice: text,
        usage: { inputTokens, outputTokens, cacheReadTokens: cacheRead, cacheCreationTokens: cacheCreate, costUsd },
        cached: cacheRead > 0,
      },
    };
  }

  if (res.kind !== "ok") {
    return {
      ok: false,
      slug: "advisor-call-failed",
      what: `claude advisor (${model}) exited with error: ${(stderr || stdout).slice(0, 240) || "unknown error"}`,
      fix: "Verify `claude` is signed in and accepts `--model " + model + "`.",
    };
  }
  return {
    ok: true,
    result: { backend: "claude", model, advice: stdout.trim(), usage: {}, cached: false },
  };
}

/** Parse OpenCode `--format json` NDJSON output into assistant text. */
export function parseOpencodeJsonLines(stdout: string): string {
  const chunks: string[] = [];
  for (const line of stdout.split("\n")) {
    const t = line.trim();
    if (!t.startsWith("{")) continue;
    const obj = jsonOf(t) as Record<string, unknown> | undefined;
    if (obj === undefined) continue;
    if (obj.type === "text") {
      const part = obj.part as Record<string, unknown> | undefined;
      if (typeof part?.text === "string") chunks.push(part.text);
      else if (typeof obj.text === "string") chunks.push(obj.text);
    } else if (typeof obj.result === "string") {
      chunks.push(obj.result);
    }
  }
  return chunks.join("").trim();
}

async function callOpencodeCli(model: string, parts: AdvisorPromptParts, deps: BackendDeps): Promise<AdvisorCallOutcome> {
  const bin = findBin("opencode", deps);
  if (bin === null) {
    return { ok: false, slug: "advisor-backend-missing", what: "OpenCode (`opencode`) was not found on PATH", fix: "Install OpenCode or configure a provider API key." };
  }
  const runner = deps.runner ?? nodeRunner;
  const combined = `${parts.system}\n\n---\n\n${flattenUserPrompt(parts)}`;
  const res = await runner.run([bin, "run", "--model", model, "--format", "json", "--archived", combined], {
    cwd: deps.cwd,
    env: localCliEnv(deps.env),
    timeoutMs: deps.timeoutMs ?? ADVISOR_TIMEOUT_MS,
  });

  if (res.kind === "timeout") {
    return { ok: false, slug: "advisor-call-failed", what: `opencode advisor call (${model}) timed out`, fix: "Retry, narrow attached context, or pick a faster model." };
  }
  const stdout = res.stdout.toString("utf8");
  const stderr = res.stderr.toString("utf8").trim();
  if (res.kind !== "ok") {
    return { ok: false, slug: "advisor-call-failed", what: `opencode advisor (${model}) failed: ${(stderr || stdout).slice(0, 240) || "unknown error"}`, fix: "Check `opencode auth` and model format `provider/model`." };
  }
  const parsedText = parseOpencodeJsonLines(stdout);
  const advice = parsedText !== "" ? parsedText : stdout.trim();
  if (advice === "") {
    return { ok: false, slug: "advisor-call-failed", what: `opencode advisor (${model}) returned an empty response`, fix: "Verify the model name with `opencode models`." };
  }
  return { ok: true, result: { backend: "opencode", model, advice, usage: {}, cached: false } };
}

async function callCodexCli(model: string, parts: AdvisorPromptParts, deps: BackendDeps): Promise<AdvisorCallOutcome> {
  const bin = findBin("codex", deps);
  if (bin === null) {
    return { ok: false, slug: "advisor-backend-missing", what: "Codex CLI (`codex`) was not found on PATH", fix: "Install Codex CLI or set OPENAI_API_KEY." };
  }
  const runner = deps.runner ?? nodeRunner;
  const combined = `${parts.system}\n\n---\n\n${flattenUserPrompt(parts)}`;
  const res = await runner.run([bin, "exec", "-m", model, "--sandbox", "read-only", "-"], {
    cwd: deps.cwd,
    env: localCliEnv(deps.env),
    timeoutMs: deps.timeoutMs ?? ADVISOR_TIMEOUT_MS,
    input: combined,
  });

  if (res.kind === "timeout") {
    return { ok: false, slug: "advisor-call-failed", what: `codex advisor call (${model}) timed out`, fix: "Retry or narrow attached context." };
  }
  const stdout = res.stdout.toString("utf8").trim();
  const stderr = res.stderr.toString("utf8").trim();
  if (res.kind !== "ok") {
    return { ok: false, slug: "advisor-call-failed", what: `codex advisor (${model}) failed: ${(stderr || stdout).slice(0, 240) || "unknown error"}`, fix: "Verify `codex` authentication and model name." };
  }
  if (stdout === "") {
    return { ok: false, slug: "advisor-call-failed", what: `codex advisor (${model}) returned an empty response`, fix: "Retry or pass an explicit model with `--model`." };
  }
  return { ok: true, result: { backend: "codex", model, advice: stdout, usage: {}, cached: false } };
}

/** Invoke the resolved advisor backend with the given prompt parts. */
export async function invokeAdvisor(input: {
  readonly requestedBackend: AdvisorBackend;
  readonly requestedModel: string;
  readonly maxTokens: number;
  readonly baseUrl: string | null;
  readonly parts: AdvisorPromptParts;
  readonly deps: BackendDeps;
}): Promise<AdvisorCallOutcome> {
  const resolved = resolveBackend(input.requestedBackend, input.requestedModel, input.deps);
  if (!resolved.ok) {
    return { ok: false, slug: "advisor-backend-missing", what: resolved.what, fix: resolved.fix };
  }
  const backend = resolved.backend;
  const model = resolveModelForBackend(input.requestedModel, backend);

  switch (backend) {
    case "anthropic":
      return callAnthropic(model, input.parts, input.maxTokens, input.baseUrl, input.deps);
    case "openai":
      return callOpenAiCompatible("openai", model, input.parts, input.maxTokens, input.baseUrl, input.deps);
    case "openrouter":
      return callOpenAiCompatible("openrouter", model, input.parts, input.maxTokens, input.baseUrl, input.deps);
    case "gemini":
      return callGemini(model, input.parts, input.maxTokens, input.baseUrl, input.deps);
    case "claude":
      return callClaudeCli(model, input.parts, input.deps);
    case "opencode":
      return callOpencodeCli(model, input.parts, input.deps);
    case "codex":
      return callCodexCli(model, input.parts, input.deps);
  }
}

/** Format a compact one-line usage footer (`claude-opus-4-6 · anthropic · read 12.4k (82% cached) · wrote 180`). */
export function formatUsageFooter(r: AdvisorCallResult): string {
  const short = (n: number): string => (n < 1000 ? `${n}` : `${(n / 1000).toFixed(1)}k`);
  const bits: string[] = [r.model, r.backend];
  if (r.usage.inputTokens !== undefined && r.usage.inputTokens > 0) {
    const pct = r.usage.cacheReadTokens !== undefined && r.usage.cacheReadTokens > 0
      ? ` (${Math.round((100 * r.usage.cacheReadTokens) / r.usage.inputTokens)}% cached)`
      : "";
    bits.push(`read ${short(r.usage.inputTokens)}${pct}`);
  }
  if (r.usage.outputTokens !== undefined && r.usage.outputTokens > 0) {
    bits.push(`wrote ${short(r.usage.outputTokens)}`);
  }
  if (r.usage.costUsd !== undefined && r.usage.costUsd > 0) {
    bits.push(`~$${r.usage.costUsd.toFixed(3)}`);
  }
  return bits.join(" · ");
}
