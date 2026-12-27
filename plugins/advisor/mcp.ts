/**
 * mcp.ts — stdio MCP server for `eris advisor mcp`.
 *
 * Exposes one read-only tool (`advisor`) plus server instructions so any MCP-capable
 * coding harness (Claude Code, OpenCode, Cursor, Codex, Cline, Zed) can consult a stronger
 * advisor model mid-task without switching the main session model or requiring an Eris login.
 *
 * Invariants:
 *  - Re-reads `~/.eris/advisor.json` on each call so mid-session `eris advisor set|on|off`
 *    changes take effect immediately without restarting the harness.
 *  - Tracks session call count against `limit` and tracks the previous transcript turn count
 *    per session key so Anthropic prompt caching reuses the stable conversation prefix.
 *  - Never writes diagnostics to stdout (stdout is the MCP JSON-RPC transport).
 */

import { homedir } from "node:os";
import { readEnv, withoutBearers, type Runner, type VerbContext } from "../../src/cli/gateway";
import { formatUsageFooter, invokeAdvisor, type BackendDeps } from "./backends";
import { isValidModelName, loadAdvisorConfig, type AdvisorBackend } from "./config";
import { ADVISOR_TOOL_DESCRIPTION, buildAdvisorPrompt, DEFAULT_QUESTION, MCP_SERVER_INSTRUCTIONS } from "./prompt";
import { findSessionTranscript, readRepoDiff, readTranscriptFile, scrubContext } from "./transcript";

export interface McpAdvisorOptions {
  readonly modelOverride?: string | undefined;
  readonly backendOverride?: AdvisorBackend | undefined;
  readonly limitOverride?: number | undefined;
  readonly maxTokensOverride?: number | undefined;
  readonly baseUrlOverride?: string | undefined;
  readonly cwd?: string | undefined;
  readonly fetch?: typeof globalThis.fetch | undefined;
  readonly runner?: Runner | undefined;
  readonly which?: ((bin: string) => string | null) | undefined;
}

export interface AdvisorToolArgs {
  readonly question?: unknown;
  readonly context?: unknown;
  readonly model?: unknown;
  readonly session_id?: unknown;
  readonly transcript_path?: unknown;
  readonly include_diff?: unknown;
  readonly is_subagent?: unknown;
}

export interface AdvisorMcpState {
  asks: number;
  readonly lastPrefixTurns: Map<string, number>;
}

export function createMcpState(): AdvisorMcpState {
  return { asks: 0, lastPrefixTurns: new Map() };
}

/** Execute one `advisor` MCP tool call; pure enough to drive directly in unit tests too. */
export async function handleAdvisorToolCall(
  rawArgs: AdvisorToolArgs,
  ctx: VerbContext,
  opts: McpAdvisorOptions,
  state: AdvisorMcpState,
): Promise<{ readonly content: ReadonlyArray<{ readonly type: "text"; readonly text: string }>; readonly isError?: true }> {
  const home = readEnv(ctx.env, "HOME") || homedir();
  const cwd = opts.cwd ?? process.cwd();
  const loaded = loadAdvisorConfig(home);
  if (!loaded.ok) {
    return {
      isError: true,
      content: [{ type: "text", text: `Advisor config is invalid (${loaded.reason}). Fix ~/.eris/advisor.json or run 'eris advisor set'.` }],
    };
  }
  const cfg = loaded.config;
  if (!cfg.enabled) {
    return {
      content: [{ type: "text", text: "The advisor is currently turned off (`eris advisor off`). Carry on without it, or run `eris advisor on` to re-enable." }],
    };
  }
  if (rawArgs.is_subagent === true && !cfg.allowSubagents) {
    return {
      content: [{ type: "text", text: "Subagents are not allowed to consult the advisor (enable with `eris advisor set --subagents on`). Carry on without it." }],
    };
  }

  const limit = opts.limitOverride ?? cfg.limit;
  if (limit > 0 && state.asks >= limit) {
    return {
      content: [{ type: "text", text: `Session advisor limit reached (${limit} call${limit === 1 ? "" : "s"}). Carry on without further advisor calls.` }],
    };
  }

  const requestedModel = typeof rawArgs.model === "string" && rawArgs.model.trim() !== ""
    ? rawArgs.model.trim()
    : (opts.modelOverride ?? cfg.model);
  if (!isValidModelName(requestedModel)) {
    return {
      isError: true,
      content: [{ type: "text", text: `Invalid advisor model name '${requestedModel}'. Pass an alias (opus, fable, sonnet, haiku) or a valid model ID.` }],
    };
  }

  const question = typeof rawArgs.question === "string" && rawArgs.question.trim() !== "" ? rawArgs.question.trim() : DEFAULT_QUESTION;
  const extraRaw = typeof rawArgs.context === "string" ? rawArgs.context : null;
  const scrubbedExtra = scrubContext(extraRaw, true);

  const sessionId = typeof rawArgs.session_id === "string" && rawArgs.session_id.trim() !== ""
    ? rawArgs.session_id.trim()
    : (readEnv(ctx.env, "CLAUDE_CODE_SESSION_ID") ?? null);
  const explicitTranscript = typeof rawArgs.transcript_path === "string" && rawArgs.transcript_path.trim() !== ""
    ? rawArgs.transcript_path.trim()
    : null;
  const transcriptPath = explicitTranscript ?? (sessionId !== null ? findSessionTranscript(home, ctx.env, sessionId) : null);

  let transcriptPrefix: string | null = null;
  let transcriptRecent: string | null = null;
  if (transcriptPath !== null) {
    try {
      const cacheKey = transcriptPath;
      const prevSplit = state.lastPrefixTurns.get(cacheKey);
      const rendered = readTranscriptFile(transcriptPath, { redactSecrets: true, prefixSplitTurns: prevSplit });
      transcriptPrefix = rendered.prefix;
      transcriptRecent = rendered.recent;
      if (rendered.turnCount > 0) state.lastPrefixTurns.set(cacheKey, rendered.turnCount);
    } catch {
      // If the transcript disappeared mid-session, proceed with explicit context + question.
    }
  }

  let gitDiff: string | null = null;
  if (rawArgs.include_diff === true) {
    const { nodeRunner } = await import("../../src/cli/gateway");
    const d = await readRepoDiff({ runner: opts.runner ?? nodeRunner, env: withoutBearers(ctx.env) }, cwd, { redactSecrets: true });
    gitDiff = d.diff;
  }

  const parts = buildAdvisorPrompt({
    question,
    transcriptPrefix,
    transcriptRecent,
    extraContext: scrubbedExtra.text,
    gitDiff,
  });

  state.asks += 1;
  const deps: BackendDeps = {
    env: ctx.env,
    cwd,
    fetch: opts.fetch,
    runner: opts.runner,
    which: opts.which,
  };

  const outcome = await invokeAdvisor({
    requestedBackend: opts.backendOverride ?? cfg.backend,
    requestedModel,
    maxTokens: opts.maxTokensOverride ?? cfg.maxTokens,
    baseUrl: opts.baseUrlOverride ?? cfg.baseUrl,
    parts,
    deps,
  });

  if (!outcome.ok) {
    return {
      isError: true,
      content: [{ type: "text", text: `Advisor unavailable (${outcome.slug}): ${outcome.what}\nFix: ${outcome.fix}` }],
    };
  }

  const footer = formatUsageFooter(outcome.result);
  return {
    content: [{ type: "text", text: `${outcome.result.advice}\n\n— ${footer}` }],
  };
}

/** Run the stdio MCP server until stdin closes or a signal arrives. */
export async function serveAdvisorMcp(ctx: VerbContext, opts: McpAdvisorOptions): Promise<number> {
  const [{ Server }, { StdioServerTransport }, { CallToolRequestSchema, ListToolsRequestSchema }] = await Promise.all([
    import("@modelcontextprotocol/sdk/server/index.js"),
    import("@modelcontextprotocol/sdk/server/stdio.js"),
    import("@modelcontextprotocol/sdk/types.js"),
  ]);

  const state = createMcpState();
  const server = new Server(
    { name: "eris-advisor", version: "1.0.0" },
    {
      capabilities: { tools: {} },
      instructions: MCP_SERVER_INSTRUCTIONS,
    },
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: [
      {
        name: "advisor",
        title: "Advisor",
        description: ADVISOR_TOOL_DESCRIPTION,
        annotations: {
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: false,
          openWorldHint: true,
        },
        inputSchema: {
          type: "object",
          properties: {
            question: {
              type: "string",
              description: "Your plan, architectural choice, recurring error, or completed work to review.",
            },
            context: {
              type: "string",
              description: "Optional extra context: relevant file excerpts, error output, or approaches already tried.",
            },
            model: {
              type: "string",
              description: "Optional advisor model override (e.g. opus, fable, sonnet, o3, gemini-pro-latest, or a full model ID).",
            },
            session_id: {
              type: "string",
              description: "Optional Claude Code session ID to attach local conversation history.",
            },
            transcript_path: {
              type: "string",
              description: "Optional path to a local Claude Code JSONL transcript file.",
            },
            include_diff: {
              type: "boolean",
              description: "Attach the current repository's git diff (staged and unstaged) to the advisor request.",
            },
            is_subagent: {
              type: "boolean",
              description: "Set to true when calling from a subagent so the user's subagent policy is respected.",
            },
          },
          required: ["question"],
        },
      },
    ],
  }));

  let inFlight = 0;
  let stdinClosed = false;
  let fireStop: () => void = () => {};
  const stopped = new Promise<void>((resolve) => {
    fireStop = resolve;
  });
  const maybeDrainStop = () => {
    if (stdinClosed && inFlight === 0) fireStop();
  };

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    inFlight += 1;
    try {
      if (request.params.name !== "advisor") {
        return {
          isError: true,
          content: [{ type: "text", text: `Unknown tool: ${request.params.name}` }],
        };
      }
      const args = (request.params.arguments ?? {}) as AdvisorToolArgs;
      const reply = await handleAdvisorToolCall(args, ctx, opts, state);
      return {
        content: [...reply.content],
        ...(reply.isError ? { isError: true } : {}),
      };
    } finally {
      inFlight -= 1;
      // Yield a macrotask so the MCP SDK transport flushes the JSON-RPC reply to stdout before closing.
      if (stdinClosed && inFlight === 0) setTimeout(maybeDrainStop, 10);
    }
  });

  const transport = new StdioServerTransport();
  const onStdinEnd = () => {
    stdinClosed = true;
    setTimeout(maybeDrainStop, 20);
  };
  transport.onclose = onStdinEnd;
  const onSignal = () => fireStop();
  process.stdin.once("end", onStdinEnd);
  process.stdin.once("close", onStdinEnd);
  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);

  await server.connect(transport);
  await stopped;
  process.removeListener("SIGINT", onSignal);
  process.removeListener("SIGTERM", onSignal);
  await server.close().catch(() => {});
  return 0;
}
