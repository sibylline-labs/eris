# `eris mandate`: use, request, mint, revoke, inspect and list

A **mandate** is a signed, bounded permission: named scopes, an expiry, a number of uses and a delegation
depth. A member signs the root with a passkey. Whoever holds its handle (`mnd_<org>_<secret>`) can spend it or
mint a narrower child from it, from the one session the handle is bound to. `eris mandate` calls the hosted
mandate service with the `eris login` bearer.

For `gate:skip`, use [`eris gate skip --mandate`](GATE.md#skip), and for `door:signoff`,
`gate:lower_impact` and `review:endorse`, [`eris gate record --mandate`](GATE.md#record), instead of `eris mandate use`: the gates service
spends the use in the same step as it writes the receipt, so spending one first would spend two.

## use

```bash
eris mandate use --scope "sr:us:mandate:surface:widen?surface=auth&work_ref=linear:ABC-123" \
  [--mandate <mnd_ handle>] [--session <id>] [--output json]
```

### Flags

| Flag | Meaning |
|---|---|
| `--scope <sri>` | Required. An `sr:us:mandate:<domain>:<action>[?k=v&...]` scope literal. Query parameters are canonicalized to key code-point order before sending; syntax errors or values containing `mnd_` / `mct_` fail locally (exit `2`, `mandate-usage`). |
| `--mandate <handle>` | The `mnd_<org>_<secret>` bearer handle. When omitted, `ERIS_MANDATE` is read. Passing `--mandate` takes precedence over `ERIS_MANDATE`. |
| `--session <id>` | The presenting `MandateSessionId` (`/^[A-Za-z0-9_:.-]{1,128}$/`) bound into the single-session lock; values containing `mnd_` or `mct_` are rejected locally before any network call. Defaults to `session:${CLAUDE_CODE_SESSION_ID}` or `session:${OPENCODE_SESSION_ID}` (matching `eris gate skip` so both share one lock key). Required in CI where no agent session env is set. |
| `--output json` / `--json` | Print the bare `MandateUseGranted` JSON object on stdout and leave stderr empty. |

### Output

- **Text mode (default):** stdout prints `<use_id>\n` alone (safe for `USE_ID="$(eris mandate use ...)"`); stderr prints one `INFO ✓ mandate use granted (<use_id>, mandate <id>, scope <scope>)` summary line.
- **JSON mode (`--output json` / `--json`):** stdout prints the bare `MandateUseGranted` JSON document (`_tag: "granted"`, `id`, `use_id`, `root_id`, `scope`, `chain_digest`, `attestation`, `used_at`); stderr is empty.
- **Any failure:** stdout is empty and stderr carries one parseable `ERROR` / `slug:` / `fix:` / `docs:` failure block ([OUTPUT-CONTRACT.md](OUTPUT-CONTRACT.md)).

### Handles, redirects and retries

- **A handle is never printed, logged or echoed.** It is read from its flag or `ERIS_MANDATE`, shape-checked,
  held redacted, and revealed only in the request body that sends it. A reply that carries a handle it was not
  built to return is refused (`mandate-contract-mismatch`) with nothing printed. The two verbs that mint one,
  `request --wait` and `mint`, print it once, on stdout.
- **Prefer `ERIS_MANDATE` to `--mandate`.** A flag's value is visible to other processes on the machine.
- **Redirects are refused**, so a `307` or `308` can never forward a handle or the login to another origin
  (`mandate-store-unreachable`, exit `3`).
- **One attempt.** No call is retried on a `429` or a `5xx`, so a counted mandate is never charged twice.

### Exit codes

| Exit | Meaning |
|---|---|
| `0` | Use granted. |
| `1` | Invalid global `--output` / `--json` flag (`output-format-unknown`, `output-format-conflict`). Nothing sent. |
| `2` | Invalid arguments, unknown/repeated/missing-value flag, unexpected positional arg, missing/invalid `--scope`, invalid `--session`, or unknown subcommand (`mandate-usage`). Nothing sent. |
| `3` | Not signed in (`eris-login-required`), missing/malformed handle (`mandate-handle-missing`, `mandate-handle-malformed`), missing session (`mandate-session-required`), Mandate refusal (`mandate-out-of-path`, `mandate-revoked`, `mandate-org-mismatch`, `mandate-expired`, `mandate-not-covered`, `mandate-exhausted`, `mandate-unknown-mandate`, `mandate-agent-root`, `mandate-widened`, `mandate-role-version-unadopted`, `mandate-unavailable`), entitlement/scope refusal (`mandate-store-forbidden`), rate limit (`mandate-rate-limited`), transport/redirect failure (`mandate-store-unreachable`), or contract mismatch / echoed handle (`mandate-contract-mismatch`). |

See [ERRORS.md](ERRORS.md) for every slug and its fix.

## request

```bash
eris mandate request --scope <sri>... [--expires <n>s|m|h] [--max-uses <n>] [--max-depth <n>] [--wait [--timeout <n>s|m|h]] [--output json]
```

Asks a member to sign a passkey root. The terms are exactly the flags: `--scope` (repeatable, canonicalized as in `use`), `--expires` (the root's life once signed, default `24h`), `--max-uses` (default `1`), `--max-depth` (default `0`, execute-only). Bounds are the contract's (`1`-`10000` uses, `0`-`16` depth); a violation is `mandate-usage`, exit `2`, nothing sent.

- **Without `--wait`:** stdout is one tab-separated line `request_id  sign_url  claim_token  expires_at` (`--output json`: the same four keys). The claim token is the one bearer of the request; this is the only time it is shown. stderr carries one summary line (text mode only).
- **With `--wait`:** stderr gets `sign: <url>` for the signer; the verb polls `GET /v1/mandates/requests/<id>/claim` every 2 s (the claim token in the `mandate-claim-token` header, never a URL) while the answer is `pending`, then prints the minted `mnd_` handle alone on stdout (`--output json`: `{mandate_id, handle}`). It sleeps the poll interval or what is left of the wait, whichever is shorter, polls once more at the deadline, and stops at `--timeout` or the request's `expires_at`, whichever is first: exit `124`, `mandate-request-timeout`. Capture the handle with `ERIS_MANDATE=$(eris mandate request --scope <sri> --wait)`.
- **A claim is never retried.** The first claim after signing mints the handle; if its answer is lost the next claim is `mandate-already-claimed`. Only `pending` is polled.
- **Request context (`mandate-contract/v1`):** `POST /v1/mandates/requests` also accepts optional `ttl_seconds` (`60`–`86400`) and optional bearer-free `context` (`summary`: 1–280 non-control characters, `session`: `MandateSessionId`, `rex_target`: `session:<id>` or `block:<id>`), used by `eris doctrine push` and `eris doctrine settings set` to show the pending change in the passkey ceremony without entering the signed root digest.

## mint

```bash
eris mandate mint --scope <sri>... [--parent <mnd_ handle>] [--expires <dur>] [--max-uses <n>] [--max-depth <n>] [--session <id>] [--output json]
```

Attenuates a parent handle into a child for a subagent or loop. The parent comes from `--parent`, else `ERIS_MANDATE`. A child is pinned to its caller, so `mint` asks the service who the login is first (`GET /v1/mandates/status`): an `eris login` user token is the member it names (`{_tag: "member"}`), a service token, which the service answers `403 signer_required`, is pinned to the presenting session (`--session`, else `CLAUDE_CODE_SESSION_ID` / `OPENCODE_SESSION_ID`, `{_tag: "session"}`). Defaults: `--expires 1h`, `--max-uses 1`, `--max-depth 0`. Scopes are canonicalized as in `use`. The service refuses anything wider than the parent (`mandate-widened`, `mandate-exhausted`, `mandate-expired`, `mandate-out-of-path`). stdout is the child handle alone (`--output json`: `{mandate_id, handle, claims}`).

## revoke

```bash
eris mandate revoke <mandate_id> [--mandate <mnd_ handle> [--session <id>]] [--invalidate] [--output json]
```

Ends a mandate and every live child (`POST /v1/mandates/<id>/revoke`, `mode=end`): nothing already spent is undone. With a handle (`--mandate` or `ERIS_MANDATE`) and a session the caller revokes as the **holder** of that node or an ancestor; with no handle the login's member revokes, which the service allows an owner or the root's signer. stdout is one ended mandate id per line (`--output json`: `{revoked: [...]}`).

`--invalidate` is refused (`mandate-invalidate-unsupported`, exit `3`, nothing sent): the service has no such mode, and sending it would silently run `mode=end`.

## inspect

```bash
eris mandate inspect <mandate_id> [--session <id>] [--output json]
eris mandate inspect [--mandate <mnd_ handle>] [--session <id>] [--output json]
```

Reads one mandate and what it has spent. Reading spends nothing. With a `<mandate_id>` (its public id) it asks
as the login, and an `ERIS_MANDATE` in the environment is not sent. A member sees the mandates its role or its
own tree covers; a service token sees only those its `--session` holds. With no id it reads the mandate that
`--mandate` or `ERIS_MANDATE` holds, which needs a session, as `use` does. An id and `--mandate` together are
refused (`mandate-usage`).

Text prints one tab-separated `<field>  <value>` line each for `id`, `root`, `parent`, `revoked`, `issued`,
`expires`, `uses` (`<spent>/<max>`), `max_depth`, `principal` and `holder_session`, then a `scope` line per
scope and a `use` line (`<time>  <use_id>  <scope>`) per recorded use. `--output json` prints the service's
record: `{claims, digest, revoked, uses_spent, uses}`.

## list

```bash
eris mandate list [--session <id>] [--output json]
```

Lists the mandates this login may read (`GET /v1/mandates`). Reading spends nothing, and no handle is presented:
an `ERIS_MANDATE` in the environment is not sent. A member sees the mandates its role or its own tree covers; a
service token sees only those its `--session` holds (default: the agent session's own).

Text prints one tab-separated line per mandate, and nothing for an empty list:
`<id>  <revoked: yes|no>  <expires: ISO time>  <spent>/<max>  <max_depth>  <scope>...`, each scope in its own
trailing column. `--output json` prints the service's list, `{visibility, nodes, uses}`: a node is `{id,
parent_id, root_id, digest, claims, revoked, revoked_at, uses_spent, signer_grant_id, created_at}` and a use
`{use_id, mandate_id, scope, used_at, widened_by}`. The signed attestation (`jws`) the service sends with each
node is never printed. A reply holding anything shaped like a handle or claim token is refused
(`mandate-contract-mismatch`).

## Argument checks come first

Scopes, `--max-*`, `--expires`, `--timeout` without `--wait`, ids and `--invalidate` are checked before the
login is read, so a signed-out caller with a bad argument gets `mandate-usage` or
`mandate-invalidate-unsupported`, not `eris-login-required`.
