/**
 * advisor.ts — `eris advisor`: cross-harness, zero-Eris-auth second-opinion advisor
 * (docs/ADVISOR.md).
 *
 * Subcommands:
 *   ask        — consult the advisor model once from CLI or shell
 *   mcp        — run the stdio MCP server exposing the read-only `advisor` tool
 *   status     — show active config, detected backends and wired harnesses
 *   set        — persist defaults in ~/.eris/advisor.json (no secrets stored)
 *   on / off   — toggle the advisor on or off
 *   setup      — wire `eris advisor mcp` into detected harnesses + install `eris-advisor` skill
 *   uninstall  — remove `eris advisor` MCP registrations from harnesses
 */

import { existsSync } from "node:fs";
import { homedir } from "node:os";
import {
  bearerOriginProblem,
  bindRows,
  CliExit,
  nodeRunner,
  readEnv,
  renderFailureBlock,
  runErisVerb,
  shownWord,
  withoutBearers,
  type Runner,
  type VerbContext,
  type VerbHandler,
} from "../../src/cli/gateway";
import { detectBackends, formatUsageFooter, invokeAdvisor, resolveBackend } from "./backends";
import {
  ADVISOR_BACKENDS,
  advisorConfigPath,
  isValidModelName,
  loadAdvisorConfig,
  MAX_MAX_TOKENS,
  MIN_MAX_TOKENS,
  parseBackend,
  parseBoundedInt,
  resolveModelForBackend,
  saveAdvisorConfig,
  type AdvisorBackend,
  type AdvisorConfig,
} from "./config";
import { ADVISOR_ROWS } from "./index";
import { serveAdvisorMcp } from "./mcp";
import { buildAdvisorPrompt, DEFAULT_QUESTION } from "./prompt";
import { inspectHarnesses, resolveTargetHarnesses, SUPPORTED_HARNESSES, unwireHarness, wireHarness, type HarnessAction } from "./setup";
import { findSessionTranscript, readAttachedFiles, readRepoDiff, readTranscriptFile, scrubContext } from "./transcript";

const { groupArgs, readVerbArgs } = bindRows(ADVISOR_ROWS);

export interface AdvisorDeps {
  readonly cwd?: string | undefined;
  readonly fetch?: typeof globalThis.fetch | undefined;
  readonly runner?: Runner | undefined;
  readonly which?: ((bin: string) => string | null) | undefined;
  readonly stdinText?: (() => Promise<string>) | undefined;
  readonly mcpCommand?: string | undefined;
  readonly installSkill?: ((ctx: VerbContext) => Promise<{ readonly ok: boolean; readonly detail: string }>) | undefined;
}

const USAGE = `Usage: eris advisor <command>

Consult a stronger advisor model mid-task across coding harnesses — no Eris login
required. Uses your own provider API key (Anthropic, OpenAI, OpenRouter, Gemini)
or local CLI subscription (Claude Code, OpenCode, Codex).

Commands:
  ask [<question>]    Ask the advisor model for strategic guidance
  mcp                 Run the stdio MCP server exposing the 'advisor' tool
  status              Show active model, backend, limits, detected backends and harnesses
  set [<model>]       Save defaults (model, --backend, --limit, --max-tokens, --subagents)
  on                  Turn the advisor on
  off                 Turn the advisor off
  setup               Wire 'eris advisor mcp' into detected harnesses + install skill
  uninstall           Remove 'eris advisor' MCP entries from harnesses

Quick start:
  eris advisor setup                    # wire into Claude Code, OpenCode, Cursor, Codex
  eris advisor set opus                 # default model (opus, fable, sonnet, o3, ...)
  eris advisor ask "check my plan" --diff

See docs/ADVISOR.md.
`;

function fail(slug: string, ctx: VerbContext, what: string, fix: string): never {
  ctx.stderr.write(renderFailureBlock({ slug, what, fix }, ctx.erisDir));
  throw new CliExit(1);
}

function resolveHome(ctx: VerbContext): string {
  return readEnv(ctx.env, "HOME") || homedir();
}

function loadConfigOrFail(ctx: VerbContext, home: string): { readonly config: AdvisorConfig; readonly exists: boolean; readonly path: string } {
  const loaded = loadAdvisorConfig(home);
  if (!loaded.ok) {
    fail("advisor-config-invalid", ctx, loaded.reason, `Fix or remove ${loaded.path}, then re-run.`);
  }
  return loaded;
}

async function readStdin(deps: AdvisorDeps): Promise<string> {
  if (deps.stdinText !== undefined) return deps.stdinText();
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function buildConfigPayload(ctx: VerbContext, home: string, config: AdvisorConfig, deps: AdvisorDeps) {
  const probes = detectBackends({ env: ctx.env, which: deps.which });
  const resolved = resolveBackend(config.backend, config.model, { env: ctx.env, which: deps.which });
  const harnesses = inspectHarnesses(home);
  return {
    schema: "eris.advisor.config/1",
    configPath: advisorConfigPath(home),
    enabled: config.enabled,
    model: config.model,
    backend: config.backend,
    resolvedBackend: resolved.ok ? resolved.backend : null,
    resolvedModel: resolved.ok ? resolveModelForBackend(config.model, resolved.backend) : null,
    limit: config.limit,
    maxTokens: config.maxTokens,
    allowSubagents: config.allowSubagents,
    baseUrl: config.baseUrl,
    backends: probes,
    harnesses,
  };
}

function renderStatusText(doc: ReturnType<typeof buildConfigPayload>): string {
  const lines: string[] = [];
  lines.push(`Advisor: ${doc.enabled ? "on" : "off"}`);
  lines.push(`Model: ${doc.model}${doc.resolvedModel && doc.resolvedModel !== doc.model ? ` -> ${doc.resolvedModel}` : ""}`);
  lines.push(`Backend: ${doc.backend}${doc.resolvedBackend ? ` (active: ${doc.resolvedBackend})` : " (none available)"}`);
  lines.push(`Session limit: ${doc.limit > 0 ? `${doc.limit} call(s)` : "unlimited"} · max tokens: ${doc.maxTokens} · subagents: ${doc.allowSubagents ? "on" : "off"}`);
  if (doc.baseUrl !== null) lines.push(`Base URL: ${doc.baseUrl}`);
  const ready = doc.backends.filter((b) => b.available).map((b) => `${b.backend} (${b.via})`);
  lines.push(`Ready backends: ${ready.length > 0 ? ready.join(", ") : "none"}`);
  const wired = doc.harnesses.filter((h) => h.configured).map((h) => h.harness);
  const detected = doc.harnesses.filter((h) => h.detected).map((h) => `${h.harness}${h.configured ? " [wired]" : ""}`);
  lines.push(`Harnesses: ${detected.length > 0 ? detected.join(", ") : (wired.length > 0 ? wired.join(", ") : "none detected")}`);
  return `${lines.join("\n")}\n`;
}

function parseOptionalBackend(ctx: VerbContext, raw: string | undefined): AdvisorBackend | undefined {
  if (raw === undefined) return undefined;
  const parsed = parseBackend(raw);
  if (parsed === null) {
    fail("advisor-usage", ctx, `unknown backend '${shownWord(raw)}'`, `Choose one of: ${ADVISOR_BACKENDS.join(", ")}.`);
  }
  return parsed;
}

function parseOptionalIntFlag(ctx: VerbContext, flag: string, raw: string | undefined, min: number, max: number): number | undefined {
  if (raw === undefined) return undefined;
  const parsed = parseBoundedInt(raw, min, max);
  if (parsed === null) {
    fail("advisor-usage", ctx, `${flag} must be an integer between ${min} and ${max}`, `Pass a valid integer to ${flag}.`);
  }
  return parsed;
}

function parseOptionalBaseUrl(ctx: VerbContext, raw: string | undefined): string | null | undefined {
  if (raw === undefined) return undefined;
  const trimmed = raw.trim();
  if (trimmed === "" || trimmed === "default" || trimmed === "none") return null;
  const problem = bearerOriginProblem(trimmed, "--base-url");
  if (problem !== null) {
    fail("advisor-usage", ctx, problem, "Use an https:// URL (or http://localhost for a local proxy), or pass --base-url default to clear it.");
  }
  return trimmed;
}

async function handleStatus(args: readonly string[], ctx: VerbContext, deps: AdvisorDeps): Promise<number> {
  const parsed = readVerbArgs("advisor status", args, ctx);
  if (parsed === null) return 0;
  const home = resolveHome(ctx);
  const { config } = loadConfigOrFail(ctx, home);
  const doc = buildConfigPayload(ctx, home, config, deps);
  ctx.stdout.write(ctx.format === "json" ? `${JSON.stringify(doc)}\n` : renderStatusText(doc));
  return 0;
}

async function handleSet(args: readonly string[], ctx: VerbContext, deps: AdvisorDeps): Promise<number> {
  const parsed = readVerbArgs("advisor set", args, ctx);
  if (parsed === null) return 0;
  const home = resolveHome(ctx);
  const { config } = loadConfigOrFail(ctx, home);

  const modelArg = parsed.pos[0];
  let enabled = config.enabled;
  let model = config.model;
  if (modelArg !== undefined) {
    const lower = modelArg.trim().toLowerCase();
    if (lower === "off") {
      enabled = false;
    } else if (lower === "on") {
      enabled = true;
    } else {
      if (!isValidModelName(modelArg)) {
        fail("advisor-usage", ctx, `invalid advisor model '${shownWord(modelArg)}'`, "Pass an alias (opus, fable, sonnet, haiku) or a valid model ID.");
      }
      model = modelArg.trim();
      enabled = true;
    }
  }

  const backend = parseOptionalBackend(ctx, parsed.flags["--backend"]) ?? config.backend;
  const limit = parseOptionalIntFlag(ctx, "--limit", parsed.flags["--limit"], 0, 1000) ?? config.limit;
  const maxTokens = parseOptionalIntFlag(ctx, "--max-tokens", parsed.flags["--max-tokens"], MIN_MAX_TOKENS, MAX_MAX_TOKENS) ?? config.maxTokens;
  const baseUrlOpt = parseOptionalBaseUrl(ctx, parsed.flags["--base-url"]);
  const baseUrl = baseUrlOpt === undefined ? config.baseUrl : baseUrlOpt;

  let allowSubagents = config.allowSubagents;
  const subRaw = parsed.flags["--subagents"];
  if (subRaw !== undefined) {
    const lower = subRaw.trim().toLowerCase();
    if (lower === "on" || lower === "true") allowSubagents = true;
    else if (lower === "off" || lower === "false") allowSubagents = false;
    else fail("advisor-usage", ctx, `--subagents must be 'on' or 'off', got '${shownWord(subRaw)}'`, "Pass --subagents on or --subagents off.");
  }

  const next: AdvisorConfig = { enabled, model, backend, limit, maxTokens, allowSubagents, baseUrl };
  saveAdvisorConfig(home, next);
  const doc = buildConfigPayload(ctx, home, next, deps);
  ctx.stdout.write(ctx.format === "json" ? `${JSON.stringify(doc)}\n` : renderStatusText(doc));
  return 0;
}

async function handleToggle(args: readonly string[], ctx: VerbContext, deps: AdvisorDeps, enabled: boolean): Promise<number> {
  const path = enabled ? "advisor on" : "advisor off";
  const parsed = readVerbArgs(path, args, ctx);
  if (parsed === null) return 0;
  const home = resolveHome(ctx);
  const { config } = loadConfigOrFail(ctx, home);
  const next: AdvisorConfig = { ...config, enabled };
  saveAdvisorConfig(home, next);
  const doc = buildConfigPayload(ctx, home, next, deps);
  ctx.stdout.write(ctx.format === "json" ? `${JSON.stringify(doc)}\n` : renderStatusText(doc));
  return 0;
}

async function handleAsk(args: readonly string[], ctx: VerbContext, deps: AdvisorDeps): Promise<number> {
  const parsed = readVerbArgs("advisor ask", args, ctx);
  if (parsed === null) return 0;
  const home = resolveHome(ctx);
  const cwd = deps.cwd ?? process.cwd();
  const { config } = loadConfigOrFail(ctx, home);

  if (!config.enabled && parsed.flags["--model"] === undefined) {
    fail("advisor-disabled", ctx, "the advisor is turned off", "Run 'eris advisor on' to re-enable it, or pass --model <model> for a one-off call.");
  }

  const model = parsed.flags["--model"]?.trim() ?? config.model;
  if (!isValidModelName(model)) {
    fail("advisor-usage", ctx, `invalid advisor model '${shownWord(model)}'`, "Pass an alias (opus, fable, sonnet, haiku) or a valid model ID.");
  }
  const backend = parseOptionalBackend(ctx, parsed.flags["--backend"]) ?? config.backend;
  const maxTokens = parseOptionalIntFlag(ctx, "--max-tokens", parsed.flags["--max-tokens"], MIN_MAX_TOKENS, MAX_MAX_TOKENS) ?? config.maxTokens;
  const baseUrlOpt = parseOptionalBaseUrl(ctx, parsed.flags["--base-url"]);
  const baseUrl = baseUrlOpt === undefined ? config.baseUrl : baseUrlOpt;
  const redactSecrets = !parsed.flags["--no-redact"];

  let stdinBody = "";
  if (parsed.flags["--stdin"]) {
    stdinBody = (await readStdin(deps)).trim();
  }

  const posQuestion = parsed.pos[0]?.trim() ?? "";
  let question = posQuestion;
  let extraPieces: string[] = [];
  if (parsed.flags["--context"] !== undefined && parsed.flags["--context"].trim() !== "") {
    extraPieces.push(parsed.flags["--context"].trim());
  }
  if (stdinBody !== "") {
    if (question === "") question = stdinBody;
    else extraPieces.push(stdinBody);
  }
  if (question === "" && extraPieces.length === 0 && !parsed.flags["--diff"] && parsed.flags["--file"].length === 0 && parsed.flags["--transcript"] === undefined && parsed.flags["--session"] === undefined) {
    fail(
      "advisor-usage",
      ctx,
      "nothing to ask the advisor: pass a question, --context, --file, --diff, --transcript, or --stdin",
      "Example: eris advisor ask \"Review this migration plan\" --diff",
    );
  }
  if (question === "") question = DEFAULT_QUESTION;

  let redactedCount = 0;
  const extraScrubbed = scrubContext(extraPieces.join("\n\n"), redactSecrets);
  redactedCount += extraScrubbed.redactedCount;

  const filePaths = parsed.flags["--file"];
  for (const fp of filePaths) {
    if (!existsSync(fp)) {
      fail("advisor-usage", ctx, `attached file not found: ${shownWord(fp)}`, "Check the --file path and re-run.");
    }
  }
  const attached = filePaths.length > 0 ? readAttachedFiles(filePaths, { redactSecrets }) : { files: [], redactedCount: 0 };
  redactedCount += attached.redactedCount;

  let transcriptPrefix: string | null = null;
  let transcriptRecent: string | null = null;
  let transcriptPath: string | null = null;
  if (parsed.flags["--transcript"] !== undefined) {
    transcriptPath = parsed.flags["--transcript"];
    if (!existsSync(transcriptPath)) {
      fail("advisor-usage", ctx, `transcript file not found: ${shownWord(transcriptPath)}`, "Check the --transcript path and re-run.");
    }
  } else if (parsed.flags["--session"] !== undefined) {
    transcriptPath = findSessionTranscript(home, ctx.env, parsed.flags["--session"]);
    if (transcriptPath === null) {
      fail("advisor-usage", ctx, `no Claude Code transcript found for session '${shownWord(parsed.flags["--session"])}'`, "Pass --transcript <path> or check the session ID.");
    }
  }

  if (transcriptPath !== null) {
    const rendered = readTranscriptFile(transcriptPath, { redactSecrets });
    transcriptPrefix = rendered.prefix;
    transcriptRecent = rendered.recent;
    redactedCount += rendered.redactedCount;
  }

  let gitDiff: string | null = null;
  if (parsed.flags["--diff"]) {
    const diffRes = await readRepoDiff({ runner: deps.runner ?? nodeRunner, env: withoutBearers(ctx.env) }, cwd, { redactSecrets });
    gitDiff = diffRes.diff;
    redactedCount += diffRes.redactedCount;
  }

  const parts = buildAdvisorPrompt({
    question,
    transcriptPrefix,
    transcriptRecent,
    extraContext: extraScrubbed.text,
    files: attached.files,
    gitDiff,
  });

  const outcome = await invokeAdvisor({
    requestedBackend: backend,
    requestedModel: model,
    maxTokens,
    baseUrl,
    parts,
    deps: { env: ctx.env, cwd, fetch: deps.fetch, runner: deps.runner, which: deps.which },
  });

  if (!outcome.ok) {
    fail(outcome.slug, ctx, outcome.what, outcome.fix);
  }

  const r = outcome.result;
  if (ctx.format === "json") {
    ctx.stdout.write(
      `${JSON.stringify({
        schema: "eris.advisor.ask/1",
        model: r.model,
        backend: r.backend,
        advice: r.advice,
        usage: r.usage,
        cached: r.cached,
        redactedCount,
      })}\n`,
    );
  } else {
    ctx.stdout.write(`${r.advice}\n`);
    ctx.stderr.write(`[advisor] ${formatUsageFooter(r)}${redactedCount > 0 ? ` · redacted ${redactedCount} secret(s)` : ""}\n`);
  }
  return 0;
}

async function handleMcp(args: readonly string[], ctx: VerbContext, deps: AdvisorDeps): Promise<number> {
  const parsed = readVerbArgs("advisor mcp", args, ctx);
  if (parsed === null) return 0;
  const modelOverride = parsed.flags["--model"]?.trim();
  if (modelOverride !== undefined && !isValidModelName(modelOverride)) {
    fail("advisor-usage", ctx, `invalid advisor model '${shownWord(modelOverride)}'`, "Pass an alias (opus, fable, sonnet, haiku) or a valid model ID.");
  }
  const backendOverride = parseOptionalBackend(ctx, parsed.flags["--backend"]);
  const limitOverride = parseOptionalIntFlag(ctx, "--limit", parsed.flags["--limit"], 0, 1000);
  const maxTokensOverride = parseOptionalIntFlag(ctx, "--max-tokens", parsed.flags["--max-tokens"], MIN_MAX_TOKENS, MAX_MAX_TOKENS);
  const baseUrlOpt = parseOptionalBaseUrl(ctx, parsed.flags["--base-url"]);

  return serveAdvisorMcp(ctx, {
    modelOverride,
    backendOverride,
    limitOverride,
    maxTokensOverride,
    baseUrlOverride: baseUrlOpt ?? undefined,
    cwd: deps.cwd,
    fetch: deps.fetch,
    runner: deps.runner,
    which: deps.which,
  });
}

async function handleSetup(args: readonly string[], ctx: VerbContext, deps: AdvisorDeps): Promise<number> {
  const parsed = readVerbArgs("advisor setup", args, ctx);
  if (parsed === null) return 0;
  const home = resolveHome(ctx);
  const dryRun = parsed.flags["--dry-run"];
  const targets = resolveTargetHarnesses(home, parsed.flags["--harness"]);
  if (targets === null) {
    fail("advisor-usage", ctx, "unknown --harness value", `Choose from: ${SUPPORTED_HARNESSES.join(", ")}, or all.`);
  }

  const { config } = loadConfigOrFail(ctx, home);
  let nextConfig = config;
  const modelFlag = parsed.flags["--model"]?.trim();
  const backendFlag = parseOptionalBackend(ctx, parsed.flags["--backend"]);
  if (modelFlag !== undefined) {
    if (!isValidModelName(modelFlag)) {
      fail("advisor-usage", ctx, `invalid advisor model '${shownWord(modelFlag)}'`, "Pass an alias (opus, fable, sonnet, haiku) or a valid model ID.");
    }
    nextConfig = { ...nextConfig, model: modelFlag, enabled: true };
  }
  if (backendFlag !== undefined) {
    nextConfig = { ...nextConfig, backend: backendFlag };
  }
  if (!dryRun && (modelFlag !== undefined || backendFlag !== undefined || !existsSync(advisorConfigPath(home)))) {
    saveAdvisorConfig(home, nextConfig);
  }

  const actions: HarnessAction[] = [];
  for (const h of targets) {
    const res = wireHarness(home, h, { command: deps.mcpCommand, dryRun });
    if (!res.ok) {
      fail("advisor-setup-failed", ctx, res.reason, `Fix ${res.path}, then re-run 'eris advisor setup'.`);
    }
    actions.push(res.result);
  }

  let skill: { readonly state: "installed" | "skipped" | "failed"; readonly detail?: string | undefined } = { state: "skipped" };
  if (!parsed.flags["--no-skill"]) {
    if (dryRun) {
      skill = { state: "skipped", detail: "dry-run (would install eris-advisor skill)" };
    } else if (deps.installSkill !== undefined) {
      const r = await deps.installSkill(ctx);
      skill = { state: r.ok ? "installed" : "failed", detail: r.detail };
    } else {
      const r = await runErisVerb(["skills", "install", "eris-advisor"], { env: ctx.env, timeoutMs: 30_000 });
      skill = r.kind === "ok"
        ? { state: "installed", detail: r.stdout.toString("utf8").trim() }
        : { state: "failed", detail: (r.stderr.toString("utf8") || r.stdout.toString("utf8")).trim() };
    }
  }

  const probes = detectBackends({ env: ctx.env, which: deps.which });
  const resolved = resolveBackend(nextConfig.backend, nextConfig.model, { env: ctx.env, which: deps.which });
  const doc = {
    schema: "eris.advisor.setup/1",
    action: "setup",
    dryRun,
    model: nextConfig.model,
    backend: nextConfig.backend,
    resolvedBackend: resolved.ok ? resolved.backend : null,
    harnesses: actions,
    skill,
    backendsReady: probes.filter((p) => p.available).map((p) => p.backend),
  };

  if (ctx.format === "json") {
    ctx.stdout.write(`${JSON.stringify(doc)}\n`);
  } else {
    const lines: string[] = [];
    lines.push(`${dryRun ? "[dry-run] " : ""}eris advisor setup (model: ${nextConfig.model}, backend: ${resolved.ok ? resolved.backend : "none detected"})`);
    for (const a of actions) {
      lines.push(`  ${a.harness}: ${a.action} (${a.path})${a.detail ? ` — ${a.detail}` : ""}`);
    }
    if (!parsed.flags["--no-skill"]) {
      lines.push(`  skill eris-advisor: ${skill.state}${skill.detail ? ` (${skill.detail.split("\n")[0]})` : ""}`);
    }
    if (!resolved.ok) {
      lines.push("  note: no backend detected yet — set ANTHROPIC_API_KEY / OPENAI_API_KEY / OPENROUTER_API_KEY / GEMINI_API_KEY or sign in to `claude`, `opencode`, or `codex`.");
    }
    ctx.stdout.write(`${lines.join("\n")}\n`);
  }
  return 0;
}

async function handleUninstall(args: readonly string[], ctx: VerbContext): Promise<number> {
  const parsed = readVerbArgs("advisor uninstall", args, ctx);
  if (parsed === null) return 0;
  const home = resolveHome(ctx);
  const dryRun = parsed.flags["--dry-run"];
  const targets = resolveTargetHarnesses(home, parsed.flags["--harness"]);
  if (targets === null) {
    fail("advisor-usage", ctx, "unknown --harness value", `Choose from: ${SUPPORTED_HARNESSES.join(", ")}, or all.`);
  }

  const actions: HarnessAction[] = [];
  for (const h of targets) {
    const res = unwireHarness(home, h, { dryRun });
    if (!res.ok) {
      fail("advisor-setup-failed", ctx, res.reason, `Fix ${res.path}, then re-run 'eris advisor uninstall'.`);
    }
    actions.push(res.result);
  }

  const doc = { schema: "eris.advisor.setup/1", action: "uninstall", dryRun, harnesses: actions };
  if (ctx.format === "json") {
    ctx.stdout.write(`${JSON.stringify(doc)}\n`);
  } else {
    const lines = [`${dryRun ? "[dry-run] " : ""}eris advisor uninstall`];
    for (const a of actions) lines.push(`  ${a.harness}: ${a.action} (${a.path})`);
    ctx.stdout.write(`${lines.join("\n")}\n`);
  }
  return 0;
}

export function advisorHandler(deps: AdvisorDeps = {}): VerbHandler {
  return async (args, ctx) => {
    const g = groupArgs("advisor", args);
    if (g.kind === "bare" || g.kind === "help") {
      ctx.stdout.write(USAGE);
      return 0;
    }
    if (g.kind === "unknown") {
      fail("advisor-usage", ctx, `unknown advisor command '${g.sub}'`, "Run 'eris advisor --help' to list the advisor commands.");
    }
    switch (g.sub) {
      case "status":
        return handleStatus(g.rest, ctx, deps);
      case "set":
        return handleSet(g.rest, ctx, deps);
      case "on":
        return handleToggle(g.rest, ctx, deps, true);
      case "off":
        return handleToggle(g.rest, ctx, deps, false);
      case "ask":
        return handleAsk(g.rest, ctx, deps);
      case "mcp":
        return handleMcp(g.rest, ctx, deps);
      case "setup":
        return handleSetup(g.rest, ctx, deps);
      case "uninstall":
        return handleUninstall(g.rest, ctx);
    }
  };
}

export const runAdvisor: VerbHandler = advisorHandler();
