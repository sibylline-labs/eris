/**
 * The advisor plugin's manifest: `eris advisor`, a cross-harness, zero-Eris-auth
 * second-opinion advisor (docs/ADVISOR.md).
 *
 * Data plus a lazy handler thunk: nothing here loads Effect, Hera, MCP or fs.
 */

import { definePlugin } from "../../src/cli/plugin";

const b = <const N extends `--${string}`>(name: N, summary: string) => ({ name, takesValue: false, summary }) as const;
const v = <const N extends `--${string}`>(name: N, summary: string, valueName: string, file?: true) =>
  ({ name, takesValue: true, summary, valueName, ...(file ? { file: true } : {}) }) as const;
const r = <const N extends `--${string}`>(name: N, summary: string, valueName: string, file?: true) =>
  ({ name, takesValue: true, repeatable: true, summary, valueName, ...(file ? { file: true } : {}) }) as const;

const MODEL = v("--model", "Advisor model alias (opus, fable, sonnet, haiku) or full model ID", "model");
const BACKEND = v("--backend", "Backend: auto, anthropic, openai, openrouter, gemini, claude, opencode, codex", "name");
const MAX_TOKENS = v("--max-tokens", "Cap advisor reply length in tokens (default: 4096)", "n");
const BASE_URL = v("--base-url", "Override the API base URL for anthropic or openai-compatible backends", "url");
const LIMIT = v("--limit", "Maximum advisor calls per MCP session (0 removes the limit)", "n");
const HARNESS = r("--harness", "Harness to target: claude, opencode, cursor, codex, or all (repeatable; default: detected)", "name");

export const ADVISOR_ROWS = {
  advisor: {
    impl: "ts",
    summary: "Consult a stronger advisor model mid-task across harnesses — no Eris login required (ask, mcp, status, set, on, off, setup, uninstall)",
  },
  "advisor ask": {
    summary: "Ask the advisor model for strategic guidance on a plan, recurring error, or finished work",
    json: true,
    pos: ["question?"],
    flags: [
      MODEL,
      BACKEND,
      v("--context", "Extra context to include (plan, error output, or what was already tried)", "text"),
      r("--file", "Attach a local file's contents as context (repeatable)", "path", true),
      v("--transcript", "Read conversation history from a Claude Code JSONL transcript", "path", true),
      v("--session", "Read conversation history for this Claude Code session ID", "id"),
      b("--diff", "Attach the current git diff from this repository as context"),
      b("--stdin", "Read additional context (or the question when none is passed) from stdin"),
      MAX_TOKENS,
      BASE_URL,
      b("--no-redact", "Skip secret redaction on outbound context"),
    ],
    usage: "[<question>] [--model <model>] [--backend <name>] [--context <text>] [--file <path>]... [--transcript <path>] [--session <id>] [--diff] [--stdin] [--max-tokens <n>] [--base-url <url>] [--no-redact]",
  },
  "advisor mcp": {
    summary: "Run the stdio MCP server exposing the read-only 'advisor' tool to any coding harness",
    flags: [MODEL, BACKEND, LIMIT, MAX_TOKENS, BASE_URL],
    usage: "[--model <model>] [--backend <name>] [--limit <n>] [--max-tokens <n>] [--base-url <url>]",
  },
  "advisor status": {
    summary: "Show the active advisor model, backend, limits, detected backends and wired harnesses",
    json: true,
    flags: [],
    usage: "",
  },
  "advisor set": {
    summary: "Save default advisor model, backend, session cap or subagent policy to ~/.eris/advisor.json",
    json: true,
    pos: ["model?"],
    flags: [
      BACKEND,
      LIMIT,
      MAX_TOKENS,
      v("--subagents", "Whether subagents may consult the advisor in MCP mode (on|off)", "on|off"),
      BASE_URL,
    ],
    usage: "[<model>] [--backend <name>] [--limit <n>] [--max-tokens <n>] [--subagents on|off] [--base-url <url>]",
  },
  "advisor on": {
    summary: "Turn the advisor on using the saved model (default: opus)",
    json: true,
    flags: [],
    usage: "",
  },
  "advisor off": {
    summary: "Turn the advisor off without removing your harness setup",
    json: true,
    flags: [],
    usage: "",
  },
  "advisor setup": {
    summary: "Wire 'eris advisor mcp' into detected coding harnesses (Claude Code, OpenCode, Cursor, Codex) and install the eris-advisor skill",
    json: true,
    flags: [
      HARNESS,
      MODEL,
      BACKEND,
      b("--no-skill", "Skip installing the eris-advisor skill into ~/.agents/skills"),
      b("--dry-run", "Show what would be written without changing any file"),
    ],
    usage: "[--harness <name>]... [--model <model>] [--backend <name>] [--no-skill] [--dry-run]",
  },
  "advisor uninstall": {
    summary: "Remove 'eris advisor' MCP entries from coding harnesses",
    json: true,
    flags: [HARNESS, b("--dry-run", "Show what would be removed without changing any file")],
    usage: "[--harness <name>]... [--dry-run]",
  },
} as const;

const JSON_FIX = `  eris advisor ask                         one eris.advisor.ask/1 record: advice, model, backend, usage
  eris advisor status|set|on|off           one eris.advisor.config/1 record: settings, detected backends, harnesses
  eris advisor setup|uninstall             one eris.advisor.setup/1 record: harness wiring and skill results
`;

export default definePlugin({
  name: "advisor",
  rows: ADVISOR_ROWS,
  handlers: {
    advisor: async () => (await import("./advisor")).runAdvisor,
  },
  jsonFix: JSON_FIX,
});
