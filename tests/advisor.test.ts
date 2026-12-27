/**
 * `eris advisor`: cross-harness, zero-Eris-auth advisor verb, HTTP & CLI backends,
 * transcript/diff context with secret redaction, MCP tool handler, and cross-harness setup.
 *
 * Seams: `advisorHandler(deps)` with real `Bun.serve` loopback servers and `createFakeRunner`,
 * `handleAdvisorToolCall` for MCP behavior, and `sandbox()` for black-box CLI + skill install.
 */

import { afterAll, afterEach, describe, expect, it, setDefaultTimeout } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createFakeRunner } from "eris/sdk/testing";
import { advisorHandler, type AdvisorDeps } from "../plugins/advisor/advisor";
import { createMcpState, handleAdvisorToolCall } from "../plugins/advisor/mcp";
import { CliExit, type VerbContext } from "../src/cli/plugin";
import { REPO, sandbox, type Sandbox } from "./helpers/blackbox";

setDefaultTimeout(60_000);

const sandboxes: Sandbox[] = [];
function makeBox(prefix: string): Sandbox {
  const s = sandbox(prefix);
  sandboxes.push(s);
  return s;
}
afterAll(() => {
  for (const s of sandboxes) s.cleanup();
});

async function runHandler(
  argv: readonly string[],
  opts: {
    readonly home: string;
    readonly env?: Record<string, string | undefined>;
    readonly format?: "text" | "json";
    readonly deps?: AdvisorDeps;
  },
): Promise<{ readonly rc: number; readonly stdout: string; readonly stderr: string }> {
  let stdout = "";
  let stderr = "";
  const ctx: VerbContext = {
    env: { PATH: "", HOME: opts.home, ...opts.env },
    erisDir: REPO,
    format: opts.format ?? "text",
    stdout: { write: (s: string) => ((stdout += s), true) },
    stderr: { write: (s: string) => ((stderr += s), true) },
  };
  const handler = advisorHandler({ which: () => null, ...opts.deps });
  try {
    const rc = await handler([...argv], ctx);
    return { rc, stdout, stderr };
  } catch (err) {
    if (err instanceof CliExit) return { rc: err.code, stdout, stderr };
    throw err;
  }
}

describe("eris advisor config, status and error contract", () => {
  // admits: boundary-io: advisor config persistence, mode 0600, off/on toggling, and zero-login status depend on disk round-trips and CLI flag wiring.
  it("persists defaults in ~/.eris/advisor.json (0600) and toggles on/off with zero Eris login", async () => {
    /** When config writes drop fields, leave permissive permissions, or require an Eris token, zero-auth users lose settings or hit login prompts: observed at status/set/off/on JSON output and file mode. */
    const sb = makeBox("eris-advisor-cfg-");
    const init = await runHandler(["status"], { home: sb.dir, format: "json" });
    expect(init.rc).toBe(0);
    const initDoc = JSON.parse(init.stdout) as { enabled: boolean; model: string; backend: string; resolvedBackend: string | null };
    expect(initDoc).toMatchObject({ enabled: true, model: "opus", backend: "auto", resolvedBackend: null });

    const setRes = await runHandler(["set", "fable", "--backend", "anthropic", "--limit", "4", "--max-tokens", "2048", "--subagents", "on"], {
      home: sb.dir,
      format: "json",
      env: { ANTHROPIC_API_KEY: "sk-ant" + "-test-key" },
    });
    expect(setRes.rc).toBe(0);
    const setDoc = JSON.parse(setRes.stdout) as { enabled: boolean; model: string; resolvedModel: string; backend: string; resolvedBackend: string; limit: number; maxTokens: number; allowSubagents: boolean };
    expect(setDoc).toMatchObject({
      enabled: true,
      model: "fable",
      resolvedModel: "claude-fable-5-2",
      backend: "anthropic",
      resolvedBackend: "anthropic",
      limit: 4,
      maxTokens: 2048,
      allowSubagents: true,
    });

    const cfgPath = join(sb.dir, ".eris", "advisor.json");
    expect(statSync(cfgPath).mode & 0o777).toBe(0o600);
    // Zero secrets stored on disk.
    expect(readFileSync(cfgPath, "utf8")).not.toContain("sk-ant");

    const offRes = await runHandler(["off"], { home: sb.dir, format: "json" });
    expect(JSON.parse(offRes.stdout).enabled).toBe(false);

    const blocked = await runHandler(["ask", "check this"], { home: sb.dir });
    expect(blocked.rc).toBe(1);
    expect(blocked.stderr).toContain("slug: advisor-disabled");

    const onRes = await runHandler(["on"], { home: sb.dir, format: "json" });
    expect(JSON.parse(onRes.stdout).enabled).toBe(true);
  });

  // admits: failure-mode: malformed ~/.eris/advisor.json must fail explicitly instead of silently overwriting user configuration.
  it("refuses malformed ~/.eris/advisor.json with advisor-config-invalid and refuses bad flags with advisor-usage", async () => {
    /** When malformed config resets silently or invalid flags slip through, user settings vanish or hit downstream crashes: observed at failure slugs on stderr. */
    const sb = makeBox("eris-advisor-bad-");
    mkdirSync(join(sb.dir, ".eris"), { recursive: true });
    writeFileSync(join(sb.dir, ".eris", "advisor.json"), "{not-json");
    const badCfg = await runHandler(["status"], { home: sb.dir });
    expect(badCfg.rc).toBe(1);
    expect(badCfg.stderr).toContain("slug: advisor-config-invalid");

    const sb2 = makeBox("eris-advisor-usage-");
    const badBackend = await runHandler(["set", "--backend", "bogus"], { home: sb2.dir });
    expect(badBackend.rc).toBe(1);
    expect(badBackend.stderr).toContain("slug: advisor-usage");

    const badUrl = await runHandler(["set", "--base-url", "http://evil.example.com/v1"], { home: sb2.dir });
    expect(badUrl.rc).toBe(1);
    expect(badUrl.stderr).toContain("slug: advisor-usage");

    const missingBackend = await runHandler(["ask", "check plan"], { home: sb2.dir });
    expect(missingBackend.rc).toBe(1);
    expect(missingBackend.stderr).toContain("slug: advisor-backend-missing");
  });
});

describe("eris advisor direct HTTP backends (loopback Bun.serve)", () => {
  const servers: Array<ReturnType<typeof Bun.serve>> = [];
  afterEach(() => {
    while (servers.length > 0) servers.pop()!.stop(true);
  });

  // admits: protocol-wire: Anthropic Messages API header contract, ephemeral cache_control breakpoints, and secret redaction on transcripts require real HTTP wire verification.
  it("calls Anthropic /v1/messages with prompt caching, redacts secrets from transcript & diff, and parses usage", async () => {
    /** When cache_control breakpoints or secret redaction break on the Anthropic wire request, repeat calls lose caching or leak credentials: observed on the exact request received by loopback Bun.serve. */
    const sb = makeBox("eris-advisor-anthropic-");
    let capturedHeaders: Record<string, string> = {};
    let capturedBody: Record<string, unknown> = {};

    const srv = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      async fetch(req) {
        capturedHeaders = Object.fromEntries(req.headers.entries());
        capturedBody = (await req.json()) as Record<string, unknown>;
        return Response.json({
          id: "msg_1",
          model: "claude-opus-5-6",
          content: [{ type: "text", text: "Fix the race in worker.ts before adding retries." }],
          usage: { input_tokens: 400, cache_read_input_tokens: 1600, cache_creation_input_tokens: 0, output_tokens: 42 },
        });
      },
    });
    servers.push(srv);

    const fakeSecret = "ghp" + "_" + "a".repeat(36);
    const transcriptPath = join(sb.dir, "session.jsonl");
    writeFileSync(
      transcriptPath,
      [
        JSON.stringify({ type: "user", message: { content: `Debug auth failure with token ${fakeSecret}` } }),
        JSON.stringify({ type: "assistant", message: { id: "m1", model: "claude-sonnet-4-6", content: [{ type: "tool_use", id: "t1", name: "Read", input: { file_path: "worker.ts" } }] } }),
        JSON.stringify({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t1", content: "export function run() {}" }] } }),
        JSON.stringify({ type: "assistant", message: { id: "m2", model: "claude-sonnet-4-6", content: [{ type: "text", text: "I will add a retry loop." }] } }),
      ].join("\n"),
    );

    const apiKey = "sk-ant" + "-loopback-key";
    const res = await runHandler(
      ["ask", "Should I add retries here?", "--backend", "anthropic", "--model", "opus", "--transcript", transcriptPath, "--base-url", `http://127.0.0.1:${srv.port}`],
      { home: sb.dir, format: "json", env: { ANTHROPIC_API_KEY: apiKey } },
    );
    expect({ rc: res.rc, stderr: res.stderr }).toEqual({ rc: 0, stderr: "" });
    const doc = JSON.parse(res.stdout) as { model: string; backend: string; advice: string; cached: boolean; redactedCount: number; usage: { inputTokens: number; cacheReadTokens: number; outputTokens: number } };
    expect(doc).toMatchObject({
      model: "claude-opus-5-6",
      backend: "anthropic",
      advice: "Fix the race in worker.ts before adding retries.",
      cached: true,
      redactedCount: 1,
      usage: { inputTokens: 2000, cacheReadTokens: 1600, outputTokens: 42 },
    });

    expect(capturedHeaders["x-api-key"]).toBe(apiKey);
    expect(capturedHeaders["anthropic-version"]).toBe("2023-06-01");
    expect(capturedBody.model).toBe("claude-opus-5-6");
    const sysBlocks = capturedBody.system as Array<{ cache_control?: { type: string } }>;
    expect(sysBlocks[0]?.cache_control).toEqual({ type: "ephemeral" });
    const msgContent = (capturedBody.messages as Array<{ content: Array<{ text: string; cache_control?: { type: string } }> }>)[0]!.content;
    expect(msgContent.length).toBe(2);
    expect(msgContent[0]!.cache_control).toEqual({ type: "ephemeral" });
    expect(JSON.stringify(capturedBody)).not.toContain(fakeSecret);
  });

  // admits: protocol-wire: OpenAI-compatible (o3 max_completion_tokens) and Gemini (x-goog-api-key header, not URL query) wire formats differ per provider and must be verified on real HTTP requests.
  it("calls OpenAI-compatible and Gemini backends over HTTP and surfaces upstream errors as advisor-call-failed", async () => {
    /** When OpenAI o3 sends max_tokens instead of max_completion_tokens or Gemini puts the API key in the URL, real providers reject requests or log secrets: observed on loopback Bun.serve. */
    const sb = makeBox("eris-advisor-multi-");
    let lastPath = "";
    let lastQuery = "";
    let lastHeaders: Record<string, string> = {};
    let lastBody: Record<string, unknown> = {};
    let mode: "openai" | "gemini" | "fail" = "openai";

    const srv = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      async fetch(req) {
        const u = new URL(req.url);
        lastPath = u.pathname;
        lastQuery = u.search;
        lastHeaders = Object.fromEntries(req.headers.entries());
        lastBody = (await req.json()) as Record<string, unknown>;
        if (mode === "fail") return Response.json({ error: { message: "rate limit exceeded" } }, { status: 429 });
        if (mode === "openai") {
          return Response.json({
            model: "o3",
            choices: [{ message: { content: "Check the lock ordering in queue.ts." } }],
            usage: { prompt_tokens: 120, completion_tokens: 18 },
          });
        }
        return Response.json({
          candidates: [{ content: { parts: [{ text: "Split the transaction before the network call." }] } }],
          usageMetadata: { promptTokenCount: 200, candidatesTokenCount: 24 },
        });
      },
    });
    servers.push(srv);

    const openaiRes = await runHandler(
      ["ask", "Locking strategy?", "--backend", "openai", "--model", "o3", "--base-url", `http://127.0.0.1:${srv.port}/v1`],
      { home: sb.dir, format: "json", env: { OPENAI_API_KEY: "sk-proj" + "-test-123" } },
    );
    expect(openaiRes.rc).toBe(0);
    expect(JSON.parse(openaiRes.stdout).advice).toBe("Check the lock ordering in queue.ts.");
    expect(lastPath).toBe("/v1/chat/completions");
    expect(lastBody.max_completion_tokens).toBe(4096);
    expect(lastBody.max_tokens).toBeUndefined();

    mode = "gemini";
    const gemKey = "AIza" + "SyTestKey1234567890";
    const gemRes = await runHandler(
      ["ask", "Transaction boundary?", "--backend", "gemini", "--model", "opus", "--base-url", `http://127.0.0.1:${srv.port}/v1beta`],
      { home: sb.dir, format: "json", env: { GEMINI_API_KEY: gemKey } },
    );
    expect(gemRes.rc).toBe(0);
    expect(JSON.parse(gemRes.stdout).advice).toBe("Split the transaction before the network call.");
    expect(lastPath).toBe("/v1beta/models/gemini-pro-latest:generateContent");
    expect(lastQuery).toBe("");
    expect(lastHeaders["x-goog-api-key"]).toBe(gemKey);

    mode = "fail";
    const errRes = await runHandler(
      ["ask", "Will fail", "--backend", "openai", "--model", "o3", "--base-url", `http://127.0.0.1:${srv.port}/v1`],
      { home: sb.dir, env: { OPENAI_API_KEY: "sk-proj" + "-test-123" } },
    );
    expect(errRes.rc).toBe(1);
    expect(errRes.stderr).toContain("slug: advisor-call-failed");
    expect(errRes.stderr).toContain("rate limit exceeded");
  });
});

describe("eris advisor local CLI subscription backends (no API key)", () => {
  // admits: boundary-io: invoking claude/opencode/codex as subscription backends must strip nested-session guards & Eris bearers, pass read-only flags, and tolerate leading CLI warnings before JSON.
  it("runs claude -p with zero tools, strips CLAUDECODE & Eris bearers, and parses JSON after warning lines", async () => {
    /** When CLAUDECODE stays in child env or a warning precedes JSON stdout, nested advisor calls inside Claude Code abort or fail to parse: observed via injected fake runner. */
    const sb = makeBox("eris-advisor-cli-");
    const runner = createFakeRunner((argv) => {
      if (argv[0] === "/usr/local/bin/claude") {
        return {
          kind: "ok",
          code: 0,
          stdout: Buffer.from(
            '⚠ connectors notice\n' +
              JSON.stringify({
                type: "result",
                is_error: false,
                result: "Avoid mutating shared state inside the reducer.",
                total_cost_usd: 0.012,
                usage: { input_tokens: 500, cache_read_input_tokens: 300, cache_creation_input_tokens: 0, output_tokens: 30 },
                modelUsage: { "claude-opus-5-6": {} },
              }) +
              "\n",
          ),
          stderr: Buffer.alloc(0),
        };
      }
      if (argv[0] === "/usr/local/bin/opencode") {
        return {
          kind: "ok",
          code: 0,
          stdout: Buffer.from(
            JSON.stringify({ type: "text", part: { text: "Keep the schema strict." } }) + "\n",
          ),
          stderr: Buffer.alloc(0),
        };
      }
      return { kind: "ok", code: 0, stdout: Buffer.from("Use a single transaction.\n"), stderr: Buffer.alloc(0) };
    });

    const claudeRes = await runHandler(["ask", "Check reducer plan", "--model", "opus"], {
      home: sb.dir,
      format: "json",
      env: { CLAUDECODE: "1", ERIS_YAKS_TOKEN: "sib_" + "secret123" },
      deps: {
        runner,
        which: (b) => (b === "claude" ? "/usr/local/bin/claude" : null),
      },
    });
    expect(claudeRes.rc).toBe(0);
    expect(JSON.parse(claudeRes.stdout)).toMatchObject({
      backend: "claude",
      model: "claude-opus-5-6",
      advice: "Avoid mutating shared state inside the reducer.",
      cached: true,
    });
    const call = runner.calls[0]!;
    expect(call.argv).toEqual(expect.arrayContaining(["-p", "--model", "opus", "--tools", "", "--strict-mcp-config", "--no-session-persistence", "--output-format", "json"]));
    expect(call.opts.env?.CLAUDECODE).toBeUndefined();
    expect(call.opts.env?.ERIS_YAKS_TOKEN).toBeUndefined();

    const ocRes = await runHandler(["ask", "Schema check", "--backend", "opencode", "--model", "google/gemini-pro-latest"], {
      home: sb.dir,
      format: "json",
      deps: {
        runner,
        which: (b) => (b === "opencode" ? "/usr/local/bin/opencode" : null),
      },
    });
    expect(ocRes.rc).toBe(0);
    expect(JSON.parse(ocRes.stdout)).toMatchObject({ backend: "opencode", advice: "Keep the schema strict." });
  });
});

describe("eris advisor MCP tool policy & cross-harness setup", () => {
  // admits: stateful-invariant: MCP session call limits, subagent guard, live off-toggle, and transcript prefix split tracking hold across sequential tool calls.
  it("enforces session call cap, subagent guard, and dynamic off/on config inside MCP tool calls", async () => {
    /** When MCP caches config at startup or ignores subagent/limit guards, subagents drain quota and `eris advisor off` has no effect until restart: observed across sequential handleAdvisorToolCall invocations. */
    const sb = makeBox("eris-advisor-mcp-");
    await runHandler(["set", "opus", "--backend", "claude", "--limit", "1", "--subagents", "off"], { home: sb.dir });

    const runner = createFakeRunner(() => ({
      kind: "ok",
      code: 0,
      stdout: Buffer.from(JSON.stringify({ type: "result", is_error: false, result: "Looks solid; verify edge case X.", usage: { input_tokens: 100, output_tokens: 20 } })),
      stderr: Buffer.alloc(0),
    }));

    const ctx: VerbContext = {
      env: { PATH: "", HOME: sb.dir },
      erisDir: REPO,
      format: "text",
      stdout: { write: () => true },
      stderr: { write: () => true },
    };
    const state = createMcpState();
    const opts = { runner, which: (b: string) => (b === "claude" ? "/bin/claude" : null), cwd: sb.dir };

    const subBlocked = await handleAdvisorToolCall({ question: "Check?", is_subagent: true }, ctx, opts, state);
    expect(subBlocked.content[0]!.text).toContain("Subagents are not allowed");
    expect(runner.calls.length).toBe(0);

    const first = await handleAdvisorToolCall({ question: "Check plan?" }, ctx, opts, state);
    expect(first.isError).toBeUndefined();
    expect(first.content[0]!.text).toContain("Looks solid; verify edge case X.");
    expect(runner.calls.length).toBe(1);

    const capped = await handleAdvisorToolCall({ question: "One more?" }, ctx, opts, state);
    expect(capped.content[0]!.text).toContain("Session advisor limit reached (1 call)");
    expect(runner.calls.length).toBe(1);

    await runHandler(["off"], { home: sb.dir });
    const disabled = await handleAdvisorToolCall({ question: "While off?" }, ctx, opts, createMcpState());
    expect(disabled.content[0]!.text).toContain("turned off");
  });

  // admits: boundary-io: cross-harness setup and uninstall edit four different config formats and must preserve existing servers, stay idempotent, and refuse malformed JSON without clobbering.
  it("wires and unwires Claude Code, OpenCode (V2 + V1), Cursor, and Codex safely and idempotently", async () => {
    /** When setup clobbers existing MCP servers, writes the wrong OpenCode shape, or breaks on rerun/uninstall, users lose their existing harness configs: observed on disk before/after setup, rerun, and uninstall. */
    const sb = makeBox("eris-advisor-setup-");
    mkdirSync(join(sb.dir, ".claude"), { recursive: true });
    writeFileSync(join(sb.dir, ".claude.json"), JSON.stringify({ theme: "dark", mcpServers: { existing: { type: "http", url: "https://example.com" } } }, null, 2));
    mkdirSync(join(sb.dir, ".config", "opencode"), { recursive: true });
    writeFileSync(join(sb.dir, ".config", "opencode", "opencode.json"), JSON.stringify({ mcp: { servers: { other: { type: "remote", url: "https://example.com" } } } }, null, 2));
    mkdirSync(join(sb.dir, ".cursor"), { recursive: true });
    writeFileSync(join(sb.dir, ".cursor", "mcp.json"), JSON.stringify({ mcpServers: { keep: { command: "foo", args: [] } } }, null, 2));
    mkdirSync(join(sb.dir, ".codex"), { recursive: true });
    writeFileSync(join(sb.dir, ".codex", "config.toml"), 'model = "o3"\n');

    const first = await runHandler(["setup", "--harness", "all", "--no-skill"], { home: sb.dir, format: "json" });
    expect(first.rc).toBe(0);
    const firstDoc = JSON.parse(first.stdout) as { harnesses: Array<{ harness: string; action: string }> };
    expect(firstDoc.harnesses.map((h) => [h.harness, h.action])).toEqual([
      ["claude", "configured"],
      ["opencode", "configured"],
      ["cursor", "configured"],
      ["codex", "configured"],
    ]);

    const claudeCfg = JSON.parse(readFileSync(join(sb.dir, ".claude.json"), "utf8"));
    expect(claudeCfg.theme).toBe("dark");
    expect(claudeCfg.mcpServers.existing).toBeDefined();
    expect(claudeCfg.mcpServers["eris-advisor"]).toEqual({ type: "stdio", command: "eris", args: ["advisor", "mcp"] });

    const ocCfg = JSON.parse(readFileSync(join(sb.dir, ".config", "opencode", "opencode.json"), "utf8"));
    expect(ocCfg.mcp.servers.other).toBeDefined();
    expect(ocCfg.mcp.servers["eris-advisor"]).toEqual({ type: "local", command: ["eris", "advisor", "mcp"] });

    const cursorCfg = JSON.parse(readFileSync(join(sb.dir, ".cursor", "mcp.json"), "utf8"));
    expect(cursorCfg.mcpServers.keep).toBeDefined();
    expect(cursorCfg.mcpServers["eris-advisor"]).toEqual({ command: "eris", args: ["advisor", "mcp"] });

    const codexText = readFileSync(join(sb.dir, ".codex", "config.toml"), "utf8");
    expect(codexText).toContain('model = "o3"');
    expect(codexText).toContain('[mcp_servers."eris-advisor"]');

    // Idempotent rerun reports unchanged.
    const rerun = await runHandler(["setup", "--harness", "all", "--no-skill"], { home: sb.dir, format: "json" });
    expect((JSON.parse(rerun.stdout) as { harnesses: Array<{ action: string }> }).harnesses.every((h) => h.action === "unchanged")).toBe(true);

    // Uninstall removes only eris-advisor and preserves everything else.
    const removed = await runHandler(["uninstall", "--harness", "all"], { home: sb.dir, format: "json" });
    expect((JSON.parse(removed.stdout) as { harnesses: Array<{ action: string }> }).harnesses.every((h) => h.action === "removed")).toBe(true);
    expect(JSON.parse(readFileSync(join(sb.dir, ".claude.json"), "utf8")).mcpServers.existing).toBeDefined();
    expect(JSON.parse(readFileSync(join(sb.dir, ".claude.json"), "utf8")).mcpServers["eris-advisor"]).toBeUndefined();
    expect(readFileSync(join(sb.dir, ".codex", "config.toml"), "utf8")).toBe('model = "o3"\n');

    // Malformed harness config fails cleanly with advisor-setup-failed without overwriting.
    writeFileSync(join(sb.dir, ".claude.json"), "{broken");
    const broken = await runHandler(["setup", "--harness", "claude", "--no-skill"], { home: sb.dir });
    expect(broken.rc).toBe(1);
    expect(broken.stderr).toContain("slug: advisor-setup-failed");
    expect(readFileSync(join(sb.dir, ".claude.json"), "utf8")).toBe("{broken");
  });
});

describe("eris advisor black-box CLI seam & skill install", () => {
  // admits: integration-seam: end-to-end subprocess invocation verifies registry routing, --output json, --diff in a real git repo, and `eris skills install eris-advisor`.
  it("runs via the eris CLI with --diff in a sandbox repo and installs the eris-advisor skill", async () => {
    /** When the plugin manifest, router, or skills/ directory drifts out of sync, the real CLI fails to route `eris advisor` or install `eris-advisor`: observed via sandboxed subprocess runs. */
    const sb = makeBox("eris-advisor-e2e-");
    const help = await sb.run(["advisor", "--help"]);
    expect(help.status).toBe(0);
    expect(help.stdout).toContain("Usage: eris advisor <command>");

    const status = await sb.run(["advisor", "status", "--output", "json"]);
    expect(status.status).toBe(0);
    expect(JSON.parse(status.stdout).schema).toBe("eris.advisor.config/1");

    const skillInstall = await sb.run(["skills", "install", "eris-advisor"]);
    expect(skillInstall.status).toBe(0);
    expect(existsSync(join(sb.home, ".agents", "skills", "eris-advisor", "SKILL.md"))).toBe(true);

    // Verify git diff attachment works against a real git checkout in the sandbox.
    const repoDir = join(sb.dir, "repo");
    mkdirSync(repoDir, { recursive: true });
    spawnSync("git", ["init", "-q"], { cwd: repoDir });
    spawnSync("git", ["config", "user.email", "dev@example.com"], { cwd: repoDir });
    spawnSync("git", ["config", "user.name", "Dev"], { cwd: repoDir });
    writeFileSync(join(repoDir, "app.ts"), "export const x = 1;\n");
    spawnSync("git", ["add", "app.ts"], { cwd: repoDir });
    spawnSync("git", ["commit", "-q", "-m", "init"], { cwd: repoDir });
    writeFileSync(join(repoDir, "app.ts"), "export const x = 2;\n");

    let seenBody = "";
    const srv = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      async fetch(req) {
        seenBody = await req.text();
        return Response.json({ model: "claude-opus-4-6", content: [{ type: "text", text: "Export change looks clean." }], usage: { input_tokens: 50, output_tokens: 10 } });
      },
    });
    try {
      const ask = await runHandler(
        ["ask", "Check diff", "--backend", "anthropic", "--diff", "--base-url", `http://127.0.0.1:${srv.port}`],
        { home: sb.dir, format: "json", env: { ANTHROPIC_API_KEY: "sk-ant" + "-diff-test" }, deps: { cwd: repoDir } },
      );
      expect(ask.rc).toBe(0);
      expect(seenBody).toContain("<git_diff>");
      expect(seenBody).toContain("export const x = 2;");
    } finally {
      srv.stop(true);
    }
  });

  // admits: integration-seam: stdio MCP framing requires a real subprocess exchanging newline-delimited JSON-RPC over stdin/stdout with zero stdout corruption.
  it("speaks MCP stdio end-to-end (initialize -> tools/list -> tools/call) and wires/unwires harnesses via the real CLI", async () => {
    /** When the compiled/shim entrypoint prints anything stray to stdout or breaks MCP SDK transport wiring, every coding harness disconnects on launch: observed on real stdio pipes to `eris advisor mcp`. */
    const sb = makeBox("eris-advisor-mcp-e2e-");
    mkdirSync(join(sb.home, ".claude"), { recursive: true });
    mkdirSync(join(sb.home, ".config", "opencode"), { recursive: true });

    const setup = await sb.run(["advisor", "setup", "--harness", "claude", "--harness", "opencode", "--output", "json"]);
    expect({ status: setup.status, stderr: setup.stderr }).toEqual({ status: 0, stderr: "" });
    const setupDoc = JSON.parse(setup.stdout) as { harnesses: Array<{ harness: string; action: string }>; skill: { state: string } };
    expect(setupDoc.harnesses.map((h) => [h.harness, h.action])).toEqual([
      ["claude", "configured"],
      ["opencode", "configured"],
    ]);
    expect(setupDoc.skill.state).toBe("installed");
    expect(existsSync(join(sb.home, ".agents", "skills", "eris-advisor", "SKILL.md"))).toBe(true);

    const srv = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      async fetch() {
        return Response.json({
          id: "msg_mcp",
          model: "claude-opus-5-6",
          content: [{ type: "text", text: "Guard the mutex before awaiting I/O." }],
          usage: { input_tokens: 120, cache_read_input_tokens: 80, cache_creation_input_tokens: 0, output_tokens: 14 },
        });
      },
    });
    try {
      const { ERIS } = await import("./helpers/blackbox");
      const child = Bun.spawn(
        [ERIS, "advisor", "mcp", "--backend", "anthropic", "--model", "opus", "--base-url", `http://127.0.0.1:${srv.port}`],
        {
          cwd: sb.cwd,
          env: { ...sb.env, ANTHROPIC_API_KEY: "sk-ant" + "-mcp-e2e" },
          stdin: "pipe",
          stdout: "pipe",
          stderr: "pipe",
        },
      );

      const requests = [
        JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "test", version: "1.0" } } }),
        JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
        JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
        JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "advisor", arguments: { question: "Check async locking." } } }),
      ].join("\n") + "\n";
      child.stdin.write(requests);
      child.stdin.end();

      const [stdout, stderr, code] = await Promise.all([
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
        child.exited,
      ]);
      expect({ code, stderr }).toEqual({ code: 0, stderr: "" });
      const frames = stdout.trim().split("\n").map((l) => JSON.parse(l) as { id?: number; result?: Record<string, unknown> });
      expect(frames.map((f) => f.id)).toEqual([1, 2, 3]);
      expect((frames[0]!.result as { serverInfo: { name: string } }).serverInfo.name).toBe("eris-advisor");
      expect(((frames[1]!.result as { tools: Array<{ name: string }> }).tools).map((t) => t.name)).toEqual(["advisor"]);
      const callText = ((frames[2]!.result as { content: Array<{ text: string }> }).content[0]!).text;
      expect(callText).toContain("Guard the mutex before awaiting I/O.");
      expect(callText).toContain("claude-opus-5-6 · anthropic");
    } finally {
      srv.stop(true);
    }

    const uninstall = await sb.run(["advisor", "uninstall", "--harness", "claude", "--harness", "opencode", "--output", "json"]);
    expect(uninstall.status).toBe(0);
    expect((JSON.parse(uninstall.stdout) as { harnesses: Array<{ action: string }> }).harnesses.every((h) => h.action === "removed")).toBe(true);
  });
});
