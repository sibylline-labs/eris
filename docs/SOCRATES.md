# `eris socrates` — living docs, decision capture and Canon

`eris socrates` reads your organisation's living documentation and Canon, scores decision candidates
locally against `rubric@v4`, submits candidates for review, manages settings, enrolled Linear
projects and what each one owns, compiles decisions into PR review criteria, and resolves closed
review Epics.

All verbs that contact the Socrates endpoint use the `eris login` bearer of the tracker org the
current directory acts as (`ERIS_ORG`, else `repo.tracker_org` or `repo.org` in the nearest
`eris.yaml`, else the default org; see [YAK.md](YAK.md#more-than-one-org-repoorg-and-eris-whoami)). `classify`, `discover`, and
`policy --cached` run locally with no network request.

```
eris socrates consult       [--canon | --practices | --brief] [--project <name> | --team <key|id> | --issue <key>] [--org-canon] [--index | --raw]
                            [--get <ref>...] [--query <text>] [--section <name>...] [--output json]
eris socrates classify      (--title <text> --statement <text> --source <url> [--kind <kind>] [--project <name>]
                             --answer <q>=<a>... | --request <json>) [--override <gate>=<reason>]... [--output json]
eris socrates submit        --title <text> --statement <text> --source <url> [--kind <kind>] [--project <name>]
                            [--scope <text>] [--section <text>] [--evidence <text>] [--target <doc>] [--now]
                            (--answer <q>=<a>... [--override <gate>=<reason>]... | --unfit --hypothesis <text> [--evidence-file <path|->])
                            [--fragment <path>#L<x>[-L<y>]]... [--allow-redaction <class> --override-reason <text>] [--output json]
eris socrates status        [--candidate <id>] [--output json]
eris socrates resolve       [<epic> [--amend <child>=<path>]...] [--output json]
eris socrates harmonize     [--epic <id>] [--force] [--filter-nfr-conflicts] [--limit <n>] [--timeout <seconds>] [--output json]
eris socrates revert        (--candidate <id> | --entry <id>) [--reason <text>] [--output json]
eris socrates discover      [--since <rev>] [--limit <n>] [--output json]
eris socrates discover      --advance <rev> [--output json]
eris socrates evidence      <fragment-id> [--output json]
eris socrates policy        [--cached] [--output json]
eris socrates export-review [--project <name>] [--out <path> [--check]] [--public] [--output json]
eris socrates dream         [--team <key|id>] [--dry-run | --apply] [--output json]
eris socrates dream         --run <id> | --reset-tombstones [--hash <8hex>] [--team <key|id>] [--apply] [--output json]
eris socrates enrol         <project> [--remove] [--output json]
eris socrates scope         [--output json]
eris socrates settings      policy|harmonize|enrolment|projects|assets|health|usage|detail|teams|canon|team ... [--output json]
```

Every verb accepts `--output json` (or `--json`); see [OUTPUT-CONTRACT.md §3](OUTPUT-CONTRACT.md#3-machine-surfaces)
for the exact bare JSON shapes.

## `consult`

```bash
eris socrates consult [--canon | --practices | --brief] [--project <name> | --team <key|id> | --issue <key>] [--org-canon] \
  [--index | --raw] [--get <ref>...] [--query <text>] [--section <name>...] [--output json]
```

Reads living docs from the Socrates endpoint and prints active entries (terminal control characters
removed; newlines and tabs preserved). Default text output is **compact**: entry handles, titles,
statements, active amendments and `## Open conflicts` are kept while `sources:`, dates, `scope:` and
`## Superseded` are omitted (prose docs such as the 1-Pager pass through intact):

| Flag | What it prints |
|---|---|
| `--brief` (default) | The project's 1-Pager, Load-Bearing Decisions, then Canon (the project's team Canon, then the org's), Key Assumptions, Retro Findings, and Practices, each preceded by `<!-- eris socrates consult: <doc> <url> -->`. Project documents come first so a project's own decisions are not drowned out by Canon |
| `--canon` | With `--project`, `--team` or `--issue`, the team's Canon then the org's; alone, the org's Canon only. Fails with a link to settings only when neither Canon is chosen |
| `--team <key\|id>` | With `--canon`: that Linear team's Canon then the org's. Not with `--project` or `--issue`: a project's team Canon follows its Linear team |
| `--org-canon` | With `--canon`: the org's Canon only. Not with `--project`, `--team` or `--issue` |
| `--practices` | The project's Practices document only |
| `--project <name>` | The enrolled project; required when the org enrols more than one project (not with `--issue`) |
| `--issue <key>` | Resolve `--project` from this Linear issue's project (for example `ABC-123`) via the gateway's Linear route; fails closed (`socrates-issue-no-project`) when the issue has no Linear project (not with `--project`, `--team` or `--org-canon`) |
| `--index` | One-line index per active entry (`[ID \| hash] title`), with the 1-Pager intact, for progressive lookup |
| `--raw` | Verbatim Linear markdown including `sources:`, metadata and `## Superseded` (combines with `--get` to inspect full provenance for specific entries) |
| `--get <ref>` | Specific entries matching an ID, an 8-hex hash, or an ID the entry folded (its `folds:` field), so a citation of a folded entry's old ID still resolves (repeatable or comma-separated); unknown refs emit a `WARN` (`socrates-ref-not-found`) |
| `--query <text>` | Active entries matching all whitespace-separated terms (case-insensitive across handle, section, title and statements) |
| `--section <name>` | Active entries whose `##` section heading contains `<name>` (case-insensitive, repeatable) |

A two-tier Canon prints one section per Canon, each titled by its Linear document; `--output json` lists them under `sources`
(`tier`, `team_key`, `title`, `url`). When only one of the team and org Canons is chosen, that one is printed with a `WARN`
(`socrates-canon-leg-unset`) naming the other, and the command exits `0`; with neither chosen it fails with the settings link.

In a `--brief`, a doc the org does not hold yet is skipped with a `WARN` on stderr (and listed under
`unavailable` in `--output json`); the command exits `0` while at least one doc was read, and fails
only when nothing could be read.

## `classify`

```bash
eris socrates classify --title <text> --statement <text> --source <url> \
  [--kind decision|practice|prd|conflict] [--project <name>] \
  --answer <question>=<answer>... [--override <gate>=<reason>]... [--output json]

eris socrates classify --request <json> [--override <gate>=<reason>]... [--output json]
```

Scores one candidate locally under `rubric@v4` with no network call and prints the deterministic
verdict (`load-bearing`, `not-load-bearing`, `rejected`, `rerouted`, `practice`, `prd`, or
`conflict`) plus a `next:` line saying what to do with it. `--request <json>` passes
`{candidate, answers, overrides?, rubric_version?}` in place of individual flags.

`rubric@v5` is published but is not yet what `classify` and `submit` stamp: pass
`"rubric_version": "rubric@v5"` in `--request` to score with it. It adds one answer to `end_condition`,
`formal-acceptance`, which passes: a risk formally accepted, a waiver granted or a use ruled out, with
the outside event that reopens it named. A shortcut that waits on a code change is still
`has-end-condition`. That scores only: `submit` stamps `rubric@v4`, which refuses the new answer
whatever the `next:` line says.

`--answer <question>=<answer>` (repeatable) answers the seven `rubric@v4` questions from direct
observation: `already_recorded`, `end_condition`, `owning_layer`, `practice`, `reversibility`,
`premise_basis`, and `consequence` (`eris socrates classify --help` prints each question's allowed
enum values). `--override <gate>=<reason>` bypasses a rejecting gate with a one-line reason (at most
200 characters) and files no yak.

Candidates of `--kind prd` or `--kind conflict` are never scored: `classify` validates their
structured statement grammar (documented in `eris socrates classify --help`) and routes them as one
review issue.

`classify` scores against the cached org policy in `~/.eris/socrates-policy.json` (or rubric
defaults when uncached), layered with the nearest `eris.yaml`'s `socrates.policy` block when present.
A repo layer may only tighten the org policy (higher `threshold`, enabling a hard gate, or
`auto_resolve: false`); loosening is refused (`socrates-repo-policy-looser`).

## `submit`

```bash
eris socrates submit --title <text> --statement <text> --source <url> \
  [--kind decision|practice|prd|conflict] [--project <name>] \
  [--scope <text>] [--section <text>] [--evidence <text>] [--target <doc>] [--now] \
  (--answer <question>=<answer>... [--override <gate>=<reason>]... | --unfit --hypothesis <text> [--evidence-file <path|->]) \
  [--fragment <path>#L<x>[-L<y>]]... \
  [--allow-redaction <class> --override-reason <text>] [--output json]
```

Sends one candidate to the Socrates endpoint and prints `submitted: <id>` (or
`already submitted: <id>` on dedup replay). When the review Epic's verbosity cap holds the
candidate, a `held by the verbosity cap until <Mon-DD HH:MMZ>` line follows.

| Flag | Meaning |
|---|---|
| `--title <text>` | Required. Single line, ≤ 80 chars (≤ 66 for `--kind prd`); wrap file names, domains and dotted identifiers in backticks so Linear does not autolink them |
| `--statement <text>` | Required. ≤ 4000 chars; single line for `decision` or `practice`; structured grammar for `prd` or `conflict` |
| `--source <url>` | Required. Absolute `http(s)` link to where it was decided |
| `--kind <kind>` | `decision` (default), `practice`, `prd`, or `conflict` |
| `--project <name>` | Optional project hint (name or id, ≤ 200 chars) |
| `--scope <text>` | Optional single-line scope such as `repo` or `org` (≤ 200 chars) |
| `--section <text>` | Optional single-line target section heading (≤ 200 chars) |
| `--evidence <text>` | Optional single-line evidence summary or provenance (≤ 2048 chars) |
| `--target <doc>` | Optional living doc kind: `one_pager`, `lbd`, `ka`, `retro`, `canon`, or `practices` |
| `--now` | Explicitly request immediate filing under today's review Epic |
| `--answer <q>=<a>` | Repeatable (`decision` or `practice`). Stamps the submission with rubric answers and the cached org policy hash (refreshed if absent or > 1 hour old) plus any `eris.yaml` repo layer |
| `--override <gate>=<reason>` | Repeatable with `--answer`. Bypasses a rejecting gate with a one-line reason (≤ 200 chars) |
| `--unfit` | For a `decision` the rubric cannot express (not allowed on `practice`, `prd`, or `conflict`). Sends a hypothesis plus evidence instead of `--answer`; filed for human input |
| `--hypothesis <text>` | Required with `--unfit`. ≤ 1000 chars |
| `--evidence-file <path\|->` | With `--unfit`: JSON array of at most 5 `{kind, provenance, content}` entries (`kind`: `code`, `doc`, or `session_utterance`; `content` ≤ 20000 chars; `-` reads stdin) |
| `--fragment <path>#L<x>[-L<y>]` | Repeatable (at most 5 total, including `--evidence-file` under `--unfit`). Reads committed line ranges matching `HEAD` under `<repo>@<sha>:<path>#L<x>-L<y>`. Content is stored as a fragment and never written into Linear |
| `--allow-redaction <class>` | Repeatable. Sends matches for the named redaction class verbatim and files one `eris yak issue --vendor` naming the class (never the text) |
| `--override-reason <text>` | Required with `--allow-redaction`: explains why the match is not a secret |

Every field, hypothesis, evidence entry and fragment passes through `eris/outbound-scan` before any
request leaves the machine. A Gitleaks secret match, or one of
[eris's own credentials](YAK.md#eris-credentials), refuses the submission outright
(`socrates-secret-detected`) and cannot be overridden; redaction classes replace matches with
`«redacted:<class>»` and emit a `WARN` unless explicitly allowed with `--allow-redaction` and
`--override-reason`.

A `decision` must carry either `--answer` or `--unfit`, a `practice` must carry `--answer`, and a
`prd` or `conflict` takes neither (`socrates-stamp-required`).

## `status`, `resolve`, `discover`, `evidence` and `policy`

- **`eris socrates status [--candidate <id>]`** — prints pending candidate count, open review Epics,
  and (with `--candidate <id>`) one candidate's state (`pending`, `filed`, `needs_input`, `resolved`,
  or `rejected`), issue URL, doc/entry link, and any verbosity-cap hold timestamp.
- **`eris socrates resolve <epic> [--amend <child>=<path>]...`** — resolves a closed review Epic on
  the server: applies `Done` entries to the living docs, records `Canceled` entries as rejected, and
  moves open entries to a carry-over Epic. `--amend <child>=<path>` edits a `Done` child from a JSON
  file (`{title?, statement?, target?: "lbd"|"ka"|"practices", source_comment?}`) before applying.
  Re-running on an already resolved Epic changes nothing and prints the stored receipt.
  With no `<epic>`, `eris socrates resolve` asks the server to resolve every closed review Epic it has
  no receipt for and prints one receipt per Epic: `skipped <epic>: <reason>` for an Epic it left alone
  (still open, too large, being settled, gone, or failed) and `nothing to resolve` when none is left. A
  second bare run resolves nothing and says so; an open Epic is never resolved. It calls the server
  again while more closed Epics remain (each call resolves a bounded batch) and exits 1 only when an
  Epic failed (`socrates-resolve-failed`). `--amend` needs an `<epic>`. With `--output json` it prints
  one record `{resolved: [receipt], skipped: [{epic, reason}], more, contract_version}`.
- **`eris socrates discover [--since <rev>] [--limit <n>]`** and **`--advance <rev>`** — lists
  first-parent commits in the current git repo after the per-repo cursor stored in
  `~/.eris/socrates/cursors.json` (`--limit` 1–500, default 50; `--since <rev>` lists without moving
  the cursor; `--advance <rev>` advances the cursor once processed).
- **`eris socrates evidence <fragment-id>`** — reads one stored evidence fragment (`kind`,
  `provenance`, expiry, optional linked `candidate`, and content). Fragments are deleted on
  candidate resolution or after at most 30 days.
- **`eris socrates policy [--cached]`** — fetches and prints the org's scoring policy, refreshes
  `~/.eris/socrates-policy.json`, and displays the effective threshold/gates merged with any
  `eris.yaml` `socrates.policy` layer. `--cached` prints the local cache with no network call or
  login (`socrates-policy-not-cached` when uncached).

## `export-review`

```bash
eris socrates export-review [--project <name>] [--out <path> [--check]] [--public] [--output json]
```

Deterministically compiles current Canon and project Load-Bearing Decisions into review criteria
blocks (for `REVIEW.md` or Linear Review Criteria sync). See [SOCRATES-REVIEW.md](SOCRATES-REVIEW.md)
for markers, length limits, `--check` drift enforcement, and Linear MCP sync steps.

## `dream`

```bash
eris socrates dream [--team <key|id>] [--dry-run | --apply]
eris socrates dream --run <id>
eris socrates dream --reset-tombstones [--hash <8hex>] [--team <key|id>] [--apply]
```

Audits the org's Canon docs for entries that should move, and proposes one change for each. An org
admin runs it.

- **retire** — the rule no longer applies, for example because every project and team it names has
  had no issue activity for weeks (`[idle]`).
- **demote** — the rule belongs to one team's Canon or one project's decisions.
- **fold** — the entry and its amendments become one entry.

A bare `dream` is a dry run: it prints the proposals and files nothing. `--apply` files each one as a
sub-issue of the day's review Epic. Canon changes only when a person marks a sub-issue Done and the
Epic is resolved. One marked Canceled is withheld from later runs until its cooldown passes; the
output lists it as `withheld:`. `--reset-tombstones` counts those rejections, and with `--apply`
clears them, so the next run may propose the change again.

A run can take a few minutes. The command waits and prints the run's id on stderr; `--run <id>` reads
a run already started.

## `harmonize` and `revert`

```bash
eris socrates harmonize [--epic <id>] [--force] [--filter-nfr-conflicts] [--limit <n>] [--timeout <seconds>] [--output json]
eris socrates revert (--candidate <id> | --entry <id>) [--reason <text>] [--output json]
```

Exception-only auto-harmonize sweeps open Socrates review Epics (or one named `--epic`),
auto-applying clean single-project decisions after the veto window and carrying over exceptions
(Conflicts, PRDs, Canon proposals, end-condition rejections, and entries with reviewer comments).
Only an org admin may run `harmonize` or `revert`.

| Flag | Verb | Meaning |
|---|---|---|
| `--epic <id>` | `harmonize` | Sweep only this review Epic (identifier or Linear id, ≤ 128 chars); cannot be combined with `--limit` |
| `--force` | `harmonize` | Apply clean entries immediately without waiting for the veto window |
| `--filter-nfr-conflicts` | `harmonize` | Dismiss compliance-only NFR conflict cards during the sweep |
| `--limit <n>` | `harmonize` | Maximum open Epics to scan in an org-wide sweep (`1`–`50`) |
| `--timeout <seconds>` | `harmonize` | How long to wait for the sweep to answer (`1`–`900`, default `30`); the server may finish a sweep the CLI stopped waiting for |
| `--candidate <id>` | `revert` | Candidate id to supersede (exclusive with `--entry`) |
| `--entry <id>` | `revert` | Living-doc entry id to supersede (exclusive with `--candidate`; pass `--candidate` if ambiguous across projects) |
| `--reason <text>` | `revert` | Optional reason recorded on the superseded entry and revert receipt (≤ 500 chars) |

`revert` moves the living-doc entry into `## Superseded` and posts an idempotent revert receipt.
Re-running `revert` on an already-reverted entry changes nothing and prints `already reverted`.
Canon entries cannot be reverted here.

## `enrol` and `settings`

```bash
eris socrates enrol <project> [--remove]
eris socrates settings policy [--threshold <n>] [--verbosity <v>] [--escalation <e>] \
  [--reporting <r>] [--auto-resolve on|off] [--gate <key>=on|off]... [--weight <key>=<n>]... [--preview]
eris socrates settings harmonize [--auto on|off] [--veto-hours <n>] \
  [--source-comment on|off] [--exception-card on|off] [--operator-ask on|off]
eris socrates settings enrolment [<project> [--remove]]
eris socrates settings projects
eris socrates settings assets <project> [--repo <owner/name>]... [--package <pkg>]... \
  [--url <https://...>]... [--surface <kind>]...
eris socrates settings health
eris socrates settings usage
eris socrates settings detail
eris socrates settings teams <project-id>
eris socrates settings canon [--team <key|id>] [--doc <id> | --clear]
eris socrates settings doc [<slot> --doc <id> [--prefix <KEY>] | <slot> --clear] [--project <name>]
eris socrates settings team <team> [--project <name>]
eris socrates settings team --clear [--project <name>]
```

| Subcommand | Who | What it does |
|---|---|---|
| `enrol <project> [--remove]` | org admin | Enrols or unenrols a Linear project (by name or id) so its living docs and review Epics run |
| `settings policy` | read: any; write: org admin | Shows or updates scoring policy (`--threshold`, `--verbosity`: `spine\|load_bearing\|considered\|chatty\|everything`, `--escalation`: `off\|evidence\|connected_repos`, `--reporting`: `pulse\|epic_comment\|none`, `--auto-resolve on\|off`, `--gate`, `--weight`); `--preview` previews changes without sending |
| `settings harmonize` | read: any; write: org admin | Shows or partially updates opt-in nightly auto-harmonize (`--auto on\|off`, `--veto-hours <1-168>`) and end-condition durability escalation channels (`--source-comment`, `--exception-card`, `--operator-ask`, each `on\|off`). Omitted flags keep their stored values |
| `settings enrolment [<project> [--remove]]` | read: any; write: org admin | Lists enrolled projects and their Linear links, or enrols/unenrols `<project>` (same write as `enrol`) |
| `settings projects` | org admin | Lists readable Linear projects and whether each is enrolled |
| `settings assets <project> [--repo] [--package] [--url] [--surface]` | read: any; write: org admin | Binds the repos, packages, URLs and surfaces an enrolled project owns, or with no list flag prints what an active project has bound ([below](#settings-assets-and-scope)) |
| `settings health` | any member | Prints install status, granted/missing Linear scopes, webhook delivery, reconcile state, and stuck writes |
| `settings usage` | any member | Prints no-credit usage figures (entries by state, accept/reject rates, classifications and overrides) |
| `settings detail` | any member | Prints the open review Epic count, the label state, each project whose review Epics file on a chosen team, the enrolled projects the Linear app cannot read, and whether the stored policy was reset to defaults |
| `settings teams <project-id>` | any member | Lists the Linear teams an enrolled project's review Epics can file on and marks the one they file on now. Takes the project's Linear id (`eris --output json socrates settings enrolment` lists each id with its name) |
| `settings canon [--team <key\|id>] [--doc <id> \| --clear]` | read: any; write: org admin | Shows, sets, or clears the Linear document id used as org Canon, or with `--team` as that team's Canon (`consult --canon --project` reads the team's, then the org's). A bare `settings canon` lists the org's Canon and every team's, marking a Canon whose Team Home pin did not land. The document must belong to a Linear team or project, not the workspace |
| `settings doc [<slot> --doc <id> [--prefix <KEY>] \| <slot> --clear] [--project <name>]` | read: any; write: org admin | Binds an enrolled project's living-doc slot (`one_pager`, `lbd`, `ka`, `retro`, `practices`) to an existing Linear document, or clears the binding; a bare `settings doc` lists the bindings. `consult` reads the bound document, and a resolved entry is appended under its `## Current` with the next free number. `--prefix <KEY>` sets the entry-ID key (for example `PLAT`); without it the project's initials are used. The document must be readable in the workspace and not already bound to Canon or another slot |
| `settings team <team> \| --clear [--project <name>]` | org admin | Sets or clears the Linear team an enrolled project's review Epics file on (takes effect from the next review Epic) |

## `settings assets` and `scope`

An enrolled project can name what it owns outside Linear, so other tools can ask Socrates which repos,
packages and sites are in use instead of guessing from a directory of clones.

```bash
eris socrates settings assets "Platform" --repo acme/api --repo acme/web \
  --package @acme/sdk --url https://docs.acme.example --surface docs
eris socrates scope --output json
```

| Flag | Holds |
|---|---|
| `--repo <owner/name>` | A GitHub repo, not a URL |
| `--package <pkg>` | A published package name, scoped or not |
| `--url <https://...>` | A live `https` URL, without credentials |
| `--surface <kind>` | A kind of surface: lowercase letters, digits and hyphens, such as `docs`, `dash` or `mcp` |

Each flag repeats, up to 50 times. The values given replace that list whole, and a list whose flag is
not given keeps what it holds, so pass every repo when you change the repos. The dash empties a list.
Any member can read a project's lists by leaving the flags out; the project must be active.

`eris socrates scope` lists every actively enrolled project with its lists. Graduated and unenrolled
projects, and those closed in Linear, are left out. In JSON, `canon_hash` identifies the Canon in
force: the org's at the top, and on each project the one that applies to it. It is absent when no Canon
doc is chosen, and `team_id` is absent until Socrates has read the project from Linear.

A repo can name its own project in [`eris.config.ts`](CONFIG.md#the-repos-socrates-project).

## Exit codes and errors

- `0` — succeeded (including an ambiguous Linear reference in settings, which prints a `WARN` listing
  candidates on stderr).
- `1` — refused input, local validation failure, secret detected, endpoint refusal, or transport
  failure, rendered as a single failure block on stderr with no payload on stdout.
- `3` — not signed in (`eris-login-required`).

Every `socrates-*` slug is documented in [ERRORS.md](ERRORS.md).

## See also

- [SOCRATES-REVIEW.md](SOCRATES-REVIEW.md) — `eris socrates export-review` and Linear Review Criteria sync
- [OUTPUT-CONTRACT.md §3](OUTPUT-CONTRACT.md#3-machine-surfaces) — exact `--output json` shapes for every `socrates` verb
- [ERRORS.md](ERRORS.md) — every `socrates-*` error slug and fix
- [docs.sibylline.group/socrates/](https://docs.sibylline.group/socrates/) — hosted Socrates guides and API reference
