# `eris org-skills install`

Installs your org's skills repo for your coding agents. The repo is the Gates setting
**Skills repo** (`skills_repo`, `owner/repo`), and an org that leaves it blank gets
`sibylline-labs/harness`, the public starter template.

```bash
eris login                               # once per machine
eris org-skills install                  # into your home
eris org-skills install --project        # into this repository's .claude/ only
eris org-skills install --switch-global  # re-point a home linked to another org
```

## What it does

1. It resolves the org this directory acts as (`ERIS_ORG`, else `repo.org` in `eris.yaml`,
   else the default org), the same way `eris doctrine pull` does.
2. It reads the org's settings on that org's `eris login` bearer (`GET /v1/gates/policy`
   and `/v1/gates/settings`, checked against their `bundle_sha`). A settings read that
   fails refuses: eris never falls back to the default repo when it cannot see the
   setting.
3. It fetches `https://github.com/<owner>/<repo>.git` with **your own `git`** into
   `~/.eris/skills/<orgId>/`: a clone the first time, then fetch and reset to the
   remote's default branch. eris sends git no token, so a private fork installs for
   anyone whose git can clone it. `ERIS_SKILLS_REMOTE_BASE` replaces
   `https://github.com/` (a mirror). A checkout with local changes refuses
   ([`org-skills-checkout-dirty`](ERRORS.md#org-skills-checkout-dirty)).
4. It checks the checkout against the `eris skills lint` kind contract and links nothing
   when a skill fails it ([`org-skills-lint-failed`](ERRORS.md#org-skills-lint-failed)).
5. It links the checkout:

| Checkout | Home install | `--project` install |
|---|---|---|
| `skills/<n>/` (holding a `SKILL.md`) | `~/.agents/skills/<n>`, `~/.claude/skills/<n>` | `.claude/skills/<n>` |
| `agents/<n>.md` | `~/.claude/agents/<n>.md` | `.claude/agents/<n>.md` |
| `rules/<n>.md` | `~/.claude/rules/<n>.md` | `.claude/rules/<n>.md` |
| `rules/playbooks/<n>.md` | `~/.claude/rule-playbooks/<n>.md` | `.claude/rule-playbooks/<n>.md` |
| `opencode/<path>` | `~/.config/opencode/<path>` | `.opencode/<path>` |

OpenCode reads `~/.agents/skills` and `~/.claude/skills` itself, so skills get no third
link. Playbooks live outside `rules/` because every file under a rules directory loads
into each session.

A target that already points at its source is left alone. A link an earlier install
made is replaced. Anything else at a target (your own file, directory or symlink) is
moved to `~/.eris/skills/backups/<stamp>/` first, and the binding records where. Links
an earlier install made that the repo no longer asks for are removed. If any step
fails, every change the run made is undone.

## The binding: one org per home

`~/.eris/skills/links.json` records the org your home is linked to, its checkout, every
link and every backup. A `--project` install keeps its own binding at
`<repo>/.claude/.eris-org-skills.json`, and adds each link and the binding to the
repository's `info/exclude`, so `git status` stays clean.

When you belong to two orgs, an install from a directory that acts as the second org
refuses ([`org-skills-bound-elsewhere`](ERRORS.md#org-skills-bound-elsewhere)). Pick one:

- `--project` installs the second org's skills into this repository's `.claude/` and
  leaves your home alone;
- `--switch-global` re-points your home at the second org.

## Output

Text prints `<orgId>\t<owner/repo>@<sha>`, then one `  <action> <target>` line per link.
The action is `linked`, `unchanged`, `replaced`, `moved-aside` or `removed`.
`--output json` prints `{ org, repo, commit, checkout, scope, links: [{ target, source, action }] }`.
