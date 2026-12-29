# SKW-8156 scope and premises

profile: spine
trigger: loop-pin (yak-expedite)
impact: U0 (internal gate tooling, no user-facing surface)
checked: origin/main b8e51486 of sibylline-labs/eris, plugins/gate/ci.ts

| # | Premise | Observation | Status |
|---|---|---|---|
| 1 | The key is missed because REF_KEY ends a key only on `-` or end of ref | `REF_KEY = /(?:^\|\/)([a-z]{2,5}-[0-9]+)(?:-\|$)/i`; ref `skw-8135/unpause-eris-ask` has `/` after the key. The regex is already case-insensitive, so case is not the cause. | observed (read + test: new row fails before the fix) |
| 2 | The PR event carries the body | GitHub `pull_request` event has `pull_request.body` (string or null) | observed (schema now `optionalKey(NullOr(String))`) |

Scope: head ref terminator `/`, body fallback (`Part of|Closes|Fixes|Related to <KEY>` at line start), `@issue` source `body`, docs and help text. No policy or route change.
