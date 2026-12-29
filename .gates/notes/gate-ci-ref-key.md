# gate ci: issue key from a `<key>/...` head ref and a body line

profile: spine; impact: U0 (gate tooling, no user-facing surface).

| # | Premise | Observation |
|---|---|---|
| 1 | The key is missed because `REF_KEY` ends a key only on `-` or end of ref | Read in `plugins/gate/ci.ts`: the regex is already case-insensitive, and `skw-8135/unpause-eris-ask` has `/` after the key. A new table row in `tests/gate-ci.test.ts` fails without the fix. |
| 2 | The PR event carries the body | `pull_request.body` (string or null) is a field of GitHub's `pull_request` event; the schema now reads it as optional and nullable. |

Scope: `/` ends a ref key; a `Part of|Closes|Fixes|Related to <KEY>` body line is the last fallback (`@issue` source `body`); docs, help text and emitted types follow.
