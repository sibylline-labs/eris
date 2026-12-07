# `eris demeter`

Runs, triggers and templates of your org's cloud coding agents. It calls the gateway's
`/v1/demeter` routes with the `eris login` bearer. `eris demeter --help` lists every verb with its flags.

| Verb | Route (under `/v1/demeter`) | Who |
|---|---|---|
| `connect-github status`, `start`, `exchange`, `repos`, `unbind` | `/github`, `/github/install/start`, `/github/install/exchange`, `/github/repos`, `/github/installation/unbind` | admin member |
| `templates list`, `warm`, `refresh` | `/templates`, `/templates/warm`, `/templates/refresh` | admin member |
| `triggers list`, `create`, `enable`, `disable`, `delete` | `/triggers`, `/triggers/:id` | admin member |
| `run` | `POST /runs` | any signed-in principal |
| `runs` | `GET /runs?status&limit&cursor` | any signed-in principal |
| `cancel` | `/runs/:id/cancel` | the member who started it, or an admin |
| `attach` | `/runs/:id/attach` | a human member |

The server decides who may call and whether a lapsed entitlement admits; eris applies no gate of its own.

## Connecting GitHub

1. `eris demeter connect-github start` prints `authorize_url` and `state`. Open the URL.
2. GitHub's callback carries a `code`. Run
   `eris demeter connect-github exchange --code <code> --state <state from the callback> --cookie-state <state that start printed>`.
   Take `--cookie-state` from your own `start`, not from the callback: the server compares the two.
3. `eris demeter connect-github repos <owner/repo>...` replaces the allowed list. With no repos, `--yes` clears it.

## Runs

`--issue` and `--profile` have no field in the start-run request, so eris writes them as the first lines of the
prompt. `--issue` alone is a whole prompt. `--budget-usd` is at most 100; omitted, the server applies its default.

`run` makes one attempt. After a failure that may have reached the server, either read `eris demeter runs`, or
run it again with the same `--idempotency-key`, which answers the run it already started. Without a key, a second
call starts a second run.

`runs` prints one tab-separated row per run on stdout. When there are more, the next cursor goes to stderr
(`next_cursor` under `--output json`).

## Triggers

`--preset` fills what you leave out. A flag you pass replaces that field's default. The cooldown is 900 seconds.

| Field | `yak-backlog-pickup` | `logfire-alert-triage` |
|---|---|---|
| name (`--name`) | `Yak backlog pickup` | `Logfire alert triage` |
| event type (`--event-type`) | `linear.issue` | `logfire.alert` |
| actions (`--action`) | `create` | `fired` |
| subjects (`--subject`) | none | none: pass `--project-slug <slug>` (adds `logfire:project:<slug>`) or `--subject` |
| any of these labels (`--label`) | `Yak` | none |
| none of these labels (`--labels-none`) | `routine:skip` | none |

```
eris demeter triggers create --repo acme/app --preset yak-backlog-pickup --team ABC
eris demeter triggers create --repo acme/app --preset logfire-alert-triage --project-slug acme-prod
```

A trigger holds Linear label ids, because the bus carries no label names. With `--team <KEY>` (a team's key, name
or id), eris resolves every label value against that team's and the workspace's labels, read from
`GET /v1/yaks/discovery` (admin; it needs the org's Eris Yaks Linear connection), and prints
`<field>: <name> = <id>` on stderr. A value that matches no label or more than one, or a label in both lists,
creates nothing. Without `--team`, each value must already be a label id (`eris yak discover labels --team <KEY>`
lists them), and eris looks nothing up. The yak preset's defaults are names, so it needs `--team` unless you pass
both label flags as ids.

`enable` and `disable` read the trigger and then replace it with only `enabled` changed, and write nothing when it
already holds that value. The API has no partial update, so an edit someone else makes between the two calls is
overwritten.

## Attach

`eris demeter attach <runId>` checks that `opencode` (V2) is on `PATH`, mints a 15 minute attach password, and runs

```
OPENCODE_PASSWORD=<password> opencode --server <login url>/v1/demeter/runs/<runId>/opencode
```

The password travels only in that child's environment. eris never prints or stores it. The command's exit status is
OpenCode's.

The command takes no directory operand, because OpenCode 2.3.2 changes into that directory **on your machine**:
`... /workspace/repo` fails with `ENOENT` before it connects. eris starts OpenCode in a new empty directory
instead. The sandbox does not hold that path, so the client opens the server's own directory, the run's repo.
This also keeps your current project's OpenCode config out of the session. Use the terminal UI only: `opencode api`
drops the URL's path prefix.

## Exit status and errors

0: the server answered a 2xx that matches the contract. 2: a value eris rejects, nothing sent (`demeter-usage`).
1: a command line the shared parser rejects, nothing sent (an unknown flag, an extra argument, a flag with no
value, or `--output` on `attach`). 3: refused or failed, with nothing on stdout. Each slug is in [ERRORS.md](ERRORS.md).
No call is retried and no redirect is followed. `--output json` prints the reply on every verb but `attach`, as the fields eris knows: a field a newer server
adds is dropped, except inside a trigger's spec.
