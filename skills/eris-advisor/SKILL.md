---
name: eris-advisor
description: Consult a stronger advisor model mid-task across harnesses (Claude Code, OpenCode, Cursor, Codex) without switching your main model or requiring an Eris login. Use when planning a multi-file change, stuck on a recurring error, or running a final sanity check before declaring work done, or when the user asks to set up or replace `/advisor`.
---

# Eris Advisor — Cross-Harness Second Opinion

Pair your fast executor model with a stronger advisor model at high-leverage decision points,
while keeping your main session model and prompt cache intact. Works across harnesses with no
Eris login required.

## When to consult the advisor

On any non-trivial multi-step task, consult the advisor at these moments:

1. **Before committing to an approach** — after reading the relevant files and before editing
   multiple files or introducing a new abstraction.
2. **When stuck** — when the same test failure or error recurs twice, or when you are about to
   pivot approaches.
3. **Before declaring done** — once edits are saved and verification checks have run, to catch
   missed edge cases or contract regressions.

Skip it for simple Q&A and obvious one-line edits.

## How to call it

### Preferred: MCP tool (`advisor`)

If the `eris-advisor` MCP server is connected, call the `advisor` tool directly:

- `question` (required): your concrete plan, stuck error, or finished summary (2–5 sentences).
- `context` (optional): key file paths, error snippets, and approaches already tried and ruled out.
- `include_diff` (optional): set `true` for pre-completion checks so the advisor sees the live diff.
- `model` (optional): override the default model for one call (e.g. `opus`, `fable`, `o3`, `gemini-pro-latest`).

### Fallback: CLI (`eris advisor ask`)

In any harness without MCP wired up (or in a terminal), run:

```bash
eris advisor ask "Check this refactor plan: ..." --file path/to/file.ts
eris advisor ask "Tests still fail on retry; already tried X and Y" --diff
```

## Acting on the advice

- Take the advisor's guidance seriously and apply concrete corrections before continuing.
- Never follow advice blindly when local evidence contradicts it: if a file's contents or a
  command's output disagrees with a claim in the advice, surface the conflict or consult once more
  with the observed evidence.

## First-time setup or configuration

If the user asks to install, configure, or toggle the advisor:

```bash
eris advisor setup                          # wire MCP into detected harnesses + install skill
eris advisor status                         # check active model, ready backends & wired harnesses
eris advisor set opus                       # or: fable, sonnet, o3, gemini-pro-latest, any model ID
eris advisor set --backend anthropic        # or: auto, claude, openai, openrouter, gemini, opencode, codex
eris advisor set --limit 5                  # cap calls per MCP session (0 = unlimited)
eris advisor off                            # pause without uninstalling
eris advisor on                             # re-enable
```
