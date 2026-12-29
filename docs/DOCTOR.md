# `eris doctor`

```bash
eris doctor [--usage] [--days <n>] [--project <name>] [--org <id>] [--fix] [--output json]
```

One local checkup over your AI coding-agent usage, quota burn, and setup — plus any signed-in
Eris org and `eris.yaml` repository you are working in.

It runs **100% locally and offline** for usage checks, with **no account and no Linear workspace
required**.

## What it checks

### Agent & usage health (`scope: "usage"`)

Reads recent local Claude Code and Claude Desktop session transcripts (`~/.claude/projects/` and
Claude Desktop's `local-agent-mode-sessions/`), `~/.claude/settings.json`, MCP server configs,
and `CLAUDE.md` files in your top active projects. Streaming assistant chunks are deduplicated by
`message.id` so usage is never double-counted, and every prompt excerpt in JSON output passes
through the outbound secret scrubber before truncation.

| Check | What it catches |
|---|---|
| `usage.model-overkill` | Heavy/max models (Opus, Fable, Ultra), fast mode, or always-on high effort burning quota on routine turns |
| `usage.marathon-sessions` | Long sessions (≥30 turns, compactions, or ≥80k context growth) re-reading giant history on every follow-up |
| `usage.cache-churn` | Repeated mid-session cold cache rewrites (≥15k tokens), often from returning to large chats after an idle break |
| `usage.context-tax` | High turn-1 baseline context (≥40k tokens), many enabled MCP servers, or oversized raw tool dumps (≥12k chars) |
| `usage.thrash-loops` | Same file edited ≥5 times in one session, high tool error rates, or high user correction/retry rates |
| `usage.project-scaffolding` | Top active projects missing a concise `CLAUDE.md`, git repo, linter/typecheck/verify script, oversized `CLAUDE.md` (>350 lines), monolith source files (≥800 lines), or no local session-guard hook |

### Machine, org & repo health (`--usage` skips these)

| Check | Scope | What it catches |
|---|---|---|
| `install.update-available` | `machine` | This eris build is behind the latest release (warns with the update command; looks up at most daily, see [UPDATE.md](UPDATE.md#the-update-notice)) |
| `install.env-overrides` | `machine` | `ERIS_YAKS_TOKEN`, `ERIS_YAKS_URL`, or `ERIS_ORG` overriding a signed-in `~/.eris/yaks.json` |
| `install.token-file-mode` | `machine` | Permissive `~/.eris/yaks.json` file mode (repaired by `--fix` to `0600`); passes cleanly in local-only mode when not signed in |
| `loop.capacity` | `machine` | How many loops this machine and each Rex host run, against its cap, with its memory pressure (see [LOOP.md](LOOP.md#capacity)). Fails only when `~/.eris/hosts.json` cannot be read; a host that is asleep or full is reported, not warned about |
| `identity.token` | `org` | Signed-in bearer verification via `eris whoami` (runs only for signed-in orgs) |
| `bus.machine-id` | `org` | Another machine connecting to the bus with this machine's id, as after a disk clone or a restored backup; each replaces the other and both miss events (see [`bus-machine-duplicate`](ERRORS.md#bus-machine-duplicate)). Passes when no bus daemon runs |
| `identity.repo-org` | `repo` | Current repo's `repo.org`, `repo.tracker_org`, or `ERIS_ORG` matches a signed-in org (runs only when a manifest is present) |
| `repo.eris-yaml` | `repo` | Nearest `eris.config.ts` or `eris.yaml` parses cleanly (runs only when one is present) |

## Flags

| Flag | Meaning |
|---|---|
| `--usage` | Run only the offline `usage.*` checks (skip machine, org and repo checks) |
| `--days <n>` | Look back `<n>` days of transcripts (default `14`, range `1`–`365`) |
| `--project <name>` | Narrow usage checks to projects whose path or name matches `<name>` |
| `--org <id>` | Check only this signed-in org (`org-not-signed-in`, exit `3`, if not signed in) |
| `--fix` | Apply safe local repairs (such as `chmod 0600 ~/.eris/yaks.json`) and re-check |
| `--output json` / `--json` | Print one `eris.doctor` v1 JSON document (`orgs`, `checks`, `summary`, `usage`, optional `fix`) |

## Agent skill

Install the `eris-doctor` skill so your coding agent can run the checkup, rewrite your highest-burn
prompts, and set up tailored `CLAUDE.md` and session-guard hooks with your confirmation:

```bash
npx skills add sibylline-labs/eris -g --skill eris-doctor
# or, with eris installed:
eris skills install eris-doctor
```

## Exit codes

- `0` — no check failed
- `1` — one or more checks failed (the full report is printed to stdout first, followed by `doctor-checks-failed` on stderr in text mode), or invalid `--days` (`doctor-days-invalid`)
- `3` — `--org` names an org this machine is not signed in to (`org-not-signed-in`)
