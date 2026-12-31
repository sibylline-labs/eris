# `eris settings`

Read and change your own settings from the terminal, as you would in the dash. One command so far.

## `eris settings notifications`

Which channels notify you, and how many of your devices take Web Push.

```bash
eris settings notifications                       # show
eris settings notifications --slack off --push on # change only the channels named
eris --output json settings notifications         # {push, slack, email, devices, push_configured}
```

With no flag it reads `GET /v1/doorbell/preferences`; with one or more of `--push`, `--slack` and
`--email` (each `on` or `off`) it sends `PUT /v1/doorbell/preferences` with exactly those channels and
prints the preferences as stored. A channel you do not name is left as it was.

```text
push   on (2 devices)
slack  off
email  on
```

When push is configured and no device is subscribed (`devices` is 0), the command points at the dash
settings page to add a browser or installed app. When the deployment has no push, `push` reads
`not available here yet`.

The request acts for the member whose login the bearer is: `eris login` first. A service token is
refused (HTTP 403, `settings-refused`), so automation cannot read or change a member's notifications.

| Failure | Slug |
|---|---|
| A value other than `on` or `off`, nothing sent | `settings-flag-invalid` |
| An unknown command under `eris settings` | `settings-unknown-verb` |
| The gateway cannot be reached | `settings-unreachable` |
| The gateway refused (401, 403, 400, 5xx) | `settings-refused` |
| An answer that is not the member's preferences | `settings-bad-response` |

`--output json` prints the preferences as one record on stdout; every failure is the usual slugged block
on stderr ([OUTPUT-CONTRACT.md](OUTPUT-CONTRACT.md), [ERRORS.md](ERRORS.md)).
