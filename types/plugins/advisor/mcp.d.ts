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
import { type Runner, type VerbContext } from "../../src/cli/gateway";
import { type AdvisorBackend } from "./config";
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
export declare function createMcpState(): AdvisorMcpState;
/** Execute one `advisor` MCP tool call; pure enough to drive directly in unit tests too. */
export declare function handleAdvisorToolCall(rawArgs: AdvisorToolArgs, ctx: VerbContext, opts: McpAdvisorOptions, state: AdvisorMcpState): Promise<{
    readonly content: ReadonlyArray<{
        readonly type: "text";
        readonly text: string;
    }>;
    readonly isError?: true;
}>;
/** Run the stdio MCP server until stdin closes or a signal arrives. */
export declare function serveAdvisorMcp(ctx: VerbContext, opts: McpAdvisorOptions): Promise<number>;
