# eris failure model

Hard failures go through `renderFailureBlock` / `reportFailure`
(`ts/lib/eris-fail.ts`), which print one
actionable block and exit `1` immediately — a first failure never cascades
into follow-on ERROR lines. Output is one-line-per-field with stable prefixes
(all on stderr; under `--output json` the same failure is also one JSON record on stdout,
[OUTPUT-CONTRACT.md §4.1](OUTPUT-CONTRACT.md#41-the-json-failure-record)):

```
ERROR <what failed>        # concrete — names the exact key/env/secret slot
slug: <slug>               # stable machine key; heading in this file
fix: <line>                # the exact command to run / eris.yaml block to add
docs: <local path>         # $ERIS_HOME/docs/... (the checkout, or a binary's asset home)
docs: <github url>         # same doc on github.com/sibylline-labs/eris
```

This block is a **parseable format, not a layout** — consumers line-prefix-parse
it today. Its full grammar (field order, the exact prefixes *including the
single trailing space* after `slug:` / `fix:` / `docs:`, the one-block rule, and
what a consumer may and may not assume) is specified in
[OUTPUT-CONTRACT.md §4](OUTPUT-CONTRACT.md#4-the-failure-block). Change the
grammar there and here in the same commit, never in one alone.

Agents: match on the `slug:` line, apply the `fix:` lines verbatim (yaml blocks
are indented continuation lines), read `docs:` for depth. Error messages name
the slot/path being resolved — never secret contents.

Exit codes: `1` = hard failure (a failure block or a `die`). `2` = idempotent
no-op where a command documents one (or a locally rejected argument in plugins that distinguish
usage errors). `3` = precondition, refusal, or failed check (for example `eris-login-required` or
`gate-check-failed`). `4` = the ask is held (`eris ask wait`). `124` = wait timeout (`eris ask wait --timeout`,
`eris mandate request --wait --timeout`).
The full stream + exit-code contract is
[OUTPUT-CONTRACT.md §1](OUTPUT-CONTRACT.md#1-the-stream-split).

## Slugs

### flag-value-missing

A value-taking flag was given no value, or was given the NEXT FLAG as its
value. A bare "is it non-empty" guard accepts both: `--owner --yes` would store
`owner: "--yes"` at exit 0 and swallow the `--yes`, which then re-arms the
confirmation gate the caller had already answered, so the parser
(`src/cli/args.ts`) refuses a value flag followed by another flag. The joined form (`--flag=value`) is checked for emptiness
only: an empty `--required=` once registered the opposite of what was asked
for.

### output-format-unknown

`--output` was given something other than `text` or `json` (or was given no
value at all). The flag is global and is parsed once in the entrypoint
(`parseGlobal`, `src/cli/args.ts`); there is no `ERIS_OUTPUT` env var, so
the flag is the only selector. Fix: `eris --output json <command>` for the
machine rendering, `--output text` (the default) for the human one. See
[OUTPUT-CONTRACT.md](OUTPUT-CONTRACT.md#2-the-flag).

### output-format-conflict

`--json` (the alias of `--output json`) and `--output text` were both given, so
the command line asks for two formats. eris refuses rather than picking one: the
caller would get the rendering it did not ask for. Fix: keep one of them, `--json`
(or `--output json`) for the machine rendering, `--output text` for the human
one. See [OUTPUT-CONTRACT.md](OUTPUT-CONTRACT.md#2-the-flag).

### output-json-unsupported

`--output json` was asked of a command that has no JSON rendering. eris refuses
rather than falling back to the human rendering: a silent fallback hands a
parser a table, and the caller discovers it as a JSON syntax error somewhere
downstream instead of as a refusal here. A command that does not exist is refused as
unknown instead.

The refusal's `fix:` lines name the surfaces that accept it, including every
json row a plugin adds. Full table: [OUTPUT-CONTRACT.md](OUTPUT-CONTRACT.md#3-machine-surfaces).

### command-locked

A plugin command belongs to a product this workspace has not bought, so it is
locked (`src/cli/compose.ts`). Plugins compile into the binary, and the
entitlement check runs per command line: the command's help still prints, with a
`Locked:` line, and `eris --help` marks the group `[locked: <product>]`. Nothing
from the plugin's handler runs.

Fix: add the named product to the workspace, then run the command again.
Authoring side: [dev/PLUGINS.md](dev/PLUGINS.md#entitlements).

### eris-bun-missing

> Raised by the `eris` shim, before any command runs.

`bun` is not on `PATH`. The `eris` entrypoint is a POSIX `sh` shim that execs
`src/main.ts` under bun, and that router runs every command, so no command runs
without bun.
The shim renders this block itself, since nothing past it can run.

Fix: install bun (<https://bun.sh>), then run `bun install --frozen-lockfile` in the
eris checkout (the `node_modules` the verbs need). An installed package
(`npx @sibylline-labs/eris`) needs bun too.

### eris-cache-unwritable

> Raised by the entrypoint (`src/main.ts`) in a compiled eris binary, before the
> command runs.

The compiled binary carries the repo files it reads (the docs a failure block
names) and writes one copy per build to
`${ERIS_CACHE_DIR:-${XDG_CACHE_HOME:-~/.cache}/eris}/<build id>/` the first time
it runs. That directory could not be written: the filesystem is read-only or
full, the directory belongs to someone else, or a file sits where a directory
should be. The `ERROR` line names the cache directory and the operating
system's own reason.

`eris --help`, a `--help` on any command, and `eris completion` still run, since
they read none of those files and are how an operator finds this out. Every other
command is refused, because it may read one.

No asset home exists to hold the docs, so this block's first `docs:` line is the
repo-relative path rather than an absolute one. The second is the GitHub URL.

Fix: set `ERIS_CACHE_DIR` to a directory eris can write, or `XDG_CACHE_HOME` (eris
uses `$XDG_CACHE_HOME/eris`). On a read-only root filesystem, point it at a writable
volume. A checkout or an installed package writes no cache.

### eris-deps-not-installed

> Raised by the TypeScript verb runner (`src/cli/ts-verb.ts`), when a verb's
> module graph names a package the checkout's `node_modules` cannot resolve.

A TypeScript verb (every row the registry routes to `ts`, which is every row) is
imported lazily, and one of its packages is
missing: `node_modules` is absent, or is the install from before a pull that
added a dependency. The `ERROR` line names the package and the source file that
asked for it, instead of a bare `ERROR ResolveMessage: Cannot find package '…'`.

Fix: `bun install --frozen-lockfile` from the eris checkout (the `fix:` line names
the directory). eris does not run it for you: an inline install is unbounded and reaches the network mid-command.

Only a missing PACKAGE is reported this way. A missing relative module is a defect
in the checkout's own source and still crashes with bun's message.

### eris-verbose-fetch-set

> Raised by the package's `eris` command (`bin/eris.ts`), before any command runs.

`BUN_CONFIG_VERBOSE_FETCH` is set in the environment of an `eris` started from an
installed package (`npm i -g @sibylline-labs/eris`, `bun add -g`, `npx`, `bunx`).
Under that variable bun prints every fetch to stderr, the `Authorization` bearer
and the request body included, and for a secret write the body is the value. bun
reads it from its own environment when it fetches, and `delete process.env.X`
does not reach that read. The checkout's `eris` shim removes the variable before
bun starts; an installed command is started by its shebang and has no shim, so it
refuses to run rather than depend on an override from inside the process or print
a bearer token. No command runs, `--help` and `--version` included.

Fix: unset the variable, for the shell (`unset BUN_CONFIG_VERBOSE_FETCH`) or for
one command (`env -u BUN_CONFIG_VERBOSE_FETCH eris <command>`). The checkout's
shim and a compiled binary remove it themselves and never raise this.

### update-not-compiled

> Raised by a distribution's release `eris update` ([UPDATE.md](UPDATE.md#the-release-eris-update-distributions)) before any request.

This eris runs from source (a checkout, `./eris`), not from a compiled release
binary. A checkout has no single file to replace: it is a working tree under
version control.

Fix: update the checkout, `git pull && bun install --frozen-lockfile` in the
directory the `fix:` line names.

### update-unsupported-platform

> Raised by a distribution's release `eris update` ([UPDATE.md](UPDATE.md#the-release-eris-update-distributions)) before any request.

Releases publish a binary for `darwin-arm64` and `linux-x64` only, and this eris
was compiled for another platform (built from source on a machine with another
OS or CPU). There is no asset to download for it.

Fix: build eris from source for this platform and run that build; see
"From source" in the README. Updating means pulling and building again.

### update-api-invalid

> Raised by a distribution's release `eris update` ([UPDATE.md](UPDATE.md#the-release-eris-update-distributions)) before any request.

`ERIS_UPDATE_API`, the override for the releases API base (a GitHub Enterprise
host, or a test server), is set to something eris will not use: it is not a URL,
its scheme is neither `https` nor `http`, it is `http` to a host that is not
loopback, or it carries credentials, a query or a fragment. The refusal exists so
a stray variable cannot send a token in clear text to a host nobody chose. The
`ERROR` line shows the scheme and host only.

Fix: set it to an `https://` URL (for example `https://ghe.example.com/api/v3`),
or unset it to use `https://api.github.com`.

### update-token-invalid

> Raised by a distribution's release `eris update` ([UPDATE.md](UPDATE.md#the-release-eris-update-distributions)) before any request.

`GH_TOKEN` (or, when it is unset or blank, `GITHUB_TOKEN`) holds something no
GitHub token contains: a space or line break inside the value, or a non-ASCII
character. Leading and trailing whitespace is ignored, so a token read from a file
with its newline still works. The refusal names the variable and never shows its
value: sending such a value makes the HTTP client report an error that quotes it.

Fix: set the variable to the token alone, or unset it.

### update-unreachable

> Raised by a distribution's release `eris update` ([UPDATE.md](UPDATE.md#the-release-eris-update-distributions)) when the releases API or the download host does not
> answer.

The connection was refused, the name did not resolve, the connection dropped, or
a host went quiet: the API did not answer within 30 seconds, or a download sent
nothing for 60 seconds. Nothing was changed; a download in progress is removed.

Fix: check the network connection (eris update needs https access to
`api.github.com`, and to GitHub's release storage host for the download), then
run `eris update` again.

### update-rate-limited

> Raised by a distribution's release `eris update` ([UPDATE.md](UPDATE.md#the-release-eris-update-distributions)) when GitHub refuses the request for its rate limit.

GitHub answered 429, or 403 with the rate limit spent. An anonymous client gets
60 requests an hour per address; an authenticated one gets far more. `eris
update` makes up to three API requests per run. When GitHub reported when the
limit resets, the `ERROR` line says so.

Fix: set `GH_TOKEN` (or `GITHUB_TOKEN`) to a GitHub token. Any token works for
a public repository, with no scopes. If one is already set, its own limit is
spent: wait for the reset time, then run `eris update` again.

### update-needs-token

> Raised by a distribution's release `eris update` ([UPDATE.md](UPDATE.md#the-release-eris-update-distributions)) when GitHub answers 404 and no token is set.

GitHub answers 404, not 403, to a request that is not allowed to see a private
repository, so an anonymous 404 does not say whether the release is missing or
the repository is private. This refusal is the anonymous case.

Fix: if the repository is private, set `GH_TOKEN` (or `GITHUB_TOKEN`) to a token
that can read it and run `eris update` again. Otherwise the release does not
exist: list them at `https://github.com/<owner>/<repo>/releases`.

### update-release-not-found

> Raised by a distribution's release `eris update` ([UPDATE.md](UPDATE.md#the-release-eris-update-distributions)) when the release is not installable.

Either GitHub answered 404 to a request that carried a token, so the repository
has no such release (or the token cannot see the repository), or the release
found is a draft, or a prerelease that `--to` did not name. `eris update` installs
the latest published release; a prerelease only with `--to <tag>`.

Fix: check the tag against the repository's releases page. With a private
repository, the token must be able to read it.

### update-api-error

> Raised by a distribution's release `eris update` ([UPDATE.md](UPDATE.md#the-release-eris-update-distributions)) for any other answer the API gives.

An answer that is not a release and not one of the cases above: a 500, a 403 that
is not the rate limit, a 401 (the token was rejected, or the API wants one), a
body that is not a release record, a redirect chain that is too long or leaves
for a scheme eris will not follow, or a download larger than eris will accept.
The `ERROR` line names the host and the status.

Fix: for a 401, unset `GH_TOKEN` or replace it with a valid token. For a 403 on a
private repository, the token must be able to read it. Otherwise retry in a few
minutes.

### update-asset-missing

> Raised by a distribution's release `eris update` ([UPDATE.md](UPDATE.md#the-release-eris-update-distributions)) before it downloads the binary.

The release exists but cannot be installed: it lists no `eris-<os>-<arch>` for
this platform, no `SHA256SUMS`, or a `SHA256SUMS` with no line for this
platform's binary. eris never installs a binary it cannot check, so a release
without its checksum is refused. The same slug covers an asset the release lists
but the API answers 404 for.

Fix: choose another release with `eris update --to <tag>`.

### update-checksum-mismatch

> Raised by a distribution's release `eris update` ([UPDATE.md](UPDATE.md#the-release-eris-update-distributions)) after the download, before anything is replaced.

The downloaded binary's sha256 differs from the one in the release's
`SHA256SUMS`. The `ERROR` line gives both. The partial file is removed and the
installed binary is untouched.

Fix: run `eris update` again. If it repeats, the release is corrupt or has been
tampered with: do not install it.

### update-target-unwritable

> Raised by a distribution's release `eris update` ([UPDATE.md](UPDATE.md#the-release-eris-update-distributions)), before any request when it can tell.

The directory that holds the eris binary cannot be written, or a file there could
not be created: a read-only filesystem, a directory owned by another user (a
system-wide install), a full disk. `eris update` stages the new binary beside the
old one, so it needs write access to that directory, not only to the binary.

Fix: run `eris update` as a user who owns the directory, or reinstall eris into a
directory you own.

### update-smoke-failed

> Raised by a distribution's release `eris update` ([UPDATE.md](UPDATE.md#the-release-eris-update-distributions)) after the replacement.

The new binary was renamed into place and then run once (`eris --output json
--version`); it did not start, exited non-zero, did not answer within 20 seconds,
or reported a version other than the release's tag. The previous binary is put
back from `<binary>.old` and the `ERROR` line says so. If it could not be put
back, the `ERROR` line says that and the `fix:` line gives the `mv` that does it.

Fix: the release may be broken. Retry later, or install another with `eris update
--to <tag>`.

### yak-unknown-verb

`eris yak <verb>` was called with a verb other than `issue`, `suggest`, or
`fatal`. Fix: use one of those three.

### yak-unknown-flag

`eris yak` was given a flag it does not recognise. The full flag set is
`--summary`, `--body`/`--body-file`, `--evidence`/`--evidence-file`,
`--repro`, `--no-redact`, `--help`. Fix: `eris yak <verb> --help`.

### yak-positional-arg

`eris yak <verb>` was given a bare word, usually the report text itself
(`eris yak issue "the hook blocked a legal edit"`). The text rides on flags,
not positionals. Fix: `eris yak <verb> --summary "<one line>" --body "<what
happened>"`, or `--body-file <path|->` for a longer body.

### yak-flag-missing-value

A value-taking flag (`--summary`, `--body`, `--body-file`, `--evidence`,
`--evidence-file`, `--repro`) was the last token on the command line, with
nothing after it. Fix: pass the value, or drop the flag.

### yak-flag-invalid

A flag this build's distribution adds to a yak verb was given a value its
declaration refuses (a word outside its choices, text over its length, not a
number). Nothing was read or sent. The line names the flag; `eris yak <verb>
--help` says what it takes.

### yak-vendor-unowned

`eris yak <verb> --vendor` was given a report that never names eris: the word
`eris` appears in none of `--summary`, the body, the evidence or `--repro`.
`--vendor` files into the eris vendor's tracker, so a report about a repo's own
skill, prompt template, script or CLI filed there reaches people who cannot fix
it. Nothing was read or sent. Fix: when the obstacle is your repo's own tooling,
drop `--vendor` and the report files into your org's tracker; when it is an
`eris` verb or a file under `~/.eris/harness`, name that verb or path in the
summary or body and run the command again.

### yak-summary-required

`--summary` is required and was missing or empty. Fix: pass `--summary
"<text>"`, ≤200 chars.

### yak-body-required

Neither `--body` nor `--body-file` resolved to a non-empty string. Fix: pass
one of them.

### yak-body-conflicting-source

Both `--body` and `--body-file` were given. They are mutually exclusive — pass
exactly one.

### yak-evidence-conflicting-source

Both `--evidence` and `--evidence-file` were given. They are mutually
exclusive — pass exactly one, or neither (evidence is optional).

### yak-body-file-unreadable

`--body-file <path>` (or `--evidence-file <path>`, which raises the same slug
under the `evidence` label) could not be read — the path does not exist, or
the process lacks permission. Fix: check the path, or read stdin with `-`.

### yak-evidence-file-unreadable

The `--evidence-file` counterpart of
[`yak-body-file-unreadable`](#yak-body-file-unreadable) — same cause, same
fix, raised for the evidence field.

### yak-stdin-is-a-tty

`--body-file -` (or `--evidence-file -`) reads stdin, but stdin is a terminal
with nothing piped into it. Refused immediately rather than hanging forever on
a read that would never return. Fix: pipe the body in, e.g. `cat report.txt |
eris yak issue --summary "…" --body-file -`.

### yak-stdin-conflict

`--body-file -` and `--evidence-file -` were both given — only one stdin
exists to satisfy either. Fix: pass the other as inline text (`--evidence
"…"`) or a real file path.

### yak-summary-too-long

The (redacted) `summary` exceeds 200 chars. This is caught locally, before the
request, so the endpoint can never silently truncate it out of sync with the
idempotency key already derived from it. Fix: shorten it — redaction can grow
text, so check the real length with `--no-redact` if the count is surprising.

### yak-body-too-long

The `--body-file`/`--evidence-file` counterpart of
[`yak-summary-too-long`](#yak-summary-too-long) for the `body` field
(≤4000 chars). Same cause, same fix.

### yak-evidence-too-long

The `evidence` field exceeds 20000 chars. Same cause and fix as
[`yak-summary-too-long`](#yak-summary-too-long).

### yak-repro-too-long

The (redacted) `--repro <command>` exceeds 2000 chars — a local
courtesy bound, not a wire-contract one: `repro` rides inside `provenance`
(`provenance.repro.command`), which the contract package never
length-validates. Caught locally anyway, same reasoning as
[`yak-summary-too-long`](#yak-summary-too-long) — a repro is a command, not a
narrative, so 2000 chars is generous headroom over any real invocation. Fix:
shorten it — redaction can grow text, so check the real length with
`--no-redact` if the count is surprising.

### yak-repo-too-long

A (redacted) `--repo <owner/name>` hint exceeds 200 chars — a target-repo hint rides
inside `provenance` (`provenance.repo.target_repos`), which the contract
package types and bounds at the same 200 chars. Caught here first, so the
error names `--repo` rather than a generic payload failure, same reasoning as
[`yak-repro-too-long`](#yak-repro-too-long) — a hint is a short `owner/name`
identifier, so 200 chars is generous headroom over any real one. Fix:
shorten it — redaction can grow text, so check the real length with
`--no-redact` if the count is surprising.

### yak-repo-hints-too-many

More than 20 `--repo` hints were given on one submission. A
courtesy bound for the same DO-storage-hygiene reason as
[`yak-repo-too-long`](#yak-repo-too-long) — no single report genuinely spans
that many repos. Fix: narrow `--repo` to the repos this report actually
concerns.

### yak-payload-invalid

Local validation against the Yaks contract package
(`@sibylline-labs/yak-contract`) failed for a reason other than a length bound
(e.g. an empty required field after redaction). The `ERROR` line names the
field and the schema's message.

### yak-identity-id-too-long

`device_id` or `execution_id` exceeded the contract's 200-char bound. Unlike
[`yak-summary-too-long`](#yak-summary-too-long)/`yak-body-too-long`, this is
**never the caller's fault** — neither field is something an `eris yak`
invocation passes. `device_id` is resolved from `~/.eris/device-id` (a
corrupt or hand-edited file); `execution_id` from
`CLAUDE_CODE_SESSION_ID`/`CLAUDE_CODE_HOST_SESSION_ID` (an unusually long
value from the harness) or the shell ppid. Warn + exit 0 — the `WARN` line
names the real field and its real length; fix the identity source it names,
not the report.

### yak-redaction-overflow

The caller's ORIGINAL `summary`/`body`/`evidence`/`repro` was within its
length bound, but the secret-scrub pass (a marker like `«redacted:aws-key»`
can be longer than the text it replaces) grew it past the limit. Warn + exit
0, not misuse — the reported text is fine as authored. Retry with
`--no-redact` if the flagged text contains no real secret, or shorten it so
redaction has room to grow.

### yak-deps-not-installed

`eris`'s own `node_modules` is missing, or present but missing a package
`eris yak`'s TypeScript core imports (an interrupted `bun install`, a stale
checkout). `eris yak` refuses rather than running an unbounded `bun install`
inline mid-task, or letting `bun` crash with a raw, unslugged `Cannot find
package '…'` (`plugins/yak/handlers.ts`). Fix: `cd` to the eris checkout and run
`bun install` yourself. It warns and exits 0: the command that reports a
broken harness must not become one more thing that stops the agent. Under
`--output json` it is the bare record on stdout (`delivered: false`, `error.slug`)
with stderr empty.

### yak-url-unresolved

`ERIS_YAKS_TOKEN` is set, but no Yaks URL is: no `ERIS_YAKS_URL` and no `"url"`
in `~/.eris/yaks.json`. eris refuses to send that token to the default
`https://api.sibylline.group`, because a token in the environment usually
belongs to another endpoint (a self-hosted one, a CI service token for a
named host), and sending it there by omission hands a bearer to a host nobody
named for it. Nothing is sent. Only the token `eris login` writes to
`~/.eris/yaks.json` falls back to the default URL.

Fix: set `ERIS_YAKS_URL` to the endpoint that token belongs to, or unset
`ERIS_YAKS_TOKEN` and run `eris login`. `eris yak issue|suggest|fatal` warns and exits 0, and `eris yak status`, `discover`,
`config get|set` and `eris socrates` print the failure block and exit 1.

### yak-unreachable

The Yaks endpoint could not be reached at all (connection refused, DNS failure,
etc.) within the request's bound. Warn + exit 0 — the report was dropped, not
delivered; the agent's task is unaffected.

### yak-timeout

The Yaks endpoint did not respond within the bounded request window (30s
default). No retry — matches the registry transport's own posture. Warn + exit 0.

### yak-unauthorized

The Yaks endpoint answered `401`: it rejected the bearer token. Check the
`"token"` in `~/.eris/yaks.json` or `ERIS_YAKS_TOKEN`, and that the token is
registered with the endpoint. Retrying the same call changes nothing. Warn +
exit 0; the report was dropped, not delivered, and the agent's task is
unaffected. A problem with eris itself is reported on the vendor route, the eris
project's own tracker, rather than into the workspace.

From `eris yak status`, `discover` or `config get|set` the same refusal is the
failure block and exit 1: run `eris login` again.

### yak-not-entitled

The Yaks endpoint answered `402`: the workspace is not entitled to Yaks (its
plan or seat does not include it). Ask whoever administers the workspace;
nothing on this machine fixes it. Warn + exit 0; the report was dropped, not
delivered, and the agent's task is unaffected. A problem with eris itself is
reported on the vendor route, the eris project's own tracker, rather than into the
workspace.

### yak-payload-too-large

The submission exceeded the whole-body size cap: 256 KiB of UTF-8, the
contract's `YAK_REQUEST_MAX_BYTES`. eris measures the serialised body before it
sends and stops there, with nothing sent; an endpoint `413` is the same rung.
The per-field length checks pass first, so the sum is what overflowed: trim
`--evidence` (the largest field), `--repro` or the `--repo` hints, or a very
large environment value eris copies into provenance. Warn + exit 0; the
report was dropped, not delivered, and the agent's task is unaffected. A problem
with eris itself is reported on the vendor route, the eris project's own tracker,
rather than into the workspace.

### yak-transport-error

The Yaks endpoint responded, but not usably: a non-2xx status other than the
`401`, `402` and `413` that have their own slugs
([`yak-unauthorized`](#yak-unauthorized), [`yak-not-entitled`](#yak-not-entitled),
[`yak-payload-too-large`](#yak-payload-too-large)), an unparseable 2xx body, or a
2xx that does not match the receipt contract (`YakReceipt` in
`@sibylline-labs/yak-contract`). Warn + exit 0; the `WARN` line names the HTTP
status or the parse failure.

### yak-config-permissive

`~/.eris/yaks.json` is readable by users other than its owner (not mode
`0600`). Refused, never read — a credential file with group/world read is a
leak surface. Fix: `chmod 0600 ~/.eris/yaks.json`.

### yak-config-malformed

`~/.eris/yaks.json` exists but is not valid JSON, or is not a JSON object.
Fix: recreate it as `{"url": "...", "token": "..."}`.

### yak-config-unwritable

`eris login` or `eris logout` could not write `~/.eris/yaks.json` (the `ERROR`
line names the path and the errno). The previous file is untouched: the new
one is written to a temp file beside it and renamed into place. Fix: make
`~/.eris` writable by you, then run the command again.

### yak-device-id-unwritable

`~/.eris/device-id` does not exist and could not be minted (directory not
writable, disk full, etc.). Warn + exit 0 — the report still attempts to send
with whatever identity resolved.

### yak-key-mismatch

Informational only — not a failure, not a warn-and-drop. The submission WAS
delivered (`delivered: true`), but the idempotency key this CLI derived
locally does not match the one the endpoint's receipt reports back, which is the
only canonicalization-drift signal the contract exposes (the schema and the
endpoint must derive identically from the same redacted payload). Printed as a
`WARN` line alongside a successful receipt in text mode; worth reporting
upstream if seen. Under `--output json` this WARN is suppressed like every
other diagnostic — the record's `key_mismatch` field carries the
same fact instead.

### yak-extension-failed

Code this build's distribution adds to a yak verb crashed. Before the request,
nothing was sent and the exit is 1. After a delivery it is a `WARN` beside the
receipt and the exit is 0: the yak is stored, so filing it again is not needed.
`eris update` fetches a build without the defect, when there is one.

### yak-no-redact

Informational only — printed whenever `--no-redact` is passed, regardless of
the outcome, so the operator knows the secret-scrub pass did not run on this
submission. Not a failure. Under `--output json` this WARN is suppressed like
every other diagnostic — `redactions.skipped: true` on the record
carries the same fact instead, which matters because a skipped scrub and a
scrub that ran and found nothing otherwise look identical (`count: 0,
classes: []`).

### yak-parked-unconfigured

Informational, on a delivered yak: the endpoint accepted it (`recorded: <id>`),
but this org has no destination for its yaks, so it is parked and nothing files
to Linear until an admin sets one. Parked yaks file once a config exists. Fix:
`eris yak discover teams`, then `eris yak config set --team <key>` (an org
admin's), or set it on the dashboard's `/yak/config` page.
Exit 0. eris reads `GET /v1/yaks/status` once after the submit to know; when that
read does not answer, nothing is printed. Under `--output json` the record's
`configured: false` carries the same fact, and stderr stays empty.

### yak-admin-required

`eris yak discover` or `eris yak config set` was refused with `403
admin_required`: only an admin member of the org can list its Linear choices
or change where its yaks are filed. A service token, or a member's login, is
not enough. Fix: run `eris login` and have a person who is a Linear admin of the
workspace approve it, or have an admin set the destination on the dashboard's
`/yak/config` page. Exit 1.

### yak-admin-unavailable

`eris yak status`, `discover` or `config get|set` could not complete: the endpoint
did not answer within 15 seconds, could not be reached, answered a status eris
has no remedy for (a `5xx`, `502 linear_unavailable`, `503
accounts_unavailable`), or answered a body that does not match the contract. Retry.
If the body does not match, update eris (`eris update`). Exit 1.

### org-unauthorized

`eris org members` or `eris org members deactivate` was refused with `401`: the
endpoint rejected the bearer token of the org this directory acts as (revoked,
expired, or a session cookie instead of a CLI token). Run `eris login`, or check
`ERIS_YAKS_TOKEN` when it is set. Exit 1.

### org-scope-denied

`eris org members` or `deactivate` was refused with `403 scope_denied`: the token
does not carry the accounts scope (a service token minted without it). Run `eris
login`: a CLI login carries it. `eris org github`, `connect-github` and `disconnect-github` meet the
same refusal for the bus scope; a login carries every product the org has, so there the org lacks the
bus product and a second login cannot help: get it with `eris org billing checkout`, or, where billing
is off on the platform, ask its operator. Exit 1.

### org-admin-required

`eris org members deactivate`, `eris org invites` (list, create or revoke), `eris org delete` or `eris org connect-linear` was refused with `403
admin_required`: only an admin of the org can deactivate a member, delete the org or connect its
Linear workspace, and a member's login stays a member's. Ask an org admin to run it (for a member,
to deactivate them on the dashboard's Members page). `connect-linear` is refused before any
browser is opened. The role is never checked by the CLI; the server decides. Exit 1.

### org-member-not-found

`eris org members deactivate <id>` named an id the org does not list (`404
member_not_found`; another org's member is the same answer). Run `eris org
members` and use an id from its ID column. An id that is not a 26-character ULID
is refused with this slug before anything is sent. Exit 1.

### org-cannot-deactivate-self

`eris org members deactivate <id>` named the caller's own member (`400
cannot_deactivate_self`). Have another admin do it. Exit 1.

### org-last-admin

`eris org members admin revoke <id>` was refused (`409 last_admin`): the demotion would leave the org no
other active admin, and nothing changed. Grant admin to another member first (`eris org members admin
grant <member-id>`). Exit 1.

### org-admin-action-invalid

`eris org members admin` was given no action, or one other than `grant` or `revoke`. Run `eris org members
admin grant <member-id>` or `eris org members admin revoke <member-id>`. Exit 1.

### org-member-id-missing

`eris org members deactivate` was given no member id. Run `eris org members deactivate
<member-id>`. Exit 1.

### org-invite-action-invalid

`eris org invites` was given an action other than `create` or `revoke`, or `create` was given a
`--role` other than `member` or `admin`. Nothing was sent. Run `eris org invites`, `eris org invites
create <github-username> [--role member|admin]` or `eris org invites revoke <invite-id>`. Exit 1.

### org-invite-id-missing

`eris org invites revoke` was given no invite id. Run `eris org invites revoke <invite-id>`; the ids
are the ID column of `eris org invites`. Exit 1.

### org-invite-not-found

`eris org invites revoke <id>` named an invite the org does not have (`404 invite_not_found`; another
org's invite is the same answer). An id that is not a 26-character ULID is refused with this slug
before anything is sent. Use an id from `eris org invites`. Exit 1.

### org-invite-not-pending

`eris org invites revoke <id>` named an invite that is no longer pending (`409 invite_not_pending` or
`409 invite_expired`): it was accepted, declined, revoked already, or it expired. Nothing changed.
`eris org invites` shows its status. Exit 1.

### org-invite-already-pending

`eris org invites create` named a GitHub user who already has a pending invite (`409
invite_already_pending`). Nothing was created. Revoke the old one first with `eris org invites revoke
<invite-id>` to send a new one. Exit 1.

### org-invitee-is-member

`eris org invites create` named a GitHub user who is already a member of the org (`409
already_org_member`) or a deactivated one (`403 member_deactivated`). Nothing was created. `eris org
members` lists the members; a deactivated member is restored in the dashboard's Members page. Exit 1.

### org-invite-limit

`eris org invites create` was refused (`409 invite_limit_reached`): the org is at its limit of pending
invites. Nothing was created. Revoke one that is no longer wanted with `eris org invites revoke
<invite-id>`. Exit 1.

### org-github-user-not-found

`eris org invites create` named a user GitHub does not know (`404 github_user_not_found`). Nothing was
created. Check the spelling of the name in `github.com/<name>`. Exit 1.

### org-github-username-invalid

`eris org invites create` was given no GitHub username, or one that is not a GitHub username (checked
here before anything is sent, or refused by the server with `400 invalid_github_username`). Nothing was
created. Run `eris org invites create <github-username> [--role member|admin]`. Exit 1.

### org-delete-flags

`eris org delete` was given neither `--confirm <workspace>` nor `--export`, was
given both, or `--confirm` named a blank workspace (an empty value is the
parser's [`flag-value-missing`](#flag-value-missing)). Nothing was sent.
Run `eris org delete --export > org-export.json` to export org data first, then
`eris org delete --confirm <workspace>` to delete the org immediately. Exit 1.

### org-confirmation-mismatch

`eris org delete --confirm <workspace>` was refused with `400
confirmation_mismatch`: the name is not the org's stored workspace name (the
server compares it, trimmed). Nothing was deleted. Give the name exactly as the
dashboard shows it. Exit 1.

### org-workspace-name-unknown

`eris org delete --confirm <workspace>` was refused with `409
workspace_name_unknown`: the org has no stored workspace name to confirm against,
so no name can match. Nothing was deleted. Connect or reconnect the org's Linear
workspace in the dashboard, then run it again. Exit 1.

### org-connect-unconfigured

`eris org connect-linear`, `eris org billing checkout` or `eris org billing portal` was refused with `503
connect_unconfigured`: the platform has no dashboard address to build the install link or Stripe's return
links on, so nothing was minted or opened. This is the
platform's setup, not this machine's: tell the platform's operator. Exit 1.

### org-linear-workspace-missing

`eris org connect-linear` ran for an org that has no Linear workspace, such as one created by signing in
with GitHub. The command connects a workspace the org already has, so nothing was minted or opened. An org
admin opens the dashboard's Settings page and chooses **Connect Linear workspace**, which links the workspace
and connects it. Until then `eris whoami` prints `linear: no workspace`. Exit 1.

### org-connect-timeout

`eris org connect-linear` opened (or printed) the install link and waited, but the org never
reported Linear as connected before the link expired (10 minutes after it was minted). The install
was abandoned, was not finished in the browser, or was finished for another workspace. Run `eris org
connect-linear` again for a new link (each link works once; a new one replaces the old); `eris whoami`
shows the connection's state. Exit 1.

### org-billing-unavailable

`eris org billing checkout` or `portal` was refused because billing is not available on this
platform: the org endpoint answered `404` (billing is not turned on, so the route does not exist) or
`503 billing_unconfigured` (billing is on but Stripe is not configured). Nothing was opened and no URL
was printed. This is the platform's setup, not this machine's: tell the platform's operator. Exit 1.

### org-billing-nothing-to-bill

`eris org billing checkout` was refused with `409 nothing_to_bill`: none of the org's products needs a
new subscription (each is free, or already billed on a live subscription), so no Checkout Session was
created and no URL was printed. To manage an existing subscription run `eris org billing portal`. Exit 1.

### org-github-account-invalid

`eris org connect-github` was given no `--account`, or one that is not a GitHub organization name
(1-39 letters, digits or single hyphens). Nothing was sent to `gh` or the server. Run
`eris org connect-github --account <github-org>`. Exit 1.

### org-gh-unavailable

`eris org connect-github` needs the GitHub CLI: `gh` could not be started, or `gh auth token` printed
no token. Nothing was bound. Install it (https://cli.github.com) and run `gh auth login`. Exit 1.

### org-github-not-owner

`gh api orgs/<account>/installations` failed: only an owner of a GitHub organization can list its App
installations, and a personal account has no such list. Nothing was opened or bound. Check
`gh auth status` (signed in as an owner of the org) and that `--account` names an organization. Exit 1.

### org-github-timeout

`eris org connect-github` opened (or printed) the App's install page and asked `gh` every few seconds,
but the App did not appear on the GitHub organization within 10 minutes. Nothing was bound. Install it
on that organization, then run the command again: an installed App is bound without the browser. Exit 1.

### org-github-unproven

`eris org connect-github` was refused with `403 installation_unproven`: the server listed the GitHub
organization's installations with your `gh` token and did not find that installation of the platform's
App. The token's user is not an owner of the organization, `--account` names another organization, or
the token is invalid. Nothing was bound. Sign `gh` in as an owner (`gh auth status`) and run it again.
Exit 1.

### org-github-unconfigured

`eris org connect-github` found no GitHub App configured on the platform (`GET /v1/github` answered
`app: null`, or a bind answered `503 github_app_unconfigured`). Nothing was opened or bound. This is the
platform's setup, not this machine's: tell the platform's operator. Exit 1.

### org-github-bound-elsewhere

The bind was refused with `409 installation_already_bound`: that installation is bound to another org,
or was and stays held by it after an unbind. Nothing was bound. Moving an installation between orgs is
the platform operator's act. Exit 1.

### org-github-org-bound

This org already has a different installation bound than the platform App's installation on
`--account` (seen before any bind, or refused by the server with `409 org_already_bound`). Nothing was
bound. Run `eris org disconnect-github`, then connect the other. Exit 1.

### org-bus-lapsed

An `eris org` command that needs the org's bus product was refused with `402 entitlement_lapsed`: the
bus product is not active. That is `eris org webhooks logfire revoke` (no new Logfire webhook URL is
issued), `eris org webhooks executor rotate|revoke` (no new Executor webhook credential is issued) and
`eris org github`, `connect-github` and `disconnect-github`. Nothing changed. Get the bus
product for the org with `eris org billing checkout`; where billing is off on the platform, ask its
operator to grant it. Then run it again. Exit 1.

### org-tokens-revoked

An `eris org` command was refused with `401 revoked`: the token is revoked. Deleting
an org revokes every token it holds immediately, this machine's included, and cannot
be cancelled; if the org is not being deleted, run `eris login`. Exit 1.

### org-unknown-verb

`eris org` or `eris org members` was given a word that is not one of its
commands. `eris org --help` lists them (`members`, `delete`, `connect-linear`, `github`,
`connect-github`, `disconnect-github`, `webhooks logfire [revoke]`, `webhooks executor [rotate|revoke|delivery]`). Exit 1.

### org-unavailable

`eris org members` or `eris org members deactivate` could not complete: the
endpoint did not answer within 15 seconds, could not be reached, answered a
status eris has no remedy for, or answered a body that does not match the
contract. Retry. If the body does not match, update eris (`eris update`). Exit 1.

### yak-team-not-found

`eris yak discover --team` or `eris yak config set --team` named a Linear team
id the workspace does not list (`404 team_not_found`). Run `eris yak discover
teams` and use one of its ids or keys. Exit 1.

### tokens-admin-required

`eris tokens create` was refused with `403 admin_required`: only an admin member
of the org can mint a service token. A member can list the tokens they own and
revoke them. Fix: have an org admin run it, or mint it on the dashboard's
Settings > API Tokens page. Exit 1.

### tokens-forbidden

`eris tokens` was refused with a `403` that is not `admin_required`: the
credential cannot manage tokens. A service token (`ERIS_YAKS_TOKEN`) carries no
account scope, so only a person's login can. Fix: unset `ERIS_YAKS_TOKEN` and
run `eris login`. Exit 1.

### tokens-service-limit

`eris tokens create` was refused with `409 service_token_limit`: the org already
holds the most live service tokens its tier allows (3 on the free tier). Fix:
`eris tokens ls` shows the live ones and the cap; `eris tokens revoke <id>`
frees a slot. Exit 1.

### tokens-invalid-spec

`eris tokens create` was refused with `400`: the server rejected the spec, for
example a scope on a product the org is not entitled to or on `accounts`, or an
`--expires` already past by the server's clock. The
`entitled` list in `eris --output json tokens ls` names the products. Exit 1.

### tokens-not-found

`eris tokens revoke <id>` named no token in this org (`404`). A token of another
org reads the same. Fix: `eris tokens ls` prints the ids. Exit 1.

### tokens-unavailable

`eris tokens` could not complete: the endpoint did not answer within 15
seconds, could not be reached, answered a status eris has no remedy for, or
answered a body that does not match the contract. The block names the status and
the server's error code, never the response body. Retry; if the body does not
match, `eris update`. Exit 1.

### tokens-name-required

`eris tokens create` was given no `--name`. Nothing was sent. Exit 1.

### tokens-name-invalid

`eris tokens create` was given a `--name` over 128 characters. Nothing was sent.
Exit 1.

### tokens-scope-required

`eris tokens create` was given no `--scope`; a token with no scope is refused.
Nothing was sent. Exit 1.

### tokens-scope-invalid

A `--scope` is not `product:access` with access `read`, `write` or `admin`
(for example `yak:write`), or more than 16 were given. Nothing was sent. Exit 1.

### tokens-expires-invalid

`eris tokens create --expires` was not `30d`, `90d`, `1y` or a future instant in
UTC (`2027-06-30T00:00:00Z`, ending in `Z`). Nothing was sent, and no token was
minted. Exit 1.

### tokens-id-required

`eris tokens revoke` was given no token id. Nothing was sent. Fix: `eris tokens
ls` prints the ids. Exit 1.

### tokens-unknown-command

`eris tokens <word>` where the word is not `ls`, `create` or `revoke`. Nothing
was sent. Exit 1.

### yak-linear-disconnected

The org's Linear connection is missing or revoked (`409 linear_disconnected`),
so there is nothing to discover and no labels to ensure. A Linear admin
reconnects it: sign in to the dashboard with Linear and install the Yaks
app. Exit 1.

### yak-config-invalid

The endpoint refused the config (`422 invalid_config`), or `eris yak config set`
was given names to resolve on an org with no config and no `--team`. An org's
first set must carry `--team`, and every id must be one `eris yak discover`
lists. A cap or window over the org's plan is refused this way too. It is also
`--vendor-project` or `--vendor-state` on an org with no vendor destination: pass
`--vendor-team` with it. Exit 1.

### yak-config-set-empty

`eris yak config set` was given no flag, so there was nothing to set. Pass
at least one; `eris yak config set --help` lists them. Exit 1.

### yak-config-bad-value

A `eris yak config set` flag got a value it cannot take. `--auto-route-projects` and
`--fatal-urgent` take `true` or `false`; `--new-issue-cap`, `--new-issue-window-minutes`
and `--comments-per-cluster-cap` a whole number above zero; `--verb-label`
`<verb>=<id|name|none>`, once per verb (`issue`, `suggest`, `fatal`). `--vendor-team none`
takes no `--vendor-project` or `--vendor-state` beside it. Nothing was sent. Exit 1.

### yak-config-no-match

A name given to `eris yak config set` (or `eris yak discover --team`) matched no
entry, or more than one. Teams match by id, key or name; projects, states and
labels by id or name, ignoring case. The fix lines list the candidates. Pass an id or
a unique name. Exit 1.

### yak-discover-unknown-kind

`eris yak discover` was given a section it does not have. Use one of `teams`,
`projects`, `states` and `labels`, or none for all four. Exit 1.

### login-unreachable

The endpoint could not be reached when the device login started, or stopped
answering (a dropped connection or a 5xx, more than three polls in a row) while
waiting for approval. Nothing was written. Fix: check the url and your
connection, then run `eris login` again.

### login-refused

The endpoint answered, but not with a device login: it refused to start one
(the `ERROR` line carries its error code, from either the RFC `{"error": …}`
or the `{"error": {"code", "message"}}` shape, e.g. `invalid_device`,
`device_unconfigured`), sent a malformed response, or refused the device code
with a code other than the four RFC 8628 ones. Nothing was written. Fix: check
the url points at an endpoint that offers device login.

### login-denied

The sign-in was denied on the approval page (`access_denied`). Nothing was
written, and an existing `~/.eris/yaks.json` is left as it was. Fix: run
`eris login` again if the denial was not intended.

### login-expired

The device code expired before it was approved: the endpoint answered
`expired_token`, or the code's `expires_in` ran out locally. Nothing was
written. Fix: run `eris login` again and approve the new code in time.

### login-env-token-overrides

A `WARN`, exit 0: `ERIS_YAKS_TOKEN` is set, and it wins over the token in
`~/.eris/yaks.json`, so `eris yak` keeps using the environment's token after
`eris login` (or still has one after `eris logout`). Fix: unset
`ERIS_YAKS_TOKEN` to use the file's token.

### logout-not-revoked

A `WARN`, exit 0: `eris logout` removed the token from `~/.eris/yaks.json` but
could not confirm the endpoint revoked it. The line says why: no answer, a
refusal, or an endpoint without the revoke route. Unless the revoke did land, the
token stays valid. Fix: sign in again and run `eris tokens revoke <id>` (ids from
`eris tokens ls`), or revoke it on the dashboard under Settings > API Tokens.

### login-org-differs

A `WARN`, exit 0. The token `eris login` just wrote is for a different org
from the one this directory acts as (`ERIS_ORG`, or `repo.org` in the repo's
`eris.yaml`). The token was still stored, under its own org. The device code
was approved while the browser was signed in to the other org. Fix: sign the
browser in to the org this directory selects, then run `eris login` again.

### login-org-mismatch

`eris login --org <id>` was approved in a browser signed in to a different org (or the token names no org
this CLI can read). Nothing was written: the machine's token file is as it was. Fix: sign the browser in
to the org you expected, then run `eris login --org <id>` again. Exit 1.

### org-not-signed-in

This directory selects an org (`ERIS_ORG`, or `repo.tracker_org` / `repo.org` in
the nearest `eris.yaml` that names one), but `~/.eris/yaks.json` holds no token
for it. Nothing was sent: the default org's token is never used in its place.
Fix: run `eris login`, and approve the code while the browser is signed in to
that org. `eris whoami` shows which org is selected and why.

### org-selector-invalid

The org this directory acts as cannot be determined, so nothing was sent.
Either `ERIS_ORG`, `repo.org`, or `repo.tracker_org` in an `eris.config.ts` or
`eris.yaml`, is not an org id (26 uppercase Crockford base32 characters, the id
`eris whoami` prints), or a manifest between this directory and the checkout
root cannot be read or parsed, or one directory holds both files, or a `.git` on
that walk cannot be inspected (so whether the checkout root was reached is
unknown). A broken manifest might be the one that selects an org, so it is never
skipped. Fix: correct the id or the manifest, make the named `.git` readable,
or remove the selector.

### org-token-mismatch

`ERIS_YAKS_TOKEN` is set while this directory selects an org, and the token is
not a token for that org: its org id names another org, or cannot be read.
Nothing was sent. Fix: unset `ERIS_YAKS_TOKEN` so the machine's stored token
for the selected org is used, or set it to a token for that org.

### socrates-unknown-verb

`eris socrates` was given a command it does not have. Fix: use `classify`,
`consult`, `discover`, `dream`, `enrol`, `evidence`, `export-review`,
`harmonize`, `policy`, `resolve`, `revert`, `scope`, `settings`, `status` or
`submit`, or run `eris socrates --help`. For `eris socrates settings`, use
`policy`, `harmonize`, `enrolment`, `projects`, `assets`, `health`, `usage`,
`detail`, `canon`, `team` or `teams`.

### socrates-flag-required

`eris socrates submit` or `eris socrates classify` was run without `--title`,
`--statement` or `--source`, which every candidate needs. Nothing was sent. Fix:
pass all three. Also raised when `submit`'s `--allow-redaction` and
`--override-reason` are not given together, and when `classify --request` is
given with another flag: the request carries the whole candidate, so pass
everything inside it or drop it, and when `submit --override` is given without
`--answer`. `submit` also raises it for the unfit flags: `--unfit` without
`--hypothesis`, and `--hypothesis` or `--evidence-file` without `--unfit`.
`eris socrates status` raises it when `--candidate` is blank or over 200
characters. `eris socrates resolve` raises it when the
Epic is missing or is not an identifier (blank, or over 200 characters);
nothing was sent. Fix: pass the Epic's identifier, as the Epic's Socrates
comment prints the command. `eris socrates settings assets` raises it when the
project is missing, when a value does not fit its flag or a list is over 50
entries (the `ERROR` line names the flag), and, with no list flag, when no
active project or more than one has that name; nothing was written.
`eris socrates settings harmonize` raises it when an `on|off` toggle or
`--veto-hours` (`1`–`168`) is invalid; `eris socrates harmonize` raises it when
`--epic` is combined with `--limit`, `--limit` is outside `1`–`50`, `--timeout`
is outside `1`–`900`, or `--epic`
is blank or over 128 characters; `eris socrates revert` raises it when neither
or both of `--candidate` and `--entry` are passed, or `--reason` exceeds 500
characters; `eris socrates consult` raises it when selecting or scoping flags
conflict (such as `--issue` with `--project`, `--team` or `--org-canon`), or
when `--issue` is not a bounded Linear issue key (such as `ABC-123`); nothing
was sent.

### socrates-amend-invalid

`eris socrates resolve --amend <child>=<path>` could not build an amendment:
the value is not `<child>=<path>`, the same child is amended twice, the file
cannot be read or is not JSON, or it is not an amendment. The file must be one
JSON object with at least one of `title` (one line, up to 80 characters, with
file names, domains and dotted identifiers in backticks so Linear does not
autolink them), `statement` (one line, up to 4000), `target` (`lbd`, `ka` or `practices`),
and optionally `source_comment`; any other key is refused. At most 250 children
can be amended in one resolve. Nothing was sent. Fix: correct the named
`--amend`, or drop it.

### socrates-resolve-failed

`eris socrates resolve` with no Epic reached the endpoint, and the endpoint
reported one or more closed review Epics it could not resolve and could not
explain as open, too large, being settled or gone. The other Epics in the sweep
were resolved and printed above the failure. Fix: run the command again, since a
resolve that failed part-way finishes on the next run; an Epic that fails again
needs the endpoint's logs.

### socrates-amend-ignored

`eris socrates resolve --amend` reached an endpoint that resolved the Epic
without applying every amendment: its receipt does not name the amended
children. An endpoint from before amendments ignores the field and writes the
filed text; a current one leaves an entry out when its write was refused for
good (a frozen doc), and says why on the entry's sub-issue. The Epic is now
resolved, so running the command again changes nothing. Fix: update the server
if it predates amendments, then correct the named entries in the living doc by
hand.

### socrates-candidate-invalid

The candidate does not match the contract or entry-title rules: a field is
blank or over its bound (`--title` is a single line of at most 80 characters, or
at most 66 characters for `--kind prd` where `'PRD authored: <title>'` must fit
in 80 characters; `--statement` 4000, and a single line for `--kind decision` or `practice`;
`--project` 200 characters), `--title`
contains an unbackticked dotted token Linear autolinks, `--source` is not an
absolute `http(s)` URL, `--kind` is not one of `decision`, `practice`, `prd` or
`conflict`, or a `prd` or `conflict` statement does not fit its grammar. The
`ERROR` line names the problem. Nothing was sent. `classify` also raises it
when `--request` is not a JSON object, or names a `rubric_version` this build
does not score. Fix: correct the named fields (wrap file names, domains and
dotted identifiers in backticks in `--title`, and keep it single-line within the
character limit).

### socrates-answers-invalid

`eris socrates classify` (or `submit --answer`) was given answers that do not
fit the rubric: a question has no answer, an answer is not one of its
question's enum values, a key is not one of the rubric's questions, a question
is answered twice, or an `--answer` is not `<question>=<answer>`. Nothing was
scored or sent. The `fix:` lines list every question with its answers. Fix:
answer every question once, with one of its answers. Also raised when a `prd`
or `conflict` candidate is given `--answer`: it is never scored. Fix: drop
`--answer`.

### socrates-secret-detected

A field holds a secret: a vendored gitleaks rule (gitleaks v8.30.1,
`packages/outbound-scan`) or the shape of one of [eris's own credentials](YAK.md#eris-credentials)
matched the title, statement, source, project,
`--override-reason`, the `--hypothesis` (named `hypothesis`), an evidence
entry's content or provenance (named `evidence.<n>` and `evidence.<n>.provenance`),
or a string in the request body just before it was sent (for `resolve`, the
Epic; for `status`, `--candidate`; for `harmonize`, `--epic`; for `revert`,
`--candidate`, `--entry` or `--reason`).
The `ERROR` line names the field and the rule id, never the text. Nothing was
sent. This check cannot be overridden: `--allow-redaction` does not reach it.
Fix: remove the secret from the named field and run the command again.

### socrates-override-invalid

`eris socrates submit --allow-redaction` named something that is not one of
eris's redaction classes. Nothing was sent. Fix: use a class the `fix:` line
lists, or drop the flag.

For `eris socrates classify --override <gate>=<reason>` (or `submit
--override`), it means the override cannot apply. The reason is missing,
blank, multi-line or over 200 characters. Or the gate is not one of the
rubric's gates, routes the candidate (a practice, an inferred premise) rather
than rejecting it, is turned off by the policy, does not reject these answers,
or is named twice. Nothing was scored or sent. Fix: override only the gate a
rejection named, once, with a one-line reason.

### socrates-redacted

A `WARN`, not a failure. One or more of eris's redaction classes matched a
field, and the match was replaced with `«redacted:<class>»` before sending.
The line names each class. If the match is not a secret, send it as written
with `--allow-redaction <class> --override-reason <why>`, which reports the
override to the eris vendor tracker.

### socrates-override-unused

A `WARN`. An `--allow-redaction` class matched nothing in the candidate, so
nothing was overridden and no report was filed. Fix: drop the flag.

### socrates-override-unreported

A `WARN`. An override let text through, and the `eris yak issue --vendor`
report of it was not delivered (the line names the yak's slug or how its run
ended). The candidate was sent anyway: a yak never fails the task it reports
on. Fix: see the named yak slug; a problem with eris itself is reported on the
vendor route, the eris project's own tracker.

### socrates-stamp-required

`eris socrates submit` was given a `decision` or `practice` with neither
`--answer` nor `--unfit`. Every such submit carries one stamp: the rubric
answers eris scored it with, or, for a decision the answers cannot express,
the hypothesis and evidence it is sent as. Nothing was sent. Fix: add
`--answer <question>=<answer>...` (`eris socrates classify --help` lists the
questions), or, for a decision, `--unfit --hypothesis <text>`; a practice takes
`--answer` only. A `prd` or `conflict` takes neither and is not refused.

### socrates-unfit-invalid

`eris socrates submit --unfit` cannot send the unfit stamp. It was given with
`--answer` or `--override` (an unfit candidate sends no answers), or with a
`--kind` other than `decision`, or the `--hypothesis` is blank or over 1000
characters. Only a decision can be unfit: a `practice` is written straight to
the Practices doc and never becomes an item a person answers, so it takes
`--answer`, and a `prd` or `conflict` is never scored. The `ERROR` line says
which. Nothing was sent. Fix: drop the conflicting flag, send a practice with
`--answer`, or correct the hypothesis.

### socrates-evidence-file-invalid

`eris socrates submit --evidence-file` could not read its evidence. The file
(or stdin, for `-`) cannot be read, is not JSON, or is not an array of at most
five `{kind, provenance, content}` entries: `kind` is `code`, `doc` or
`session_utterance`, `provenance` an `http(s)` URL or `repo@sha:path#L<n>`,
`content` non-blank and at most 20000 characters. `-` with stdin on a terminal
is refused rather than waited on. The `ERROR` line names the entry and field
(`evidence.1.kind`). Nothing was sent. Fix: correct the file, or pipe it in.

### socrates-evidence-invalid

`eris socrates submit --fragment <path>#L<x>[-L<y>]` could not build a fragment
from the reference. It is not `<path>#L<x>` or `<path>#L<x>-L<y>`, the range
ends before it starts, the path holds whitespace or `#`, or more than five
`--fragment` were given. Or the file cannot be sent under an honest
provenance: the directory is not in a git repo, the repo has no commits, the
file is untracked, it differs from HEAD (the provenance names HEAD's sha, so
uncommitted text is never sent under it), it is binary, the range runs past its
end or holds only blank lines, or it is over 20000 characters. The `ERROR` line
names the reference and never the file's text. Nothing was sent. Fix: pass a
line range of a file committed in this repo, committing it first if needed.

### socrates-unfit-unsupported

`eris socrates submit --unfit` was answered with a receipt that does not echo
`unfit`. A server that does not know the field drops it and files the
candidate as a plain one, so the hypothesis and evidence were not read. The
`ERROR` line names the candidate the receipt carries. Exit 1, no payload on stdout.
Fix: update the Socrates server to a version that supports unfit submits, or
check the url points at the right endpoint.

### socrates-policy-not-cached

`eris socrates policy --cached` found no cached policy: `~/.eris/socrates-policy.json`
is absent, unreadable or not a cached policy. `--cached` never fetches, and
never prints the rubric's defaults as if they were the org's. Nothing was
sent. Fix: run `eris socrates policy` without `--cached`, which fetches the
policy and writes the cache.

### socrates-reclassified

A `WARN`, not a failure. `eris socrates submit --answer` stamped the candidate
with the org policy hash it had cached, and the server's policy has changed
since: it scored the stamp under its current policy. The line names the
current hash, the stamped one, and the server's verdict, which is the one that
counts. eris refreshes `~/.eris/socrates-policy.json` (or, when that fails,
removes it so the next stamped submit fetches it), unless the cache holds a
rubric this build does not know: that cache is left as is and the line says so.
Fix: none needed; run
`eris socrates classify` again to see the verdict under the current policy.

### socrates-repo-policy-invalid

The nearest `eris.yaml` or `eris.config.ts` sets a `socrates` block that a repo
may not set. The block holds only `project`, `surfaces` and `policy`. A repo's
policy layer can only make the org's policy stricter, so `policy` holds only
these keys:

```yaml
socrates:
  project: Platform       # the enrolled project's Linear name or id
  surfaces: [docs, mcp]   # at most 50 kinds: lowercase letters, digits, hyphens
  policy:
    threshold: 5          # a number >= 0, at least the org's threshold
    gates:
      end_condition:
        enabled: true     # turn a hard gate on (never off, never a weight)
    auto_resolve: false   # pin auto-resolve off (never true)
```

Any other key (`verbosity`, `escalation`, `reporting`, a weight, `enabled:
false`, YAML 1.1's `on`) is refused, not dropped. The `ERROR` line names the
file and each offending key. Nothing was scored or sent. Fix: remove or
correct the named keys.

### socrates-repo-policy-looser

The nearest `eris.yaml`'s `socrates.policy` parses, but would loosen the org's
policy: its `threshold` is below the org's (as `eris socrates submit` cached it
in `~/.eris/socrates-policy.json`, else the rubric's own threshold), or it
names a question that is not a hard gate of the rubric being scored. `eris
socrates policy` refuses it too. The `ERROR` line names the file and each
problem. Nothing was scored or sent.
Fix: raise `threshold` to at least the org's or remove it; name only hard
gates.

### socrates-unreachable

The request to the endpoint (`<url>/v1/socrates/submit`,
`/v1/socrates/resolve`, `/v1/socrates/status`, or the `/v1/socrates/policy`
fetch that `submit` makes when no policy is cached or the cached one is over an
hour old, and `policy` makes always) did not complete: the host could
not be reached, or no answer arrived within 30 seconds (`eris socrates
harmonize --timeout <seconds>` waits longer, and a sweep that timed out may
still finish on the server). The url is the one
`eris login` saved (or `ERIS_YAKS_URL`). Nothing is retried. Fix: check the
url and the connection, then run the command again.

### socrates-not-entitled

The endpoint answered with a problem+json error carrying a subscribe link
(`_links.subscribe`): this workspace has not bought Socrates, or its
entitlement has lapsed. The `fix:` line is the link. Fix: subscribe through
it, then run the command again.

### socrates-dream-failed

`eris socrates dream` started, or read, a Canon dream that failed; the line
carries the endpoint's code for it and nothing was filed. `agent_budget_tripped`
is the org's daily limit on dreams: run it again tomorrow. `agent_disabled`
means the org's inference is off. Fix: for any other code, run the command
again; if it fails again, ask whoever runs the endpoint to read its logs for the
run id.

### socrates-dream-pending

`eris socrates dream` waited 12 minutes and the run had not finished. The run
goes on at the endpoint. Fix: run the `eris socrates dream --run <id>` the block
prints, which reads that run and starts no other.

### socrates-export-drifted

`eris socrates export-review --check --out <path>` found the file out of step
with Canon and the project's Load-Bearing Decisions (or with the project's
public Load-Bearing Decisions when `--public` is passed): its `socrates-review`
block differs from the one compiled now, the file has no block, or it is
missing. Nothing was written. Fix: run the same command without `--check` and
commit the file it writes.

### tpm-audit-bad-input

`eris tpm audit` could not read its input: a `--snapshot` file that is missing,
not JSON or not a `tpm-audit/v1` snapshot; a `--review-criteria` file it cannot
read; a `--repo` that is not a git checkout; a reference that names no
initiative or project; an unreadable doctrine file; or two scope flags at once.
Nothing was audited, and the exit is 2, never a clean 0. Fix: pass the one scope
and a readable file the line names (docs/TPM.md).

### tpm-audit-truncated

`eris tpm audit` reached one of its ceilings: more than 20 initiatives under the
one named, more pages of projects or of one project's issues than an audit
reads, more than 100 projects, or more findings than one report holds. Part of a
scope is never audited as the whole of it, so nothing was printed and the exit
is 2. Fix: narrow the scope (`--project`, or a sub-initiative).

### tpm-audit-leg-failed

A read `eris tpm audit` needs for its scope failed: the gateway was unreachable,
answered an error, or answered with a shape the audit cannot decode. An optional
leg (Socrates, gh, Review Criteria) that fails is listed in `skipped_legs`
instead; this slug is only for the scope's own read. Exit 3. Fix: re-run once
the gateway answers; if the line names a shape, update eris.

### socrates-export-refused

`eris socrates export-review` wrote nothing: a doc has no section in force (no `##` section besides `## Superseded` and `## Open conflicts`),
or the `--out` file cannot be read as UTF-8 or written, or its
`socrates-review` markers are unpaired, repeated or out of order. The `fix:`
line says which to repair.

### socrates-export-truncated

A warning. The `REVIEW.md` block reached its size limit and the later entries
are not listed in it; the line says how many. `--output json` still carries
every entry, split across criteria.

### socrates-refused

The endpoint answered with a problem+json error and no subscribe link. The
`ERROR` line carries its `detail`, `code` and HTTP status; a 401 means the
token was rejected. For `resolve`, a 404 means the endpoint holds no review
Epic by that id and a 409 that the Epic is still open (or has more entries
than one resolve reads); the `fix:` line says which. For `status`, a 404 means
the org holds no candidate with that id. For `settings team`, a
403 `admin_required` means only an org admin may change it, and a 422 that the
team is not one of the project's teams (the detail lists them). For
`settings policy` and `settings canon` a 403 means the same, and a 409 on a
policy change means it was saved by someone else since it was read: run the
command again. For `settings projects`, a 403 means only an org admin may list them, and a 409 that
the org's Linear connection must be restored first. For `settings teams`, a 404 means no enrolled project has
that id (the `fix:` line names the command that lists the ids). For `settings assets`, a 403 means only an org
admin may bind a project's assets, and a 404 that the project is not enrolled (the detail lists those that are)
or that the server does not serve the route yet. For `settings harmonize`, `harmonize` and `revert`, a 403
`admin_required` means only an org admin may run them, and a 404 means the Epic or candidate was not found
(or the server does not serve the route yet). For `revert`, a 409 `socrates_entry_ambiguous` means multiple
entries share that entry id (pass `--candidate <id>` to disambiguate), and a 409 `socrates_revert_canon_refused`
means Canon entries cannot be reverted here. For `scope`, a 404 means the server does not serve the route yet. For `enrol` (and `settings enrolment <project>`) a 403 means
only an org admin may enrol, a 404 that no project readable to Socrates has
that name or id, and a 409 `linear_ref_ambiguous` that more than one project has that name (the
`fix:` line lists each candidate's id and name: pass one id), and a 409
`linear_disconnected` that the org's Linear connection must be restored first. For
`consult`, a 404 means the org has several enrolled projects and `--project`
was not passed (the detail lists them), the project has not created that doc, or
with `--issue <key>` the issue key was not found (`issue_not_found`); a 409
means no Canon doc has been chosen (or `linear_disconnected` when resolving
`--issue`); when the endpoint sent a settings link (`_links.settings`), the
`fix:` line is that link. Fix: for a 401 run `eris login`; otherwise correct
what the detail names.

### socrates-issue-no-project

`eris socrates consult --issue <key>` resolved the Linear issue through the
gateway, but the issue is not assigned to any Linear project (`project: null`),
so no project could be selected for the consult. No Socrates docs were read and
nothing was printed to stdout. Fix: assign the issue to a project in Linear,
pass `--project <name>`, or run `eris socrates consult --canon` for Canon alone.

### socrates-doc-unavailable

A `WARN`, not a failure. `eris socrates consult --brief` could not read one doc
because the endpoint said the org does not have it (HTTP 404, or 409 for a
Canon doc nobody has chosen), and went on with the others. `eris socrates
export-review` emits the same warning when the project's `lbd` doc returns HTTP
404 `socrates_doc_not_found` (a stub-enrolled project with no Load-Bearing
Decisions doc in Linear yet), and exports Canon alone (or an empty
project-decisions block under `--public`) with `### Load-bearing decisions` set
to `(none)`. The line names the doc and the refusal, and the settings link when
the endpoint sent one. Fix: open the link or create the doc in Linear; a brief
that read nothing, or an `export-review` missing Canon in private mode or
hitting any other refusal, fails with `socrates-refused` instead.

### socrates-canon-leg-unset

A `WARN`, not a failure, and the command exits `0`. `eris socrates consult --canon
--project <name>` (or `--team <key|id>`) reads the team's Canon and then the
org's, and one of the two is not chosen. The line names the missing Canon and
the one printed instead. Fix: an org admin runs `eris socrates settings canon
--team <key> --doc <id>` for the team, or `eris socrates settings canon --doc
<id>` for the org; with neither chosen the command fails with
`socrates-refused` and the settings link instead.

### socrates-ref-not-found

A `WARN`, not a failure, and the command exits `0`. One or more entry IDs or
8-hex hashes passed to `eris socrates consult --get <ref>` did not match any
active entry in the read doc(s). Fix: run `eris socrates consult --brief --index`
to list active entry handles, or pass `--raw` to inspect superseded entries.

### socrates-ref-ambiguous

A `WARN`, not a failure, and the command exits `0`. A Linear name the command
sent (a team key or name, a project name) matched more than one object, so the
endpoint changed nothing and listed the candidates as `<id>  <name>` lines. Fix:
run the command again with one candidate's id. `--output json` prints
`{ambiguous: {kind, candidates: [{id, name}]}}` on stdout instead.

### socrates-bad-response

The endpoint's answer was neither a receipt nor a problem+json error
(a proxy page, an outage, a different service), or it was a receipt with a
non-2xx status. Nothing in it is trusted. For `resolve`, `harmonize`, `revert` and
`settings harmonize`, such an answer with HTTP 404 or 405 means the endpoint does
not serve that route: the server predates it (likewise `status` and `/v1/socrates/status`). `status
--candidate <id>` also raises it for an answer that holds no state for that
candidate, or another candidate's: an older server ignores the query and
answers for the org. Fix: check the url points at a Socrates endpoint, or
update the server.

### socrates-not-a-repo

`eris socrates discover` found no history to list: the working directory is
not inside a git repo, the repo has no commits, or `git` could not run or gave
no answer within 10 seconds (the `ERROR` line says which). Nothing was written.
Fix: run discover from inside the repo whose sources you want, with `git` on
PATH.

### socrates-cursor-invalid

`eris socrates discover` could not use the processed-source cursor. The
stored cursor or `--since` names no commit in this repo (history was rewritten,
or the repo was replaced); `--advance` named no commit, a commit outside
HEAD's history, or one that does not come after the stored cursor (the
cursor only moves forward); or `~/.eris/socrates/cursors.json` cannot be read, parsed or written.
Nothing was written. Fix: as the `fix:` line says. `--advance <rev>` moves a
cursor whose commit is gone, and removing the file starts every repo over.

### socrates-discover-invalid

`eris socrates discover` was given flags it cannot combine or read: `--limit`
outside 1-500 or not a whole number, or `--advance` with `--since` or
`--limit` (advancing lists nothing). Fix: as the `fix:` line shows.

### socrates-discover-truncated

A `WARN`, not a failure. More commits follow the cursor than `--limit` allows,
so `discover` listed the oldest of them. Fix: process those, run
`eris socrates discover --advance <the last sha listed>`, then list again.
With no cursor yet, it means history goes back further than the last
`--limit` commits it listed. Fix: pass `--since <rev>` to start further back,
or accept the window.

### yak-reports-forbidden

`eris yak reports` or `eris yak status <id>` was answered `403`: the credential in use cannot read vendor reports, for example a
token that does not carry the yak product. Fix: `eris login`, which mints a login that does. Exit 1.

### yak-reports-unconfigured

`eris yak reports` or `eris yak status <id>` was answered `503 vendor_unconfigured`: the endpoint's vendor report mirror is not set
up, so it has no reports to list for any org. Nothing in this org or on this machine changes it; retry
later. Exit 1.

### yak-reports-unavailable

`eris yak reports` or `eris yak status <id>` was refused with a status eris has no remedy for (`404` from an endpoint that does not
serve the route yet, a `5xx`). The block names the status and the server's error code, never the response
body. A timeout, an unreachable endpoint or a body that does not match the contract is
[`yak-admin-unavailable`](#yak-admin-unavailable) instead. Retry; `eris whoami` shows which org and url this
directory uses. Exit 1.

### yak-clusters-invalid

`eris yak clusters` was given a `--days` that is not `7` or `30`, a `--limit` outside `1` to `50`, or a
`--min-sightings` that is not a whole number. It is refused before any request, because the endpoint
answers `400 invalid_query` for the same values. Fix: use `--days 7` or `--days 30`, `--limit <1..50>` and
`--min-sightings <n>`. Exit 1.

### yak-clusters-unavailable

`eris yak clusters` was refused with a status eris has no remedy for (`404` from an endpoint that does not
serve the route yet, a `5xx`). The block names the status and the server's error code, never the response
body. A timeout, an unreachable endpoint or a body that does not match the contract is
[`yak-admin-unavailable`](#yak-admin-unavailable) instead. Retry; `eris whoami` shows which org and url this
directory uses. Exit 1.

### yak-show-missing-id

`eris yak show` was run without an id. Fix: `eris yak show <id>`, taking the id from `eris yak clusters`
(a cluster) or from a cluster's observations table (an observation). Exit 1.

### yak-show-not-found

`eris yak show <id>` named no cluster and no observation in this org: the cluster read and the observation
read both answered `404`, or the id is not a plain id (letters, digits, `_` and `-`, up to 64). Fix: list ids
with `eris yak clusters`. Exit 1.

### yak-show-unavailable

`eris yak show` was refused with a status eris has no remedy for (a `5xx`, a `403`). The block names the
status and the server's error code, never the response body. A timeout, an unreachable endpoint or a body
that does not match the contract is [`yak-admin-unavailable`](#yak-admin-unavailable) instead. Retry. Exit 1.

### yak-retry-missing-id

`eris yak retry` was given no observation id. Run `eris yak retry <observation-id>`; find one with `eris yak
show <cluster-id>`. Exit 1.

### yak-retry-not-found

`eris yak retry` named an observation this org does not hold (`404`), or an id that is not shaped like one
(nothing was sent). Exit 1.

### yak-retry-admin-required

`eris yak retry` was refused `403 admin_required`: only an admin of the org can requeue a failed observation.
Ask an org admin to run it. Exit 1.

### yak-retry-unavailable

`eris yak retry` was refused with a status eris has no remedy for (a `5xx`). The block names the status and
the server's error code. Retry. Exit 1.

### vendor-report-not-found

`eris yak status <id>` or `eris yak checkpoint <id>` was answered `404 vendor_report_not_found`: there is
no vendor report with that id that this org can see, or the id is not a plain id (letters, digits, `_` and
`-`, up to 64; nothing was sent). Fix: `eris yak reports` lists this org's vendor reports. Exit 1.

### vendor-operator-required

`eris yak checkpoint` was refused `403 vendor_operator_required`: only the vendor's own org can post
checkpoints on a vendor report. The org that filed the report reads them with `eris yak status <id>`.
Exit 1.

### yak-checkpoint-invalid

`eris yak checkpoint` was given no report id, a `--stage` outside `triaged`, `fix-started`, `pr-open`,
`merged`, `released`, `fixed`, `wont-fix`, a `--note` outside 1 to 500 characters, a `--release` over 80,
a `--command` over 200 or a `--reason` over 500, or `fixed` without `--release` and `--command`, or
`wont-fix` without `--reason`. Nothing was sent. The same slug answers the server's `422
checkpoint_invalid`. Fix: as the `fix:` line shows. Exit 1.

### yak-checkpoint-unavailable

`eris yak checkpoint` was refused with a status eris has no remedy for (a `5xx`, a `403` without
`vendor_operator_required`). The block names the status and the server's error code. Retry. Exit 1.

### events-invalid

`eris events list` or `parked` was given a `--product`, `--day`, `--limit` or `--cursor` the endpoint would
refuse (a day that is not a real UTC date, a limit outside 1..500, a cursor over 64 characters, no product
for `list`), or the endpoint answered `400` for the query (a `--product` outside the gateway's set:
accounts, yak, graph, socrates, linear-proxy, gates, bus, mandate). Exit 1.

### events-not-found

`eris events` read a route that is not served to this org (`404`). `events parked` is the operator org's
read, so every other org gets this. Exit 1.

### events-unavailable

`eris events` was refused with a status eris has no remedy for (`403` for a credential without the
`linear-proxy` product, or a `5xx`). The block names the status and the server's error code. Retry, or run
`eris login`. Exit 1.

### events-unknown-command

`eris events` was given a command other than `list` or `parked`. Run `eris events --help`. Exit 1.

### doctrine-unknown-verb

`eris doctrine <word>` named no doctrine command. The commands are `check`, `schema`, `gates`,
`effect`, `set`, `pull`, `push` and `path`; `eris doctrine --help` lists them. Exit 1.

### doctrine-org-unresolved

`eris doctrine pull` found an `eris login` bearer for this directory, but it names no org (it is not a
`sib_<org>_…` token), so there is no org policy to pull. Run `eris login` to mint an org bearer, or set
`ERIS_ORG` to the org this directory acts as. Exit 3.

### doctrine-pull-unwritable

`eris doctrine pull` could not write the new tree under `~/.eris/doctrine/`, or could not swap the
org's link onto it. The block names the path and the system's reason. Nothing was swapped: the
previous tree, if any, is still the org's. Make `~/.eris/doctrine` writable by you (a pull creates it
`0700`), then pull again. Exit 3.

### doctrine-pull-would-discard

`eris doctrine pull` found edits in the org's pulled tree under `~/.eris/doctrine/<orgId>/` (a file
differs from the manifest), and replacing the tree would discard them. Nothing was fetched or
swapped. Run `eris doctrine push` to save the edits as the org's policy, or `eris doctrine pull
--force` to discard them. Exit 3.

### doctrine-local-modified

The org's pulled tree under `~/.eris/doctrine/<orgId>/` no longer matches what was pulled: a file was
edited, added or removed, the manifest does not decode, or the files do not hash to the manifest's
`bundle_sha`. The block names the first difference. Every verb that reads the tree checks it first
(`eris doctrine path` does), so an edited policy is never read as the org's. Run `eris doctrine push`
to save the edits as the org's policy, or `eris doctrine pull --force` to discard them and restore
the tree (it replaces the tree without reading it; plain `eris doctrine pull` refuses with
`doctrine-pull-would-discard`). Exit 3.

### eris-login-required

A verb that calls the hosted gates API has no usable `eris login` bearer: none is saved for this
directory's org and `ERIS_YAKS_TOKEN` is unset, the credentials file cannot be read, or the gateway
rejected the token (HTTP 401; the block names the server's error code). The same slug and exit 3 come from every verb that needs a login and has none: `eris yak issue|suggest|fatal`, `yak status`, `whoami`, `tokens`, `org`, `slack`, `events` and `eris socrates`, so an agent never reads a signed-out filing as delivered. Run `eris login` once on the
machine, or set `ERIS_YAKS_TOKEN` to a `sib_` service token with its `ERIS_YAKS_URL`. Exit 3.

### login-url-refused

The `eris login` URL a verb would send the bearer to (or start a device login against) is not
`https:`, is `http:` on a host other than `localhost`, `127.0.0.1` or `[::1]`, is not a URL at
all, carries leading/trailing whitespace, non-canonical slashes/backslashes, embedded userinfo, a
query string, a fragment, or control characters. `eris login`, every verb that sends the bearer
(`eris yak`, `eris socrates`, `eris gate`, `eris doctrine`, `eris loop`, `eris org`, `eris ask`,
`eris mandate`, `eris demeter`, `eris tpm`, `eris bus`), and their low-level plugin transports
validate it through the same check and stop before any request or credential-file write: the bearer
never crosses a cleartext link or a malformed target. `eris yak` prints it as a warning and exits 0,
as for every other sign-in problem; `eris login`, `eris socrates`, `eris org` and `eris yak` admin
verbs exit 1; gate/ask/mandate/demeter/tpm/bus verbs exit 3. Set `ERIS_YAKS_URL` (or pass `--url` /
fix the `url` in `~/.eris/yaks.json`) to the gateway's clean `https` URL. Exit 1 or 3 (0 warn for
`eris yak`).

### gate-store-forbidden

The gateway accepted the bearer but refused it for this request (HTTP 402 or 403): the org does not
have Gates, or the token's scope does not cover the route. Sign in with an account whose org has
Gates, or ask the org's admin. Exit 3.

### gate-store-unreachable

The hosted gates API gave no answer within the deadline, the network failed, it answered with a
`5xx`, or (for `eris doctrine pull`) the org's policy changed between the policy and settings reads
twice running. Nothing was written. Retry once the gateway answers; `ERIS_YAKS_URL` (or `yaks.json`'s
`url`) names the host when it is not the default. Exit 3.

### gate-contract-mismatch

The gateway answered with something this client's contract does not describe: a status the route
does not answer with, a body that does not decode (an HTML page from a proxy, an older or newer
contract), a reply over the size cap, a policy bundle whose values do not hash to the
`bundle_sha` the server named, an invalid issue key passed to a `/v1/linear/issues/{key}` client
helper, a receipt listing with undecodable gate-receipt comment markers (`listing.invalid > 0` in
`checkGates`, `surface-digest`, `surface-lock`, or `remediate-run`), or a structured receipt listing
row that uses an unknown receipt schema version, fails to decode under the gates contract, or
carries an unparseable/timezone-less `created_at` timestamp. A pulled bundle that does not survive
being written to disk and read back is also this slug. So are org policy bundles or settings that
need a newer version than this eris reads: the `ERROR` line names the version needed and, when a
release reads it, the eris to update to; with none named, no release reads them yet. Nothing was
written. Update eris (`eris update`); if it persists, the gateway and this client disagree on the
gates contract. Exit 3.

### doctrine-scope-unresolved

The org's policy holds a floor (`mandated`) or an override that may govern this work (one keyed on
the checkout's repository, a `linear:` team or project when an issue is named, or the Linear project
`eris tpm audit --project` reads), and that policy could not be resolved. The `ERROR` line names the
floor or the override keys. The gateway resolves the policy (`GET /v1/gates/policy/resolve`); this
slug follows a gateway without that route, a refused or failed resolution (its own slug is in the
line), no `eris login`, a git that could not name the checkout's `origin`, or a Linear project's own
override, which the route does not resolve. Nothing ran on the org default in its place. Exit 1 when
the resolution failed in flight, else 3.

### doctrine-push-refused

The gateway does not take a policy save on this bearer (HTTP 403 or 405 from `PUT /v1/gates/policy`):
the login is not an org admin's. Service tokens and members cannot save the org's policy. Nothing
was saved and the machine-shared tree under `~/.eris/doctrine/<orgId>/` stays edited
(`doctrine-local-modified` for every session on this machine until pushed or restored). Sign in as
an org admin with `eris login` and push again; or change the policy in the org's Gates settings,
then run `eris doctrine pull --force`. `eris doctrine settings set` raises the same slug on
`PUT /v1/gates/settings` for the same reason. Exit 3.

### doctrine-push-needs-approval

The save loosens the org's policy (any loop edit, a looser posture, and so on), and the org's
Mandate requires a passkey approval for that: `PUT /v1/gates/policy` answered HTTP 403
`policy_widening_requires_passkey`. Unless `ERIS_GATES_APPROVAL` is set or `--no-wait` is passed,
`eris doctrine push` and `eris doctrine settings set` open a one-use passkey request automatically,
print the sign URL on stderr (opening a browser on a TTY unless `--no-open`), wait for the signature,
and resend the save once with the claimed handle in memory. When `--no-wait` is passed or the request
endpoint is unavailable, eris falls back to this refusal: open
<https://dash.sibylline.group/gates/approve>, approve with your passkey, then rerun with
`ERIS_GATES_APPROVAL=<handle> eris doctrine push`. The approval lasts 5 minutes by default (or the
org's `approval_ttl_seconds`) and covers one save; the gateway spends it only on a save that needs
it, and eris never prints it.

The same slug covers an approval that cannot be used: `ERIS_GATES_APPROVAL` is set but is not an
approval handle (`mnd_...`; refused before any request, without echoing the value), or the Mandate
refused the one sent (expired, already used, revoked, or not covering this save). Approve again and
rerun. Nothing was saved and the machine-shared tree under `~/.eris/doctrine/<orgId>/` stays edited
(`doctrine-local-modified` for every session on this machine until pushed or restored). To discard
the local edits and restore the shared tree, run `eris doctrine pull --force`.
`eris doctrine settings set` raises this slug for a settings save that loosens them
(`ERIS_GATES_APPROVAL=<handle> eris doctrine settings set <key> <value>`). Exit 3.

### doctrine-push-stale

The org's live policy is not the one your edited tree was pulled on, so pushing would revert the
newer save (or the gateway answered HTTP 409 to the save). Nothing was saved and the machine-shared
tree stays edited (`doctrine-local-modified` for every session on this machine until pushed or
restored). Copy your edited files out of `~/.eris/doctrine/<orgId>/`, run
`eris doctrine pull --force`, re-apply them, then push again. When the save carried an approval
(`ERIS_GATES_APPROVAL`), it may have been used: approve again at
<https://dash.sibylline.group/gates/approve> before you push. Exit 3.

### doctrine-push-invalid

The tree cannot be pushed: it holds a file a policy bundle does not carry, an unsupported key in a
posture `policy:` block, an `overrides.yaml` layer or a `profiles.yaml` entry that the bundle
contract does not carry (pushing would drop it; the block names each key path), a file that does not decode (the block names it), or
the gateway refused the bundle (HTTP 400, 413 or 422: not a valid bundle, over 256 KiB, or holding
a credential). Nothing was saved and the machine-shared tree stays edited
(`doctrine-local-modified` for every session on this machine until pushed or restored). Remove the
unsupported key(s) or fix or remove the named file, then push again (or run
`eris doctrine pull --force` to discard local edits). Exit 3.

### doctrine-org-managed

`eris doctrine set` was pointed at a file inside `~/.eris/doctrine/`, the org's pulled policy, which
this machine never edits in place. Change the active posture in the org's Gates settings, then run
`eris doctrine pull`; or pass `--file` naming a local doctrine file. Exit 3.

### doctrine-posture-unknown

`eris doctrine set <posture>` named a posture the doctrine file has no `## <posture>` section for. The
block lists the slugs it does have (`eris doctrine check` lists them too). Exit 3.

### doctrine-out-of-date

The gateway refused a receipt write (HTTP 409 `doctrine_out_of_date`): the org requires every writer to
hold its live policy (staleness `hard`), and this machine's pulled copy is not it. Nothing was
recorded. Run `eris doctrine pull`, then re-run the command. With staleness `soft` the write lands and
the verb prints one `WARN` naming `eris doctrine pull` instead. Exit 3.

### linear-issue-not-found

The gateway's tracker connection has no issue with this key visible to the
queried org (HTTP 404 `issue_not_found`) on a receipt or tracker read or write;
when the bearer carries an org id prefix, the error names that org. Check the
issue key and that the issue is not archived; when the repo's issues live in a
different org from `repo.org`, set `repo.tracker_org` in `eris.yaml` (or
`ERIS_ORG=<org id>`). Exit 3.

### linear-rate-limited

The gate receipt store answered HTTP 429 and the verb's bounded retry (it waits the reply's
`Retry-After`, capped, then a fixed backoff) ran out. Nothing past the refused call was read or
written; a write that was retried reused its comment id, so it was never stored twice. Wait the time
the block names and re-run. Exit 3.

### linear-issue-claimed

`eris loop launch` or `resume` asked the gateway to claim an issue another loop holds (HTTP 409
`issue_already_claimed`). When the reply's `fields.holder` decodes as bounded single-line
identifiers and ISO-8601 timestamps with no control characters or credential reflection, the block
names the holder's loop, runtime, session and expiry; otherwise it omits holder details. Nothing
was claimed or spawned. Message that loop or wait for its hand-back; `eris loop stop` releases a
claim this machine holds. Exit 3.

### linear-state-not-found

A loop asked the gateway to move an issue to a state its team's workflow does not have (HTTP 404
`state_not_found`): `In Progress` on launch, `Todo` on stop. The loop verbs only warn with it; the
session already started or stopped. Add the state to the team's workflow, or move the issue by hand.
Exit 3.

### yak-unresolved

`eris loop resolve` or `launch` was given a yak id the gateway could not turn into an issue key: the
yak is unknown, has no cluster yet, or its cluster has no tracker issue yet. Nothing was claimed or
spawned. Pass the issue key instead, or re-run once the yak has an issue. Exit 2.

### loop-usage

An `eris loop` operand was refused before anything was claimed, requested or spawned: a loop name with
`/`, `\` or `..`, an issue that is not a key, a `--cwd` that is relative, missing or `$HOME`, a missing
`--model`, an invalid `--multiplexer` or `--rex-session`, a `--context` or `--prompt` over 1,024
characters, a blank or oversized hand-back, a loop body off its caps, `loop open` on a non-attachable
headless session with no Rex coordinates or on a cloud run that is not running, `loop resume` on a cloud
run, an operand `--host demeter` cannot honour (another `--runtime` than `opencode`, a checkout that is not
on github.com, a Rex or wake flag) or `--budget-usd` without it, `loop close-ui <ref>` on a PTY-hosted session whose UI
cannot be closed without stopping the session, or the `claude` CLI not on PATH. The block names the
operand. Correct it and re-run (`eris loop <command> --help`). Exit 2.

### loop-unknown

The org's pulled policy carries no loop by that name. The block lists the loops it does carry. Name one
of them (`eris loop list`), or author the loop in the org's Gates settings, run `eris doctrine pull`, and
re-run. Exit 2.

### loop-launch-failed

The runtime or Rex multiplexer failed to start, open, send to, or stop a session: `claude` exited
non-zero, printed no `backgrounded · <id> · <name>` receipt, timed out, or could not run; or
`--multiplexer rex` was asked while `rex` was absent, `< 1.0.0`, stopped, or the selected runtime had
no attach command; or a `rex` control call (`session.create`, `session.new_window`, `send`, `send-key enter`,
`block close`, `focus`, `do session.select`) failed. A launch that had claimed the issue released the
claim (`aborted`, the reason as its body) before failing. Fix what the detail names (the runtime CLI,
Rex server or app, the working directory) and re-run. Exit 1.

With `--host`, it also means the launch was sent and its result never came back, or could not be read. A loop
may then be running on the host and holding the claim, and the block says so: look at the terminal it names
and at `eris loop status` on the host before you relaunch. The same holds for a `status`, `open`, `resume`,
`stop` or `reap` that ran on another host: the block says what may have happened, and the pointer is kept.

With `--host demeter`, it means the start was sent and its answer never came back or could not be read: a cloud
run may have started and be spending. The claim was released. Run the same launch again, with no `--force`: it
repeats the start under the same key, so it takes over that run if there is one and never starts a second. It is
also raised when the repeat finds that the earlier run has already ended, in which case the next launch starts a
new one, and when `stop` was answered but the run is still at work, in which case the claim is kept
([LOOP.md](LOOP.md#cloud-runs)).

### loop-hand-back-failed

`eris loop hand-back` posted on some targets but not on the ones the block names; a WARN line above it
says why for each. The receipt lines for the targets that did get the hand-back were printed first.
Fix the cause (sign-in, the issue key, the gateway) and re-run the hand-back with the same body on the
target that got nothing. Exit 1.

### loop-session-not-found

A `<ref>` (a session id, a Rex block id, its exact name, or the issue key of a loop session) names no
session under `~/.claude/jobs/`, `~/.eris/loop/rex/sessions/`, or any supplied runtime. `claude agents`
and `rex session ls` list active sessions. Exit 2.

### loop-session-ambiguous

A `<ref>` names more than one background session (two jobs with one name, or two working loops on one
issue). The block lists their ids; pass one of them. Exit 2.

### loop-claim-ledger-unwritable

The claim ledger, `~/.eris/loop/claims/`, could not be written. A launch or resume that had reserved a
claim released it (`aborted`) first, so no claim is held that this machine cannot name. Make the
directory writable by you (it is created 0700) and re-run. Exit 3.

### loop-claim-active

A Linear Workbench `eris-loop` session was sent a prompt naming an issue that a loop on this machine
already holds: `~/.eris/loop/claims/<ISSUE>.json` names a claim whose Rex block is still running, whose
loop has no Rex block, or whose Rex block `rex` could not answer for. The prompt was not run, so nothing
raced the other loop's branch. Attach to the holder with `eris loop open <ISSUE>`, or take over with
`eris loop stop <ISSUE>` (a finished loop's claim is freed by `eris loop reap`) and send the prompt
again. The session's record is left without an issue, so it is checked again on its next prompt. Raised
by the agent to its host as an error reply, not as a verb's failure block.

### loop-secret-detected

`eris loop hand-back` found a secret in the body: a vendored gitleaks rule (`packages/outbound-scan`)
or the shape of one of [eris's own credentials](YAK.md#eris-credentials) matched it. The `ERROR` line names the rule ids, never the text. Nothing was sent: the claim is still
held and no comment was posted. This check cannot be overridden. Remove the secret from the hand-back
and run it again. A distribution can add rules of its own ([LOOP.md](LOOP.md#distribution-seams)); when
one of them fails, the line says the scan could not run: fix that rule, or update that build. Exit 2.

### loop-hosts-invalid

`~/.eris/hosts.json`, which holds the loop cap of each machine, cannot be read or is not in the shape
[LOOP.md](LOOP.md#capacity) shows. `eris loop capacity`, and a launch with `--host auto` or `--max-loops`, refuse rather
than guess a cap. Nothing was claimed or started. Correct the file, or remove it for the default cap. Exit 3.

### loop-no-capacity

No machine can take the loop, so nothing was claimed or started. From `eris loop launch --host auto`, the `ERROR` line
gives the reason for this machine and each Rex host: it is at its cap, its memory pressure is critical, it could not be
reached, it has no checkout of the repo, or it cannot run the runtime. From a launch with `--max-loops`, the one machine
named is full. Wait for a loop to finish, end finished ones with `eris loop reap`, raise `max_loops` in
`~/.eris/hosts.json`, or name a host with `--host`, which has no cap. Exit 3.

### loop-host-unknown

A label that `rex hosts list` does not print: the one `eris loop launch --host` or `reap --host` was given, or
the host a loop was launched on, since removed or renamed. The label is checked against that list and never
dialled as a network address. Nothing was changed on either machine. Pass a listed label (any case), or add the
host with `rex hosts add <label> <endpoint>`. Exit 2.

### loop-host-unusable

The Rex host an `eris loop` verb needs cannot be used: the one `launch --host` or `reap --host` named, or the
one the loop a `<ref>` names was launched on. The `rex` CLI is not on PATH here, `rex hosts` failed, the host is
down or not reachable from here, its address now answers as another machine, its Rex server is older than
`1.0.0`, it has no `eris` on its login shell's PATH, its eris is too old to know a flag or verb it was passed, or it no
longer has the checkout the loop was launched in. The block says which. Nothing was changed on either machine
or in the tracker, and whether the loop still runs is unknown. Fix that on the machine it names and re-run.

`eris loop reap --host all` also ends with it when some hosts were not swept: the lines for the others were
printed first, and a `WARN` says why for each. `demeter` among them, or with `--host demeter`, means at least one
cloud run could not be asked about, so it and its claim were kept. Exit 3.

### loop-stack-on-unresolved

`eris loop launch --stack-on <PR>` could not stack on that pull request: the `gh` CLI is not on PATH,
`gh pr view` failed or timed out in the `--cwd` repo, it printed no usable head and base branch, the PR
is merged or closed, or its head is on a fork. The block says which. Nothing was claimed or spawned.
Stack on an open pull request whose branch is in this repo, fix `gh` (`gh auth status`), or launch
without `--stack-on`. Exit 2.

### loop-tpm-open-prs

`eris loop stop` on a `tpm` loop found pull requests that would be left with nobody to land them: each is
linked to an open issue of the TPM's project, open on GitHub, not a draft and not labelled `train-ready`.
The block lists them. Nothing was stopped and no claim was released. Merge or close each one, label it
`train-ready`, or convert it to a draft to hold it, then re-run; or pass `--force` to stop the loop and
leave them open. Exit 3.

### asks-store-unreachable

The asks API (`GET /v1/asks`) gave no answer within the deadline, the network failed, or it answered
with a `5xx`. `eris gate check` never reads an unreadable asks API as "no asks": it fails instead. Retry
once the gateway answers. Exit 3.

### asks-store-forbidden

The asks API accepted the bearer but refused it (HTTP 402 or 403): the org may not raise or read asks
on this token. Sign in with an account whose org may, or ask the org's admin. Exit 3.

### asks-contract-mismatch

The asks API answered with a status the route does not answer with, a body that is not an `ask@1`
listing (a listing without `next` included), a listing that repeats a page cursor or does not end
within 100 pages, or a reply over the size cap. Update eris (`eris update`); if it persists, the asks API and
this client disagree on the contract. Exit 3.

### asks-rate-limited

The asks API answered HTTP 429. The block names the wait when the reply carried `Retry-After`. Wait and
re-run. Exit 3.

### gate-usage

An `eris gate` command line is wrong: a required flag or the `<gate>` operand is missing, `--gates`
and `--profile` were both given, `--burden` came without `--base` (or the reverse), `--pr` is not a
number (each exit 1, before anything is read); or a value is wrong once read: an issue key that is
not `ABC-123`-shaped, a gate name that is not kebab-case, a `--verdict` other than `PASS`, `AMENDED` or
`BLOCKING` (a skip is `eris gate skip`), an `--impact` other than `U0`-`U3`, an `--effort` other than
`low`, `medium`, `high` or `max`, a blank `--authorized` or `--reason`, a `--reason` under 12
characters, an unrecognised screenshot or video extension, a reserved `unlocked-*` gate, or an invalid
`eris gate parity` `--mode`, `--input-mode`, `--timeout`, or command: blank, an unclosed quote, or
syntax only a shell would act on, which runs as `sh -c '<line>'` (exit 2).
Nothing was sent. The block's `fix:` names the usage ([GATE.md](GATE.md)).

### gate-profile-unknown

`eris gate check --profile <name>` named no profile in force: the built-in `spine` and `deep`, the
org's pulled `profiles.yaml`, or the `--profiles` file. The block lists the profiles there are. Exit 2.

### gate-file-unreadable

A file `eris gate record` or `skip` must hash (`--artifact`, `--doctrine`, an evidence file) cannot be
read. The block names the flag and the path, never the bytes. Relative paths resolve from the current
directory. Exit 3.

### gate-evidence-too-large

An inline evidence file (`--log`, `--test-run`, `--e2e`, or one `--evidence` line) is over 16 KiB, or a
`--screenshot`/`--video` is over 25 MiB. A receipt is a record, not a log store: record the part the
gate relied on (a failure summary, the last lines). Nothing was sent. Exit 2.

### gate-secret-detected

An inline evidence item (`--evidence`, `--log`, `--test-run`, `--e2e`, or a `--review-report` and its
body), `--authorized` or `--reason` holds a secret: a vendored gitleaks rule (`packages/outbound-scan`)
or the shape of one of [eris's own credentials](YAK.md#eris-credentials) matched it. Raised by
`eris gate record`, `eris gate skip` and `eris surface lock | unlock`. The `ERROR` line names the flag,
which one of that flag's items it was when the flag repeats, and the rule ids, never the text. No
receipt was posted and no media was uploaded. A distribution can add rules of its own
([GATE.md](GATE.md#a-distributions-gate)); when one of them fails, the line says the scan could not run,
and nothing was posted either: fix that rule, or update that build.

`eris doctrine set` raises it for `--reason`, `--actor`, `--issues` or a posture's name in `--file`,
`eris doctrine push` for the edited policy tree, and `eris doctrine settings set` for the key or value.
The line names the flag or the place in the policy (`loops.nightly`), and nothing was changed. A key
that is itself a secret is refused too and reads `(withheld)` in that place (`loops.(withheld)`).

This check cannot be overridden. Remove the secret from what the line names and run it again. Exit 2.

### gate-actor-override

`eris gate record --review-report` was given `--actor`, a gate or surface verb running inside an
active runtime session (`CLAUDE_CODE_SESSION_ID` or `OPENCODE_SESSION_ID`) was given an `--actor`
(or resolved via a custom hook) that differs from that session, or both `CLAUDE_CODE_SESSION_ID`
and `OPENCODE_SESSION_ID` are set without a single active runtime marker (`OPENCODE=1` or
`CLAUDECODE`). A review report's recording actor is bound to the runtime session (or local user)
that runs the command, and an agent session cannot impersonate another actor with `--actor`. Omit
`--actor`, unset any inherited session variable so one runtime session is active, and run the
command from the actor's own session. Nothing was sent. Exit 3.

### gate-review-report-invalid

A `--review-report` file is not a valid `review-report@1` document: unclosed YAML frontmatter,
non-mapping frontmatter, an unknown key, a missing or invalid required field (`target`, `surface`,
`effort`, `reviewer`, `author`, `classes_checked`, `findings`), or any `verdict` key (reports never
declare their own verdict; `eris gate check` derives pass). Fix the frontmatter per
[GATE.md](GATE.md#review-reports) and re-run. Nothing was sent. Exit 3.

### gate-artifact-uncommitted

`eris gate record --artifact` named a file inside a checkout with a hosted `origin`, but the file's
bytes are not committed at HEAD, or HEAD is not pushed to `origin`. The receipt would name a commit no
other checkout can read. Commit and push, then record again. Nothing was sent. Exit 3.

A passing or amended `door-signoff` carrying `door: merge`, `door: deploy`, or `door: effect` raises
this slug too when `--artifact` resolves to a file artifact (outside a checkout with a hosted `origin`,
or under `.git/`), because `eris gate check --unlock` rejects any non-git `door-signoff` artifact as
`stale-head`. Commit and push the sign-off note or plan on the PR branch first, then record again.
A `surface-widen` recorded with `--mandate` raises it over a file artifact for the same reason.
Nothing was sent. Exit 3.

The push check fetches nothing. When no local `origin/*` ref holds HEAD, it asks `git ls-remote origin`
and compares only against tips this checkout already holds, so an origin it cannot reach within 60
seconds, or a descendant tip this checkout lacks, also reads as not pushed.

### gate-door-signoff-unauthorized

`eris gate record` refused a passing door-signoff write before uploading assets or posting anything, for
one of two reasons:

1. `eris gate record door-signoff` with `--verdict PASS` or `AMENDED` was given no `--mandate` and either
   no `--authorized` grant or a non-human grant (`doctrine:` and `repo:` grants never sign a door).
2. Mandate or prose cutover is active on the org (`mandate_active: true`, at or after `prose_cutover_at`,
   or server time cannot be verified against `prose_cutover_at`), and `eris gate record` was asked to
   record an unstamped / prose-only `--authorized` passing receipt for `door-signoff`, `surface-widen`,
   `bleed-reducing`, `remediate` (`PASS`), or `--review-report` carrying `door: review-stale:<gate>`.
   `eris gate check` and `eris gate check --unlock` reject such receipts as `prose-grant-retired`, so
   recording fails closed instead of writing a useless `PASS`.

Request a direct-root passkey mandate covering `sr:us:mandate:door:signoff?door=<door>&work_ref=linear:<KEY>`
and record with `--mandate`:

```bash
eris mandate request --scope "sr:us:mandate:door:signoff?door=<door>&work_ref=linear:<KEY>" --wait
eris gate record door-signoff --issue <KEY> --verdict PASS --artifact <committed-note-on-pr-branch> --evidence "door: <door>" --mandate <handle>
```

(For `surface-widen`, `bleed-reducing`, `remediate`, or `review-stale:<gate>`, use that gate's name in
`door=<door>` and `eris gate record <gate> ... --mandate <handle>`.) Before the org's prose cutover, a
human grant (`--authorized '<name> asked: <request>'`) is also accepted. Nothing was sent. Exit 3.

### gate-mega-slice-uncarved

`eris gate record understand-scope` with `--verdict PASS` or `AMENDED` was given a change that crosses more
than 3 surfaces registered in `.claude/surfaces.yml`, and no line saying why it is not split. The crossing is
what the branch changes since `--base` (default `origin/main`), untracked files included, plus the registered
names on any `--evidence 'surfaces: <name>, ...'` line. Split the work into smaller pull requests and record
each one's scope, or pass `--evidence 'carve-override: <why>'` with a reason of 12 characters or more. On a
branch stacked on another, pass `--base <that branch>`. It is also raised when git cannot list the branch's
changes, or the branch and its base have [several merge-bases](GATE.md#several-merge-bases). Nothing was sent. Exit 3.

### gate-evidence-incomplete

`eris gate record` was given a passing verdict for a gate with an evidence shape (`parity`,
`zero-downtime`, `first-contact`, `deployed`), and the lines in its evidence and artifact are short of
it, so `eris gate check` would read the receipt as `incomplete`. The block names each missing or bad
key. Put each key on its own line, in the artifact or as its own `--evidence '<key>: <value>'`
([GATE.md](GATE.md#evidence-shapes)). Nothing was sent. Exit 3.

### gate-skip-unauthorized

`eris gate skip` was given a grant that reads as a machine grant but does not hold: a `doctrine`
grant that is not exactly `doctrine:<posture>`, has no `--doctrine` file, or names a posture that is
not the active one or does not set the gate `off` (the block names the doctrine's sha256 it judged
and, when the active posture does turn the gate off, the exact flags it accepts); or a `repo` grant
that is not exactly `repo:no-eris-yaml` on `define-future` in a git repo with no root manifest.
Run the gate, or skip it on a human grant (`--authorized '<name> asked: <request>'`). Nothing was
sent. Exit 3.

### gate-skip-prose-retired

`eris gate skip` (or any SKIPPED write) without a mandate: the gate receipt store refused it with
`prose_authority_retired` (422). The org has passed its cutover off prose skip authority, so a skip
granted only by `--authorized` text or a `doctrine:<posture>` grant no longer authorizes anything;
only a gateway-stamped mandate use does (`repo:no-eris-yaml` on `define-future` is unaffected). Nothing was stored.
Exit 3. Fix: skip with a mandate that covers `gate:skip` for this gate and issue, `--mandate
<handle>` or `ERIS_MANDATE`. See [GATE.md](GATE.md#cutover-off-prose-skip-authority).

### gate-receipt-unseen

`eris gate check --expect <ids>` re-read the issue's receipts (about 30 s) and no listing held every
id: the store's reads lag its writes. Re-run the same check in a minute; if an id stays unseen, check
it is a comment on this issue (`eris gate record` printed it). Exit 3.

### gate-check-failed

At least one gate `eris gate check` judged does not pass: a row reads `missing`, `bad-digest`,
`blocking`, `incomplete`, `review-stale`, `unresolved`, `drift`, `other-branch` (a `final-gates` receipt
recorded for another branch of the issue, [GATE.md](GATE.md#one-issue-several-pull-requests)),
`unauthorized-skip`, `doctrine-stale` or `forbidden`, the `burden` row reads `unmet`, a `deployed` check on a declared ingress has no passing
`first-contact`, `@impact` reads `refused`, `below` or `undeclared`, `@parity` reads `undeclared`,
the user-impact floor is `unmet` (including a missing, skipped, or incomplete `parity` receipt when
an active `replaces:` target is declared) or `unclassified`, a
door at the first rung has no human sign-off, `@remediate` reads `violated` or `hand-off`, or
`@asks` reads `open`. The block names each, and its `fix:` says what clears each status
([GATE.md](GATE.md#statuses)). Exit 3.

### gate-impact-below-floor

`eris gate record --impact <class>` names a class below the one this build computes from the external
doors the change reaches without a valid waiver, or attempts a prose-only `--authorized` impact lowering
(waiving a computed floor or lowering a prior guarded `U2`/`U3` class) while Mandate or prose cutover is
active on the org (`mandate_active: true`, at or after `prose_cutover_at`, or unverifiable server time).
Nothing was recorded. Record the computed class or higher, request a `gate:lower_impact` mandate
(`eris mandate request --scope "sr:us:mandate:gate:lower_impact?impact=<class>&work_ref=linear:<KEY>" --wait`,
then `eris gate record <gate> --issue <KEY> --verdict PASS --artifact <artifact> --impact <class> --mandate <handle>`),
or before prose cutover pass `--authorized "<name> asked: <request>"`. Only a build that supplies
`changeImpact` computes a floor ([GATE.md](GATE.md#a-distributions-gate)). Exit 3.

### gate-burden-unreadable

The `--burden` rubric cannot be read, is not YAML, or is not a `surfaces:` map of surface to a
non-empty list of evidence kinds (`text`, `log`, `test-run`, `e2e`, `screenshot`, `video`). Exit 3.

### gate-burden-unresolved

`eris gate check --burden` could not say which surfaces the change crosses: the directory is not in a
git checkout, `--base` names no commit, shares no history with HEAD or has
[several merge-bases](GATE.md#several-merge-bases) with it, git could not list the changes, the checkout has no root manifest, the root opts nothing into discovery
(`discover.language` + `discover.paths`) or its discover block cannot be read, or the estate has leaf
`eris.yaml` files under the root (this build resolves surfaces from the root's claims only, so a
leaf's narrower claim could own a changed path). Exit 3.

### gate-frontend-unresolved

`eris gate check` could not say whether the change touches a frontend root, which decides whether the
floor's `e2e` row needs a browser run: the root manifest cannot be read or is not YAML,
`repo.frontend_roots` is not a list of repo-relative directories, git could not list the changes, or
roots are listed and the base (`--base`, the PR's base under `gate ci`, else `origin/main`) names no
commit sharing history with HEAD, or has [several merge-bases](GATE.md#several-merge-bases) with it. Fetch the base
branch, merge it, or fix the list. Exit 3.

### gate-ladder-invalid

The door-class ladder `eris gate check` reads (`--ladder`, or the build's) cannot be read, is not
YAML, or does not decode: `classes:` maps door classes (`all`, `U0`-`U3`, `U<n>:<crossing>`) to a rung,
and no U3 class sits above the human-after rung. Fix the file, or move it aside to read every class at
its default rung (U0/U1 auto, U2/U3 human-after). Exit 3.

### gate-ci-event-invalid

`eris gate ci` could not read a `pull_request` event: no `--event` and no `GITHUB_EVENT_PATH`, the
file is unreadable or not JSON, or it lacks `pull_request.title`, `.head.ref`, `.head.sha`,
`.base.sha` or `.user.login` (each sha a full 40-hex commit). It fails closed: nothing is fetched. Run
it from a workflow triggered by `pull_request`, with `--event "$GITHUB_EVENT_PATH"`
([GATE.md](GATE.md#ci)). Exit 3.

### gate-issue-missing

`eris gate ci` found no issue key on the pull request: none in the head ref (`<you>/<key>-...`) and
none in the title, the author is not on the org's `settings.ci.bot_allowlist`, and the org's
`settings.ci.untracked_prs` is `block`. Put the key in the PR title (`ABC-123: ...`) or the branch
name; a title edit re-runs the check when the workflow triggers on `edited`. An org that accepts
untracked PRs sets `untracked_prs` to `warn` or `allow` in its Gates settings
([GATE.md](GATE.md#ci)). Exit 3.

### gate-ci-bot-surface

`eris gate ci` ran the surfaces and monotone legs for an untracked pull request (no issue key, and an allowlisted
bot author or `untracked_prs: warn|allow`), and the PR's merge-base diff changes a path on a
registered surface, at the fork's, base tip's, or head's registry, the registry itself, or reaches/alters an
external door linked (`entrypoints:`) by the base-tip registry; the
`@surface-path`, `@reach`, and `@entrypoint-changed` rows name each. A surface change needs an issue so the ticketed legs (profile,
monotone, unlock) judge it: put the issue key in the PR title or branch ([GATE.md](GATE.md#ci)).
Exit 3.

### gate-ci-write-refused

`eris gate ci`'s gateway client refused a request that is not a `GET` before it left the process:
the check reads the gateway and writes nothing, and every call it makes goes through one GET-only
fetch. It means a leg tried to write, and it is reported in place of any failure the client made of
the refused request. Nothing was sent. Report it with the command's output ([GATE.md](GATE.md#ci)).
Exit 3.

### gate-monotone-wider

`eris gate ci`'s monotone leg found that the `.claude/surfaces.yml` diff, a surface vocabulary, a
registered review skill or a ratchet file the root manifest declares widens the surface bar on at
least one dimension; the `@monotone` rows name
each. The issue's latest `surface-widen` receipt is missing, does not pass, carries no human
`--authorized` grant (a `doctrine:` grant never approves a widening), or its artifact lacks one of the
wider rows. Tighten instead, or have a human approve the widening: save the `@monotone` rows the run
printed (without the `@monotone` prefix) to a file, commit and push it, record
`eris gate record surface-widen --issue <KEY> --verdict PASS --artifact <that file> --authorized
"<name> asked: <request>"`, and re-run the check ([GATE.md](GATE.md#ci)). Exit 3.

### gate-monotone-unresolved

`eris gate ci`'s monotone leg could not read the two sides: the directory is not in a git checkout,
the event's base sha names no commit here or shares no history with `HEAD`, or git could not list the
changes or read a file at the merge-base. Check out the PR with `fetch-depth: 0`. It is also raised when the
base and head have [several merge-bases](GATE.md#several-merge-bases): merge the base into the branch. Exit 3.

### gate-ratchet-invalid

`eris gate ci`'s monotone leg could not read a ratchet as declared, so it fails closed rather than read
it as unchanged: the root manifest on one side is not YAML or is a symlink; its `ratchets:` is not a
list of unique repo-relative file paths (no absolute path, `.` or `..` segment); a declared file is not
JSON or is a symlink; or a file declared on both sides exists on neither. The failure names the file
and the side (`merge-base` or `working tree`). Fix the file, or list only existing files under
`ratchets:` ([GATE.md](GATE.md#ratchets)). Exit 3.

### gate-unlock-human

`eris gate ci`'s unlock leg did not unlock the merge, and no human signed it. The failure names every
reason: the hosted posture holds two-way merges (`signoff.two-way: human`) or does not set
`signoff.unlock: on` for a one-way merge; a bar gate is missing, failing or not bound to the PR head
(`stale-head`, including a review naming no commit, which is not re-dispatched), names other surfaces only
with no [earlier review standing](GATE.md#re-reviewing-only-what-changed) for this one, nor, when it is only reached,
[reviews of every changed file behind its doors](GATE.md#a-reached-surface-whose-files-are-all-reviewed) (`wrong-surface`), or its qualifier is
not met (`no-report`, `not-clean`; a review gate, one with `review` as a kebab segment, reads `no-report` without a `review-report@1` even unqualified) or is one this build does not judge (`unjudged`); the surface does
not list `merge` under `one_way_unlock`; it is not on the base registry yet; its ledger has no fresh
passing `audit-surfaces` baseline, the change budget since it is spent, or no `unlocked-merge`
announcement names this head; the surface is locked; another open pull request owns commits in the diff
(an `@contains` row), or which ones do is not known
([GATE.md](GATE.md#other-open-pull-requests-in-the-diff)); or the diff touches a governance file (the
registry, a registered vocabulary or review skill) without committed `HEAD` being strictly tighter
with no uncommitted governance edits (any `wider` row across every scope, zero `tighter` governance
rows on `surface`, `vocabulary`, or `review-skill`, a `review-skill` `entry` registration, a newly
added surface configuring `one_way_unlock`, `ledger`, or looser-than-default thresholds, a
zero-class/non-class new vocabulary or checklist, or an unsafe added path glob: kept human-signed,
with each `@monotone` row named, and a wider row no human `surface-widen` receipt covers named
again; strictly-tighter governance diffs print `@governance` and `@monotone` without forcing human
sign-off on their own while still honouring surface locks, `signoff.two-way: human`, readable
doctrine, and hard rules). A `door-signoff` on the issue that
does not hold is named too: `stale-head` (recorded before a later code push, before a merge or registry
edit of the base that [it does not survive](GATE.md#merges-of-the-base), on a commit that is not
its ancestor, or over a file artifact), `wrong-action` (no `door: merge` evidence line),
`prose-grant-retired` (un-stamped prose created at or after `prose_cutover_at`),
`mandate-scope-mismatch` (a v3 stamp whose scope does not match `door:signoff` for the action and
issue), or no human grant. When a merge falls back to `one-way` because `define-future` is stale or
failing, or because `user-impact` is stale or unclassified, the error explains the fallback and emits a
remediation command to re-record that receipt if the change is two-way. When `adversarial-review` has
no receipt bound to the head on a one-way merge, stdout prints a `@dispatch` row with the loop launch
command. The `fix:` lines name the exact human `door-signoff` command for the issue (at the PR head,
over a note or plan committed and pushed on the PR branch; when Mandate or prose cutover is active or a
prior `door-signoff` reads `prose-grant-retired`, both
`eris mandate request --scope "sr:us:mandate:door:signoff?door=<action>&work_ref=linear:<KEY>" --wait` and
`eris gate record door-signoff --issue <KEY> --verdict PASS --artifact <committed-note-on-pr-branch> --evidence "door: <action>" --mandate <handle>`,
or `--authorized "<name> asked: <request>"` before cutover), any two-way door fallback
remediation, and only the close steps that apply to the failing reasons ([GATE.md](GATE.md#ci)). Exit 3.

### gate-unlock-unresolved

`eris gate ci` could not read the change: the directory is not in a git checkout, the event's base
names no commit or shares no history with `HEAD`, the event's head sha is neither `HEAD` nor the PR
parent (`HEAD^2`) of a two-parent merge onto the base tip whose tree is their clean merge, the base
and head share no merge-base, or git could not list the changed paths or read the registry at a
commit. Check out the PR with `fetch-depth: 0` ([GATE.md](GATE.md#ci)). Exit 3.

`gate ci` and `check --unlock` raise it too when the base and head have
[several merge-bases](GATE.md#several-merge-bases). Merge the base into the branch and re-run. Exit 3.

`check --unlock` also raises it when `--pr <N>` cannot be resolved against the checkout's hosted
`origin` via `gh`, when `--head-sha` disagrees with PR `#<N>`'s head, or when `HEAD` is neither the PR
head nor a clean two-parent merge onto `--base`. Run from the PR's worktree or check out the PR head
(`gh pr checkout <N>`). Exit 3.

`check --unlock merge` raises it too when the merge-base registry links external doors
(`entrypoints:`) and the build supplies no door reader (`GateDefaults.changeImpact`) or reports a linked door twice, or a link names
a door neither side of the change declares. A link nobody can check is never read as no link: fix
the link, or run the build that reads the estate's doors
([GATE.md](GATE.md#doors-a-surface-links-entrypoints)). Exit 3.

`--pr <N>` raises it when `gh` cannot read that pull request, when its head is not the one checked out, or, on a merge, when
`--base` does not leave the branch it targets where the head does: pass `--base origin/<branch>`, or fetch that branch. Exit 3.

### gate-linear-review-gh

`eris gate linear-review` could not read the pull request or its comments through `gh`, `gh` named
no 40-hex head, the comment listing was not the JSON it asked for, the PR is not open when a review
would be requested, or git could not name the checkout's git dir for the summary. Check
`gh auth status`, the PR number and `--repo` ([GATE.md](GATE.md#linear-review)). Exit 3.

### gate-linear-review-stopped

The latest Linear Review comment on the pull request says the review was stopped
(`review-stopped.svg`). The verb does not buy another run on its own: a human comments
`@linear review` on the PR, then re-runs the command, which waits for that run. Exit 3.

### gate-linear-review-credits

The Linear Review comment says the workspace is out of review credits. Top up the credits, comment
`@linear review` on the PR, then re-run. Exit 3.

### gate-linear-review-unknown

A Linear Review comment on the pull request could not be read: its `linear:sourceMetadata` payload is
not valid base64 or JSON, names an unknown `version` or a malformed head, its visible open count
disagrees with the findings it lists, or it matches no known state. Nothing is recorded, since an
unread review is never a pass. Exit 3.

### gate-linear-review-pending

`--no-wait` read the pull request once and its Linear Review of the head had not completed. Re-run
without `--no-wait`, or later. Exit 3.

### gate-linear-review-timeout

The Linear Review of the head did not complete within `--timeout`. Re-run later: the run waits on the
same request and never posts a second `@linear review` for the head. Exit 3.

### gate-linear-review-head-moved

The pull request's head moved while its review was pending, so the review in flight is of a stale
head. Re-run at the new head. Exit 3.

### gate-parity-diff

`eris gate parity --mode identical` found one or more deterministic differences between `--old` and
`--new` across the corpus. If `--out` was given, the diff report was still written there for
inspection. Fix the replacement so both outputs match, pass `--normalize <cmd>` for non-semantic
differences (such as timestamps), or switch to `--mode redesign` and cite each intentional delta
when recording the `parity` receipt ([GATE.md](GATE.md#parity)). Exit 3.

### gate-parity-runner-failed

`--old`, `--new`, or `--normalize` failed during `eris gate parity`: non-zero exit status, killed by
a signal, exceeded `--timeout`, or failed to spawn. The check fails closed rather than comparing
empty stdout from failing commands. Verify each command exits 0 on every corpus record and re-run.
Exit 3.

### gate-parity-corpus-invalid

The `--corpus` file handed to `eris gate parity` held zero non-empty records. An empty corpus proves
nothing and fails closed. Provide at least one JSON value or non-empty line in the corpus file and
re-run. Exit 3.

### gate-parity-empty-output

`--old`, `--new`, or `--normalize` on one of them, printed nothing on every corpus record during
`eris gate parity`, so a match would show nothing. No artifact was written. Run the named command by
hand on one record and make it print what its consumers see. Where silence is the expected result, add
a record that prints, or have the command print a marker. Exit 3.

### gate-parity-output-unwritable

`eris gate parity --out <path>` could not create or write the markdown artifact file. Pass a writable
path to `--out` and re-run. Exit 3.

### doctrine-usage

`eris doctrine effect` read stdin that is not one JSON object of the shape
`{"contract": "policy"|"surfaces", "before": <value|null>, "after": <value|null>}`, or could not read
stdin at all. Pipe the object in ([DOCTRINE.md](DOCTRINE.md#effect)). Exit 2.

### doctrine-file-missing

A doctrine verb needs a doctrine file and has none: `eris doctrine check` was given no `--file`,
the build names no default doctrine file and no org policy is pulled, or the file it names cannot be
read. Pass `--file <path>`, or run `eris login`, then `eris doctrine pull`. From `eris doctrine path`: no signed-in org resolves for the directory, or nothing
is pulled for it; run `eris login`, then `eris doctrine pull`. `eris doctrine gates` with no doctrine file is not a failure: it prints nothing,
since no posture then skips or defers a gate. Exit 3.

### doctrine-policy-invalid

A doctrine file does not parse as a doctrine, or a posture's `policy:` block breaks the contract:
an unknown value, a `policy:` outside a ```` ```yaml ```` fence, more than one `policy:` block in a
section, an `active:` that names no section, or a value that lowers the floor (a U2/U3
requirement list without its floor, `final-gates` or `user-impact` set `off`, a `lifts` class
other than U0/U1, a U3 ceiling above its cap, a `signoff.waive` key). `eris doctrine check` prints one
`<file>:<line>: <message>` line per problem on stderr before the block and no payload on stdout;
`eris doctrine gates`, `eris gate check` (including `--unlock` and non-profile checks), and `eris gate ci`
name the first. From `eris doctrine effect`, a `before` or `after` value
that does not decode as a `policy:` block. Fix each line named; the floor is
[DOCTRINE.md](DOCTRINE.md#the-floor). Exit 3, never a default posture in its place.

### gate-profile-unreadable

The `--profiles` file (or the build's default profiles file) cannot be read, is not YAML, or is
not a map of kebab-case profile names to a non-empty list of kebab-case gate names, or to
`{ require: [...], forbid: [...] }` with no gate in both lists. Exit 3.

### gate-surfaces-invalid

`eris doctrine effect` with `"contract": "surfaces"` was given a `before` or `after` value that
does not decode as a `.claude/surfaces.yml`: a missing or empty `surfaces:` map, a surface name
that is not kebab-case, an unknown key at any level, a malformed `audit_ttl`, `change_budget`,
`ledger` or unlock gate, an `entrypoints` id that is not `srn:entrypoint:<host>/<door>` or is repeated, or two surfaces sharing a ledger or a linked door. The block names the side and the first
problem. From `eris gate ci`, the registry (`--registry`, default `.claude/surfaces.yml`) at the
merge-base, the head or in the working tree is one of those, is not valid YAML, holds more than one
document, an anchor, alias or merge key, or is a symlink; the block names the side and each line.
Exit 3.

### gate-policy-invalid

`eris gate check --unlock merge` (or `eris gate ci`'s unlock leg) found a repository-root `gates.yaml`
at the merge-base, `HEAD`, or in the working tree that could not be read or did not decode strictly as
`gates-policy@2`: a symlink, gitlink/submodule, non-regular file, unreadable permissions, invalid YAML,
duplicate keys, multiple documents, anchors, aliases, merge keys, wrong or missing `schema: gates-policy@2`,
missing `rules:`, duplicate or malformed rule IDs, unknown `when:` or receipt requirement keys, raw
`token` fields, unsafe path globs, or malformed `receipt:<gate>` entries. The check fails closed rather
than treating the policy as absent. Fix `gates.yaml` and re-run. Exit 3.

### surface-lock-unauthorized

`eris surface lock` or `unlock` was given no `--authorized` grant (and for `unlock`, no `--mandate`),
a grant that is not a human one (`doctrine:<posture>` never signs), or a prose `unlock` on an org
where Mandate is active or past `prose_cutover_at` (or where server time cannot be verified against
`prose_cutover_at`). A lock is a human write (`--authorized 'Dan asked: <request>'`); lifting a lock
takes a direct-root passkey mandate (`--mandate <handle>`) or, before cutover when Mandate is
inactive, a human `--authorized` grant. Nothing was sent. Exit 3.

### mandate-agent-root

`eris gate skip --mandate` (or `ERIS_MANDATE`): the gate receipt store refused the mandate use with
`agent_root` (403): the mandate's root was not signed by a member's passkey, so no agent-minted
chain can cover a skip. No receipt was stored. Exit status 3. Fix: ask the mandate's holder for a
handle that covers this act from this session, or record the skip with `--authorized`. The handle is
never printed. See [GATE.md](GATE.md#skip).

### mandate-widened

`eris gate skip --mandate` (or `ERIS_MANDATE`): the gate receipt store refused the mandate use with
`widened` (403): the child mandate asks for more than its parent holds. No receipt was stored. Exit
status 3. Fix: ask the mandate's holder for a handle that covers this act from this session, or
record the skip with `--authorized`. The handle is never printed. See [GATE.md](GATE.md#skip).

### mandate-out-of-path

`eris gate skip --mandate` (or `ERIS_MANDATE`): the gate receipt store refused the mandate use with
`mandate_out_of_path` (403): the handle is bound to another session. A mandate is held by the
session that first used it; a second session cannot present it. No receipt was stored. Exit status
3. Fix: ask the mandate's holder for a handle that covers this act from this session, or record the
skip with `--authorized`. The handle is never printed. See [GATE.md](GATE.md#skip).

### mandate-expired

`eris gate skip --mandate` (or `ERIS_MANDATE`): the gate receipt store refused the mandate use with
`expired` (403): the mandate, or one of its ancestors, is past its expiry. No receipt was stored.
Exit status 3. Fix: ask the mandate's holder for a handle that covers this act from this session, or
record the skip with `--authorized`. The handle is never printed. See [GATE.md](GATE.md#skip).

### mandate-not-covered

`eris gate skip --mandate`, `eris gate record --mandate`, or `eris surface unlock --mandate` (or
`ERIS_MANDATE`): the gate receipt store refused the mandate use with `not_covered` (403): no scope
on the mandate covers `gate:skip` for this gate and issue, a direct-root `door:signoff` for this
door, `surface:unlock` for this surface and ledger, or `review:endorse` for this finding (delegated
children and role mandates cover none of those direct-root verbs), or a `gate:lower_impact` that
names exactly this class. No receipt was stored. Exit status 3. Fix: ask the mandate's holder for a
handle that covers this act from this session, or (before cutover) record with `--authorized`. The
handle is never printed. See [GATE.md](GATE.md#skip).

### mandate-exhausted

`eris gate skip --mandate` (or `ERIS_MANDATE`): the gate receipt store refused the mandate use with
`exhausted` (403): the chain has no uses left (a child draws down its parent's budget). No receipt
was stored. Exit status 3. Fix: ask the mandate's holder for a handle that covers this act from this
session, or record the skip with `--authorized`. The handle is never printed. See
[GATE.md](GATE.md#skip).

### mandate-unknown-mandate

`eris gate skip --mandate` (or `ERIS_MANDATE`): the gate receipt store refused the mandate use with
`unknown_mandate` (404): no mandate matches the handle (a mistyped handle, or one minted in another
environment). No receipt was stored. Exit status 3. Fix: ask the mandate's holder for a handle that
covers this act from this session, or record the skip with `--authorized`. The handle is never
printed. See [GATE.md](GATE.md#skip). `eris mandate inspect` and `revoke` also raise it for an id this
login may not see: the service answers an unknown id and a hidden one alike.

### mandate-revoked

`eris gate skip --mandate` (or `ERIS_MANDATE`): the gate receipt store refused the mandate use with
`revoked` (401): the mandate or an ancestor was revoked. No receipt was stored. Exit status 3. Fix:
ask the mandate's holder for a handle that covers this act from this session, or record the skip with
`--authorized`. The handle is never printed. See [GATE.md](GATE.md#skip).

### mandate-org-mismatch

`eris gate skip --mandate` (or `ERIS_MANDATE`): the gate receipt store refused the mandate use with
`org_mismatch` (401): the handle routes to another org than the one `eris login` acts as. No receipt
was stored. Exit status 3. Fix: ask the mandate's holder for a handle that covers this act from this
session, or record the skip with `--authorized`. The handle is never printed. See
[GATE.md](GATE.md#skip).

### mandate-session-required

`eris gate skip --mandate`, `eris gate record --mandate`, or `eris surface unlock --mandate` (or
`ERIS_MANDATE`): the receipt's actor is not a valid `session:<id>` (non-empty alphanumeric suffix,
never punctuation-only, `subagent:`, or bearer-prefixed); a mandate is presented from a session
(refused locally before sending, or by the store with `422 mandate_session_required`). No receipt
was stored. Exit status 3. Fix: run the command from the agent session that holds the mandate (or
pass `--actor session:<id>`), or record with `--authorized`. The handle is never printed. See
[GATE.md](GATE.md#skip).

### mandate-act-unsupported

`eris gate skip --mandate`, `eris gate record --mandate`, or `eris surface unlock --mandate` (or
`ERIS_MANDATE`): the receipt names no single act a mandate covers. It is not a skip, a `door-signoff`
naming exactly one door, a `remediate`, `surface-widen` or `bleed-reducing` pass, a stale review
accepted by its `door: review-stale:<gate>` line, a `surface-lock` lift (`surface:unlock`) whose
surface and ledger form a valid mandate scope, or a record that lowers the class with `--impact`, and
it is no valid `review:endorse` (which requires a passing `PASS`/`AMENDED` receipt with
`--review-report` carrying 0 open blocking/major findings, exactly 1 refuted blocking/major finding,
and a valid finding/issue scope; refused locally before sending, or by the store with `422
mandate_act_unsupported`). No receipt was stored. Exit status 3. Fix: check the gate, surface, issue,
verdict, and review report, or record without `--mandate`. The handle is never printed. See
[GATE.md](GATE.md#skip).

### mandate-handle-in-receipt

`eris gate skip --mandate` (or `ERIS_MANDATE`): the gate receipt store refused the mandate use with
`handle_in_receipt` (422): a handle-shaped string sits in the receipt or its prose; the store never
stores one. No receipt was stored. Exit status 3. Fix: remove the handle from the reason, artifact,
or grant text, or record the skip with `--authorized`. The handle is never printed. See
[GATE.md](GATE.md#skip).

### mandate-client-supplied

`eris gate skip --mandate` (or `ERIS_MANDATE`): the gate receipt store refused the mandate use with
`mandate_client_supplied` (422): the receipt carries its own `mandate` block; only the store stamps
one. No receipt was stored. Exit status 3. Fix: ask the mandate's holder for a handle that covers
this act from this session, or record the skip with `--authorized`. The handle is never printed. See
[GATE.md](GATE.md#skip).

### mandate-unavailable

`eris gate skip --mandate` (or `ERIS_MANDATE`): the gate receipt store refused the mandate use with
`mandate_unavailable` (503): the store could not reach the mandate service or read its answer, so it
stamped and stored nothing. Re-run: the same comment id spends no second use. No receipt was stored.
Exit status 3. Fix: re-run once the mandate service answers, or record the skip with `--authorized`.
The handle is never printed. See [GATE.md](GATE.md#skip).

### mandate-not-stamped

`eris gate skip --mandate`, `eris gate record --mandate`, or `eris surface unlock --mandate`: the
store answered with the hash of the unstamped `gate-receipt@v2` eris sent (or no hash), so it kept
the receipt without a mandate stamp: a gateway that predates Receipt v3 ignores `mandate_handle`.
The mandate granted nothing. On `skip` with no `--authorized` beside it, `eris gate check` reads it
`unauthorized-skip` (with `--authorized`, `check` judges it by that prose grant alone). On `record
--review-report`, `check` judges the review report without a mandate endorsement; on `surface unlock --mandate`,
`receipt.authorized` is omitted (any `--authorized` flag rides as non-authoritative evidence context) so an
unstamped reply never lifts the lock; on any other record it judges the receipt by its `--authorized` grant,
or by none. Exit status 3.
Fix: record with `--authorized` (for skips), or re-run once the gateway stamps mandates.

### mandate-handle-malformed

`eris gate skip --mandate`, `eris gate record --mandate`, or `eris surface unlock --mandate` (or
`ERIS_MANDATE`): the handle is not `mnd_<org ULID>_<43 base64url>`. Nothing was sent, and the handle
is never printed. Exit status 3. Fix: pass the handle the mandate's holder gave you, unchanged, in
`--mandate` or `ERIS_MANDATE`.

### ask-budget-exceeded

The asking session already holds its budget of open asks (`policy.ask.session_budget`
in the org's pulled `doctrine.md`, default 5, max 20), so the service
refused the create (409 `ask_budget_exceeded`). The `ERROR` line lists each open
ask as `<id> <issue> <question>`. Exit status 3. Fix: wait for an open ask to be
answered (`eris ask list --open`), withdraw a superseded ask (`eris ask withdraw <id>`),
or batch related questions before asking another.

### ask-closed

The ask is no longer open. From `eris ask wait`: it was withdrawn
before anyone answered, so there is no answer to return. From `eris ask
withdraw`: it was already answered or withdrawn (409); an answer
stands. Exit status 3. Fix: read the record with `eris ask list --issue <KEY>`;
raise a new ask if the question still stands.

### ask-held

The operator rejected the options and held the ask. `eris ask wait` prints the hold
reason, if any, on stdout. Exit status 4. Fix: save your work and stop; read the record with
`eris ask show <id>`. A person releases the hold with `eris ask withdraw <id> --note <direction>`.
A held ask also fails `eris gate check`'s terminal gate (`@asks held`) until it is withdrawn.

### ask-human-required

`eris ask withdraw` on a one-way ask from a service token: the service lets only a
person (a `user` principal) withdraw, or answer, a one-way ask (403
`human_required`). Nothing changed. Exit status 3. Fix: leave the
ask for the operator, or have a person signed in with `eris login` withdraw it.

### ask-not-found

The asks API holds no ask with that id for your org (404). Exit status 3. Fix:
use the id `eris ask` printed, or find it with `eris ask list --issue <KEY>`.

### ask-usage

`eris ask` refused its arguments before any request: a blank question, an
`--issue` that is not a Linear key, a single `--option` (an ask has none, for
free text, or at least two), an option id that is not lowercase letters, digits,
`-` or `_` (at most 40) or a label that is not one line, two options with one id,
a `--recommend` that is not one of the option ids, a `--door` other than
`one-way` or `two-way`, a `--pr` that is not a positive integer, a `wait` or
`withdraw` with no id, or a `wait --timeout` that is not `<n>s`, `<n>m` or `<n>h`.
The block's `what` names the argument and what it expected. The refusal comes
from decoding the arguments, before the login is read or anything is sent. Exit
status 2. Fix: `eris ask --help` documents every flag (docs/ASK.md).

### ask-wait-timeout

`eris ask wait --timeout` elapsed while the ask was still open. The ask stays
open and can still be answered; nothing was changed. Exit status 124. Fix: wait
again (`eris ask wait <id>`), or withdraw it (`eris ask withdraw <id>`).

### bus-already-running

Another `eris bus run` holds `bus.lock` in the bus directory (`$ERIS_BUS_DIR`,
else `~/.eris`; the lock is stale only when its holder PID is dead). The daemon
API returns it to its caller. `eris bus run` itself never exits with it: it names the
running daemon on stderr and exits 0. Nothing was changed: the running one keeps
its socket and its hub connection. Fix: use the running one (`eris bus status`),
or replace it with this eris: `eris bus run --replace --detach`.

### bus-bad-pattern

The daemon refused the pattern: it is neither a bus subject
(`linear:issue:ABC-1`, `linear:document:<slug>`, `logfire:project:<slug>`) nor a
`gh:`, `linear:` or `logfire:` prefix ending in its only `*`
(`linear:issue:*`, `linear:document:*`, `logfire:alert:*`). `*` alone and `g*` are refused. Exit status 3. Fix: pass a
subject or a glob ([BUS.md](BUS.md#patterns)).

### bus-channel-unbound

`eris bus pending --channel-session <id>`, `eris bus pause` or `eris bus ack c<seq>` named a
session the bus daemon holds no channel binding for: it was never bound, or its
binding expired 24 h after its last `eris bus bind`. Exit status 3.
Fix: bind it with `eris bus bind --channel-session <id>` (a prompt hook can run it
on every prompt), then retry.

### bus-channels-disabled

`eris bus send` got HTTP 404 from the gateway's publish route: fleet channels are
not enabled for the org, or the gateway has no bus bound. Nothing was published.
Exit status 3. Fix: ask the org admin to enable bus channels for the org.

### bus-direct-env-invalid

`ERIS_BUS_DIRECT` is set to something other than `1` or `0`. Nothing was opened.
Exit status 3. Fix: set `ERIS_BUS_DIRECT=1` to connect straight to the gateway with a
lease, or `0` (or unset it) to use the local bus daemon.

### bus-direct-mode

`ERIS_BUS_DIRECT=1` connects straight to the gateway with a lease and runs no local
bus daemon, and the command you ran talks to one (`subscribe`, `unwatch`, `ack`,
`pending`, `run --detach`). No daemon was started. Exit status 3. Fix: unset
`ERIS_BUS_DIRECT` to use the local daemon, or use a command that speaks the direct
transport.

### bus-direct-url-required

`ERIS_BUS_LEASE` is set but `ERIS_BUS_URL` is missing, or it is not an https URL
(http is allowed only on `localhost`, `127.0.0.1` or `[::1]`). The lease goes only to
the host that URL names, never to a default host, so nothing was sent. Exit status 3.
Fix: set `ERIS_BUS_URL` to the gateway's https URL the lease was minted against.

### bus-handover-failed

`eris bus run --replace` could not get the running daemon to let go of the bus
directory, for one of two reasons:

- it still held `bus.lock` 10 s after the `handover` request or after SIGTERM,
  for example a daemon that holds the lock with nothing listening on its socket,
  which is never signalled;
- the lock names a PID whose command line is not an `eris bus run`, so nothing
  was signalled.

Exit status 3. Fix: if the PID named in the message is the bus daemon, stop it
yourself (`kill <pid>`), then run `eris bus run --detach`.

### bus-hub-unreachable

`eris bus pull`, `eris bus machines`, `eris bus recent`, `eris bus unsubscribe`, `eris bus lease`, `eris bus lease revoke` or `eris bus send` could not finish a call to the hub: the connection did not open
(or the gateway answered with a status this verb has no fix for: for `eris bus pull`
anything other than 401, 402, 403 or 404, for `eris bus machines`, `eris bus recent` and `eris bus unsubscribe` anything other than 401, 402 or 403,
such as a 404, a 429 or a 5xx), the hub sent nothing for 10 s, it closed the socket before the replay
ended, another `eris bus pull` on this host took over the connection, or it
sent a replay page this eris cannot use. The pull tries once and retries
nothing. Exit status 3 (1 for `eris bus send`, for anything but 400, 401, 402,
403, 404, 413 or 429; the publish may or may not have been taken). Fix: re-run
in a moment (`eris bus send` with the same `--id`, which the hub delivers once). The daemon and the other bus
verbs are unaffected; if it persists, check the gateway's status.

### bus-lease-forbidden

`eris bus lease` called the gateway's lease route and was refused with HTTP 402 or
403: the login has no `bus` write scope or entitlement, or it is a service token (a
lease is minted by a member). Nothing was minted. Exit status 3. Fix: sign in as a
member of an org entitled to the bus (`eris login`), or ask the org admin to grant it.

### bus-lease-invalid

A direct-mode command found no usable `ERIS_BUS_LEASE`: it is unset, or it is not an
`obl_<org>_<secret>` lease. Nothing was sent. Exit status 3. Fix: mint one with
`eris bus lease --subscribe <pattern>` and export it as `ERIS_BUS_LEASE`.

### bus-lease-not-found

`eris bus lease revoke` called the gateway's lease route and got HTTP 404: no
lease with that id is yours to revoke. It does not exist, it has already ended,
or another member minted it and the login is not an org admin. Nothing was
revoked. Exit status 3. Fix: check the id against the one `eris bus lease`
printed on stderr when it minted the lease (the id, never the `obl_` secret); an
org admin may revoke any lease.

### bus-lease-revoke-forbidden

`eris bus lease revoke` called the gateway's lease route and was refused with
HTTP 402 or 403: the login has no `bus` write scope or entitlement, or the token
is a service token (a revoke is a member's action). Nothing was revoked. Exit
status 3. Fix: sign in as a member of an org entitled to the bus (`eris login`).

### bus-lease-unavailable

`eris bus lease` called the gateway's lease route and got HTTP 404: fleet channels
are not enabled for the org, or the gateway has no bus bound. Nothing was minted.
Exit status 3. Fix: ask the org admin to enable bus channels for the org.

### bus-limit

A bound was reached: the daemon holds as many sessions as it may (64 unless
`eris bus run --max-sessions` set another number), or the session holds 32
patterns. Nothing was added. Exit status 3. Fix, for sessions: close the ones you
no longer need, or raise the limit with `eris bus run --max-sessions <n> --detach`
(at most 256). For patterns: drop finished ones with `eris bus unwatch
<subject|glob>...` (or `--all`), or use a broader glob in place of several.

### bus-lock-failed

`eris bus run` could not create `~/.eris` or `~/.eris/bus.lock`: `~/.eris` is a
file, or is not a directory you own and can write, or `$HOME` is not writable. Nothing was started. Exit status 3. Fix: check it with
`ls -ld ~/.eris`, make it writable by you, and run `eris bus run` again.

### bus-no-session

No session is attached under `--session`'s PID, or under any PID in the
caller's process ancestry, with the caller's session key (`--session-key`, or
none). A session is a connection on `bus.sock` that sent `attach` and stays open.
The Claude Code shim attaches keyless under its parent PID. A multi-session host
(`opencode serve`) attaches each session under its own key, and only that key
finds it. Exit status 3. Fix: run the command from inside the session, or pass
`--session <pid>` (and `--session-key <key>` for a keyed session) for an attached
session.

### bus-not-running

Nothing answered on the bus directory's `bus.sock`: no daemon listens there, it
did not answer within 5 s, or it closed the connection first. `eris bus status`
reports this, because it never starts a daemon. `subscribe`, `ack`, `pending`
and `channel` start one themselves, so they report it only when a daemon they
found went away between the check and the request. Nothing was registered. Exit
status 3. Fix: start the daemon, `eris bus run --detach`.

### bus-protocol

The running `eris bus run` and this eris disagree on the `bus.sock` protocol:
the daemon answered with a line this eris cannot read, answered a different
operation, or refused the request line. Usually a daemon started from an older
or newer eris, including one from before `eris bus status` existed. Exit status
3. Fix: replace the running daemon with this eris, `eris bus run --replace
--detach`.

### bus-pull-forbidden

`eris bus pull` connected to the gateway's bus route and was refused with HTTP
402, 403 or 404: the login has no `bus` read scope or entitlement, the token is
a service token (the bus serves members), or the gateway has no bus bound for
the org. Nothing was read. Exit status 3. Fix: sign in as a member of an org
entitled to the bus (`eris login`), or ask the org admin to grant it.

### bus-read-forbidden

`eris bus machines` or `eris bus recent` called the gateway and was refused with HTTP 402
or 403: the login has no `bus` read scope or entitlement, or it is a service token (the bus
serves members). Nothing is printed. Exit status 3. Fix: sign in as a member of an org
entitled to the bus (`eris login`), or ask the org admin to grant it.

### bus-send-forbidden

`eris bus send` was refused by the gateway with HTTP 402 or 403: the login may not
publish to that subject (`scope_denied`), may not wake the recipient or invite its
reply (`wake_forbidden`), or is not a member of an org entitled to the bus
(`member_required`, or a service token). Nothing was published. Exit status 3.
Fix: send to a subject your login may reach, or ask the org admin for the bus
write grant.

### bus-send-invalid

`eris bus send` or `eris bus duck` built a message that is not a valid `bus-channel@1` message: no
`--to`, a `--to` that is not a channel subject, a `--kind` or `--delivery` outside
the listed values (`duck.context` only as `context`), a malformed `--reply-to` or
`--id`, or a body that is empty, over 2048 UTF-8 bytes or holds a control
character; or the hub refused the message with HTTP 400 or 413 (over the org's
message size limit). Nothing was published. Exit status 2. Fix: correct the flags
or the body; see `eris bus send --help`.

### bus-send-rate-limited

`eris bus send` was refused with HTTP 429: this sender passed the org's channel
publish rate (`dials_bus.publish_rate_per_min`). The message names the wait the
hub sent in `Retry-After`. Nothing was published. Exit status 1. Fix: wait that
long and send again with the same `--id`, which the hub delivers once.

### bus-send-secret

`eris bus send` found a credential prefix (`ghp_`, `github_pat_`, `sk_`, `sib_`,
`sibdc_`, `oly_`, `obl_`, `lin_api_`, `mnd_`, `mct_`) in the body and refused it before reading the
login or sending anything. The message names the prefix, never the body. Exit
status 2. Fix: remove the credential from the body (the bus carries no secrets),
and rotate it if it was shared anywhere else.

### bus-socket-path

The bus socket path (`<bus directory>/bus.sock`: `$ERIS_BUS_DIR`, else
`$HOME/.eris`, for the default org, and `orgs/<org id>` under it for another
org, which adds 32 bytes) is longer than 103 bytes, the longest unix socket path
macOS accepts. The daemon refuses before it takes the lock or opens the store; a
detached start has already created the (empty) bus directory. Exit status 3.
Fix: use a shorter `HOME` or `ERIS_BUS_DIR`.

### bus-start-failed

The `eris bus run` that a bus verb started in the background exited non-zero
before it answered on `bus.sock`. Usually the store was refused
(`bus-store-version`, `bus-store-corrupt`) or the bus directory is not writable
(`bus-lock-failed`). Its own failure block is at the end of `bus.log` in the bus
directory. Exit status 3. Fix: read the end of `bus.log`, fix what it names, and
run the command again.

### bus-store-corrupt

`~/.eris/bus.sqlite` holds a `meta.machine_id` that is not a bus machine id, so
the daemon cannot tell the hub which machine it is. Nothing was connected. Exit
status 3. Fix: move `bus.sqlite` aside to start a fresh store, which mints a new
machine id; the hub starts a new machine's cursor at the head, so events the old
store had not acked are not pushed again.

### bus-store-version

`~/.eris/bus.sqlite` carries a schema version newer than this eris knows: a
newer eris wrote it. Nothing was migrated. Exit status 3. Fix: upgrade eris
(`eris update`), or move `bus.sqlite` aside to start a fresh store. A fresh
store mints a new machine id, and the hub starts a new machine's cursor at the
head, so events the old store had not acked are not pushed again.

### bus-store-unwritable

`eris bus run` could not write a pushed event to `bus.sqlite`. An event is acked
only once it is stored, so none arrive until the store takes one. The daemon stays
up and tries again, waiting longer each time up to 30 s, and goes back to normal on
its own once a write lands. `eris bus status` shows the code and since when, the
other bus verbs warn, and `bus.log` has a `bus.store_failed {seq, error, code}`
line per try. Not a failure block: those commands keep their exit status. Fix, by
code:

| Code | Fix |
|---|---|
| `SQLITE_FULL` | Free disk space on the volume that holds `bus.sqlite` |
| `SQLITE_READONLY`, `SQLITE_CANTOPEN`, `SQLITE_PERM` | Make `bus.sqlite` and its directory yours to write (`ls -l ~/.eris/bus.sqlite*`) |
| `SQLITE_BUSY`, `SQLITE_LOCKED` | Close whatever else has the file open (`lsof ~/.eris/bus.sqlite`) |
| `SQLITE_CORRUPT`, `SQLITE_NOTADB` | Stop the daemon (`kill <pid>`, the `pid` in `eris bus status`) and wait for it to exit, move `bus.sqlite`, `bus.sqlite-wal` and `bus.sqlite-shm` aside together, then run `eris bus run --detach` |
| anything else (`SQLITE_IOERR`, …) | Check the disk and the permissions |

A fresh store is a new machine to the hub, whose cursor starts at the head, so
events the old store had not acked are not pushed again. Never move the files while
a daemon runs: it still holds them open.

### bus-machine-duplicate

Another machine connects to the bus with this machine's id, usually because one was
restored from a backup of the other or cloned from its disk. The hub keeps one
socket per machine id, so each daemon replaces the other's and both miss events.
The daemon reports it after three replacements within a minute, then waits longer
between reconnects, up to 30 s. `eris bus status` shows it with since when,
`eris doctor` fails `bus.machine-id`, the other bus verbs warn, and `bus.log` has one
`bus.hub_contested` line. Not a failure block. Fix: on one of the two machines, the copy by preference, run
`eris bus run --new-machine-id --detach`. See
[Two machines, one id](BUS.md#two-machines-one-id).

### bus-hub-refused

The gateway refused `eris bus run`'s hub upgrade with a 401 or 403 (the
`eris login` token is expired or revoked, or was minted before the org's bus
entitlement and carries no bus scope: problem `code` `invalid_token`,
`scope_denied`, …). The same token would be refused again, so the daemon stops
reconnecting, stays up, and reports it: a `bus.hub_refused {status,
problem_code, fix}` line on its log, and in `eris bus status` as `hub  refused`
with a `refused  <status> <code>` row and the fix. Other refusals (402, 429,
5xx) and an unreachable host keep the capped reconnect backoff and log their
`status` and `problem_code` on `bus.connect_failed`. Not a failure block: the
daemon and `eris bus status` exit 0. Fix: re-run `eris login`, then
`eris bus run --replace` (add `--detach` to keep it in the background).

### bus-roster-unavailable

`eris bus roster` has no live roster to show: no bus daemon answers on this
directory's `bus.sock` (or it took more than 2 s, or it predates the roster op),
the daemon's hub connection is not `connected`, or the hub has sent no roster
since the daemon last connected. Nothing is printed: no answer is never an empty
roster. Exit status 1. Fix: start the daemon (`eris bus run --detach`), check its
hub link with `eris bus status`, and run `eris bus roster` again once it is
connected; replace a daemon from an older eris with `eris bus run --replace --detach`.

### bus-unknown-event

`eris bus ack` named an id the bus store does not hold (every such id is
listed; the known ids of the same call were marked), or a `c<seq>` the bound
session's channel store does not hold. The id is the event
line's `id` (the hub `seq`); the store holds only what the hub pushed to this
machine's `eris bus run`. Exit status 3. Fix: ack an id a session received.

### bus-unresponsive

A daemon holds `bus.lock` (its PID is alive) but nothing answered on `bus.sock`
before the deadline, or nothing listens there at all (`eris bus status`). It is still starting, it is wedged, or the PID was reused
by another process after the daemon died without releasing the lock. Nothing
was changed. Exit status 3. Fix: `eris bus run --replace --detach`, which asks
the holder to hand over, and stops it with SIGTERM only when its command line is
an `eris bus run`.

### bus-unsubscribe-forbidden

`eris bus unsubscribe` called the gateway's bus machines route and was refused
with HTTP 402 or 403: the login has no `bus` write scope or entitlement, the
token is a service token (the bus serves members), or the machine belongs to
another member and the login is not an org admin. Nothing was removed. Exit
status 3. Fix: sign in as a member of an org entitled to the bus (`eris login`);
removing another member's machine needs an org admin.

### bus-usage

`eris bus` refused its arguments before opening the socket: a subcommand it
does not have, no pattern, a pattern longer than 255 characters, both patterns
and `--all` (or neither) on `eris bus unwatch`, no id, an id
that is not a positive integer, a `--session` that is not a positive PID, or, for
`eris bus pull`, a `--limit` outside 1 to 200, a `--since` that is neither a seq nor a
duration, or a `--type` or `--action` the bus does not emit, or, for `eris bus recent`, a `--limit`
outside 1 to 50. The
block's `what` names the argument. Exit status 2. Fix: `eris bus --help`,
`eris bus subscribe --help`, `eris bus unwatch --help` or `eris bus ack --help` ([BUS.md](BUS.md)).

### demeter-connector-busy

The Demeter API answered `connector_busy`: an earlier secret of the connector is still being deleted. After `connectors delete` the connector is already gone and only its sealed secret is left. Exit 3.

Fix: Run the same command again in half a minute. The service also finishes the delete on its own.

### demeter-connector-test-failed

`eris demeter connectors test` ran, and one of its checks failed. The checks are on stdout; the message names the failed one and its code. Exit 3.

Fix: The `fix:` line says what to change for a known code (`wif_audience_rejected`, `wif_token_rejected`, `sa_impersonation_denied`, `connector_secret_missing`, `ssrf_blocked`, `host_not_allowed`, `egress_upstream_failed`). For any other, run the test again in a moment, then report the code.

### demeter-contract-mismatch

The Demeter API answered a 2xx whose body eris does not understand. Exit 3.

Fix: Upgrade eris, or check the deployed Demeter version against [DEMETER.md](DEMETER.md).

### demeter-entitlement-lapsed

The Demeter API answered HTTP 402: the org's `demeter` entitlement does not admit this operation (`none`: never enabled, so all calls including reads return 402; `lapsed`: previously enabled, so entitled writes return 402 while reads, `cancel`, `triggers delete` and `connect-github unbind` stay open). Exit 3.

Fix: Enable or renew the org's `demeter` entitlement. If Demeter was never enabled, every endpoint (reads included) is gated; once enabled and later lapsed, reads, `cancel`, `triggers delete` and `connect-github unbind` stay open.

### demeter-forbidden

The Demeter API answered HTTP 403 (for example `admin_required`, `human_required` or `not_run_owner`). Exit 3.

Fix: Sign in with `eris login` as a human member; GitHub, trigger, template, connector and settings verbs need the admin role.

### demeter-label-lookup

`demeter triggers create --team` or `update --team` could not read the Linear label catalog (`GET /v1/yaks/discovery`): a refusal, a failure, a redirect or an unexpected body. No trigger was written. Exit 3.

Fix: Check `eris yak discover labels --team <KEY>` (it needs an admin and the org's Eris Yaks Linear connection), or pass label ids with no `--team`.

### demeter-label-unresolved

A `--label`, `--labels-none` or `--team` value did not name exactly one label or team, or one label was in both lists. No trigger was written. Exit 3.

Fix: Run `eris yak discover labels --team <KEY>`, then pass a name that matches one label, or the label's id.

### demeter-opencode-missing

`eris demeter attach` could not start `opencode`. When it is not on `PATH`, no attach password is minted. Exit 3.

Fix: Install OpenCode V2 and run the command again.

### demeter-rate-limited

The Demeter API answered HTTP 429. eris does not retry. Exit 3.

Fix: Wait for the window the message names, then run the command again.

### demeter-refused

The Demeter API refused the call with another 4xx (the code is in the message), no trigger has the id given, or a delete reported that nothing was deleted. A 404 can also mean the route is not deployed. Exit 3.

Fix: Check the arguments and the code against [DEMETER.md](DEMETER.md).

### demeter-unreachable

The Demeter API could not be reached, timed out, answered a 5xx, or redirected. Exit 3.

Fix: Check connectivity to the gateway. A write may have reached the server: read the state back before repeating it.

### demeter-usage

An `eris demeter` argument did not match what the verb takes: a repository that is not `owner/repo`, an id that is not a ULID, a budget, limit or status out of range, a connector secret that is missing or not one line, a destructive verb without `--yes`, or an edit the record it read does not allow. Nothing was changed. Exit 2.

Fix: Run `eris demeter <command> --help` and pass the arguments it names.

### demeter-version-conflict

`eris demeter triggers update` or `connectors update` was refused with HTTP 412: someone else saved the record after eris read it. Nothing was changed. Exit 3.

Fix: Run the same command again. It reads the record as it is now and prints the change against that.

### gate-review-round-cap

`eris loop launch adversarial-review` found that the issue already holds `max_rounds` or more `BLOCKING`
`adversarial-review` receipts since a human last cleared it. Nothing was claimed or spawned, and `--force`
and `--unclaimed` do not change the answer. The cap is the active posture's `policy.remediate.max_rounds`,
or 2 when the posture has no `remediate` block or the pulled doctrine file has problems; a hosted policy that
cannot be read refuses the launch. Exit status 3. Fix: a human
reads the findings on the receipts it names and redesigns or splits the change. To allow more rounds, the
human clears the count with a `remediate` `PASS` (`eris gate record remediate --issue <KEY> --verdict PASS
--artifact <note> --mandate <handle>`) or a `door-signoff` `PASS`; before an org's prose cutover, without
Mandate, `--authorized "<name> asked: <request>"` stands in for the handle. See
[LOOP.md](LOOP.md#review-rounds).

### gate-remediate-exhausted

`eris gate remediate` found that round `max_rounds` was re-reviewed and still
has open `blocking`/`major` findings. It recorded a `remediate` `BLOCKING`
receipt that lists every round's report, or found one already recorded, and
launched nothing. Exit status 3. Fix: a human reads the rounds and signs off
with `eris gate record remediate --issue <KEY> --verdict PASS --artifact <note>
--authorized "<name> asked: <request>"`. See [GATE.md](GATE.md#remediate).

### gate-remediate-launch-failed

`eris gate remediate` could not start the round: its in-process
`eris loop launch` failed (the launch's own slug and line are quoted, for example
`loop-launch-failed` or `linear-issue-claimed`), or the working directory is not a
git checkout. Nothing was recorded, and a claim the launch reserved was released,
so the round is not used up. Exit status 3. Fix: fix what the quoted line names
and run it again. See [GATE.md](GATE.md#remediate).

### gate-remediate-raced

Another `eris gate remediate` on the same issue holds its lock
(`<git-common-dir>/eris/remediate-<KEY>.lock`, taken over after 10 minutes).
Nothing was launched. Exit status 3. Fix: run it again once the other caller
finishes; it then reports the open round as `pending`.

### gates-init-eris-yaml-invalid

`eris gates init` found a manifest (`eris.config.ts` or `eris.yaml`) it cannot add `repo.org` to without
rewriting it: the file does not parse, its top level is not a mapping, its
`repo` key is not a mapping, both files exist, or it is an `eris.config.ts` that names no
`repo.org` (eris does not edit TypeScript). Exit status 3, nothing written. Fix: repair the
file, or add the `repo.org` line the message prints, then run again.

### gates-init-not-a-repo

`eris gates init` ran outside a git checkout. It scaffolds one repo (the files
sit at its root), so it will not guess a directory to write into. Exit status 3,
nothing written. Fix: run it from inside the repo.

### gates-init-org-conflict

`eris.yaml` already names a different `repo.org` than the one `eris gates init`
resolved (from `--org`, or the sign-in). Re-pointing a repo at another org
re-routes its policy and tokens, so the verb refuses before writing any file.
Exit status 3. Fix: run without `--org` to keep the org `eris.yaml` names, or
change `repo.org` in `eris.yaml` yourself if the repo really moves orgs.

### gates-init-org-unknown

`eris gates init` could not tell which org to write as `repo.org`: no `--org`
was given and `eris login` names no org for this directory (not signed in, a
legacy token with no `sib_<org>_...` claim, or an org this machine holds no
bearer for), or `--org` is not an org id (26 Crockford base32 characters, as
`eris whoami` prints). An existing `repo.org` in `eris.yaml` stands in when the
sign-in cannot answer. Exit status 3, nothing written. Fix: pass `--org <ulid>`,
or run `eris login`.

### gates-init-ruleset-failed

`eris gates init --apply-ruleset` could not create the repository ruleset that
requires the `gates` check. Either the `origin` remote is absent or not a GitHub
repository, or `gh api` failed: `gh` is not installed or signed in, the token
lacks admin rights on the repo's rulesets, or the call timed out. The failure
text carries `gh`'s first stderr line. A failure before the files are written
(the remote, the ruleset listing) writes nothing; a failure creating the
ruleset leaves the files written. Exit status 3. Fix: `gh auth login` with an
account that can administer the repo, then run with `--apply-ruleset` again; the
verb is idempotent and an existing `gates` ruleset is left as is.

### gates-init-unwritable

`eris gates init` could not write one of its files (a read-only path, or a path
component that is a file). Files written before it stay; the verb is idempotent.
Exit status 3. Fix: make the path writable and run again.

### gates-init-usage

`eris gates init` was handed arguments its row does not accept. Exit status 2,
nothing written. Fix: `eris gates init [--org <ulid>] [--apply-ruleset]
[--dry-run]`; see [GATES.md](GATES.md).

### gates-usage

An `eris gates` read or `retention` verb was handed arguments it does not accept: a `--limit` out of
range, a `show` kind or sha it cannot use, or a `retention` action or window it does not know. Exit status 2,
nothing sent. Fix: see [GATES.md](GATES.md#eris-gates-read-the-orgs-gates-data) for each verb's usage.

### gates-retention-off

`eris gates archive` was refused with `409 forensic_retention_off`: the org's forensic retention window is
`off`, so the archive serves nothing. Exit status 3. Fix: an org admin runs `eris gates retention set <1y|3y|7y>`.

### mandate-already-claimed

`eris mandate request --wait`: the request's handle was already claimed
(`already_claimed`, 409). A handle is shown once, so a claim whose answer was
lost cannot be repeated. Exit status 3. Fix: request again. See
[MANDATE.md](MANDATE.md#request).

### mandate-already-signed

`eris mandate request` or `requests reject`: the service answered `already_signed` (409): the request
was already signed. Exit status 3. Fix: claim it with the token printed when it
was opened, or request again. See [MANDATE.md](MANDATE.md#request).

### mandate-break-glass-not-found

`eris mandate break-glass veto`: the Mandate service answered `break_glass_not_found`
(404): no break-glass request matches that id in this org. Nothing was changed.
Exit status 3. Fix: run `eris mandate status` to verify the active break-glass id.
See [MANDATE.md](MANDATE.md#break-glass).

### mandate-break-glass-not-pending

`eris mandate break-glass veto`: the Mandate service answered `break_glass_not_pending`
(409): the break-glass request was already vetoed or completed. Nothing was changed.
Exit status 3. Fix: run `eris mandate status` to inspect the current break-glass state.
See [MANDATE.md](MANDATE.md#break-glass).

### mandate-contract-mismatch

`eris mandate use`, `request`, `mint`, `revoke`, `inspect` or `list`: the Mandate API answered with an unexpected HTTP status or a
body `mandate-contract/v1` does not describe, or with a body that carried a mandate
bearer (a handle or claim token) it was not built to return; nothing is printed.
Exit status 3. Fix: update eris (`eris update`); if it persists, the service and this
client disagree on `mandate-contract/v1`. See [MANDATE.md](MANDATE.md).

### mandate-handle-missing

The verb needs a handle, and neither its flag (`--mandate`, or `--parent` on
`eris mandate mint`) nor `ERIS_MANDATE` carried one.
Nothing was sent. Exit status 3. Fix: pass `--mandate <mnd_ handle>` or export
`ERIS_MANDATE` and re-run. See [MANDATE.md](MANDATE.md).

### mandate-invalidate-unsupported

`eris mandate revoke --invalidate`: the Mandate service has no invalidate mode
(it ends a mandate and its live children, `mode=end`), so the flag is refused
before anything is sent. Exit status 3. Fix: run `eris mandate revoke
<mandate_id>` without `--invalidate`. See [MANDATE.md](MANDATE.md#revoke).

### mandate-last-owner-passkey

`eris mandate signers revoke` or `passkeys remove`: the Mandate service answered
`last_owner_passkey` (409): revoking that signer grant or removing that passkey
would leave the organisation with no active owner passkey. Nothing was changed.
Exit status 3. Fix: enrol another owner passkey first. See
[MANDATE.md](MANDATE.md#signers) and [MANDATE.md](MANDATE.md#passkeys).

### mandate-member-inactive

`eris mandate break-glass veto`, `requests reject`, `policy set` or `passkeys remove`:
the Mandate service answered `member_inactive` (403): the signed-in member is
inactive and may not perform mandate actions. Nothing was changed. Exit status 3.
Fix: sign in with an active org member account (`eris login`). See
[MANDATE.md](MANDATE.md).

### mandate-passkey-not-found

`eris mandate passkeys remove`: the Mandate service answered `passkey_not_found`
(404): no enrolled passkey matches that credential id for this member. Nothing
was changed. Exit status 3. Fix: run `eris mandate status` to list your enrolled
passkey credential ids. See [MANDATE.md](MANDATE.md#passkeys).

### mandate-policy-invalid

`eris mandate policy set`: the Mandate service answered `policy_invalid` (422):
the submitted policy failed validation (for example, defaults exceeding ceilings
or invalid browser deny rules). Nothing was saved. Exit status 3. Fix: check
ceilings, defaults, `browser_mode` (`off`, `audit`, `enforce`) and `browser_deny`,
then re-run. See [MANDATE.md](MANDATE.md#policy).

### mandate-policy-version-conflict

`eris mandate policy set`: the Mandate service answered `policy_version_conflict`
(409): another save incremented the policy version after `expected_version` was
read. Nothing was saved, and the write is never silently retried. Exit status 3.
Fix: run `eris mandate policy get` to read the latest version and re-apply your
change. See [MANDATE.md](MANDATE.md#policy).

### mandate-policy-widening-requires-passkey

`eris mandate policy set --no-wait` (or `--mandate` without passkey coverage):
the Mandate service answered `policy_widening_requires_passkey` (403): loosening
the org's mandate policy requires a passkey-signed
`sr:us:mandate:org:configure?surface=mandate` approval. Nothing was saved.
Exit status 3. Fix: re-run without `--no-wait` to approve in the browser, or
pass `--mandate <handle>` covering `sr:us:mandate:org:configure?surface=mandate`.
See [MANDATE.md](MANDATE.md#policy).

### mandate-rate-limited

`eris mandate use`, `request`, `mint`, `revoke`, `inspect` or `list`: the gateway rate-limited the call (HTTP 429). These verbs never retry,
so no second use can be spent. Exit
status 3. Fix: wait for the `Retry-After` window named in the error and re-run.
See [MANDATE.md](MANDATE.md).

### mandate-request-expired

`eris mandate request --wait`: the request was not signed and claimed before it
expired (`request_expired`, 409). Nothing was minted. Exit status 3. Fix: run
`eris mandate request` again and have the signer approve it before `expires_at`.
See [MANDATE.md](MANDATE.md#request).

### mandate-request-rejected

`eris mandate request --wait`: the request was rejected by a signer
(`request_rejected`, 409). Nothing was minted, and a rejected request cannot be
signed or claimed. Exit status 3. Fix: run `eris mandate request` again if the
mandate is still needed. See [MANDATE.md](MANDATE.md#request).

### mandate-request-timeout

`eris mandate request --wait`, `eris doctrine push`, or `eris doctrine settings set` ended
(`--timeout`, or the request's own expiry) before the signer approved. Nothing was minted or saved;
the request lapses on its own. Exit status 124. Fix: have the signer open the sign URL (printed on
stderr) and approve it, then run the command again (or pass `ERIS_GATES_APPROVAL=<handle>` for
doctrine saves). See [MANDATE.md](MANDATE.md#request) and [DOCTRINE.md](DOCTRINE.md#push).

### mandate-role-version-unadopted

`eris mandate use`: the mandate service refused the use with
`role_version_unadopted` (403): the role version is wider than the organisation
has adopted. Nothing was spent. Exit status 3. Fix: sign a
`registry:widen` root to adopt the role version, or present a mandate covering
an adopted scope. See [MANDATE.md](MANDATE.md).

### mandate-root-request-stale

`eris mandate request`: the Mandate service answered `root_request_stale` (422):
the request's expiry is outside the lifetime a root may have (at most 30 days).
Nothing was opened. Exit status 3. Fix: shorten `--expires` and run the request
again. See [MANDATE.md](MANDATE.md#request).

### mandate-root-terms-exceeded

`eris mandate request`: the Mandate service answered `root_terms_exceeded` (422).
A root carrying `secret:read` must be execute-only (`max_depth` 0) and single-use
(`max_uses` 1), and it must expire within the verb's window (15 minutes, the
registry's `defaults.exp_seconds`). The service also refuses such a request when it
is signed. Nothing was opened. Exit status 3. Fix: request the `secret:read` scope
alone with `--max-depth 0 --max-uses 1 --expires 15m`. See [MANDATE.md](MANDATE.md#request).

### mandate-scope-unregistered

`eris mandate request`: the Mandate service answered `scope_unregistered` (422): a
scope names a verb the service does not mint. Nothing was opened. Exit status 3.
Fix: request scopes the service mints, for example
`sr:us:mandate:gate:skip?gate=<gate>&work_ref=linear:<KEY>`. See
[MANDATE.md](MANDATE.md#request).

### mandate-signer-grant-not-found

`eris mandate signers revoke`: the Mandate service answered `signer_grant_not_found`
(404): no signer grant matches that id in this org. Nothing was changed. Exit
status 3. Fix: run `eris mandate signers list` to verify the grant id. See
[MANDATE.md](MANDATE.md#signers).

### mandate-store-forbidden

`eris mandate use`, `request`, `mint`, `revoke`, `inspect` or `list`: the gateway refused the login token (402 or 403).
The message names the gateway's code: the org is not entitled to `mandate` (`entitlement_lapsed`),
the product is not enabled for it (`feature_disabled`), the member has no seat (`no_seat`), or the
token lacks `mandate:write` (`scope_denied`). Nothing was spent or printed. Exit status 3. Fix: sign
in with an entitled org (`eris login`) or use a token carrying `mandate:write`. See [MANDATE.md](MANDATE.md).

### mandate-store-unreachable

`eris mandate use`, `request`, `mint`, `revoke`, `inspect` or `list`: the gateway could not be reached (timeout, network failure,
or 5xx other than `503 mandate_unavailable`, such as `flags_unavailable`). Exit status 3.
Fix: re-run once the gateway answers; note a timed-out call may already have spent one use
on the chain. See [MANDATE.md](MANDATE.md).

### mandate-unknown-request

`eris mandate request --wait`: the Mandate service answered `unknown_request`
(404): no request has that id, or the claim token does not match it (the two
answer alike so a token cannot be probed). Exit status 3. Fix: run `eris mandate
request` again. The claim token is never printed. See [MANDATE.md](MANDATE.md#request).

### mandate-usage

`eris mandate`: invalid arguments, missing or non-canonical `--scope`, invalid
`--session`, or unknown subcommand. Nothing was sent. Exit status 2. Fix: pass a
valid `sr:us:mandate:<domain>:<action>[?k=v]` scope (no `mnd_` value inside
params); run `eris mandate use --help`. See [MANDATE.md](MANDATE.md).

### org-skills-binding-unreadable

The binding file (`~/.eris/skills/links.json`, or a project's
`.claude/.eris-org-skills.json`) does not decode. eris will not overwrite it. Exit
status 3. Fix: move the file aside (the links it lists stay in place), then run the
install again.

### org-skills-bound-elsewhere

Your home (or this repository's `.claude/`) is linked to another org's skills, per
`~/.eris/skills/links.json` (or `<repo>/.claude/.eris-org-skills.json`), and this
directory acts as a different org. eris never re-points a home at another org silently.
Exit status 3. Fix: `eris org-skills install --project` installs this org's skills into
this repository's `.claude/` only; `eris org-skills install --switch-global` re-points
your home at this org.

### org-skills-busy

Another `eris org-skills install` holds `~/.eris/skills/.install.lock`. Nothing was
changed. Exit status 3. Fix: wait for it to finish and run the install again.

### org-skills-checkout-dirty

The skills checkout at `~/.eris/skills/<orgId>/` has local changes (or exists and is not
a git checkout). A reinstall resets it to the remote's default branch, so it refuses
rather than discard them. Exit status 3. Fix: commit the changes to your skills repo
(or stash them, or move the directory aside), then run the install again.

### org-skills-clone-failed

`git` could not clone or fetch the org's skills repo (`https://github.com/<owner>/<repo>.git`,
or under `ERIS_SKILLS_REMOTE_BASE`). eris uses your own git and its credentials, never your
eris login, so a private repo needs read access for you. Exit status 3. Fix: check
`git clone <url>` works for you, then run the install again.

### org-skills-flags-exclusive

`--project` and `--switch-global` name different link roots. Exit status 3. Fix: pass
one of them.

### org-skills-lint-failed

The fetched skills repo breaks the `eris skills lint` kind contract, so nothing was
linked. The block names the first findings. Exit status 3. Fix: run
`eris skills lint ~/.eris/skills/<orgId>` to list them all, fix them in the skills
repo, then run the install again.

### org-skills-no-repo

`eris org-skills install --project` was run outside a git repository, so there is
no repository `.claude/` to link into. Exit status 3. Fix: run it from inside the
repository, or drop `--project` to install into your home.

### org-skills-org-unresolved

`eris org-skills install` found no org to install for: the `eris login` bearer for
this directory names no org, or its org id is not an org id. Nothing was fetched.
Exit status 3. Fix: run `eris login` again, or set `ERIS_ORG`.

### org-skills-project-is-home

`eris org-skills install --project` was run where the repository is your home (a dotfiles repo),
or where its `.claude/` resolves to your home's `.claude/`. A project install there would link
into the home's targets without the home binding's org check. Nothing was changed. Exit status 3.
Fix: run it from the project repository, or drop `--project` (with `--switch-global` to re-point
your home at this org).

### org-skills-target-occupied

The links were made but the binding could not be recorded, so every link was undone.
Exit status 3. Fix: make the binding's directory writable, then run the install again.

## Adding a new slug

Call `reportFailure({ slug, what, fix, docs })` (it writes the block and
returns 1) from `ts/lib/eris-fail.ts` at the callsite (`docs`
defaults to `docs/ERRORS.md#<slug>`), then add a `### <slug>` heading here. A
plugin calls `renderFailureBlock` from the SDK (`src/cli/plugin.ts`). Slugs are
lowercase kebab-case, stable once shipped.

`tests/errors-doc.test.ts` asserts that every slug has a heading here, and it
**derives** the slug list from the raisers rather than carrying a copy: in the
`eris` shim, its `printf 'slug: …'` block; in every TypeScript tree (`src/`,
`ts/lib/`, `plugins/`), `slug: "…"` literals, `fail("…", …)` calls, the members
of every `…Slug` union, and `renderWarnLines(…, "<slug>")` arguments. So a new
slug is covered the moment it is raised — but it also fails the suite until its
heading exists, which is the point. The check runs both ways: a heading whose
slug nothing raises fails the suite too, so delete the heading in the change
that removes the last raiser.

### skills-unknown

`eris skills install` was given a skill name this build does not publish, or the build carries no
skills at all. Nothing was installed. The `fix:` line lists the published names; run the command
with one of them, or with none to install every one. A build with no skills is incomplete:
reinstall eris. See [SKILLS.md](SKILLS.md).

### skills-target-occupied

A path `eris skills install` writes holds something it does not recognise as the skill: a file, a
symlink pointing elsewhere, a directory whose `SKILL.md` is not named for this skill, or a parent
(`~/.agents/skills`, `~/.claude/skills`) that is not a directory. eris never overwrites it, and
refuses before writing anything for any named skill. Move or remove the path the error names (the
`fix:` line has the command), then run the install again. See [SKILLS.md](SKILLS.md).

### skills-install-failed

A write under `~/.agents/skills` or `~/.claude/skills` failed (permissions, a full disk, a
read-only home). Skills before the failing one are installed. When the skill's own copy failed, its
previous copy is put back; when only its Claude Code link failed, the new copy stays and the link is
missing. Fix the cause the error names and run the command again: a rerun leaves installed skills
`unchanged` and finishes the rest.

### skills-lint-unreadable

`eris skills lint` was given a path that does not exist or is not a directory, so nothing was
linted: a mistyped path is refused rather than reported clean. Name the directory that holds
`skills/` or `.claude/skills/`, or run the command from it with no argument. See
[SKILLS.md](SKILLS.md#eris-skills-lint-dir).

### slack-code-missing

`eris slack link` was given no link. Nothing was sent. In Slack, press an ask button: Slack
replies, only to you, with a one-time `Link Slack account` link. Run `eris slack link <link-url>`. Exit 1.

### slack-code-invalid

`eris slack link` was given a URL with no `code=` value, or one that is not 1 to 64 letters, digits, `-`
or `_`. Nothing was sent, and the input is not echoed. Give the full link Slack sent you. Exit 1.

### slack-link-not-url

`eris slack link` was given something that is not the link's full `http(s)` URL, or a word the argument
parser refuses (a bare code, a flag-shaped word, an extra word). Nothing was sent, and the argument is not
shown, because it may be a live single-use link code. Give the full `Link Slack account` URL Slack sent
you, once. Exit 1.

### slack-code-unknown

The link was refused with `404 invalid_code`: it is unknown, already used, older than 10 minutes, or was
made for another org. Nothing was linked. Press an ask button in Slack again for a new link and run the
command within 10 minutes. Exit 1.

### slack-already-linked

The link was refused with `409 slack_already_linked`: that Slack account, or you, already has a link. The
code is spent. Run `eris slack unlink`, then press an ask button in Slack for a new link. Exit 1.

### slack-unavailable

The preview or link was refused with `502 slack_unavailable`: Slack could not name the account the link is
for, so no link is offered. Retry in a moment. Exit 1.

### slack-member-required

`eris slack link` or `unlink` was refused with `403 member_required`: a service token has no member to
link. Run `eris login` as a person. Exit 1.

### slack-scope-denied

The Slack link was refused with `403 scope_denied`: the token does not carry the `linear-proxy` scope the
asks routes need. Run `eris login`; `eris whoami` lists what the token carries. Exit 1.

### slack-unknown-verb

`eris slack` was given a command it does not have. The commands are `link` and `unlink`. Exit 1.

### slack-rate-limited

The Slack link was refused with `429`: the org's asks budget is spent. Nothing changed. Wait the
`Retry-After` seconds the message names (a minute when it names none) and run the command again. Exit 1.

### acp-usage

`eris acp <role>` was given arguments it does not take. The roles are `loop`, `tpm` and `review`, with
`--doctrine <file>`, `--trace <file>` and `--runtime claude|opencode`. Exit 2. See [WORKBENCH.md](WORKBENCH.md).

### acp-runtime-missing

`eris acp` (or `eris workbench setup`) found no coding agent to run sessions on: neither `opencode` nor
`claude-agent-acp` is on PATH or in `~/.opencode/bin`, `~/.bun/bin`, `~/.local/bin`, `~/.npm-global/bin`,
`/opt/homebrew/bin` or `/usr/local/bin`; or the runtime `--runtime` or the doctrine's `routing` names is not
installed; or it would not start. Install OpenCode and run `opencode auth login`, or install Claude Code and
its adapter (`npm install -g @agentclientprotocol/claude-agent-acp`). eris never falls back to the other
runtime when one is named. Exit 3.

### acp-doctrine-invalid

The doctrine a session runs under does not read: the file `--doctrine` names is missing, or the doctrine
(the org's pulled tree, or `doctrine.md` at the repository root) or its profiles fail to parse, or the
pulled tree was edited since the pull. With `--doctrine`, the verb exits 3 before it starts. Otherwise
the session stays open and each prompt is answered with a JSON-RPC error starting
`acp-doctrine-invalid:` until the file reads; `eris doctrine check --file <path>` names the line.

### acp-trace-unwritable

`--trace <file>` names a file eris cannot create or append to. Pass a path in a directory you can write,
or leave it out. Exit 3.

### acp-runtime-exited

The runtime (OpenCode or the Claude Code adapter) exited, or closed its output, while the session was still
open. Every request the worker was still waiting on is answered with this error, and the verb exits 3. Start
the runtime by hand in the same directory to see why it stops, and check it is signed in (`opencode auth
list`, or `claude` for Claude Code).

### workbench-usage

`eris workbench` was given an argument it does not take: `--targets` names something other than `tpm`,
`loop` and `review`, say. Exit 2.

### workbench-worker-missing

The Linear coding worker is not installed: there is no `linear-local-coding-worker` on PATH or in the
Linear Coding Worker app (`~/Applications` or `/Applications`). Install it from Linear Desktop (Settings >
Workbench > This device), then re-run. Exit 3.

### workbench-worker-failed

The worker's CLI did not answer in a form eris reads, timed out, refused a settings change, or its
settings file is not valid JSON. Nothing after the failing step was written. `linear-local-coding-worker
status` shows the worker's own view; `eris workbench doctor` checks the rest. Exit 3.

### workbench-confirm-required

`eris workbench setup` would change which commands the worker runs and was not confirmed: either the
answer was not `y`, or there was no terminal to ask at and `--yes` was not passed. Nothing was written.
Exit 3.

### doctor-checks-failed

One or more `eris doctor` checks reported `fail`. The full report is printed to stdout first so both people
and scripts can read every finding and fix line; this slug is then printed to stderr (in text mode) and the
command exits `1`. Apply the listed fixes (or `eris doctor --fix` for safe local repairs) and re-run.

### doctor-days-invalid

`eris doctor --days` was given a value that is not a whole number between `1` and `365`. Pass a positive
integer such as `--days 14`. Exit `1`.

### doctor-repair-failed

`eris doctor --fix` attempted a safe local repair (such as tightening `~/.eris/yaks.json` permissions to
`0600`) and the filesystem operation failed or the target was no longer a regular file. The repair is recorded
on that check's outcome without aborting the report. Apply the listed manual fix and re-run `eris doctor`.

### advisor-usage

`eris advisor` was given an unknown subcommand or an invalid flag value (such as an unknown `--backend` or
`--harness`, a non-integer `--limit` or `--max-tokens`, a missing file or question, or a non-https,
non-loopback `--base-url`). Run `eris advisor --help` for the accepted grammar. Exit `1`.

### advisor-disabled

`eris advisor ask` was run while the advisor is turned off (`eris advisor off`). Re-enable it with
`eris advisor on`, or pass `--model <model>` for a one-off consultation. Exit `1`.

### advisor-backend-missing

No advisor backend is available on this machine (or the explicitly requested `--backend` is missing its API
key or CLI binary). `eris advisor` requires no Eris login: set `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`,
`OPENROUTER_API_KEY`, or `GEMINI_API_KEY`, or install and sign in to `claude`, `opencode`, or `codex`.
Run `eris advisor status` to see what was detected. Exit `1`.

### advisor-call-failed

The advisor model request failed, timed out, could not reach its endpoint, or returned an empty or error
response. Check your provider credentials, credits, network connectivity, and model ID, then retry. Exit `1`.

### advisor-config-invalid

`~/.eris/advisor.json` exists but is not valid JSON or fails the advisor config schema. eris refuses rather
than overwriting your settings. Fix or remove `~/.eris/advisor.json` and re-run `eris advisor set`. Exit `1`.

### advisor-setup-failed

`eris advisor setup` or `eris advisor uninstall` could not safely read or update a harness configuration file
(for example malformed JSON in `~/.claude.json`, `~/.config/opencode/opencode.json`, or `~/.cursor/mcp.json`).
Nothing in the broken file was overwritten. Fix the file and re-run. Exit `1`.

### checks-unknown-verb

`eris checks` was given a command it does not have. Use `report` or `stats`.

### checks-usage

An argument of `eris checks report` or `eris checks stats` is missing or invalid; the message names it. Nothing was sent. Exit 2.

### checks-unreachable

`eris checks stats` got no answer from the gateway within 30 seconds, or a server error. Nothing is printed on stdout. Check your connection, then run it again. Exit 3.

### checks-refused

The gateway refused to show check runs. A 403 means the credential may upload runs but not read them, so sign in as a member with `eris login`. A 404 means the URL `eris login` wrote is not a gateway that serves `/v1/checks`. Exit 3.

### checks-bad-response

The answer was not a `checks/v1` summary (a proxy page, a different service, or a newer contract). Nothing in it is printed. Check the URL `eris login` wrote, and update eris. Exit 3.

### settings-unknown-verb

`eris settings` was given a command it does not have. The `fix:` line lists the commands; today that is `notifications`.

### settings-flag-invalid

A channel flag (`--push`, `--slack` or `--email`) was given a value other than `on` or `off`. Nothing was sent. Pass `on` or `off`.

### settings-unreachable

`eris settings notifications` could not reach the gateway within 30 seconds, or the connection failed. Nothing changed on the server that eris can see; check the URL `eris login` wrote and your connection, then run it again.

### settings-refused

The gateway answered with a refusal. A 401 means the login was rejected: run `eris login`. A 403 means the bearer is not a member's own: a service token cannot read or change a member's notifications, so sign in as a member. A 400 means the request named no channel or an unknown one. Any other status carries the gateway's own detail.

### settings-bad-response

The answer was not the member's notification preferences (a proxy page, an outage, a different service), or a success status with the wrong body. Nothing in it is trusted or printed. Check the URL points at the gateway eris login wrote.
