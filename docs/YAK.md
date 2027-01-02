# `eris yak` — land a durable observation with the Yaks endpoint

Three verbs an agent (or a human) can invoke inline when the harness fights back —
a broken tool, a confusing error, a config gap — or could serve them better, and never for the task's own
outcome. `eris yak` redacts, resolves identity, derives a dedup key, makes one
bounded HTTP call to a Yaks endpoint, and gets out
of the way. Everything after the receipt — clustering, issue-tracker writes,
incident routing — belongs to the endpoint, not to this CLI.

```
eris yak issue   --summary "…" --body "…"
eris yak suggest --summary "…" --body-file -
eris yak fatal   --summary "…" --body-file -
```

Additional `eris yak` subcommands read and set where the org's yaks are filed, inspect clusters,
observations and vendor reports, retry failed deliveries, and check session readiness. An org with no
destination accepts yaks and parks them; see
[The destination](#the-destination-status-discover-config).

```
eris yak status      [<vendor-report-id>]
eris yak ready
eris yak discover    [teams|projects|states|labels] [--team <id|key|name>]
eris yak config get
eris yak config set  --team <id|key|name> [--project <id|name|none>] [--state <id|name|none>] [--labels <id|name,…>]
                     [--auto-route-projects <true|false>] [--component-label-group <id|name|none>]
                     [--verb-label <issue|suggest|fatal>=<id|name|none>]... [--new-issue-cap <n>]
                     [--new-issue-window-minutes <n>] [--comments-per-cluster-cap <n>] [--fatal-urgent <true|false>]
                     [--vendor-team <id|key|name|none>] [--vendor-project <id|name|none>] [--vendor-state <id|name|none>]
eris yak reports
eris yak clusters    [--days 7|30] [--limit <1..50>] [--min-sightings <n>]
eris yak metrics     [--days 7|30|90]
eris yak show        <cluster-or-observation-id>
eris yak retry       <observation-id>
eris yak checkpoint  <vendor-report-id> --stage <stage> --note <text> [--release <v>] [--command <cmd>] [--reason <text>]
```

## Which verb

| Verb | When |
|---|---|
| `issue` | A harness/tooling defect — a command that errors, a flag that does the wrong thing, a doc that lies. A suspected defect goes here too, with the hedge in the body |
| `suggest` | An improvement to the harness — a missing verb or flag, a better default, a skill or rule that should exist, change or go. Nothing has to be broken |
| `fatal` | The harness itself is broken — the thing you're standing on, not the thing you're building |

None of the three is for the task's *own* outcome (a test failure in the code
you're writing, a bug in the feature you're implementing). They exist for
problems with the tools, not the work.

## Flags

```
eris yak <issue|suggest|fatal>
  --summary <text>                              required, ≤ 200 chars
  --body <text> | --body-file <path|->          required, ≤ 4000 chars (`-` = stdin)
  --evidence <text> | --evidence-file <path|->  optional, ≤ 20000 chars
  --repro <command>                             optional, ≤ 2000 chars — see below
  --repo <owner/name>                           optional, repeatable, ≤ 200 chars each,
                                                ≤ 20 total — see below
  --no-redact                                   skip the secret-scrub pass (loud warning)
  --vendor                                      file a report about an eris verb or a
                                                ~/.eris/harness file into the vendor's
                                                tracker, not your workspace — see below
```

`--vendor` sends the submission with `route: "vendor"`: a report about eris
itself, which files into the eris project's own tracker instead of the
caller's workspace. `eris socrates submit --allow-redaction` uses it to report
each redaction override. The route is not an input to the idempotency key.

`--vendor` is for an obstacle eris owns: an `eris` verb, or a skill, rule, hook
or agent file under `~/.eris/harness`. It is not for your repo's own tooling,
even when that tooling is a skill or prompt that sits beside the harness:

| The obstacle | Route |
|---|---|
| `eris config pull` errors; a skill under `~/.eris/harness/skills/` names a flag `eris` rejects | `--vendor` |
| a repo-local skill (a `<repo>-mode` skill in the repo's `.claude/skills/`) names the wrong linter | no flag |
| a repo prompt template names a slash command the repo never installed | no flag |
| a repo helper CLI (a `wt` worktree script) puts a directory in the wrong place | no flag |

Before it reads a credential, `eris yak` checks a `--vendor` report names eris:
the word `eris` must appear in `--summary`, the body, the evidence or `--repro`
(an `eris` verb, or a path under `~/.eris/`). A report that names none of them
is refused, exit 1, slug
[`yak-vendor-unowned`](ERRORS.md#yak-vendor-unowned), and nothing is sent.
Check where the failing file or binary comes from; if it is eris's, name it in
the report.

`--body-file -` and `--evidence-file -` are mutually exclusive — there is only
one stdin. `--body-file -` with no pipe fails immediately (`yak-stdin-is-a-tty`)
rather than hanging: a command that blocks forever mid-task is exactly the
yak-shave this feature exists to remove.

Over-length fields fail locally with the actual/max lengths named, rather than
letting the server truncate silently — a server-side truncation would desync
the stored payload from the dedup key this CLI already derived from the full
text (see [Idempotency](#idempotency-and-replay)).

The whole request body has a cap too: 256 KiB of UTF-8 (`YAK_REQUEST_MAX_BYTES`
in `@sibylline-labs/yak-contract`, the value the endpoint enforces). A body over
it warns [`yak-payload-too-large`](ERRORS.md#yak-payload-too-large) and exits
`0` without a request. Every submission whose fields are within their maxima
fits under the cap, so the overflow is in `provenance`.

## Setup

`eris yak` reads its endpoint URL and bearer token from **one file**,
`~/.eris/yaks.json`, mode `0600`:

```json
{ "url": "https://yaks.example.com", "token": "…" }
```

The url is `ERIS_YAKS_URL`, then the file's `url`, then the default
`https://api.sibylline.group`. Set either only to use another endpoint.

### `eris login`: a device code

Sign in from any terminal:

```
eris login
```

That signs in to `https://api.sibylline.group`. For another endpoint that
offers device login, pass `--url https://yaks.example.com`.

It prints a link and a short code (and opens the link in a browser with a
minimal allowlisted desktop environment when stderr is a local non-SSH desktop
terminal; `--no-browser` skips that). Verification links must parse as `https:`
(or loopback `http:`) with no embedded userinfo, backslashes, or control
characters; malformed or secret-echoing device-authorization responses are
refused (`login-refused`, exit 1) before anything is printed or opened. Approve
the code there, and the token the endpoint mints is written to
`~/.eris/yaks.json` with the url beside it, so later runs need no `--url`. The
file is replaced only after a token arrives, via a temp file created `0600` and
renamed into place: a denied or expired code writes nothing (`login-denied`,
`login-expired`, exit 1). Neither the device code nor the token is printed
(error codes and token names returned by the server are bounded and checked for
live secret echoes before printing); the short code is the one value shown, and
it is useless without the approval. Without `--url` the url is `ERIS_YAKS_URL`,
then the file's own `url`, then the default. The CLI follows RFC 8628: it polls
`/v1/device/token` at the advertised interval and slows down when told to.

The token belongs to whichever org the browser is signed in to when you approve,
and login says so: `logged in to org <id>: …`. Pass `--org <id>` (the id `eris whoami`
prints) to say which org you expect: a login that lands in another org is refused
([`login-org-mismatch`](ERRORS.md#login-org-mismatch), exit 1) and writes nothing.

`eris logout` revokes the token at the endpoint that issued it
(`DELETE /v1/org/tokens/self`, which revokes only the token it is sent), then
removes it from the file and keeps the url. The file's token goes only to the url
saved beside it, and `ERIS_YAKS_TOKEN` is never sent or revoked. If the endpoint
cannot be reached or refuses, logout still removes the token here, exits 0 and
warns ([`logout-not-revoked`](ERRORS.md#logout-not-revoked)) that it stays valid.

### `eris tokens`: API tokens from the CLI

`eris tokens` manages the org's API tokens, the CLI side of the dashboard's
Settings > API Tokens page. It uses the signed-in login's bearer (the org
`eris whoami` reports), against the same gateway as `eris yak`.

```sh
eris tokens ls                                       # id, name, kind, scope, created, last used
eris tokens create --name ci --scope yak:write       # prints the sib_ secret, once
eris tokens create --name ci --scope yak:write --expires 90d
eris tokens revoke <id>
```

- `ls` lists the tokens you may see (an admin sees the org's, a member their
  own) and never a secret. The live service-token count and the cap print on
  stderr (`service tokens: 1 of 3 live`).
- `create` mints a **service** token (admin only). `--scope` is
  `product:access` with access `read`, `write` or `admin`, repeatable; the
  server checks the product is one the org is entitled to. The secret is the
  only line on stdout and is shown once: capture it
  (`TOKEN=$(eris tokens create ...)`) or it is gone. `create` never mints a
  user token: those come only from `eris login`.
- `--expires` ends the token by itself: `30d`, `90d` or `1y` from now, or a
  future UTC instant (`2027-06-30T00:00:00Z`). Anything else is
  [`tokens-expires-invalid`](ERRORS.md#tokens-expires-invalid) and mints
  nothing. Without it the token never expires. The line on stderr says which.
- The free tier holds at most 3 live service tokens; a fourth is refused with
  `tokens-service-limit`, and `revoke` frees a slot.
- `revoke <id>` kills a token, which stops authenticating.
- Under `--output json` each verb prints the server's body, bare; the secret
  appears in `create`'s single body and nowhere else. A service token
  (`ERIS_YAKS_TOKEN`) cannot run these verbs; unset it to use the login.

### More than one org: `repo.org` and `eris whoami`

One machine can be signed in to several orgs. A token belongs to the org the
browser was signed in to when you approved the code, and the org id is part
of the token (`sib_<org id>_…`). The first login fills the machine's
**default org**: the top-level `url` and `token` in `~/.eris/yaks.json`, which
is all a single-org file holds, so an existing file keeps working unchanged.
Another login to the same org replaces it. A login to a different org is added
beside it, under `orgs`, keyed by that org's id, and leaves the default alone:

```json
{
  "url": "https://api.sibylline.group",
  "token": "sib_<default org id>_…",
  "orgs": { "<other org id>": { "url": "https://api.sibylline.group", "token": "sib_<other org id>_…" } }
}
```

An `orgs` entry with no `url` uses the default org's `url`. A binary from before
multi-org support ignores `orgs`, and its `eris login`, `eris logout` or
`yak-setup` rewrites the file as `{ url, token }`, dropping every `orgs` entry:
upgrade every copy of `eris` on the machine before signing in to a second org.

Each command acts as one org, chosen in this order:

1. `ERIS_ORG=<org id>`, when set;
2. `repo.tracker_org` (for tracker and governance verbs — `gate`, `doctrine`,
   `gates` reads, `loop`, `ask`, `socrates`, `tpm`, `mandate` and `acp` — when
   set), else `repo.org`, in the nearest `eris.yaml` that names one, from the
   current directory up to the checkout root (the directory holding `.git`) or
   the home directory, whichever comes first (a manifest at home or above is
   never read);
3. the default org.

```yaml
# eris.yaml at a repo's root
repo:
  org: 01HZX3K5Q8W2N4R6T8V0Y2B4D6
  # Optional: when this repo's Linear issues, gate receipts, doctrine, loops,
  # asks and Socrates docs live in a different org from repo.org.
  tracker_org: 01J0AAAAAAAAAAAAAAAAAAAAAB
```

A repo that selects an org this machine is not signed in to fails with
[`org-not-signed-in`](ERRORS.md#org-not-signed-in) before anything is sent. The
default org's token is never used in its place. A malformed `ERIS_ORG`,
`repo.org` or `repo.tracker_org` id, or an `eris.yaml` on the walk that cannot
be parsed, fails with [`org-selector-invalid`](ERRORS.md#org-selector-invalid).
With `ERIS_YAKS_TOKEN` set, a repo that selects an org accepts the variable only
when it is a token for that org ([`org-token-mismatch`](ERRORS.md#org-token-mismatch)).

`eris whoami` prints the org the current directory acts as, why that org was
chosen (plus `tracker org:` when `repo.tracker_org` selects a different org for
tracker and governance verbs), where its token comes from (the file or
`ERIS_YAKS_TOKEN`), the url, and every org the machine is signed in to. It then asks the org (`GET /v1/org/me`)
for your role, its tier, its Linear connection (`no workspace` for an org that has none) and its entitlements. `--output json` prints that answer exactly as the server sent
it. It never prints a token, and exits 1 (`yak-unauthorized` when the bearer is
rejected, `yak-admin-unavailable` when the endpoint does not answer) rather than
print a guess. `eris logout` signs out only the org the
current directory acts as. `eris login` warns
([`login-org-differs`](ERRORS.md#login-org-differs)) when the browser approved a
different org from the one the directory selects.

### `eris org members`: the org's members

`eris org members` lists the members of the org the current directory acts as
(`GET /v1/org/members`, with that org's bearer): name (else the email's local
part), email, role, status, seats and the member id `deactivate` takes, the columns of the dashboard's Members
page. `--output json` prints the server's body. `eris org members deactivate
<member-id>` ends a member's sessions, CLI tokens and seats; only an org admin
may, and a member's `403` is the [`org-admin-required`](ERRORS.md#org-admin-required)
refusal. The member list carries no last-active time.

`eris org members admin grant <member-id>` makes a member an admin at once
(`POST /v1/org/members/:id/admin`), and `eris org members admin revoke <member-id>`
demotes an admin to member (`DELETE` on the same route). Both print `{memberId, role,
roleSource}` under `--output json`. Only an org admin may
([`org-admin-required`](ERRORS.md#org-admin-required)); the server decides, the CLI does not pre-check the
role. A revoke that would leave the org no other active admin is refused
([`org-last-admin`](ERRORS.md#org-last-admin)) and changes nothing. A bad sub-action is
[`org-admin-action-invalid`](ERRORS.md#org-admin-action-invalid).

### `eris org invites`: the org's invites

`eris org invites` lists the invites of the org the current directory acts as (`GET /v1/org/invites`):
GitHub user, role, status, expiry and the invite id. `eris org invites create <github-username> [--role
member|admin]` invites a GitHub user (`POST /v1/org/invites`; a leading `@` is dropped, the role defaults
to member on the server, and the invite lasts 7 days), and `eris org invites revoke <invite-id>` revokes a
pending one (`DELETE /v1/org/invites/:id`). `--output json` prints the server's body. Only an org admin
may ([`org-admin-required`](ERRORS.md#org-admin-required)); the server decides, the CLI does not pre-check
the role. Accepting or declining an invite is the invitee's, in the browser, and is not a CLI verb. Refusals
are slugged: [`org-invite-not-found`](ERRORS.md#org-invite-not-found),
[`org-invite-not-pending`](ERRORS.md#org-invite-not-pending),
[`org-invite-already-pending`](ERRORS.md#org-invite-already-pending),
[`org-invitee-is-member`](ERRORS.md#org-invitee-is-member), [`org-invite-limit`](ERRORS.md#org-invite-limit),
[`org-github-user-not-found`](ERRORS.md#org-github-user-not-found),
[`org-github-username-invalid`](ERRORS.md#org-github-username-invalid),
[`org-invite-action-invalid`](ERRORS.md#org-invite-action-invalid) and
[`org-invite-id-missing`](ERRORS.md#org-invite-id-missing).

### `eris org connect-linear`: connect the org's Linear workspace

Linear's install is browser-only, so the verb hands off to the browser the way device-code login does.
It reads the org (`GET /v1/org/me`); an org whose Linear is already `connected` prints `already connected`
and exits 0 without minting anything, and an org with no Linear workspace yet is refused with
[`org-linear-workspace-missing`](ERRORS.md#org-linear-workspace-missing), which names the dashboard page that
links one. Otherwise the org's bearer mints a short-lived, single-use link bound to
that org (`POST /v1/org/linear/connect`, 10 minutes), the link is opened in the browser (printed on stderr
either way, and only printed under `--no-browser`), and the verb polls the org every two seconds until
Linear reads `connected` (stdout `connected`, exit 0). The wait ends at the link's expiry with
[`org-connect-timeout`](ERRORS.md#org-connect-timeout). Only an org admin may: a member is
refused by the server with [`org-admin-required`](ERRORS.md#org-admin-required) before any link exists to
open, and a platform with no dashboard address is
[`org-connect-unconfigured`](ERRORS.md#org-connect-unconfigured). A link that is not a validated `https`
(or loopback `http` on a loopback gateway) URL without userinfo, control/format characters, whitespace,
backslashes, or credential echoes is never printed or opened. `--output json` prints the org's own body
from the last read.

### `eris slack link` and `eris slack unlink`: answer asks in Slack as yourself

A Slack user's first press on an ask button gets, only to them, a one-time `Link Slack account` link
(`<dash>/slack/link?code=…`, valid once for 10 minutes). `eris slack link <link-url>` shows whose Slack
account that link is for and binds nothing; `eris slack link <link-url> --confirm` binds it to the member
you are signed in as and prints the account it linked; that Slack user's next press on an ask button then
answers as you. The argument is always the link's full URL, never a bare code. A link made for someone else's
account would bind that account to you, so read the name before you confirm. `eris slack unlink` removes
the link. Both need a person's `eris login`; a service token is refused (`slack-member-required`). The verb
consumes the link and mints none: only a Slack-signed press writes a code.

### `eris org github`, `connect-github` and `disconnect-github`: bind a GitHub App installation

`eris org github` shows the GitHub App installation currently bound to this org and the App's
install link (`GET /v1/github`). `eris org connect-github --account <github-org>` connects the org's bus to a GitHub organization's pull
request, review, comment and CI events. It reads the org's binding (`GET /v1/github`) and asks
`gh api orgs/<github-org>/installations` whether the platform's App is installed there. An org already
bound to that installation prints `already bound: …` and exits 0; one bound to any other installation is
[`org-github-org-bound`](ERRORS.md#org-github-org-bound). If not, it opens the App's install page (printed on stderr either way,
only printed under `--no-browser`) and asks `gh` every few seconds, for up to 10 minutes
([`org-github-timeout`](ERRORS.md#org-github-timeout)). Once the App is listed it binds that installation
(`POST /v1/github/installation`), sending your own `gh auth token` once as proof that you own the GitHub
organization: the server checks it is an active owner of the organization and lists the installation
with it through GitHub's owner-only API, under the platform's App id, and keeps nothing. Every `gh` call
names `--hostname github.com` with eris, gateway, and opencode credentials, capabilities, and
`BUN_CONFIG_VERBOSE_FETCH` stripped from its environment, the install link must be a validated
`https://github.com/apps/<slug>[/installations/new]` page matching the App slug without userinfo, ports,
query, fragment, percent-encoding, control/format characters, whitespace, backslashes, or credential echoes,
and no request follows a redirect. Only an org admin may
([`org-admin-required`](ERRORS.md#org-admin-required)), and only an owner of the GitHub organization can
prove it ([`org-github-not-owner`](ERRORS.md#org-github-not-owner),
[`org-github-unproven`](ERRORS.md#org-github-unproven)). Personal accounts cannot be proven. `eris org
github` shows the binding and the install link; `eris org disconnect-github` unbinds it (the installation
stays held by this org). All three print the server's body under `--output json`.

### `eris org billing`: print a Stripe Checkout or Billing Portal URL

`eris org billing checkout` and `eris org billing portal` print the URL of a Stripe Checkout Session for
the org's subscription, or of a Stripe Billing Portal session for its customer
(`POST /v1/org/billing/checkout` and `/portal`, with that org's bearer). Open the URL in a browser and pay
or manage billing on Stripe's page: eris never takes card details and opens nothing itself. Only an org
admin may ([`org-admin-required`](ERRORS.md#org-admin-required)); a platform with billing off is
[`org-billing-unavailable`](ERRORS.md#org-billing-unavailable). The printed URL must be an `https`
page on `stripe.com`, else nothing is printed. Each run opens a new session. `--output json` prints the
server's body, `{url}`.

`eris org billing inference` reads `GET /v1/org/billing/inference`: this UTC month's inference spend and the
remaining metered credit, `<period>\t<spend USD>\t<credit USD|->` (`-` when Stripe could not be read). Any member may
read it. An org with no Stripe customer prints `no inference spend`; `--output json` is `{inference: {period,
spendMicroUsd, creditCents} | null}`. The route exists only while billing is on, so a platform with billing off
answers [`org-billing-unavailable`](ERRORS.md#org-billing-unavailable).

### `eris org webhooks logfire`: the Logfire alert webhook URL

`eris org webhooks logfire` prints the URL that posts this org's Logfire alerts onto its bus
(`GET /v1/org/webhooks/logfire`): the server's path joined to the org's url. Paste it as the webhook of
a Logfire alert channel. It is a credential, so keep it out of chat and logs. `eris org webhooks
logfire revoke` replaces it (`POST /v1/org/webhooks/logfire/revoke`) and prints the new one; the old
URL stops working at once, so update every channel that used it. The dashboard's Webhooks section shows
the same URL. Reading it also reports, on stderr, when the org's Logfire alert last reached it and what
became of it (`GET /v1/org/webhooks/logfire/delivery`: `INFO last delivery: <time> (<status>)`, or `INFO no
delivery yet`), so you can confirm a channel is wired; a revoke clears it. That read never fails the verb.
Printing it for an org whose bus product is not active adds a `WARN` on stderr: the URL
delivers nothing (deliveries answer 402). Both are an org admin's ([`org-admin-required`](ERRORS.md#org-admin-required)); a revoke
for an org whose bus product is not active is refused ([`org-bus-lapsed`](ERRORS.md#org-bus-lapsed)).
`--output json` prints `{url, path, generation, last_delivery}`, where `last_delivery` is `{at, status}`, null before the first
delivery, and absent when it could not be read.

### `eris org webhooks executor`: the Executor MCP Events webhook URL and signing secret

`eris org webhooks executor` prints the webhook URL (`GET /v1/org/webhooks/executor`) and Standard Webhooks
signing secret (`whsec_...`) that post this org's Executor MCP Events onto its bus: the server's path joined
to the org's url, plus `secret`. Pass both to Executor's `events/subscribe` (`delivery.url` and `delivery.secret`).
Treat both as credentials and keep them out of chat and logs. `eris org webhooks executor rotate`
(`POST /v1/org/webhooks/executor/rotate`) issues a new signing secret on the same URL while keeping the previous
secret valid for 5 minutes during rotation overlap. `eris org webhooks executor revoke`
(`POST /v1/org/webhooks/executor/revoke`) immediately invalidates both the URL and signing secret and prints a new pair.
`eris org webhooks executor delivery` (`GET /v1/org/webhooks/executor/delivery`) reads the last delivery stamp directly.
All four are an org admin's ([`org-admin-required`](ERRORS.md#org-admin-required)); `rotate` and `revoke` require an
active bus product ([`org-bus-lapsed`](ERRORS.md#org-bus-lapsed)). `--output json` prints `{url, path, secret,
generation, secretGeneration, last_delivery?}` (or `{last}` for `delivery`).

### `eris org delete`: export data and delete the org immediately

`eris org delete --export` exports this org's profile, members and token metadata as
JSON (`GET /v1/org/me`, `/v1/org/members`, `/v1/org/tokens`) without deleting anything;
run `eris events list --product accounts` to save audit event slices too (delivered issues
and living docs already stay in your Linear workspace).

`eris org delete --confirm <workspace>` triggers immediate, irreversible deletion of the
org (`POST /v1/org/deletion`, with that org's bearer) and prints when execution started.
Only an org admin may ([`org-admin-required`](ERRORS.md#org-admin-required)). The server
compares the name with the org's stored workspace name: a wrong name is
[`org-confirmation-mismatch`](ERRORS.md#org-confirmation-mismatch) and nothing is
deleted, and an org with no stored name is
[`org-workspace-name-unknown`](ERRORS.md#org-workspace-name-unknown). The CLI never
compares the name itself and never prints it back. `--output json` prints bare JSON.

Deleting an org starts immediately with no cancel window and revokes every token the org
holds, the one that triggered it included, so subsequent calls from this machine return
[`org-tokens-revoked`](ERRORS.md#org-tokens-revoked).

### `yak-setup.ts`: a hand-registered bearer

For a self-hosted endpoint, mint the file with
`bun plugins/yak/yak-setup.ts --url <endpoint>` (or with `ERIS_YAKS_URL` set)
from an eris checkout; it refuses without one, because the default endpoint
signs machines in with `eris login`. It writes the file and prints the
follow-up step: the endpoint's operator has to register the bearer against
this machine's source slug, which the script does not automate. Until both
halves are done, every yak from this machine warns and exits 0 rather than
failing your task — see [Exit codes](#exit-codes).

`ERIS_YAKS_TOKEN` / `ERIS_YAKS_URL` override the file's `token` / `url` fields
independently, with one exception: a token from `ERIS_YAKS_TOKEN` is never sent to
the default URL. With no `ERIS_YAKS_URL` and no `url` in the file, eris refuses with
[`yak-url-unresolved`](ERRORS.md#yak-url-unresolved) and sends nothing. Nothing else is consulted: a per-source token *is* the ingest
identity, so it never comes from a file in a repository.

The directory `~/.eris` itself is `0755`; the **file's** mode is the guard. A
group- or world-readable `yaks.json` is refused outright — never parsed, never
logged — rather than silently trusting a permissive `~/.eris`.

## Exit codes

The table below describes **text mode** (the default). Under `--output json`
the diagnostics move entirely onto stdout's record — see below.

| Situation | Exit |
|---|---|
| Missing `--summary`/`--body`, an unreadable `--body-file`, `--body-file -` with no pipe, an over-length field, an unknown verb or flag, a bare positional word (the text belongs on `--summary`/`--body`) | **`1`** — the four-line `ERROR`/`slug:`/`fix:`/`docs:` block, same contract as every other eris failure |
| Signed out: no token resolves (`eris-login-required`) | **`3`** — the `ERROR`/`slug:`/`fix:`/`docs:` block (under `--output json`, the bare record on stdout with `delivered: false`, stderr empty). It is a failure, not a warning, so a filing that went nowhere is never read as delivered; every login-needing verb uses the same slug and exit |
| Unresolved URL/device-id, an unreachable endpoint, a timeout, a non-2xx response | **`0`** — one `WARN` line + slug on stderr, empty stdout in text mode. A non-2xx status gets its own slug when the cause is on the caller's side (credentials, entitlement, size) and a retry changes nothing — see the rungs below |
| An incomplete `node_modules` on this machine (`yak-deps-not-installed`) | **`0`** — the same four-line `ERROR`/`slug:`/`fix:`/`docs:` block as the exit-`1` row above, but exit `0`: a broken install on the operator's machine isn't something the calling agent could have done differently |
| No `bun` on PATH | **`1`** — the shim's own `eris-bun-missing` block, printed before any verb is routed; it is not yak-specific |
| Accepted (fresh or replay) | **`0`** |

The line that decides which bucket a failure falls into: *could the agent have
done anything differently?* A missing `--summary` is the agent's fault and is
fixable on the spot. An unreachable endpoint, or a machine with no
network right now is not — failing the task over the operator's local
environment would be worse than the problem this feature exists to report. So
**transport and endpoint problems never fail the task** — they warn
on stderr and let the calling command continue. Being signed out is the exception: it
is fixed by one command a person runs, and a filing exiting 0 with nothing sent hides
that nothing was filed, so it fails with exit `3`.

### Rungs for a non-2xx response

Every non-2xx response is `WARN` + exit `0`. The endpoint's refusals that a
retry does not fix get their own slug, so the `WARN` line (and `error.slug`
under `--output json`) names the remedy instead of a generic transport failure:

| Status | Slug | Meaning and fix |
|---|---|---|
| `401` | [`yak-unauthorized`](ERRORS.md#yak-unauthorized) | The endpoint rejected the bearer token. Check `~/.eris/yaks.json` / `ERIS_YAKS_TOKEN`, and that the token is registered. |
| `402` | [`yak-not-entitled`](ERRORS.md#yak-not-entitled) | The workspace is not entitled to Yaks (plan or seat). |
| `413` | [`yak-payload-too-large`](ERRORS.md#yak-payload-too-large) | The submission exceeded the endpoint's whole-body size cap. Trim `--evidence`. eris checks the cap before sending, so this status comes only from an endpoint whose cap is smaller than the contract's. |
| any other non-2xx | [`yak-transport-error`](ERRORS.md#yak-transport-error) | An outage, a missing route, a proxy page: no local remedy is known. |

Each rung's `ERRORS.md` entry notes that a problem with eris itself is reported
on the vendor route, the eris project's own tracker, rather than into the
workspace.

### `--output json`

Under `--output json`, `eris yak <issue|suggest|fatal>` writes **exactly one
JSON record to stdout and nothing at all to stderr**, on every outcome above —
misuse, warn, and delivered alike, including the dispatcher-level check
(`yak-deps-not-installed`, `plugins/yak/handlers.ts`) that never reaches the
yak core. Exit codes are unchanged from the table above. The one exception is
`eris-bun-missing`: the shim prints it before bun starts, so no record exists.

The record: `{verb, delivered, id?, idempotency_key?, replay?,
contract_version?, key_mismatch?, configured?, redactions: {count, classes, skipped},
error?}`. **`delivered` is the field to branch on — never `id == null`**. Four fields exist specifically because their text-mode stderr
equivalent is suppressed under json and would otherwise be silently lost:

- **`redactions.skipped`** — `true` when `--no-redact` was set for this
  submission. A skipped scrub and a scrub that ran and found nothing both
  leave `count: 0, classes: []`; without this field the two are
  indistinguishable on the wire. Text mode's `yak-no-redact` WARN carries the
  same fact.
- **`key_mismatch`** — present (`true`/`false`) only when `delivered: true`.
  Mirrors text mode's `yak-key-mismatch` WARN — the record's own
  `idempotency_key` is the *receipt's* key, never the locally-derived one the
  mismatch is measured against, so this is the only way a machine caller can
  detect canonicalization drift.
- **`configured`** — present only when `delivered: true` and the org's
  status answered after the submit. `false` is text mode's
  `yak-parked-unconfigured` WARN: the yak is stored, and parked until an
  admin sets a destination.
- **`error.slug`/`error.reason`** — the content of the `WARN`/`ERROR` line
  itself, on every non-delivered outcome.

What is *not* reproduced in the record: the `fix:`/`docs:` lines from the
text-mode failure block. Those are reconstructable from `error.slug` — every
slug is a stable heading in [ERRORS.md](ERRORS.md) — the same way any other
`--output json` failure's remediation is looked up.

See [OUTPUT-CONTRACT.md §3](OUTPUT-CONTRACT.md#3-machine-surfaces).

## Redaction

`summary`, `body`, `evidence`, `repro`, every `--repo` hint, and the gathered provenance are scrubbed before
anything else sees them — before the dedup key is derived, before the payload
is validated, before the request leaves the machine. Each match is replaced
with `«redacted:<class>»`, in an object key as in a value. In text mode the count and class breakdown print
to **stderr**, never stdout; under `--output json` the same information is
`redactions.{count,classes}` on the record instead — stderr carries nothing
either way (see [Exit codes](#--output-json) above).

Classes covered: PEM private-key blocks, JWTs, [eris's own credentials](#eris-credentials),
AWS access-key ids and `aws_secret_access_key` assignments,
GitHub/Slack/Google/`sk-`-style API keys, `Authorization: Bearer|token …`
headers, GCP service-account `"private_key"` values, connection strings with an
inline password, and **key-name
assignments** — `NAME=value` or `NAME: value` where `NAME` matches
`(SECRET|TOKEN|PASSWORD|PASSWD|PRIVATE_KEY|API_KEY|CREDENTIAL|ACCESS_KEY|CLIENT_SECRET|MNEMONIC|SEED|SESSION|COOKIE|AUTH)`.
A plain-word name (letters only, not all upper-case) whose only governed words
are `SEED`, `SESSION`, `COOKIE` or `AUTH`, as in prose such as
`authorized: /pls`, needs a secret-shaped unquoted value as well: 16+
characters, or 8+ with a digit, not counting any `«redacted:…»` marker inside
it (so redacting already-redacted text changes nothing). `author`, `authored-by`
and `authority`, alone or after `co-`, are not `AUTH` names; `authorization`,
`AUTHOR_KEY` and `MINT_AUTHORITY` are.

An unquoted value ends at whitespace, except a recovery phrase: after a name with
`MNEMONIC` or `SEED`, 12 or more words in a row of 3 to 8 letters are one value.
Punctuation, a blank line, a shorter or longer word, or `the`, `and` or `for`
ends the run, which keeps prose after `seed:` readable.

Two things around an assignment are kept as written. The backtick that closes a
Markdown code span opened before the name stays, so `` `API_KEY=…` `` still
renders as code; a backtick inside a value is redacted with it. A value that is
only `<placeholder>` parts, each of letters and hyphens and joined by `:`, such as
`session:<member>:<grant>`, stays too; with any other text beside it, the whole
value is redacted. Likewise, an unquoted lowercase English preposition or
function stopword after whitespace following `=` or `:` (as in
`omitted DST_SEED= from the repro command`) is left as prose; a value directly
attached (`DST_SEED=from`), quoted (`DST_SEED= "from"`), mixed- or upper-case,
or any non-stopword is still redacted.

<a id="eris-credentials"></a>
**eris's own credentials** are matched by their whole shape, so naming a format (`` `sib_` tokens ``)
is left alone:

| Class | Format | What it is |
|---|---|---|
| `sib-token` | `sib_<org>_<secret>` | the login or service token |
| `sibdc-code` | `sibdc_<user code>_<secret>` | the device code `eris login` polls with |
| `oly-token` | `oly_<org>_<secret>` | an older spelling of the login token |
| `mandate-handle` | `mnd_<org>_<secret>` | a mandate handle |
| `mandate-claim` | `mct_<secret>` | a mandate claim token |
| `bus-lease` | `obl_<org>_<secret>` | a bus sandbox lease |
| `oauth-refresh` | `sor_<org>_<secret>` | an OAuth refresh token |
| `oauth-code` | `soc_<request>_<secret>` | an OAuth authorization code |
| `attach-token` | `dat_<org>_<secret>` | the password `eris demeter attach` hands opencode |

`eris yak` redacts them. Every command that refuses on a secret (`eris socrates`, `eris gate record`,
`eris gate skip`, `eris surface lock`, `eris loop hand-back`) refuses on them too, and names the class.

**Redaction is defence in depth, not a boundary.** It is a pattern scrub, and a
pattern scrub can always miss a shape it wasn't written for. Do not paste
material into `eris yak` on the assumption that anything sensitive will be
caught — the honest framing is "this makes an accidental leak less likely," not
"this makes a report safe by construction." `--no-redact` exists for the
(rare, and loudly warned) case where the scrub itself is corrupting a report
that needs to be read verbatim; it does not exist to work around a
false-positive scrub eating a legitimate report — if that happens, file it as
its own `eris yak issue` against the redaction pass.

## The wire contract

`eris yak` speaks the Yaks submission contract v2, the workspace package
`@sibylline-labs/yak-contract` ([`packages/yak-contract`](../packages/yak-contract)),
imported by name rather than vendored as a copy. One call per report:

- `POST <url>/v1/yaks` with `Authorization: Bearer <token>`. The ingress
  answers `202` with a receipt `{id, idempotency_key, replay, contract_version}`;
  any `2xx` whose body is a receipt counts as delivered, whatever the
  `contract_version` string says.
- `route` is `"workspace"` by default (the report files into the caller's own
  tenant), or `"vendor"` when `--vendor` is passed (filing into the eris
  project's own tracker). It is not an input to the idempotency key.
- There is no `reporter`. The ingress derives the tracker user from the bearer
  token, so the CLI sends no identity of its own.
- `schema_version` is the package's `YAKS_CONTRACT_VERSION`. The body is
  validated against the package's `YakSubmission` before the request, so a field
  the contract would refuse never leaves the machine.

## Idempotency and replay

Every submission derives a dedup key from `{device_id, execution_id, verb,
summary, body, evidence}` **after** redaction — the endpoint re-derives the same
key from the payload it actually received, so deriving from anything else
would guarantee a mismatch on every report. Two calls with the same inputs in
the same task dedupe to one observation: the second gets back the *same*
receipt with `replay: true`, rendered as `already recorded: <id>` in text mode
(a fresh delivery renders `recorded: <id>`) — an agent can tell "this landed"
from "this already landed" without re-reporting.

The contract exposes no server-side mismatch signal on the receipt itself
(only a server console warning, invisible to the client). The one drift check
`eris yak` can make is comparing its own locally-derived key against the
receipt's `idempotency_key` — a mismatch prints a `yak-key-mismatch` warning
alongside a still-successful delivery. It is a symptom of this CLI's contract
package (`packages/yak-contract`) drifting from the endpoint's derivation, not
something a caller needs to act on.

## Repro

`--repro <command>` attaches a command that reproduces the problem being
reported — a failing test invocation, a `curl`/`eris` one-liner, a short
repro script's entry point. It rides on the wire inside `provenance` (as
`provenance.repro.command`) rather than as a new top-level field on
`YakSubmission`: that contract is the workspace package
`@sibylline-labs/yak-contract` ([The wire contract](#the-wire-contract)), and
not something this CLI can extend on its own — `YakProvenance`'s `.catchall()` exists
precisely so a CLI-side addition like this one doesn't have to wait on a
contract bump. It is redacted the same as `evidence` (a repro command can
itself embed a credential — `curl -H "Authorization: Bearer …"` is a
realistic shape) and bounded to 2000 chars locally, the same courtesy bound
`summary`/`body`/`evidence` get (see [`yak-repro-too-long`](ERRORS.md#yak-repro-too-long)).
It does not participate in the idempotency-key derivation — attaching or
editing a repro never changes an observation's dedup identity.

**That stability has a sharp edge: a repro-only resubmission is a silent
no-op.** The idempotency key is derived from `{device_id, execution_id, verb,
summary, body, evidence}` (see [Idempotency and replay](#idempotency-and-replay))
— `repro` deliberately isn't one of those fields, which is the right call
(you don't want editing a repro to fork a fresh cluster off the same report).
But it means resubmitting the *same* `summary`/`body`/`evidence` with a
*different* (or newly-added) `--repro` derives the *same* key, so the endpoint's
dedup treats it as a replay of the observation it already has: `delivered:
true` comes back, but no new `YakObservation` is created and the new repro
text is never stored or seen server-side. There is currently no supported way
to attach or change a repro on an existing cluster after its first
observation — only the repro that rode on whichever observation actually
created (or first populated) the cluster survives.

**Sandboxing — what this CLI guarantees, and what it doesn't.** `eris yak`
never executes the repro command, on this machine or anywhere else; it is
opaque text from the moment it's typed to the moment it's POSTed. Nothing in
this codepath (`plugins/yak/handlers.ts`, `plugins/yak/yak.ts`, `plugins/yak/yak-submit.ts`,
`plugins/yak/yak-context.ts`) shells out, and the submission carries no
credential, project id, region, or `eris.yaml` env context — `yak-context.ts`
explicitly excludes a config merge and any cloud-CLI/keychain read from its
provenance gather (see that file's own header). So the one thing THIS repo
could leak into a repro — live production access riding along with the
command — structurally cannot happen here: there is no production
credential in `eris yak`'s own process to leak.

That is the client-side half of the requirement. **Actually rerunning the
repro is the Yaks endpoint's job, not this CLI's** — "everything after the receipt —
clustering, issue-tracker writes, incident routing — belongs to the endpoint"
(see the top of this doc), and the same split applies to a rerun: only the
endpoint (or whatever runner it dispatches to) has cluster state and knows when
a fix lands. That side owns its own sandbox — an execution environment with
no path to a production credential, project, or deploy target. This CLI
captures and transmits `provenance.repro.command`, and that is all it does
with it.

## Target-repo hints

`--repo <owner/name>` names a repo this report concerns — repeatable, for a
report that spans more than one. It exists so triage doesn't have to run a
code search across the whole org before it can even clone a worktree: a Yaks
report with no target-repo hint anywhere forces a manual `search_code` sweep
just to find out where the problem lives.

```
eris yak issue --summary "…" --body "…" --repo acme/widgets
eris yak issue --summary "…" --body "…" \
  --repo acme/widgets --repo acme/widgets-api
```

**Auto-populated, always overridable.** When no `--repo` is given at all,
`eris yak` derives one hint from the invoking process's own git remote — the
same `origin` URL `provenance.git.origin_url` already carries for every
submission (see [Discoverability](#discoverability) below for what that
provenance gather already promises: best-effort, never a gate). An agent
filing a yak from inside a repo checkout gets a hint for free; one filed from
outside any checkout, or from a repo with no `origin` remote, simply carries
none. Passing `--repo` at all — even a single one — always wins over the
derived value; the two are never merged.

The derivation understands nested namespaces (a GitLab-style
`group/subgroup/project` derives in full, never truncated to just
`subgroup/project`) and refuses outright on a local checkout — a `file://`
origin or a bare filesystem path has no "owner" at all, and guessing one from
trailing path components would be a plausible-looking but wrong hint, worse
than none. An auto-derived hint also clears the same length bound an
explicit one does; one that wouldn't is dropped rather than sent unbounded.

**Not validated against a live repo list.** Like `repro`, a target-repo hint
is opaque text this CLI carries through, never confirms. A typo'd or
nonexistent repo name is exactly as harmless (and exactly as un-caught) as a
typo'd `--repro` command — triage reads it, decides whether it's right, and
moves on.

**On the wire.** Like `repro`, this rides inside `provenance` rather than as
a new top-level field on `YakSubmission` — the same non-breaking,
forward-compatible reason (`YakSubmission` is the contract package's, and this
CLI doesn't extend it). Unlike `repro`, it lands in the
`provenance.repo` category the CLI already had (`provenance.repo.service`,
the nearest `eris.yaml`'s declared service — see `plugins/yak/yak-context.ts`), as
`provenance.repo.target_repos`, always an array even for a single hint. The
contract types that one key and bounds it (at most 20 hints of at most 200
chars each), the same limits this CLI checks locally first. It
does not participate in the idempotency-key derivation, for the same reason
`repro` doesn't: attaching or changing a target-repo hint should never fork a
fresh cluster off a report that's otherwise identical, and the same
repro-only-resubmission caveat in [Idempotency and
replay](#idempotency-and-replay) applies here too — resubmitting the same
`summary`/`body`/`evidence` with a different `--repo` dedupes as a replay,
and the new hint is never stored or seen server-side.

**Surfacing it on the rendered issue is the endpoint's work, not this CLI's.**
Exactly the same split as everything after the receipt (see the top of this
doc): this CLI captures and transmits `provenance.repo.target_repos`;
rendering it into the issue belongs to the endpoint's issue-tracker write path.

## The destination: `status`, `discover`, `config`

An org's yaks are filed into the Linear team, project, state and labels its
config names. Until a config exists, every yak is accepted, stored and
**parked**: it files once an admin sets a destination. A delivered yak into an
unconfigured org prints `recorded: <id>`, then the
[`yak-parked-unconfigured`](ERRORS.md#yak-parked-unconfigured) WARN, and exits
`0`. eris learns this from one `GET /v1/yaks/status` after the submit (the
receipt does not carry it). A vendor yak reads no status.

| Verb | Endpoint | Who | stdout (text) | `--output json` |
|---|---|---|---|---|
| `eris yak status` | `GET /v1/yaks/status` | any token | `configured`, `observations`, `pending`, `oldest pending`, `last filed` | `{configured, observation_count, last_filed_issue_identifier, pending_count?, oldest_pending_received_at?}` (the last two are absent from an older server) |
| `eris yak ready` | `GET /v1/yaks/status` | any token | one readiness line, then when to file (below) | `{ready, signed_in, endpoint, configured, last_filed_issue_identifier, fix}` |
| `eris yak discover [kind]` | `GET /v1/yaks/discovery[?team_id=]` | org admin | the teams (the chosen one starred), and that team's projects, states (the Triage default marked) and labels, each with its id | `{teams, team_id, projects, workflow_states, labels, default_state_id}` |
| `eris yak config get` | `GET /v1/yaks/config` | any token | `configured: no`, or the team, project, state, labels, verb labels, project routing, component label group, caps, vendor destination and last writer | `{configured: false}` or `{configured: true, config, updated_at, updated_by}` |
| `eris yak config set …` | `PUT /v1/yaks/config` | org admin | the stored config | `{config, updated_at, updated_by}` |

`config set` sends only the keys it is given; the server merges them over the
stored config, and an org's first set must carry `--team`. Each value is an id
or a name that eris resolves against `discover`, ignoring case: a team by key or
name, a project, state or label by name. A name must match exactly one entry
([`yak-config-no-match`](ERRORS.md#yak-config-no-match) lists the candidates).
Every value is checked against discovery, a UUID included, so a set never
stores an id the workspace does not list, or a group label. `--project none` and
`--state none` clear the value back to the team's default, and `--labels none`
clears the labels. `--labels` takes a comma list and may repeat.
`--auto-route-projects true|false` turns intelligent project routing on or off for a yak with no
explicit project (`--project` is the floor it falls back to; anything else is
[`yak-config-bad-value`](ERRORS.md#yak-config-bad-value)). `--component-label-group` names a label
*group*, which `eris yak discover labels` lists under `label groups`; a plain label is refused,
and `none` clears it. `config get` prints
them as `auto-route projects: on|off` and `component group: <name>  <id>` (the id alone when the
server sends no name). Names on a set without `--team` resolve against the stored team.

`--verb-label issue=Bug` puts a label on the yaks one verb files, on top of `--labels`. It repeats,
once per verb (`issue`, `suggest`, `fatal`); verbs it does not name keep their label, and
`issue=none` clears one. A label group is refused, as for `--labels`.

`--new-issue-cap` is the most new issues filed per `--new-issue-window-minutes`, and
`--comments-per-cluster-cap` the most comments added to one cluster's issue. Each is a whole number
above zero; one over the org's plan is refused by the server
([`yak-config-invalid`](ERRORS.md#yak-config-invalid)). `--fatal-urgent true|false` sets whether a
fatal yak's issue is filed as urgent.

`--vendor-team`, `--vendor-project` and `--vendor-state` set where reports other orgs send with
`--vendor` are filed, for the org that receives them. The project and state resolve against the
vendor team. Moving to another vendor team clears the project and state unless the same command
sets them; `--vendor-team none` clears the destination, so those reports file with the org's own.

Verb labels and the vendor destination are read, merged and written back, so two admins setting
them at the same moment can overwrite each other: check with `eris yak config get`.

"Org admin" means a user token whose member is an admin: a person who is a
Linear admin of the workspace approved its `eris login`. A service token or a
member's login gets [`yak-admin-required`](ERRORS.md#yak-admin-required). The
dashboard's `/yak/config` page sets the same config.

Unlike the three filing verbs, every failure here is the failure block on
stderr, no payload on stdout, exit `1`. A config command that seemed to succeed
would leave the org parked. Under `--output json`, stdout is the server's body,
bare, fields this eris does not know included. The shapes are the contract's
(`eris/yak-contract`, `admin.ts`). Each request is bounded at 15 seconds.

The from-zero walk, after `eris login`:

```sh
eris yak discover teams            # pick a team key
eris yak discover states --team ENG
eris yak config set --team ENG --state Triage
eris yak status                    # configured: yes
```

### `eris yak reports`: the org's own vendor reports

A `--vendor` yak goes to the vendor's tracker, not the org's. `eris yak reports` lists the ones this org
filed, with where each stands in the vendor's Linear:

```sh
eris yak reports            # issue, state, submitted, summary
eris --output json yak reports
```

It reads `GET /v1/yaks/vendor-reports` with the directory's org bearer (any token that can run `eris yak
status` can). The server returns only the reports the bearer's org submitted, and only the summary line,
the Linear identifier and url, the state and the submit time: never a body or evidence. Text mode prints one
row per report (the summary on one line, control characters removed); an org with none prints nothing on
stdout and an `INFO` line on stderr. `--output json` is the server's `{reports: [{id, summary,
issue_identifier, issue_url, state: {name, type}, submitted_at}]}`, bare, with any key this eris does not
know dropped. A report whose Linear state has not been recorded reads `Unknown` / `unknown`.

Failures are the failure block on stderr, no payload on stdout, exit `1`:
[`yak-unauthorized`](ERRORS.md#yak-unauthorized), [`yak-reports-forbidden`](ERRORS.md#yak-reports-forbidden),
[`yak-reports-unconfigured`](ERRORS.md#yak-reports-unconfigured),
[`yak-reports-unavailable`](ERRORS.md#yak-reports-unavailable) and
[`yak-admin-unavailable`](ERRORS.md#yak-admin-unavailable). The request is bounded at 15 seconds.

### `eris yak status <id>` and `eris yak checkpoint`: one vendor report's progress

The vendor records where a report stands as checkpoints; the org that filed it reads them by the id
`--vendor` printed:

```sh
eris yak status <id>                     # summary, issue, state, then one line per checkpoint
eris --output json yak status <id>
```

It reads `GET /v1/yaks/vendor-reports/<id>` with the directory's org bearer. Text mode prints the summary,
the Linear issue (`not filed yet` until there is one) and its state, then `<created_at>  <stage>  <note>`
per checkpoint. When the last checkpoint is `fixed` it ends `fixed in <release> — run: <command>`, the
command that picks up the fix; when it is `wont-fix`, `won't fix: <reason>`. `--output json` is the
server's `{id, summary, issue_identifier, issue_url, state: {name, type}, submitted_at, checkpoints: [{id,
stage, note, release?, command?, reason?, created_at}]}`, bare, unknown keys dropped. With no id,
`eris yak status` is the org's destination status, as above.

The vendor's own org posts the checkpoints:

```sh
eris yak checkpoint <id> --stage triaged --note "reproduced"
eris yak checkpoint <id> --stage fixed --note "shipped" --release 0.42.0 --command "eris update"
eris yak checkpoint <id> --stage wont-fix --note "closing" --reason "works as designed"
```

It sends `POST /v1/yaks/vendor-reports/<id>/checkpoints` with `{stage, note, release?, command?, reason?}`,
only the keys given. `--stage` is one of `triaged`, `fix-started`, `pr-open`, `merged`, `released`,
`fixed`, `wont-fix`; `--note` is 1 to 500 characters, `--release` up to 80, `--command` up to 200 and
`--reason` up to 500. `fixed` needs `--release` and `--command`, and `wont-fix` needs `--reason`. A
checkpoint outside those bounds is refused before any request. Posting the same checkpoint again is a
replay: it prints `already recorded checkpoint <id> (<stage>)` and exits `0`.

Failures are the failure block on stderr, no payload on stdout, exit `1`:
[`vendor-report-not-found`](ERRORS.md#vendor-report-not-found),
[`vendor-operator-required`](ERRORS.md#vendor-operator-required),
[`yak-checkpoint-invalid`](ERRORS.md#yak-checkpoint-invalid),
[`yak-checkpoint-unavailable`](ERRORS.md#yak-checkpoint-unavailable), the `yak-reports-*` slugs for a read
and [`yak-admin-unavailable`](ERRORS.md#yak-admin-unavailable).

### `eris yak clusters` and `eris yak show`: the hot clusters

`eris yak clusters` ranks this org's yak clusters by sightings in a window, most first, so a triage pass
reads the hot ones in one call instead of listing every issue:

```sh
eris yak clusters                                  # issue, recent, total, last_seen, summary
eris yak clusters --days 7 --min-sightings 6       # seen at least 6 times in the last 7 days
eris --output json yak clusters --days 30 --limit 20
eris yak show <id>                                 # one cluster (its issue history and observations) or one observation
```

It reads `GET /v1/yaks/clusters?days=&limit=` with the directory's org bearer. `--days` is `7` or `30`
(default `7`), `--limit` is `1` to `50` (default `10`) and both are refused before any request when out of
range, as the endpoint would. `--min-sightings <n>` keeps the clusters seen at least `n` times in the
window (`recent_count >= n`); it filters after the read. `recent` is the sightings in the window, `total`
every sighting the cluster has had, and the issue column is the Linear issue new sightings land on (`-` for
none). `--output json` is `{days, clusters: [{id, kind, summary, recent_count, total_count, last_seen,
issue_identifier, recent_by_status: {filed, pending, failed}}]}`, bare, with any key this eris does not
know dropped.

`eris yak metrics` reads `GET /v1/yaks/metrics?days=` with the same bearer: the org's daily intake, one row
per UTC day (today last, zero-filled) split by verb (`issue`, `suggest`, `fatal`), then one stderr line with the
window's totals by delivery state (`received`, `filed`, `pending`, `failed`). `--days` is `7`, `30` or `90`
(default `30`) and is refused before any request otherwise ([`yak-clusters-invalid`](ERRORS.md#yak-clusters-invalid)).
`--output json` is `{days, series: [{day, issue, suggest, fatal}], totals: {received, filed, pending, failed}}`.

`eris yak show <id>` reads `GET /v1/yaks/clusters/:id`, and when that is `404` reads `GET
/v1/yaks/observations/:id?detail=1`. An observation's `data` is `null` once the server's retention strip has
cleared it. Reporter text is printed with control characters removed.

Failures are the failure block on stderr, no payload on stdout, exit `1`:
[`yak-unauthorized`](ERRORS.md#yak-unauthorized), [`yak-clusters-invalid`](ERRORS.md#yak-clusters-invalid),
[`yak-clusters-unavailable`](ERRORS.md#yak-clusters-unavailable),
[`yak-show-missing-id`](ERRORS.md#yak-show-missing-id), [`yak-show-not-found`](ERRORS.md#yak-show-not-found),
[`yak-show-unavailable`](ERRORS.md#yak-show-unavailable) and
[`yak-admin-unavailable`](ERRORS.md#yak-admin-unavailable).

### `eris yak retry` and `eris events`: requeue an observation, read the archive

```bash
eris yak retry <observation-id>                          # POST /v1/yaks/observations/:id/retry (an org admin's)
eris events list --product yak [--day YYYY-MM-DD] [--cursor c] [--limit 1..500]   # GET /v1/events
eris events parked [--day YYYY-MM-DD] [--cursor c] [--limit 1..500]               # GET /v1/events/parked
```

`yak retry` requeues one `failed` observation and prints `{requeued, status}` under `--output json`; any
other row is left as it is and answers `requeued: false` with its status (exit 0). Only an org admin may
([`yak-retry-admin-required`](ERRORS.md#yak-retry-admin-required)); an unknown id is
[`yak-retry-not-found`](ERRORS.md#yak-retry-not-found), a missing one
[`yak-retry-missing-id`](ERRORS.md#yak-retry-missing-id), anything else
[`yak-retry-unavailable`](ERRORS.md#yak-retry-unavailable).

`events list` reads one org's archived events for a product and UTC day (default: today); the org is the
bearer's. `events parked` reads the lines the archive parked as invalid, which is the operator org's read:
every other org is answered `404`, reported as [`events-not-found`](ERRORS.md#events-not-found). A page's
`next_cursor` is printed on stderr; pass it back as `--cursor`. A bad `--product`, `--day`, `--limit` or
`--cursor` is [`events-invalid`](ERRORS.md#events-invalid), refused before a request is sent
(or by the endpoint's `400`, whose fix names the products: accounts, yak, graph, socrates,
linear-proxy, gates, bus, mandate);
a 403 or other status is [`events-unavailable`](ERRORS.md#events-unavailable).

## What a receipt does not promise

**A receipt is not a promise that an issue was created.** The endpoint accepts,
stores, and deduplicates every well-formed submission — but it may also
enforce an issue-creation ceiling per rolling window, and an observation
deferred by that ceiling is still accepted and stored: it just doesn't (yet)
become an issue. Whether `fatal` also pages anyone depends on how the
endpoint is configured; the submission succeeds either way.

In short: a `0` exit and a `recorded: <id>` line mean *the observation is
durably stored and deduplicated*. They do not mean *a human has been paged* or
*a ticket now exists*. `eris yak status` says whether the org has a
destination at all, and names the last issue it filed.

## Discoverability

`eris yak --help` and this doc only help someone who already went looking for
the verb. Teaching an agent that `eris yak` exists is the agent harness's job:
a skill, the project's agent instructions, or a session-start hook that runs
`eris yak ready`.

### `eris yak ready`: the session-start report

`eris yak ready` says whether this machine can file yaks, and, when it can, how
and when to file. It is built for a coding agent's session-start hook: it
always exits `0`, writes nothing to stderr, and reads at most one
`GET /v1/yaks/status`, bounded at 3 seconds. The first line is the state:

| State | First line | Filing guide follows | json `endpoint` |
|---|---|---|---|
| ready | `yaks: ready (last filed <id>)` | yes | `ok` |
| parked | `yaks: signed in, but no destination is set, so yaks are parked …` | yes | `ok` |
| no token | `yaks: not signed in: run 'eris login' …` | no | `skipped` |
| `ERIS_YAKS_TOKEN` without `ERIS_YAKS_URL` | names the variable to set | no | `skipped` |
| a permissive or malformed `~/.eris/yaks.json` | names the file and the fix | no | `skipped` |
| token refused (401) | `yaks: the yaks endpoint refused this machine's token: run 'eris login' …` | no | `refused` |
| endpoint unreachable | `yaks: signed in, but <what failed> …` | yes | `unreachable` |

The guide lists `issue`, `suggest` and `fatal` with their one-line meanings and
the `--summary`, `--body` and `--repro` flags. Under `--output json` the record
is `{ready, signed_in, endpoint, configured, last_filed_issue_identifier, fix}`;
`configured` and `last_filed_issue_identifier` are `null` when the status was not
read, and `fix` names the next command, `null` when ready. The host is the one
`~/.eris/yaks.json` or `ERIS_YAKS_URL` names; the token is never printed.

In Claude Code, a `SessionStart` hook puts the report into every session's
context. Merge this into the project's `.claude/settings.json` (or the user's
`~/.claude/settings.json`), keeping any hooks already there:

```json
{
  "hooks": {
    "SessionStart": [
      { "hooks": [{ "type": "command", "command": "eris yak ready", "timeout": 10 }] }
    ]
  }
}
```

With no `matcher`, it runs on startup, resume, `/clear` and compaction, so the
guide comes back after the context is compacted.

## Not built here

An offline queue for a machine with no network, automatic/hook-triggered reporting, and any agentic
triage of what gets reported are deliberately out of scope for the CLI. Clustering, detecting a
fix-mark, dispatching a sandboxed repro rerun, and recording pass/fail are server-side work — see
[Repro](#repro) above. Rendering the `--repo` hint(s) onto the issue is likewise server-side — see
[Target-repo hints](#target-repo-hints) above.

## See also

- [OUTPUT-CONTRACT.md](OUTPUT-CONTRACT.md) — the stdout/stderr split, exit
  codes, and the `--output json` machine surface this command participates in
- [ERRORS.md](ERRORS.md) — every `yak-*` slug's `ERROR`/`fix`/`docs` heading
- `eris login --help` — sign this machine in with a device code
- `plugins/yak/yak-setup.ts --help` — mint this machine's bearer
