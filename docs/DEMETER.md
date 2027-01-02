# `eris demeter`

Runs, triggers, templates and settings of your org's cloud coding agents. It calls the gateway's
`/v1/demeter` routes with the `eris login` bearer. `eris demeter --help` lists every verb with its flags.

```
eris demeter connect-github status   [--output json]
eris demeter connect-github start    [--mode install|authorize] [--output json]
eris demeter connect-github exchange --code <code> --state <state> --cookie-state <state> [--installation-id <n>] [--output json]
eris demeter connect-github repos    <owner/repo>... | --yes [--output json]
eris demeter connect-github unbind   --installation-id <n> | --yes [--output json]
eris demeter templates list          [--output json]
eris demeter templates warm          <owner/repo> [--output json]
eris demeter templates refresh       <owner/repo> [--output json]
eris demeter settings get            [--output json]
eris demeter settings set            --attest-linear-sessions on|off [--output json]
eris demeter triggers list           [--output json]
eris demeter triggers create         --repo <owner/repo> --preset yak-backlog-pickup|logfire-alert-triage
                                     [--name <name>] [--team <KEY>] [--label <name|id>]... [--labels-none <name|id>]...
                                     [--project-slug <slug>] [--event-type linear.issue|logfire.alert]...
                                     [--subject <glob>]... [--action <name>]...
                                     [--cooldown-seconds <60-86400>] [--clear labels-none|actions]...
                                     [--attest-on-complete on|off] [--disabled] [--output json]
eris demeter triggers update         <triggerId> [--name <name>] [--repo <owner/repo>]
                                     [--preset yak-backlog-pickup|logfire-alert-triage]
                                     [--event-type linear.issue|logfire.alert]... [--subject <glob>]...
                                     [--team <KEY>] [--label <name|id>]... [--labels-none <name|id>]...
                                     [--action <name>]... [--cooldown-seconds <60-86400>]
                                     [--attest-on-complete on|off]
                                     [--clear subjects|labels|labels-none|actions]... [--dry-run] [--output json]
eris demeter triggers enable         <triggerId> [--output json]
eris demeter triggers disable        <triggerId> [--output json]
eris demeter triggers delete         <triggerId> --yes [--output json]
eris demeter connectors list         [--output json]
eris demeter connectors get          <name> [--output json]
eris demeter connectors create       <name> --auth gcp-wif|oidc-bearer|static-bearer|static-header
                                     --host <host>... --method <METHOD>... (--path-prefix </path> | --exact-path </path>)...
                                     (--repo <owner/repo>... | --all-repos) (--trigger <kind>... | --all-triggers)
                                     [--audience <audience>] [--service-account <email>] [--scope <url>]...
                                     [--ttl-seconds <30-300>] [--header-name <name>] [--env <NAME=value>]...
                                     [--kube-cluster <name>] [--kube-host <host>] [--kube-namespace <name>] [--output json]
eris demeter connectors update       <name> [any flag of create] [--clear env|kubeconfig|scopes]...
                                     [--dry-run] [--yes] [--output json]
eris demeter connectors rotate-secret <name> [--output json]
eris demeter connectors test         <name> [--repo <owner/repo>] [--output json]
eris demeter connectors delete       <name> --yes [--output json]
eris demeter run                     --repo <owner/repo> (--prompt <text> | --issue <KEY>)
                                     [--profile <name>] [--budget-usd <n>] [--idempotency-key <key>] [--output json]
eris demeter runs                    [--status <status>] [--limit <1-50>] [--cursor <cursor>] [--output json]
eris demeter get                     <runId> [--output json]
eris demeter cancel                  <runId> [--output json]
eris demeter attach                  <runId>
```

| Verb | Route (under `/v1/demeter`) | Who |
|---|---|---|
| `connect-github status`, `start`, `exchange`, `repos`, `unbind` | `/github`, `/github/install/start`, `/github/install/exchange`, `/github/repos`, `/github/installation/unbind` | admin member |
| `templates list`, `warm`, `refresh` | `/templates`, `/templates/warm`, `/templates/refresh` | admin member |
| `triggers list`, `create`, `update`, `enable`, `disable`, `delete` | `/triggers`, `/triggers/:id` | admin member |
| `connectors list`, `get`, `create`, `update`, `rotate-secret`, `test`, `delete` | `/connectors`, `/connectors/:slug`, `/connectors/:slug/secret`, `/connectors/:slug/test` | admin member |
| `run` | `POST /runs` | any signed-in principal |
| `runs` | `GET /runs?status&limit&cursor` | any signed-in principal |
| `get` | `GET /runs/:id` | any signed-in principal |
| `cancel` | `/runs/:id/cancel` | the member who started it, or an admin |
| `attach` | `/runs/:id/attach` | a human member |

The server decides who may call and whether a lapsed entitlement admits; eris applies no gate of its own.

## Connecting GitHub

1. `eris demeter connect-github status` inspects every bound GitHub organization and its installed and allowed repositories.
2. `eris demeter connect-github start [--mode install|authorize]` prints `authorize_url` and `state` (`--mode` defaults to `install`; pass `authorize` to re-authorize an existing installation). Open the URL.
3. GitHub's callback carries a `code` (and optionally an `installation_id`). Run
   `eris demeter connect-github exchange --code <code> --state <state from the callback> --cookie-state <state that start printed> [--installation-id <n>]`.
   Take `--cookie-state` from your own `start`, not from the callback: the server compares the two.
4. `eris demeter connect-github repos <owner/repo>...` replaces the allowed list across every bound organization. With no repos, `--yes` clears it.
5. `eris demeter connect-github unbind --installation-id <n>` unbinds that installation and revokes its minted tokens (leaving any other bound organizations intact); `unbind --yes` unbinds every installation.

## Templates

Paused per-repo template checkpoints speed up run startup:

- `eris demeter templates list` lists the org's templates, one tab-separated row each: repo, status, build step, error
  code, template id, the eris version and digest of the base image it was built from, and `stale` when a newer base
  image is out (`fresh` when not, `-` when the server could not tell). A stale template still serves runs; the next run
  that uses it starts its replacement, or refresh it yourself.
- `eris demeter templates warm <owner/repo>` starts a template for a repo, or answers the live one.
- `eris demeter templates refresh <owner/repo>` builds a new template generation beside the warm one.

## Runs

Pass `--repo <owner/repo>` with either `--prompt <text>` or `--issue <KEY>` (or both). `--issue` and `--profile` have no separate fields in the start-run request, so eris writes them as the first lines of the
prompt. `--issue` alone is a whole prompt. `--budget-usd` is at most 100; omitted, the server applies its default.

To run one of the org's loops on an issue, with its claim, use
[`eris loop launch --host demeter`](LOOP.md#cloud-runs) instead: `run` sends a bare prompt and claims nothing.

`run` makes one attempt. After a failure that may have reached the server, either read `eris demeter runs`, or
run it again with the same `--idempotency-key`, which answers the run it already started. Without a key, a second
call starts a second run.

`eris demeter runs [--status <status>] [--limit <1-50>] [--cursor <cursor>]` prints one tab-separated row per run on stdout. When there are more, the next cursor goes to stderr
(`next_cursor` under `--output json`). `eris demeter get <runId>` prints one run, a field a line: its status, spend, error code,
pull request and, last, its summary, which is the run's own words and may span lines. `eris demeter cancel <runId>` cancels an active run.

## Triggers

`--preset` fills what you leave out. A flag you pass replaces that field's default. `--cooldown-seconds` sets the minimum seconds between runs (`60` to `86400`, default `900`), and `--disabled` creates the trigger turned off. `--clear labels-none` and `--clear actions` send none in place of the preset's default.

Use `eris demeter triggers list` to inspect triggers, `update <triggerId>` to [edit](#editing) one, `enable <triggerId>` / `disable <triggerId>` to toggle them, and `delete <triggerId> --yes` to remove one.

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

## Attesting a run's checks

`--attest-on-complete on` on a trigger asks Demeter, once one of its runs succeeds, to check the pushed commit in a
clean sandbox and sign the results, so CI can skip those checks. It is off unless you turn it on, and `update`,
`enable` and `disable` leave it as it is unless you name it. Runs that a Linear agent session starts have no trigger:
`eris demeter settings set --attest-linear-sessions on|off` sets the same for them, for the whole org, and
`eris demeter settings get` shows it. Both need the admin role.

## Editing

`triggers update` and `connectors update` read the record, change only the fields your flags name, and send the whole
record back.

- The change goes to stderr before it is sent, one `<field>: <before> -> <after>` line per field. `--dry-run` prints it on
  stdout and sends nothing. An edit that changes nothing sends nothing and exits 0.
- A flag replaces its field's whole value: `--repo a/b` leaves `a/b` as the only repo. `--clear <field>` empties a field.
- The edit applies to the version eris read. If someone else saved the record in between, it exits 3 with
  `demeter-version-conflict` and nothing changes.

```
eris demeter triggers update <triggerId> --cooldown-seconds 3600 --dry-run
eris demeter connectors update logs-api --repo acme/app --repo acme/web
```

A trigger's `--label` and `--labels-none` take names with `--team`, as in `create`. An edit is refused when it would leave a
label in both lists, a `yak-backlog-pickup` trigger with no label, or a `logfire-alert-triage` trigger with no subject.
`--preset` changes the instructions the runs get and no other field.

On a connector, `--method`, `--path-prefix` and `--exact-path` apply to every host. A path flag replaces every path of both
kinds. With `--host`, a host the connector already has keeps its own methods and paths; a new one copies the others when they
all agree, else pass `--method` and a path.

What happens to a static connector's sealed secret is printed with the change:

| The edit | `secret:` |
|---|---|
| keeps a static sign-in, or moves between `static-bearer` and `static-header` | `kept`: the service holds on to it, and `rotate-secret` replaces it |
| moves to a static sign-in from `gcp-wif` or `oidc-bearer` | `needed`: eris says so, then reads it from stdin or the hidden prompt |
| moves from a static sign-in to `gcp-wif` or `oidc-bearer` | `deleted`: for good, so it needs `--yes` |

## Connectors

A connector lets a run call a service of yours without a credential ever entering the sandbox. It names the exact hosts,
methods and paths a run may reach, the repos and kinds of run it applies to, and how the run signs in:

| `--auth` | Signs in with | Stored |
|---|---|---|
| `gcp-wif` | the sandbox's own identity, exchanged for a short-lived token of `--service-account` | nothing |
| `oidc-bearer` | the sandbox's own identity, sent as the bearer token with `--audience` | nothing |
| `static-bearer` | a token you give it | the secret, sealed |
| `static-header` | a key you give it, in `--header-name` | the secret, sealed |

Start with `gcp-wif` or `oidc-bearer`: there is no key to leak or rotate.

```
eris demeter connectors create gke-prod --auth gcp-wif \
  --audience //iam.googleapis.com/projects/<number>/locations/global/workloadIdentityPools/<pool>/providers/<provider> \
  --service-account <name>@<project>.iam.gserviceaccount.com \
  --host <cluster DNS endpoint> --method GET --exact-path /api --exact-path /apis --path-prefix /api/v1/namespaces/web \
  --repo acme/app --trigger manual --kube-cluster prod
eris demeter connectors test gke-prod
```

`create` and `get` print what the provider must trust: the `issuer`, the `audience`, one `subject` per repo and, for
`gcp-wif`, the `gcloud` commands that set it up (the `setup` rows). Skip the first two once the pool exists. Keep the
provider's `--attribute-condition`: every org shares the issuer, and the condition is what admits only yours.

`update <name>` [edits](#editing) a connector in place. After it, run `test` again.

A static secret is read from stdin, or typed at a prompt that shows nothing. There is no `--secret` flag, because an
argument stays in the shell history and the process list. No verb prints a secret, and the service never returns one.

```
pass show logs-api | eris demeter connectors create logs-api --auth static-bearer \
  --host logs.example.com --method GET --path-prefix /v1 --all-repos --trigger manual
pass show logs-api-new | eris demeter connectors rotate-secret logs-api
```

`test` signs in as a run of `--repo` would (by default the connector's first repo) and checks that each host answers
over TLS. It starts no sandbox and does not call your API with the credential. It prints one row per check and exits 3 when one
failed, with what to change on stderr. The service allows 10 tests a minute.

`delete` takes effect on the next request, runs already going included, and removes a stored secret for good. If it exits 3
with `demeter-connector-busy`, the connector is gone and its secret's delete is finishing; run it again to confirm.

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

0: the server answered a 2xx that matches the contract. 2: a value eris rejects, nothing changed (`demeter-usage`).
1: a command line the shared parser rejects, nothing sent (an unknown flag, an extra argument, a flag with no
value, or `--output` on `attach`). 3: refused or failed, with no payload on stdout, except that a failed `connectors test` still prints its checks. Each slug is in [ERRORS.md](ERRORS.md).
No call is retried and no redirect is followed. `--output json` prints the reply on every verb but `attach`, as the fields eris knows: a field a newer server
adds is dropped, except inside a trigger's spec.
