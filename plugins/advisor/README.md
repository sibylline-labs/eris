# `plugins/advisor` — `eris advisor`

A cross-harness, zero-Eris-auth replacement for Claude Code's deprecated `/advisor` command.

Pair a fast, lower-cost executor model with a stronger **advisor** model at key moments (before
committing to a multi-file approach, when stuck on a recurring error, or before declaring work
done) while keeping your main session model and prompt cache intact.

- **Zero Eris / Olympus account required** — calls your own provider API key (`anthropic`, `openai`,
  `openrouter`, `gemini`) or local coding-agent CLI subscription (`claude`, `opencode`, `codex`).
- **Cross-harness** — works in Claude Code, OpenCode, Cursor, Codex, and any MCP-capable harness or
  shell.
- **Prompt-cached & redacted** — places Anthropic `cache_control: ephemeral` breakpoints on the
  system prompt and stable conversation prefix across repeated consultations, and scrubs secrets
  with `eris/outbound-scan` before outbound transcripts, files, or diffs leave the machine.

## Quick start

```bash
bun add -g @sibylline-labs/eris@latest     # or run with npx / bunx @sibylline-labs/eris
eris advisor setup                          # wire MCP into detected harnesses + install skill
eris advisor status                         # verify active model, detected backends & wired harnesses
```

Restart your coding harness and it gains the read-only `advisor` MCP tool automatically.

```bash
eris advisor set opus                       # aliases: fable, opus, sonnet, haiku, or any model ID
eris advisor set o3 --backend openai        # cross-provider second opinion
eris advisor set --limit 5                  # cap calls per MCP session (0 = unlimited)
eris advisor ask "Check my refactor approach" --diff
eris advisor off                            # pause without uninstalling
eris advisor on                             # re-enable
eris advisor uninstall                      # cleanly remove MCP entries from harnesses
```

## Subcommands

| Command | Purpose | `--output json` |
|---|---|---|
| `eris advisor ask [<question>]` | Consult the advisor once (`--model`, `--backend`, `--context`, `--file`, `--transcript`, `--session`, `--diff`, `--stdin`, `--max-tokens`, `--base-url`, `--no-redact`) | `eris.advisor.ask/1` |
| `eris advisor mcp` | Run the stdio MCP server exposing the read-only `advisor` tool + proactive usage instructions | — (stdio JSON-RPC) |
| `eris advisor status` | Show active model, backend, limits, detected backends and wired harnesses | `eris.advisor.config/1` |
| `eris advisor set [<model>]` | Persist defaults to `~/.eris/advisor.json` (mode `0600`, zero secrets) | `eris.advisor.config/1` |
| `eris advisor on` / `off` | Toggle the advisor on or off mid-session (re-read live on every MCP call) | `eris.advisor.config/1` |
| `eris advisor setup` | Wire `eris-advisor` into detected harnesses + install the `eris-advisor` skill | `eris.advisor.setup/1` |
| `eris advisor uninstall` | Remove `eris-advisor` from harness configs while preserving all other settings | `eris.advisor.setup/1` |

## Backends

| Backend | Auth source | Default aliases (`fable` / `opus` / `sonnet` / `haiku`) |
|---|---|---|
| `anthropic` | `ANTHROPIC_API_KEY` (+ optional `ANTHROPIC_BASE_URL`) | `claude-fable-5-2` / `claude-opus-5-6` / `claude-sonnet-5-6` / `claude-haiku-5-5` |
| `claude` | Local `claude` CLI (`claude -p --tools "" --strict-mcp-config --no-session-persistence`) | Native Claude Code alias resolution |
| `openai` | `OPENAI_API_KEY` (+ optional `OPENAI_BASE_URL`) | `o3` / `o3` / `gpt-4.1` / `gpt-4.1-mini` |
| `openrouter` | `OPENROUTER_API_KEY` | `anthropic/claude-*` (or any `provider/model`) |
| `gemini` | `GEMINI_API_KEY` or `GOOGLE_API_KEY` | `gemini-pro-latest` / `gemini-flash-latest` |
| `opencode` | Local `opencode` CLI (`opencode run --format json --archived`) | `anthropic/claude-*` or any `provider/model` |
| `codex` | Local `codex` CLI (`codex exec --sandbox read-only`) | `o3` / `gpt-4.1` |

Any explicit model ID is passed through verbatim.

## Module layout

```
plugins/advisor/
  index.ts        # Plugin manifest: registry rows + lazy handler thunk (zero Effect/Hera/fs on startup)
  advisor.ts      # CLI dispatcher and subcommand handlers (ask, mcp, status, set, on, off, setup, uninstall)
  backends.ts     # Direct HTTP backends (via HeraHttp/httpAnswer) and local CLI backends (via nodeRunner)
  config.ts       # Persistent ~/.eris/advisor.json schema, atomic 0600 writes, and model alias mapping
  mcp.ts          # Stdio MCP server (@modelcontextprotocol/sdk) with session call cap & subagent guard
  prompt.ts       # Advisor system prompt, MCP server instructions, and cache-friendly prompt framing
  setup.ts        # Idempotent harness wiring for Claude Code, OpenCode (V2 + V1), Cursor, and Codex
  transcript.ts   # Claude Code JSONL transcript reader, file/git-diff loader, and outbound secret redaction
```

## Full reference

- User guide: [docs/ADVISOR.md](../../docs/ADVISOR.md)
- Agent skill: [skills/eris-advisor/SKILL.md](../../skills/eris-advisor/SKILL.md)
- Error slugs: [docs/ERRORS.md](../../docs/ERRORS.md#advisor-usage)
- Tests: [tests/advisor.test.ts](../../tests/advisor.test.ts)
