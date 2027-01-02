# `eris ask`: questions for the operator

An **ask** is one question an agent has for the operator, stored as an `ask@1` record in your org's asks
service instead of as prose in a session. The service delivers it to the operator, on Slack when the org has
connected it, and records the answer. The answer then reaches the asking session (`eris ask wait`) and the
bound issue.

The operator can also reject every option and **hold** the ask (with an optional reason): its state is `held`,
its answer stays empty, and the asker parks its work.

eris creates, reads and withdraws asks. There is no `eris ask answer`: a person answers where the service
delivered the question, so an agent holding the same login can never answer its own ask.

## ask

```bash
eris ask "Re-sync the role on every sign-in?" --issue ABC-123 \
  --option yes --option "no=No, keep the role independent" --recommend yes \
  --blocking --door one-way --pr 76
```

Creates the ask and prints its id on stdout (`INFO ✓ asked on …` goes to stderr).

| Flag | Meaning |
|---|---|
| `--issue <KEY>` | The Linear issue the ask binds (a key such as `ABC-123`). Required |
| `--option <id>[=<label>]` | One answer choice; repeat for each. The id (lowercase letters, digits, `-`, `_`, at most 40) is what the answer names; the label (one line, at most 200) is what the operator reads, the id when omitted. None means a free-text answer; one alone is refused |
| `--recommend <id>` | The option you recommend, by id |
| `--blocking` | The ask blocks the gates, closes and merges bound to the issue or PR until it is answered. Blocking asks always notify immediately; non-blocking asks follow `policy.ask.digest` |
| `--door one-way\|two-way` | Default `two-way`. A one-way ask is never answered by a timeout: `ask@1` cannot represent it |
| `--pr <N>` | The PR the ask binds, beside the issue. With the checkout's `origin`, the Slack card links it |
| `--link <https-url>` | A link the operator can follow (the PR's files, a doc, a dashboard); repeat for each, at most 20 with the session link. The Slack card labels each by its path (`PR #N`, a Linear key, `Dash`, else host and first segment) |
| `--sign-url <https-url>` | The Dash Mandate request to sign, `<dash>/mandate/requests/<ULID>` (what Mandate returns as `sign_url`). The Slack card shows a `Sign in Dash` button while the ask is open. The service refuses (`400 invalid_request`) any other origin or path |
| `--actor <who>` | Who is asking. Default: the actor gate receipts resolve (the session in a Claude or OpenCode session, else `@<Name>` from git config) |

The ask carries the asker chain: the parent session when one launched
this one, then this session (or the human), and the service appends the verified
principal of the `eris login` token as the last hop. The session link, when
there is one, goes in `context_links` for the operator to follow.

`eris ask` also reads the active posture of the policy that governs `--issue`, from the org's pulled tree (none pulled: no doctrine) ([DOCTRINE.md](DOCTRINE.md#scoped-policy)). A team, project or repository override can set `policy.ask`
in `overrides.yaml`, so the settings below may differ from the org's:

- **Two-way timeout**: when `policy.ask.two_way_timeout` is `<n>h` (4–720 h) and
  the ask is `two-way` with a `--recommend`, `create` sends `timeout_hours: <n>`.
  After `<n>` hours the service answers the open ask with that
  recommendation (`via: "timeout"`). When a timeout is
  configured in the posture but the ask is `one-way` or carries no
  `--recommend`, `create` sends no timeout and prints a note on stderr. A
  `one-way` ask never times out.
- **De-dup clusters**: a repeat with the same `--issue`, PR (`pr`, `repo`,
  `head_sha`), normalized question (NFKC, lowercase, collapsed whitespace,
  trailing `?`, `.`, `!` stripped), options (ids and labels, in any order) or free
  text, `--recommend`, timeout hours and `--sign-url`, while an open ask at least as strong (`blocking` over
  non-blocking, `one-way` over `two-way`) exists joins that open ask (`duplicates`
  incremented, `INFO ✓ joined open ask <id> on <issue> (+N)` on stderr, the open
  ask's id on stdout) instead of storing a second ask. Context links and the
  asker do not separate asks. A join spends no session budget, but a session
  already at its budget is refused before the join is looked for.
- **Per-session budget**: `create` sends `session: { key, budget }`
  (the last asker hop's name, and `policy.ask.session_budget`, default 5, max 20).
  Over the budget, the service refuses the create with 409 (`ask-budget-exceeded`,
  exit 3) and stderr lists the session's open asks.
- **Digest cadence**: when `policy.ask.digest` is `hourly` or `daily`, `create`
  sends `digest: <cadence>`. Blocking asks always post immediately; non-blocking
  asks roll into the service's Slack digest for that cadence (next UTC hour or
  09:00 UTC) instead of posting their own card. `digest` is delivery-only: it is
  not stored on the `ask@1` record and does not separate de-dup clusters. When
  `policy.ask.digest` is `off` (the default), `create` omits `digest`.

A create is never retried. If it fails as `asks-store-unreachable`, it may still
have landed: run `eris ask list --issue <KEY>` before asking again, so the
operator is not asked twice.

### Waking the asking session

In a session (`ERIS_SESSION_ID`, `OPENCODE_SESSION_ID` or `CLAUDE_CODE_SESSION_ID`), a create also runs
`eris bus subscribe --from-now linear:issue:<KEY>` when a bus daemon is already running, so the session wakes
when the ask changes. It never starts a daemon and never fails the create: otherwise a `WARN` on stderr names
the commands to run. It adds no `--type` filter, which would apply to every subscription the session holds.

## Asks eris raises itself

Two gate verbs create an ask without being asked to. Neither sends a `session`, so neither spends a
session's budget, and neither is raised under a posture with `ask.mode: paused`. Each is raised once:
an ask of the issue that already names it, in any state, is not repeated. The match is on the question's
text, so anyone who can create an ask on the issue can write one that suppresses the notice; the
receipts are the record, not the ask.

| Raised by | Ask |
|---|---|
| `eris gate check --unlock ... --announce`, when it unlocks a one-way action | non-blocking, free text, naming the surfaces, head and receipts |
| `eris gate remediate`, on a `max_rounds` hand-off | blocking, one-way, carrying every round's report; it holds the issue's terminal gate until answered |

Answering the hand-off ask does not clear the hand-off: that stays the human-granted `remediate` `PASS`
([GATE.md](GATE.md)).

## wait

```bash
eris ask wait <id> [--timeout 30m]
```

Blocks until the ask leaves `open`, reading the record every 5 s. Exit 0 prints
the answer on stdout: the chosen option's id, or the free text (the label goes
to stderr). A read that fails transiently (`asks-store-unreachable`,
`asks-rate-limited`) is retried on the next poll, up to 12 in a row. A withdrawn
ask exits 3 (`ask-closed`). A held ask exits 4 (`ask-held`), with the hold
reason, if any, on stdout. `--timeout <n>s|<n>m|<n>h` stops waiting with exit
124 (`ask-wait-timeout`); the ask stays open. Without `--timeout`, wait blocks
until the ask closes.

## show

```bash
eris ask show <id> [--output json]
```

One `key<TAB>value` line per fact: state, question, options, answer, and for a held ask who held it and
`hold_reason`. `--output json` prints the `ask@1` record.

## list

```bash
eris ask list [--open] [--issue <KEY>]
```

One tab-separated row per ask, oldest first:

```
<id>  <state>  blocking|-  <door>  <issue>[#<pr>]  <answer>|-  <question>
```

`--open` keeps open asks only; `--issue` keeps the asks bound to that issue. Every page of the
listing is read; a listing past 100 pages of 100 asks is refused (`asks-contract-mismatch`).

## withdraw

```bash
eris ask withdraw <id> [--note <text>]
```

Withdraws an open or held ask and prints its id (withdrawing releases a hold). `--note` (at most 2000 characters) is
quoted in the withdrawal reply the service posts under the ask's question on its
Linear issue, so an ask answered in chat still lands on the thread with the
answer; without it the reply only names who withdrew. An ask already answered or
withdrawn is `ask-closed` (exit 3), and its answer stands. A one-way ask is
withdrawn only by a person: from a service token it is `ask-human-required`
(exit 3).

## stats

```bash
eris ask stats [--since 7d] [--output json]
```

Reads `GET /v1/asks/metrics?since=<ISO>` (default `7d`, `<n>h` or `<n>d` up to
`90d`). Text mode prints one tab-separated row per issue, sorted by issue key,
and a `total` row:

```
<issue|total>  <asked>  +<duplicates>  <open>  <answered>  <withdrawn>  <p50|->  <p90|->  <timeouts>  <held>
```

`--output json` prints the server's metrics body (`{ since, truncated, issues, totals }`).

## Exit status

| Code | Meaning |
|---|---|
| 0 | Done; for `wait`, answered |
| 2 | `ask-usage`: the arguments were refused, nothing was sent |
| 4 | `ask-held` (`wait`) |
| 3 | `eris-login-required`, `login-url-refused`, `doctrine-policy-invalid`, `ask-not-found`, `ask-closed`, `ask-human-required`, `ask-budget-exceeded`, `asks-store-forbidden`, `asks-store-unreachable`, `asks-contract-mismatch`, `asks-rate-limited` |
| 124 | `ask-wait-timeout` |

Each slug has a heading in [ERRORS.md](ERRORS.md).

## Transport

The asks API is reached at the `eris login` host with the `eris login` bearer, the same credential `eris gate`
uses; `ERIS_YAKS_TOKEN` with `ERIS_YAKS_URL` wins when set. Creates and withdrawals are sent once and never
retried.
