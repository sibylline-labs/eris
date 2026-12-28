# `eris gates init`

```bash
eris gates init [--org <ulid>] [--apply-ruleset] [--dry-run] [--no-workbench]
```

Scaffolds a repo's **Gates CI check**: the one required GitHub check, `gates`, that the `sibylline-labs/gates-action` step runs. Run it from inside the repo; everything lands at the repo root, and a file is written only where it is absent:

| File | Content |
|------|---------|
| `eris.yaml` | `repo.org`. An existing file gains the one key through the YAML document, so comments, layout, long lines and the file mode survive; with no file, a minimal `repo:\n  org: <ulid>\n` is created |
| `.claude/surfaces.yml` | a starter registry with one placeholder surface whose path matches no file (it gates nothing). An empty registry does not validate, so the placeholder is what lets the file validate from the first commit; replace it with real surfaces |
| `.github/workflows/gates.yml` | workflow `gates` on `pull_request` (`opened`, `synchronize`, `reopened`, `edited`, `ready_for_review`), `permissions: contents: read` and `pull-requests: read`, one job `gates` on `ubuntu-latest` with `GH_TOKEN: ${{ github.token }}` (the unlock leg lists the open pull requests with it, [GATE.md](GATE.md#other-open-pull-requests-in-the-diff)): `actions/checkout` pinned by commit SHA with `fetch-depth: 0`, then `sibylline-labs/gates-action@v1` with `token: ${{ secrets.GATES_TOKEN }}` |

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

# `eris gates`: read the org's Gates data

These verbs read what the Gates store holds for the org this directory acts as (`GET` on the gateway, `eris login` bearer). The gateway decides who may read; a refusal is the failure block, never a local role check. Reads take `--output json` and print the gateway's body unchanged except where a table is named.

| Command | Route | Prints |
|---|---|---|
| `eris gates recent [--limit <1..50>]` | `GET /v1/gates/receipts/recent` | the org's newest confirmed receipts (record sha, comment id, issue, gate, verdict, time), newest first |
| `eris gates attestations [--limit <1..100>]` | `GET /v1/gates/attestations` | the org's newest CI check results |
| `eris gates show <receipt\|doctrine\|review\|artifact> <sha>` | `GET /v1/gates/{records,doctrine,reviews,artifacts}/<sha>` | one stored record, doctrine snapshot, review report or artifact copy; the sha is the one `recent` or a receipt comment names |
| `eris gates usage` | `GET /v1/gates/usage` | `period`, `calls`, `included_calls`, `seats`, `spend_cap_calls` as TSV; JSON is the reply |
| `eris gates retention [show]` | `GET /v1/gates/retention` | the forensic retention window (`off`, `1y`, `3y`, `7y`) and when it was set |
| `eris gates retention set <window> [--dry-run]` | `PUT /v1/gates/retention` | an org admin's save; see below |
| `eris gates archive [--after <cursor>] [--limit <1..50>]` | `GET /v1/gates/archive` | one page of the receipts inside the window, oldest first, each with its stored text; `next` is the cursor for `--after`. With the window `off` it is refused `gates-retention-off` |
| `eris gates linear-teams [--refresh]` | `GET /v1/linear/teams` | the org's tracker teams (a policy scope override picks from them); `--refresh` skips the gateway's 10-minute cache |
| `eris gates linear-projects` | `GET /v1/linear/projects` | the org's tracker projects |

`retention set` reads the current window first and prints the change on stderr before anything is sent: `INFO retention: off -> 3y`. `--dry-run` stops there and sends nothing; a window the org already holds sends nothing either (`applied` is `no`). The save is one `PUT` with `{window}`, never retried, and only an org admin's bearer is accepted (`gate-store-forbidden` otherwise). `--output json` adds `previous` and `applied` to the reply `{window, updated_at}`. Retention bounds what the archive serves; it deletes nothing.

Failures: [`eris-login-required`](ERRORS.md#eris-login-required), [`gate-store-forbidden`](ERRORS.md#gate-store-forbidden), [`gate-store-unreachable`](ERRORS.md#gate-store-unreachable), [`gate-contract-mismatch`](ERRORS.md#gate-contract-mismatch), [`gates-retention-off`](ERRORS.md#gates-retention-off) and [`gates-usage`](ERRORS.md#gates-usage) (a wrong command line, exit 2).
