# The gates client seam

Every eris verb that reads or writes an organisation's hosted gate state goes through one seam: a
typed client for the hosted gates API in `packages/gates-contract` (`eris/gates-contract`). This page
is its design. It fixes what the client owns, what stays in the verbs, where tracker writes happen,
and the order the gate verbs move onto it.

## What the seam owns

| Concern | Rule |
|---|---|
| Credential | The `eris login` bearer for the tracker org the directory acts as, resolved by the SDK's `resolveOrgBearer(..., { surface: "tracker" })` (`ERIS_ORG`, else `repo.tracker_org` or `repo.org` in the nearest `eris.yaml`, else the default org). The verb resolves it; the client takes `{ url, token }` and never reads a file or the environment. |
| Origin | `resolveOrgBearer` (via `bearerUrlRefusal`) and `gatesEndpoint(url, token)` enforce the same guard for every verb: they refuse any URL that is not `https:`, or `http:` on `localhost`, `127.0.0.1` or `[::1]`, or that carries embedded userinfo (including WHATWG slash/backslash empty-userinfo forms), a query string, a fragment, or control characters (`login-url-refused`), and `gatesEndpoint` normalizes `base` before a client exists. The bearer never crosses a cleartext link or a malformed target. |
| Transport | Plain `fetch` (injectable for tests), one attempt, `redirect: "manual"` on every method (3xx responses never follow redirects and fail closed as `gate-contract-mismatch` / `asks-contract-mismatch`), a deadline over the whole exchange (60 s for receipt listings, 120 s for asset uploads/digests, 20 s otherwise), a reply cap (1 MiB for the policy routes). No retry inside the client; a retry is the verb's decision, through the package's one bounded `retryRateLimited`. Non-2xx error codes pass through a closed allow-list (collapsing unlisted codes to `http_<status>`) so upstream error bodies can never reflect `sib_`, `mnd_`, or `mct_` tokens or slices of them. |
| Decoding | A reply body is `unknown` until it decodes through its Effect Schema. A body that does not decode is `gate-contract-mismatch`; nothing undecoded reaches a verb. |
| Trust | A bundle is trusted only when the client's own `computeGatesBundleSha` over the decoded values equals the server's `bundle_sha`. |
| Policy bundle version | `/policy` may carry `bundle_version` and `min_eris`. `openGatesOrgBundle` strict-decodes the bundle; a value this build cannot hold, stated at a higher version, is refused as `gate-contract-mismatch` naming the version and the eris that reads it. The stated version only words the refusal: it never replaces the sha check. |
| Settings version | `/settings` may carry `settings_version` and `min_eris`. `openGatesSettings` strict-decodes the settings; a value this build cannot hold, stated at a higher version, is refused as `gate-contract-mismatch` naming the version and the eris that reads it. The stated version only words the refusal: it never replaces the sha check. |
| Failures | The client returns `Outcome<A>`: a value, or a `ContractFailure` (slug, what, fix, docs, exit). It never throws, prints or exits; the verb renders the failure block. |

The failure map, by what the gateway answered:

| Answer | Slug |
|---|---|
| no answer within the deadline, or a network error | `gate-store-unreachable` |
| HTTP 401 | `eris-login-required` |
| HTTP 402 or 403 | `gate-store-forbidden` |
| HTTP 5xx | `gate-store-unreachable` |
| any other status, a body that does not decode, a reply over the cap, or a `bundle_sha` the values do not hash to | `gate-contract-mismatch` |
| `/policy` and `/settings` name different `bundle_sha`s twice running | `gate-store-unreachable` |
| a receipt route: HTTP 409 `doctrine_out_of_date` (the org's staleness is `hard`) | `doctrine-out-of-date` |
| `POST /v1/gates/receipts` with `mandate_handle`: any of the 14 mandate store codes at its status (`401 revoked\|org_mismatch`, `403 agent_root\|widened\|mandate_out_of_path\|expired\|not_covered\|exhausted`, `404 unknown_mandate`, `422 mandate_session_required\|mandate_act_unsupported\|handle_in_receipt\|mandate_client_supplied`, `503 mandate_unavailable`) | `mandate-*` (fixed text, never echoing the handle) |
| a receipt or `/v1/linear` route: HTTP 404 `issue_not_found` | `linear-issue-not-found` |
| `POST /v1/linear/issues/<key>/claim`: HTTP 409 `issue_already_claimed` (names validated single-line `fields.holder` when safe, else omits holder details) | `linear-issue-claimed` |
| `POST /v1/linear/issues/<key>/transition`: HTTP 404 `state_not_found` | `linear-state-not-found` |
| the yak lookup: HTTP 404, no cluster, or a cluster with no issue | `yak-unresolved` |
| `PUT /v1/gates/policy`: HTTP 403 `policy_widening_requires_passkey`, or (when the body carried `mandate_handle`) a Mandate refusal of it (`expired`, `exhausted`, `not_covered`, `revoked`, `unknown_mandate`, `mandate_*`, ...) | `doctrine-push-needs-approval` |
| `PUT /v1/gates/policy`: any other HTTP 403, or 405 | `doctrine-push-refused` |
| `PUT /v1/gates/policy`: HTTP 409 (names the approval as possibly used when one was sent) | `doctrine-push-stale` |
| `PUT /v1/gates/policy` or `/settings`: HTTP 400, 413 or 422 | `doctrine-push-invalid` |
| a receipt, asset, artifact or `/v1/linear` route: HTTP 429 (the failure carries `retryAfterMs` from `Retry-After`) | `linear-rate-limited` |
| the asks route: 402/403, no answer or 5xx, 429, anything else | `asks-store-forbidden`, `asks-store-unreachable`, `asks-rate-limited`, `asks-contract-mismatch` |

## Routes

| Route | Verb | Status |
|---|---|---|
| `GET /v1/gates/policy`, `GET /v1/gates/settings` | `doctrine pull`, `doctrine settings` | served |
| `GET /v1/gates/policy/resolve?issue=&repo=`, `GET /v1/gates/settings` (validates `issue` key and `<owner>/<repo>` slug at the client boundary when supplied) | `gate ci` (a 404 `not_found` reads `GET /v1/gates/policy` instead) | served |
| `GET /v1/gates/policy/history` | `doctrine history`, `doctrine settings set` (the newest version's settings are the base) | served |
| `GET /v1/gates/receipts?issue=` (validates `issue` key at the client boundary and enforces reply `issue === requested`) | `gate check`, `gate ci`, `surface digest` | served |
| `POST /v1/gates/receipts` (validates `issue` key, unwraps/validates `Redacted` `mandate_handle` inside the client before sending, and enforces reply `issue === requested`, valid `created_at`, and no handle/bearer echo) | `gate record`, `gate skip`, `surface lock\|unlock` | served |
| `POST /v1/gates/assets`, `GET /v1/gates/assets/digest`, `GET /v1/gates/artifacts/<sha256>` (replies enforce 64-char lowercase hex `sha256` and non-negative integer `bytes`; `uploadAsset`, `assetDigest`, and `GateMediaEvidence.asset_url` enforce strict ASCII `https://` `GATES_ASSET_HOST` authority canonicalization rejecting userinfo, ports including `:443`/`:`, IDNA homoglyphs, fragments, backslashes, whitespace, and control/format chars; diagnostic URLs omit query strings; upload filenames and content-types are validated and sanitized in failure diagnostics) | `gate record`, `gate check` | served |
| `GET /v1/asks?issue=&state=open\|held&blocking=&pr=&cursor=` (validates `issue`, `state`, `limit`, `pr`, and reply `binds.issue` at the client boundary; follows `next` to the last page) | `gate check` (the `@asks` row of a terminal gate) | served |
| `PUT /v1/gates/policy` (`{ bundle, mandate_handle? }`, accepting plain or `Redacted` handles unwrapped only inside the client) | `doctrine push` | served |
| `PUT /v1/gates/settings` (`{ settings, expected_version, mandate_handle? }`, accepting plain or `Redacted` handles unwrapped only inside the client) | `doctrine settings set` | served |
| `GET\|POST /v1/gates/doctrine-comments` (validates `candidates`, `issue`, and reply issue binding at the client boundary) | `doctrine set` | served |
| `GET /v1/linear/issues/<key>`, `POST /v1/linear/issues/<key>/{claim,release,comments,transition}` (`linear-contract/v1`; state types and state names validated/sanitized in `linear-state-not-found` diagnostics) | `loop launch`, `hand-back`, `stop`, `resume`, `reap` | served |
| `GET /v1/yaks/observations/<id>`, `GET /v1/yaks/clusters/<id>` (`/v0` for a UUID yak id; validates `id` as ULID/UUID, `cluster_id` as a bounded single path segment, and the resolved issue key before returning; never follows a redirect) | `loop resolve`, `loop launch` | served |

A route is added to the client in the slice whose verb first calls it, with its reply Schema
vendored into `packages/gates-contract` beside the bundle contract.

The receipt routes carry the pulled bundle's sha as `x-eris-policy-sha`; a reply marked
`x-gates-policy-stale: soft` is a WARN naming `eris doctrine pull`, and `hard` refuses the write. A
listing's rows decode leniently: a key the contract does not name is ignored, so the server may add
fields. A 429 is returned with its `Retry-After`; the client never retries, and a verb that retries
reuses the same comment id, which the gateway dedupes on.

What the public `gate` verbs do not judge fails closed rather than passing: a receipt whose evidence
is a review report reads `blocking` (judging one needs a distribution's registered review skills).
An issue carrying a `remediate` receipt is judged locally and prints
`@remediate\t<ok|pending|violated|hand-off>\tround <n>/<max>`.

## Tracker writes happen server-side

eris never holds a tracker credential. A receipt, a doctrine comment or an issue transition is a
request to the gateway, which writes the tracker with the org's own connection. One host, one bearer:
the seam has no second credential to resolve, leak or rotate, and a verb's output never depends on a
tracker API's shape. A verb that needs tracker state reads it back through a gateway route, never
from the tracker directly.

## Where the code lives

| Piece | Location | Why |
|---|---|---|
| Wire contract (bundle, settings, replies, `bundle_sha`) | `packages/gates-contract/src/bundle.ts` | data and pure functions; another tool reads it without eris |
| The `/v1/linear` and yak lookup replies | `packages/gates-contract/src/linear.ts` | vendored beside the bundle contract, decoded leniently |
| The bounded 429 retry (`retryRateLimited`) | `packages/gates-contract/src/retry.ts` | every verb that retries a rate-limited call shares one |
| Client (`gatesEndpoint`, one function per route) | `packages/gates-contract/src/client.ts` | `fetch` and decode only, no CLI runtime |
| The org's pulled tree on disk (`~/.eris/doctrine/<orgId>/`) | `plugins/doctrine/org-tree.ts` | file I/O belongs to the verbs |
| Verbs | the plugin that owns the group (`plugins/doctrine/`, then a `gate` plugin, ...) | rows plus lazy handlers, through the SDK |

A plugin imports the client from `eris/gates-contract` and the credential from the plugin SDK
(`src/cli/plugin.ts`). Nothing under `packages/` imports a private package: the public
`package.json` names no private dependency: only this repo's own workspace packages and public npm
packages.

## The pulled tree

`eris doctrine pull` writes the org's bundle as files, so the offline verbs read the same doctrine the
gateway enforces:

```
~/.eris/doctrine/<orgId>            -> .<orgId>.<bundle_sha>.<pid>.<hex>/   (a symlink)
~/.eris/doctrine/.<orgId>.<...>/manifest.json   { contract, org, bundle_sha, settings, files, pulled_at }
                               doctrine.md profiles.yaml overrides.yaml mandated.yaml loops/<slug>.md
```

- The tree is written to a staging directory, read back and verified (every file's sha256 against the
  manifest, then the bundle the files decode to re-hashed to the manifest's `bundle_sha`), and only
  then swapped in with one `rename` of the symlink. A reader sees the old tree or the new one.
- Every verb that reads the tree verifies it first; an edited tree fails `doctrine-local-modified`.
- The file bytes are a contract of their own: any eris build that pulls the same bundle writes the
  same files, so builds on one machine share one tree.

## Slice order

Each slice is one pull request with zero private dependencies and a passing scrub check.

1. `doctrine pull`, `doctrine path`: the seam, the bundle contract, the tree.
2. `gate record`, `gate check`, `gate skip`: the receipt contract (v2/v3) and the records reply;
   `check` and `gates` default to the pulled tree; `eris login` pulls after signing in.
3. `gate ci`: the required pull-request check, on a GET-only fetch so it cannot write.
4. `surface lock`, `surface unlock`, `surface digest`.
5. `loop`: launch, policy and hand-back.
6. `doctrine push`, `doctrine set`.

A distribution that carries its own copy of a ported verb deletes that copy once it consumes the
public one from `eris/sdk` and `eris/gates-contract`, so each verb has one implementation.
