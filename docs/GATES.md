# `eris gates init`

```bash
eris gates init [--org <ulid>] [--apply-ruleset] [--dry-run] [--no-workbench]
```

Scaffolds a repo's **Gates CI check**: the one required GitHub check, `gates`, that the `sibylline-labs/gates-action` step runs. Run it from inside the repo; everything lands at the repo root, and a file is written only where it is absent:

| File | Content |
|------|---------|
| `eris.yaml` | `repo.org`. An existing file gains the one key through the YAML document, so comments, layout, long lines and the file mode survive; with no file, a minimal `repo:\n  org: <ulid>\n` is created |
| `.claude/surfaces.yml` | a starter registry with one placeholder surface whose path matches no file (it gates nothing). An empty registry does not validate, so the placeholder is what lets the file validate from the first commit; replace it with real surfaces |
| `.github/workflows/gates.yml` | workflow `gates` on `pull_request` (`opened`, `synchronize`, `reopened`, `edited`, `ready_for_review`), `permissions: contents: read`, one job `gates` on `ubuntu-latest`: `actions/checkout` pinned by commit SHA with `fetch-depth: 0`, then `sibylline-labs/gates-action@v1` with `token: ${{ secrets.GATES_TOKEN }}` |

The workflow reads the repo secret `GATES_TOKEN` (a `gates:read` service token for the org); the verb does not create it.

stdout is one line per file, `<state>\t<path>`: `wrote`, `unchanged` (already byte-identical), `kept` (the file exists with other content, e.g. surfaces you registered, and is left alone) or, under `--dry-run`, `would-write`. A second run prints no `wrote`. `--output json` is refused.

| Flag | Effect |
|------|--------|
| `--org <ulid>` | The org id written as `repo.org` (the 26-character id `eris whoami` prints; `org_<ulid>` is accepted and stored bare). Without it: the org this directory acts as per `eris login` (`ERIS_ORG`, else `repo.org`, else the default sign-in); with no sign-in either, an existing `repo.org` stands in; else refused `gates-init-org-unknown` |
| `--apply-ruleset` | Also creates a repository ruleset named `gates` that requires the `gates` status check on the default branch (`~DEFAULT_BRANCH`, enforcement `active`, no up-to-date-branch requirement). `origin` must be a GitHub remote. The ruleset list is read first (`GET repos/<o>/<r>/rulesets`): one already named `gates` prints `unchanged\truleset gates` and nothing is posted. Needs `gh` signed in with admin rights on the repo |
| `--dry-run` | Prints `would-write` for what would be created, writes nothing, and with `--apply-ruleset` still reads the ruleset list but never posts |
| `--no-workbench` | Skip the Linear Workbench setup offer below ([WORKBENCH.md](WORKBENCH.md)) |

After the files, when the Linear coding worker is installed and the three Eris agents are not all registered with this eris, `init` asks once whether to run [`eris workbench setup`](WORKBENCH.md). A yes runs it (its lines follow the file lines on stdout); a no, or no terminal, prints a one-line hint on stderr and changes nothing. A setup that fails prints a `WARN` and `init` still exits 0, because the scaffold is written. With no worker installed, with every agent already registered, under `--dry-run` or under `--no-workbench`, `init` does not look further.

Everything that can refuse runs before the first write (the org, an existing `eris.yaml`, the remote and the ruleset list), so a refusal leaves the repo as it was. A different existing `repo.org` is refused `gates-init-org-conflict`. The slugs are [`gates-init-not-a-repo`](ERRORS.md#gates-init-not-a-repo), [`gates-init-org-unknown`](ERRORS.md#gates-init-org-unknown), [`gates-init-org-conflict`](ERRORS.md#gates-init-org-conflict), [`gates-init-eris-yaml-invalid`](ERRORS.md#gates-init-eris-yaml-invalid), [`gates-init-ruleset-failed`](ERRORS.md#gates-init-ruleset-failed) and [`gates-init-unwritable`](ERRORS.md#gates-init-unwritable), all exit 3.

The check itself is [`eris gate ci`](GATE.md).
