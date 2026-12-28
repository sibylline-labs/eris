# `eris advisor`

Pair a faster, cheaper executor model with a stronger **advisor** model mid-task — across coding
harnesses, with **no Eris login or account required**.

`eris advisor` is a drop-in, cross-harness replacement for Claude Code's deprecated `/advisor`
command. Keep your main session model and prompt cache intact, and consult a stronger model at
decision points:

1. After exploring the codebase and before committing to a multi-file plan.
2. When the same error or test failure keeps recurring.
3. Before declaring a complex task done.

Unlike a single-vendor server tool, `eris advisor`:

- **Needs no Eris account or sign-in** — talks directly to your own provider API key or local
  coding-agent CLI subscription.
- **Works across harnesses** — exposes a standard stdio MCP server (`eris advisor mcp`), a CLI
  (`eris advisor ask`), and a universal agent skill (`skills/eris-advisor/SKILL.md`).
- **Works across providers & models** — pair Sonnet with Opus/Fable, Claude with o3/gpt-4.1/Gemini,
  or any OpenAI-compatible gateway (`--base-url`).
- **Caches repeated consultations** — on the Anthropic API backend, places an ephemeral cache
  breakpoint on the system prompt and stable conversation prefix so follow-up calls reuse cached
  tokens instead of paying full re-read every time.
- **Scrubs secrets before sending** — outbound context, transcripts, attached files, and git diffs
  pass through `eris/outbound-scan` redaction by default (`--no-redact` to disable on `ask`).

---

## Quick start

```bash
bun add -g @sibylline-labs/eris@latest     # or run via npx / bunx @sibylline-labs/eris
eris advisor setup                          # wire MCP server into detected harnesses + install skill
eris advisor status                         # check active model, detected backends & wired harnesses
```

Restart your coding harness (Claude Code, OpenCode, Cursor, or Codex) and it gains the read-only
`advisor` tool automatically.

To set a default model or limits (stored locally at `~/.eris/advisor.json`, mode `0600`, no
secrets):

```bash
eris advisor set opus                       # alias: fable, opus, sonnet, haiku, or any model ID
eris advisor set o3 --backend openai        # cross-provider second opinion
eris advisor set --limit 5                  # cap calls per MCP session (0 = unlimited)
eris advisor set --subagents off            # block subagents from calling the advisor (default)
eris advisor off                            # pause without uninstalling
eris advisor on                             # re-enable
```

---

## Backends (zero Eris auth)

`--backend auto` (the default) picks the best available backend for the requested model:

| Backend | How it authenticates | Notes |
|---|---|---|
| `anthropic` | `ANTHROPIC_API_KEY` (optional `ANTHROPIC_BASE_URL`) | Direct `/v1/messages` with `cache_control: ephemeral` prefix caching |
| `claude` | Local `claude` CLI (Pro / Max subscription or local auth) | Runs `claude -p --tools "" --strict-mcp-config --no-session-persistence --output-format json` — zero tools, no session pollution |
| `openai` | `OPENAI_API_KEY` (optional `OPENAI_BASE_URL`) | Direct `/chat/completions`; works with any OpenAI-compatible proxy or local server |
| `openrouter` | `OPENROUTER_API_KEY` | Any `provider/model` on OpenRouter |
| `gemini` | `GEMINI_API_KEY` or `GOOGLE_API_KEY` | Direct Google Generative Language API (`x-goog-api-key` header) |
| `opencode` | Local `opencode` CLI (`opencode auth`) | Runs `opencode run --format json --archived` |
| `codex` | Local `codex` CLI | Runs `codex exec --sandbox read-only` |

Custom `--base-url` values (and `ANTHROPIC_BASE_URL` / `OPENAI_BASE_URL`) must be `https://` or
loopback `http://` (`localhost`, `127.0.0.1`, `[::1]`).

Model aliases (`fable`, `opus`, `sonnet`, `haiku`) map to current flagship models per backend
(for example `claude-fable-5-2`, `claude-opus-5-6`, `claude-sonnet-5-6`, `claude-haiku-5-5` on
Anthropic; `gemini-pro-latest` / `gemini-flash-latest` on Gemini; `o3` / `gpt-4.1` on OpenAI), and
any explicit model ID (`claude-opus-5-6`, `o3`, `gemini-pro-latest`, `anthropic/claude-opus-5-6`,
etc.) is passed through verbatim.

---

## Commands

### `eris advisor setup` and `eris advisor uninstall`

```bash
eris advisor setup [--harness claude|opencode|cursor|codex|all]... [--model <m>] [--backend <b>] [--no-skill] [--dry-run]
eris advisor uninstall [--harness claude|opencode|cursor|codex|all]... [--dry-run]
```

Writes an idempotent `eris-advisor` MCP server entry into each detected (or named) harness config
without disturbing unrelated settings or other MCP servers:

| Harness | Config file | Entry written |
|---|---|---|
| Claude Code (`claude`) | `~/.claude.json` | `mcpServers["eris-advisor"]` (`stdio`: `eris advisor mcp`) |
| OpenCode (`opencode`) | `~/.config/opencode/opencode.json` | `mcp.servers["eris-advisor"]` (`local`: `["eris", "advisor", "mcp"]`) |
| Cursor (`cursor`) | `~/.cursor/mcp.json` | `mcpServers["eris-advisor"]` (`eris advisor mcp`) |
| Codex (`codex`) | `~/.codex/config.toml` | `[mcp_servers."eris-advisor"]` between managed markers |

Unless `--no-skill` is passed, `setup` also installs the `eris-advisor` skill into
`~/.agents/skills/eris-advisor` (and symlinks `~/.claude/skills/eris-advisor` when `~/.claude`
exists).

### `eris advisor ask`

```bash
eris advisor ask [<question>] [--model <model>] [--backend <name>]
  [--context <text>] [--file <path>]... [--transcript <path>] [--session <id>]
  [--diff] [--stdin] [--max-tokens <n>] [--base-url <url>] [--no-redact]
```

Consults the advisor once and writes the advice to stdout (and a compact model/token footer to
stderr). With `--output json` (or `--json`), prints one `eris.advisor.ask/1` JSON document:

```json
{"schema":"eris.advisor.ask/1","model":"claude-opus-5-6","backend":"anthropic","advice":"...","usage":{"inputTokens":4120,"outputTokens":142,"cacheReadTokens":3200},"cached":true,"redactedCount":0}
```

### `eris advisor mcp`

```bash
eris advisor mcp [--model <model>] [--backend <name>] [--limit <n>] [--max-tokens <n>] [--base-url <url>]
```

Starts the stdio MCP server exposing one read-only tool, `advisor`, with parameters:
- `question` (required): your plan, problem, or finished work to check;
- `context` (optional): relevant file excerpts, error output, or approaches already tried;
- `model` (optional): one-off advisor model override;
- `session_id` / `transcript_path` (optional): attach local Claude Code conversation history
  (also auto-read when `CLAUDE_CODE_SESSION_ID` is set);
- `include_diff` (optional): attach the current repo's git diff;
- `is_subagent` (optional): respects the saved `--subagents on|off` policy.

`~/.eris/advisor.json` is re-read on every tool call, so `eris advisor set`, `on`, and `off` take
effect mid-session without restarting your harness.

### `eris advisor status`, `set`, `on`, `off`

- `eris advisor status [--output json]` prints the active configuration, every detected backend,
  and which harnesses are wired up.
- `eris advisor set [<model>] [--backend <name>] [--limit <n>] [--max-tokens <n>] [--subagents on|off] [--base-url <url>]`
  saves defaults to `~/.eris/advisor.json` (pass `off` or `on` as `<model>`, or use the `off`/`on`
  subcommands).

---

## Errors

All failures print the standard parseable failure block (`docs/OUTPUT-CONTRACT.md`) with slugs
documented in [ERRORS.md](ERRORS.md): `advisor-usage`, `advisor-disabled`,
`advisor-backend-missing`, `advisor-call-failed`, `advisor-config-invalid`, and
`advisor-setup-failed`.
