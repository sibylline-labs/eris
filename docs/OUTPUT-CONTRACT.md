# The eris output contract

What eris writes, where it writes it, and which parts of that a program may
depend on. This is a **contract**, not a description: the shapes below are the
ones consumers parse, and they are pinned black-box by
`tests/output-contract.test.ts`.

---

## 1. The stream split

**stdout is the payload. stderr is everything else. They never merge.**

| Stream | Carries | Who reads it |
|---|---|---|
| **stdout** | the command's output, and nothing else: the rendered view, the JSON document, the emitted completion script | a pipe, a `$( )`, a program |
| **stderr** | every diagnostic: `INFO` / `WARN` lines, success (`INFO ✓ …`) included (`src/runtime/logging.ts`), progress lines, interactive prompts, deprecation warnings, and the whole failure block (§4) | a human, or a log |

Consequences a caller may rely on:

- A command that produces no payload writes **nothing at all** to stdout. In
  text, a failure writes nothing to stdout either: it is entirely on stderr plus
  the exit code.
- Under `--output json`, a failure also prints one JSON record on stdout
  ([§4.1](#41-the-json-failure-record)), unless the command had already printed
  its own document. **The exit code says whether a command failed, never an empty
  stdout.**
- Progress and success chatter never contaminates a captured value. `vid="$(eris
  … )"` gets the value, never the "✓ …" line that accompanied it.
- Nothing on stdout is ever *only* human-readable in a way stderr already said.
  If both a table and a note exist, the table is the payload and the note is a
  diagnostic.

**One scoped exception:** `eris yak issue|suggest|fatal` under `--output
json` writes nothing to stderr at all, on any outcome — a stricter rule than
"stderr carries every diagnostic" above, and deliberately scoped to that one
surface rather than generalized. See [§3's yak row](#3-machine-surfaces) and
[YAK.md](YAK.md#--output-json) for what moved onto the stdout record instead
so nothing is lost.

### Exit codes

| Code | Meaning |
|---|---|
| `0` | success |
| `1` | hard failure (an unslugged `ERROR` line, or the §4 failure block) |
| `2` | **idempotent no-op** — nothing was written and this is not an error, where a command documents one (payload emitted either way); several plugins (`doctrine`, `gate`, `loop`, `ask`, `mandate`, `bus`, `demeter`, `tpm`) also use `2` for locally rejected arguments before any network call |
| `3` | **precondition, refusal, or failed check** — signed out (`eris-login-required`), a failed gate/doctrine/monotone check, or an endpoint refusal where a plugin documents it |
| `4` | **ask held** — `eris ask wait` found the operator had held the ask |
| `10` | **an update is available**, from `RELEASE_UPDATE` (`eris update --check`) only. Not a failure: the answer a script asked for |
| `124` | **wait timeout** — `eris ask wait --timeout`, `eris mandate request --wait --timeout`, or a passkey approval wait in `eris doctrine push` / `settings set` elapsed before an answer or signature arrived |
| `141` | **the reader closed stdout early** (`eris <verb> | head`): 128 + SIGPIPE, with nothing on stderr. Core ends the run here for every verb |

`2` (where documented as an idempotent no-op) and `10` never mean failure. A consumer that treats "non-zero" as "broken" will
report a successful no-op, or an available update, as an incident.

### ANSI

ANSI escape sequences may be written to stdout **only** when all three hold:

1. stdout is a TTY, and
2. `NO_COLOR` is unset or empty ([no-color.org](https://no-color.org)), and
3. the selected output format is not `json`.

No surface in this build writes colour, so a piped run is escape-free.

stderr is not styled at all. The diagnostic helpers (`src/runtime/logging.ts`)
write plain `LEVEL message` text unconditionally, so the failure block in §4 has
one shape whatever the terminal and whatever is installed.

---

## 2. The flag

```
eris [--output text|json | --json] <command> [args…]
```

`--output` is **global**: it is parsed once before dispatch and stripped from
the argv (`src/cli/args.ts`), for every command line: every verb runs behind it
in-process. It may appear anywhere in the command line: before the command,
between a group and its verb, or after the verb. `--` terminates global parsing
and is itself consumed, so a positional that begins with `--output` is still
reachable.

- `text` (default) — the human rendering.
- `json` — the machine rendering.

`--json` is the same flag spelled shorter: `eris --json yak status`, `eris yak
--json status`, `eris yak status --json` and `eris --output json yak status`
are one command line. It is read at the same positions and stops at the same
`--`. Two cases differ:

- A verb whose own row declares a `--json` flag keeps it: the pre-pass leaves
  `--json` in the argv for that verb's parse, and the format stays `text`. With
  a help token (`--help --json`) it is the global flag again, so the verb's help
  prints as JSON ([§3.2](#32-help-as-json)).
- `--json` together with `--output text` asks for two formats and is refused
  ([`output-format-conflict`](ERRORS.md#output-format-conflict)).

`--json=<x>` is not the global flag; a verb that does not declare it refuses it
as an unknown flag.

There is deliberately **no `ERIS_OUTPUT` environment variable**. An exported
format would silently change what every script in a shell gets, including
scripts written before the variable existed; the flag is the only selector.

### `--output json` never silently degrades

A command with no JSON rendering **refuses** the flag
([`output-json-unsupported`](ERRORS.md#output-json-unsupported)) rather than
printing its human rendering. Falling back would hand a parser text and
surface as a JSON syntax error somewhere downstream, in someone else's stack
trace. The refusal names the surfaces that do accept it.

A word that names no command (`eris --output json frobnicate`, `eris --output
json yak frobnicate`) is refused as unknown, in the words a text run uses.

An unrecognised value is refused the same way
([`output-format-unknown`](ERRORS.md#output-format-unknown)).

---

## 3. Machine surfaces

The surfaces a program may parse. "Stable" means: changing the shape is a
breaking change, requires a deprecation path, and must update this table.

A build's plugins can add surfaces (`json: true` on a plugin's sub row,
[dev/PLUGINS.md](dev/PLUGINS.md#--output-json)). The allow-list is derived from
core and plugin rows together and fails closed: a plugin command without a json
row is refused like any other, and the refusal's fix text names each plugin
surface. A plugin's surfaces are documented with that plugin, not here.

"No payload on stdout" below means what §4 says of every failure: an empty
stdout in text, and the [failure record](#41-the-json-failure-record) alone
under `--output json`.

| Surface | stdout | `--output json` | Stability |
|---|---|---|---|
| `eris completion bash\|zsh` | a valid shell script | refused | stable |
| `eris --version` | text: `eris <version> (<owner/repo>)`, then a line of the build's own if it adds one. JSON: one bare record `{version, release_repo, build_id, extra}` (`build_id` and `extra` are `null` when absent) | accepted | stable ([UPDATE.md](UPDATE.md)) |
| `eris update` | text: prints this build's version and the `npx` / `bunx` / `bun add -g` commands for the latest release; exit `0`. JSON: one bare record `{current, commands}`. Binary distributions composing `RELEASE_UPDATE` instead print `update available` / `up to date` for `--check`, `{current, latest, update_available, updated}` under JSON, and exit `0` / `10` / `1` | accepted | stable ([UPDATE.md](UPDATE.md)) |
| `eris docs` | text: per command, its usage line, summary and flags. JSON: one bare record `{schema: "eris-docs/1", version, commands}`, `commands` being the top-level help document then one `eris-help/1` document ([§3.2](#32-help-as-json)) per composed command path, in registry order. Reads and fetches nothing; exit `0` | accepted | experimental ([SKILLS.md](SKILLS.md#eris-docs)) |
| `eris skills install` | text: per skill, `<installed\|updated\|unchanged> <name> -> <path>`, then `  claude-code: <path> (<linked\|replaced\|unchanged>)` when `~/.claude` exists. JSON: one bare record `{skills: [{name, path, state, links: [{agent, path, state}]}]}`. Exit `0`; every failure (an unknown skill, an occupied target, a failed write) is the §4 block with no payload on stdout | accepted; a bare `eris skills` prints its help document ([§3.2](#32-help-as-json)) | experimental ([SKILLS.md](SKILLS.md)) |
| `eris skills lint` | text: one `<skill>: <rule>: <message>` line per finding, in a fixed order; the count, `<n> finding(s) over <m> skills`, on stderr. JSON: one bare record `{skills, findings: [{skill, rule, message}]}`, stderr empty. Exit `1` when there is any finding, `0` when there is none; a path that is not a directory is the §4 block with no payload on stdout | accepted | experimental ([SKILLS.md](SKILLS.md#eris-skills-lint-dir)) |
| `eris yak issue\|suggest\|fatal` | text: `recorded: <id>` on a fresh delivery, `already recorded: <id>` on a dedup replay, or nothing at all on a warn-class outcome (unresolved token/URL, unreachable Actor, timeout, non-2xx — see [YAK.md](YAK.md#exit-codes)); every one of those still exits `0`. JSON: one bare record — `{verb, delivered, id?, idempotency_key?, replay?, contract_version?, key_mismatch?, configured?, redactions: {count, classes, skipped}, error?}` — where **`delivered` is the field to branch on, never `id == null`**. **`--output json` on this surface additionally writes NOTHING to stderr** — a scoped exception to §1's general "stderr carries every diagnostic": `redactions.skipped` and `key_mismatch` exist specifically so the `--no-redact`/`yak-key-mismatch` WARNs that text mode prints on stderr are still recoverable from the record ([YAK.md §--output json](YAK.md#--output-json)) | accepted for all three verbs; a bare `eris yak` (no verb) prints its help document ([§3.2](#32-help-as-json)) | stable ([YAK.md](YAK.md)) |
| `eris yak ready` | text: one readiness line, then the filing guide when the machine can file. JSON: `{ready, signed_in, endpoint, configured, last_filed_issue_identifier, fix}` ([YAK.md](YAK.md#eris-yak-ready-the-session-start-report)). Every state, signed out and unreachable included, is stdout with stderr empty and exit `0`: a session-start hook runs it | accepted | experimental |
| `eris yak status\|discover\|config get\|config set` | text: a human rendering. JSON: the endpoint's body, bare (status, discovery, config read, stored config; shapes in [YAK.md](YAK.md#the-destination-status-discover-config)). Every failure is the §4 block with no payload on stdout, exit `1` | accepted; a bare `eris yak config` prints its help document ([§3.2](#32-help-as-json)) | experimental |
| `eris yak reports` | text: a table of the org's own vendor reports (issue, state, submitted, summary); an empty list prints nothing on stdout. JSON: the endpoint's `{reports: [...]}`, bare, unknown keys dropped (shape in [YAK.md](YAK.md#eris-yak-reports-the-orgs-own-vendor-reports)). Every failure is the §4 block with no payload on stdout, exit `1` | accepted | experimental |
| `eris yak status <id>` | text: the report's summary, issue (`not filed yet` until it has one) and state, then one `<created_at>  <stage>  <note>` line per checkpoint, ending `fixed in <release> — run: <command>` or `won't fix: <reason>` when the last checkpoint says so. JSON: the report with its `checkpoints`, bare, unknown keys dropped (shape in [YAK.md](YAK.md#eris-yak-status-id-and-eris-yak-checkpoint-one-vendor-reports-progress)). Every failure is the §4 block with no payload on stdout, exit `1` | accepted | experimental |
| `eris yak checkpoint` | text: `recorded checkpoint <id> (<stage>)`, or `already recorded checkpoint <id> (<stage>)` on a replay; both exit `0`. JSON: `{checkpoint, replay}`, bare, unknown keys dropped. Every failure, a checkpoint refused before sending included, is the §4 block with no payload on stdout, exit `1` | accepted | experimental |
| `eris yak clusters` | text: a table of the ranked clusters (issue, recent, total, last_seen, summary); an empty window prints nothing on stdout. JSON: `{days, clusters: [...]}`, bare, unknown keys dropped (shape in [YAK.md](YAK.md#eris-yak-clusters-and-eris-yak-show-the-hot-clusters)). Every failure is the §4 block with no payload on stdout, exit `1` | accepted | experimental |
| `eris yak show` | text: the cluster's or observation's fields, then its observations table or body. JSON: the cluster or observation read, bare, unknown keys dropped. Every failure is the §4 block with no payload on stdout, exit `1` | accepted | experimental |
| `eris socrates submit` | text: `submitted: <id>`, or `already submitted: <id>` when the endpoint deduped the candidate; both exit `0`. When the review Epic's verbosity cap holds the candidate, a line `  held by the verbosity cap until <Mon-DD HH:MMZ>` follows (UTC). With `--answer`, a further line `  verdict: <verdict> (<rubric>, policy <hash12>)`, the server's verdict on the stamp. With `--unfit` (a decision only), a second line from the receipt's `unfit` echo: `  filed for an answer: needs-input` when the state is `needs_input`; `  not stored: an equal candidate is already <state>; the hypothesis and evidence were not kept` when the receipt is `already submitted` in any other state; `  state: <state>` for a fresh submit in any other state. A receipt without the echo is a failure ([ERRORS.md](ERRORS.md#socrates-unfit-unsupported)). Without `--unfit`, each `--fragment` is posted after the receipt and prints `  evidence: <fragment id> <provenance>`; a refused fragment is the §4 block naming the candidate already submitted. A `decision` or `practice` with neither `--answer` nor `--unfit` (a practice takes `--answer` only) is refused ([ERRORS.md](ERRORS.md#socrates-stamp-required)). JSON: one bare record `{candidate_id, deduped, contract_version, classification?: {verdict, rubric_version, policy_hash, reclassified, stamped_policy_hash?}, unfit?: {state}, evidence?: [{fragment_id, provenance, expires_at}], held_until?, held_reason?, redactions: {count, classes}, overrides: [class]}`. A redaction, an override or a reclassified stamp prints a `WARN` on stderr in both formats. Every failure, an endpoint refusal included, is the §4 block with no payload on stdout; a not-entitled refusal's `fix:` line is the subscribe link ([ERRORS.md](ERRORS.md#socrates-not-entitled)) | accepted; a bare `eris socrates` prints its help document ([§3.2](#32-help-as-json)) | experimental |
| `eris socrates classify` | text: `<verdict>: score <n> of <threshold> (<rubric>)` for a scored verdict, or `<verdict>: <gate> (<rubric>)` then a `why:` line and an `override:` line for a gate that decided. A scored or gate verdict adds a `  policy: <org <hash12> | rubric defaults>[ + repo layer]` line. JSON: one bare record `{verdict, rubric_version, score?, threshold?, breakdown?, gate?, answer?, feature?, route?, reason?, overrides: [{gate, reason}], policy_hash?, repo_policy?, meta: {_links: {override?: [{href, method, gate, title}]}}}`; `policy_hash` (the cached org policy's, or `null` for the rubric's defaults) and `repo_policy` (the `eris.yaml` layer applied, or `null`) are on every verdict but `prd` and `conflict`. `verdict` is `load-bearing`, `not-load-bearing`, `rejected`, `rerouted`, `practice`, `prd` or `conflict`; only `rejected` carries an override link. A `prd` or `conflict` candidate is never scored: text `<kind>: one review issue (<rubric>) -> review-issue` then a `why:` line, JSON `{verdict, rubric_version, route: "review-issue", reason, overrides: [], meta: {_links: {}}}`, and its statement must follow the grammar in `--help`. Every verdict exits `0`. Nothing is sent; every failure is the §4 block with no payload on stdout | accepted | experimental |
| `eris socrates resolve` | text: `resolved <epic>: <n> applied, <m> carried over[ to <carry-over epic>]`, then `  applied: <ids>`, `  amended: <ids>` and `  carried over: <ids>` lines when non-empty; `queued <epic>: ...` when the server resolves it in the background. A repeat run prints the server's stored receipt. `--amend <child>=<path>` edits a Done child before it is written; a resolved receipt that does not name every amended child fails `socrates-amend-ignored`. JSON: the receipt as one bare record `{epic, outcome, applied, carried_over, carry_over_epic?, amended?, reporting, contract_version}`. With no `<epic>`, the server resolves every closed Epic it has no receipt for: text is one receipt block per Epic, then `skipped <epic>: <reason>` lines (`open`, `too_large`, `settling`, `not_found`, `failed`), or `nothing to resolve`; JSON is one record `{resolved, skipped, more, contract_version}`; a run with a `failed` Epic prints the rest, then fails `socrates-resolve-failed` (exit `1`). Exits `0`; every failure, an endpoint refusal included, is the §4 block with no payload on stdout | accepted | experimental |
| `eris socrates harmonize` | text: `harmonized: <n> epic(s) scanned, <m> closed, <k> auto-applied, <e> exception(s) carried over`, followed by optional `  human:`, `  reconciled:`, `  queued:` lines when non-zero, and one `  applied: <entry_id> (<candidate_id>)[ <issue_identifier>][ <doc_url>]` line per auto-applied entry. JSON: one bare record `{epics_scanned, epics_closed, zombie_epics_reconciled, auto_applied, human_applied, human_rejected, exceptions_carried, judgements_queued, nfr_checks_queued, entries: [{candidate_id, entry_id, issue_identifier, doc_url}], contract_version}`. Exits `0`; every failure, an endpoint refusal included, is the §4 block with no payload on stdout | accepted | experimental |
| `eris socrates revert` | text: `reverted <entry_id> (<candidate_id>): <doc_url or doc <doc_id>>`, or `already reverted <entry_id> (<candidate_id>): ...` on an idempotent replay. JSON: one bare record `{candidate_id, entry_id, doc_id, doc_url, status, contract_version}`, where `status` is `"reverted"` or `"already_reverted"`. Exits `0`; every failure, an endpoint refusal included, is the §4 block with no payload on stdout | accepted | experimental |
| `eris socrates dream` | text: `dry run: <n> proposals, nothing filed`, or with `--apply` `filed for review: <n> proposals`; then per proposal `  <action> <entry> (<Canon>[ -> <target>]): <title>` with its `why:` and `evidence:` lines, and a `withheld:` line per rejection still in its cooldown. `--reset-tombstones` prints `<n> rejections would be cleared; clear with --apply`, or `cleared: <n> rejections`. JSON: the run as one bare record `{run_id, status, dry_run, proposals, suppressed, tombstones_cleared?, contract_version}`. While it waits, `Canon dream <id> is running` goes to stderr. A failed or unfinished run is exit `1` with nothing on stdout |
| `eris socrates settings policy` | text: the served policy (`policy v<n> (<source>, <rubric>) hash <12 hex>`, then threshold, verbosity, escalation, auto_resolve, reporting and the gates); with a change flag, the change lines (`<field>: <from> -> <to>`) then `saved policy v<n>, hash <12 hex>`; with `--preview`, the change lines then a line saying nothing was sent. JSON: the read model's policy as `{policy: {rubric_version, version, source, policy_hash, policy, updated_at}, contract_version}`; with a change, the receipt `{rubric_version, policy_version, policy_hash, policy, canon_doc_id, contract_version}`; with `--preview`, `{preview: true, version, policy_hash, policy, draft, changes: [{field, from, to}], contract_version}`. Exits `0`; the team is a key, name or id, sent as typed. An ambiguous name prints a `WARN` listing its candidates on stderr and exits `0` with nothing on stdout (JSON: `{ambiguous: {kind, candidates: [{id, name}]}}`); every other failure, an endpoint refusal included, is the §4 block with no payload on stdout | accepted (the bare `settings` group prints its help document, [§3.2](#32-help-as-json)) | experimental |
| `eris socrates settings harmonize` | text: `auto_harmonize: on\|off`, `veto_window_hours: <n>`, `end_condition_escalation: source_comment on\|off, exception_card on\|off, operator_ask on\|off` (or `harmonize: not reported by this server` on a read against an older server). JSON: `{harmonize: {auto_harmonize, veto_window_hours, end_condition_escalation: {source_comment, exception_card, operator_ask}} \| null, contract_version}` (both read and write). Exits `0`; every failure, an endpoint refusal included, is the §4 block with no payload on stdout | accepted (the bare `settings` group prints its help document, [§3.2](#32-help-as-json)) | experimental |
| `eris socrates settings enrolment` | text: one line per project, `<name or id> (<source>) <Linear url or ->`, then a note saying what `(stub)` means when any project is a stub. JSON: `{projects: [{id, name, source, url}], contract_version}`; with a `<project>`, the write below. Exits `0`; every failure, an endpoint refusal included, is the §4 block with no payload on stdout | accepted (the bare `settings` group prints its help document, [§3.2](#32-help-as-json)) | experimental |
| `eris socrates settings projects` | text: one line per readable Linear project, `<name> <Linear id> (<enrolled, <source>> or not enrolled[, unreadable]) <Linear url or ->`, then an `enrol one with:` line when any is not enrolled. JSON: `{projects: [{id, name, url, enrolled, source, readable}], contract_version}`. Exits `0`; every failure, an endpoint refusal included, is the §4 block with no payload on stdout | accepted | experimental |
| `eris socrates enrol` | text: `enrolled <project>: <Linear id> (<source>)`, or with `--remove` `unenrolled <project>: <Linear id>`. JSON: the receipt as one bare record `{project, enrolled, source, contract_version}`, `project` being the Linear id the name resolved to and `source` `label`, `stub` or `null`. Exits `0`; every failure, an endpoint refusal included (a non-admin, an unknown name, a name two projects share), is the §4 block with no payload on stdout | accepted (the `settings enrolment <project>` form is the same write) | experimental |
| `eris socrates settings assets` | text: `<project> <Linear id>`, then one indented line per list, `repos: `, `packages: `, `urls: ` and `surfaces: `, each comma-separated or `none`. JSON: one bare record `{project, repos, packages, urls, surfaces, contract_version}`, where `project` is the Linear id; the read (no list flag) and the write print the same shape, all four lists as stored. A value or list the contract refuses fails before any request ([ERRORS.md](ERRORS.md#socrates-flag-required)). Every failure is the §4 block with no payload on stdout, exit `1` | accepted | experimental |
| `eris socrates scope` | text: per actively enrolled project, the lines `settings assets` prints; none is `no projects are actively enrolled`. JSON: one bare record `{canon_hash?, projects: [{id, name, team_id?, repos, packages, urls, surfaces, canon_hash?}], contract_version}`; every `repos` entry is `owner/name`, `canon_hash` is `sha256:<64 hex>` and absent when no Canon doc is chosen, `team_id` is absent until Socrates has read the project from Linear, and no active project is `projects: []`. Every failure, a server that does not serve the route included, is the §4 block with no payload on stdout, exit `1` | accepted | experimental |
| `eris socrates settings health` | text: the install, Linear scopes, webhook, reconcile and stuck lines. JSON: `{health: {install, webhook, reconcile, stuck}, contract_version}`, with `install.scopes` an object of `granted` and `missing` scope names, or `null` when unread or the server omits it. Exits `0`; every failure, an endpoint refusal included, is the §4 block with no payload on stdout | accepted (the bare `settings` group prints its help document, [§3.2](#32-help-as-json)) | experimental |
| `eris socrates settings usage` | text: the window, entries by state, accept and reject rates, and classifications. JSON: `{usage: {window_days, entries, accept_rate, reject_rate, classifications}, contract_version}`. Exits `0`; every failure, an endpoint refusal included, is the §4 block with no payload on stdout | accepted (the bare `settings` group prints its help document, [§3.2](#32-help-as-json)) | experimental |
| `eris socrates settings detail` | text: `open review Epics: <n>` (with indented Epic lines when `open_epic_items` is non-empty), the labels line, `filing-team overrides: <n> of <m> enrolled project(s)` with one indented `<project id> files on team <team id>` line each, the unreadable projects, the policy line, and `recently auto-harmonized: <n>` with indented entries when `recent_auto_harmonized` is non-empty. JSON: `{open_epics, labels: {state, missing}, projects: [{id, override}], unreadable_projects, policy_reset, open_epic_items?, recent_auto_harmonized?}`, `override` being `{id}` or `null` and `policy_reset` `{stored_rubric_version, current_rubric_version}` or `null`. Exits `0`; every failure, an endpoint refusal included, is the §4 block with no payload on stdout | accepted (the bare `settings` group prints its help document, [§3.2](#32-help-as-json)) | experimental |
| `eris socrates settings teams` | text: one line per team, `<key> <team id>`, the filing team's ending `(files here, <override, lead or first>)`. JSON: `{teams: [{id, key}], filing_team: {id, key, source}}`. Exits `0`; every failure, an endpoint refusal included, is the §4 block with no payload on stdout | accepted (the bare `settings` group prints its help document, [§3.2](#32-help-as-json)) | experimental |
| `eris socrates settings canon` | text: `canon: <doc id>` or `no Canon doc is chosen`, then one `team <KEY>: <doc id>` line per team Canon (`(pin failed)` after one whose pin did not land); with `--doc` or `--clear`, `canon: <doc id>` or `canon cleared`, and with `--team` also, `team <KEY>: <doc id>` or `team <KEY> canon cleared`. JSON: `{canon: {doc_id, pinned?, teams?}, contract_version}`; with `--doc` or `--clear`, the receipt as for `settings policy`, plus `team_canon` for a team write. Exits `0`; every failure, an endpoint refusal included, is the §4 block with no payload on stdout | accepted (the bare `settings` group prints its help document, [§3.2](#32-help-as-json)) | experimental |
| `eris socrates settings doc` | text: one `<project> <slot>: <doc id> (prefix <KEY>)` line per binding, or `no living-doc slot is bound`; with `<slot> --doc` or `--clear`, `<slot>: <doc id> (prefix <KEY>)` or `<slot> binding cleared`. JSON: `{docs: [{project, slot, doc_id, entry_prefix}], contract_version}`; with `<slot> --doc` or `--clear`, the receipt `{project, slot, binding, contract_version}`. Exits `0`; every failure, an endpoint refusal included, is the §4 block with no payload on stdout | accepted (the bare `settings` group prints its help document, [§3.2](#32-help-as-json)) | experimental |
| `eris socrates settings team` | text: `files on <key> (<source>): <team id>`, where `<source>` is `override`, `lead` or `first`. JSON: the receipt as one bare record `{project, override, filing_team: {id, key, source}, contract_version}`, `override` being `{id, key}` or `null`. Exits `0`; every failure, an endpoint refusal included, is the §4 block with no payload on stdout | accepted (the bare `settings` group prints its help document, [§3.2](#32-help-as-json)) | experimental |
| `eris socrates discover` | text: one line per source, `<sha12> <YYYY-MM-DD> <subject>`, oldest first; nothing new prints nothing. JSON: one bare record `{repo, cursor, head, sources: [{kind, sha, committed_at, subject}], truncated}`. Over `--limit`, a `WARN` on stderr in both formats. `--advance <rev>`: text `cursor: <sha>`, JSON `{repo, cursor}`. Listing never writes; every failure is the §4 block with no payload on stdout | accepted | experimental |
| `eris socrates consult` | text: active entries in compact markdown by default (entry handles, statements, amendments and `## Open conflicts` kept; `sources:`, metadata and `## Superseded` omitted; prose docs such as 1-Pager intact), terminal control characters removed (newlines and tabs kept); `--index` prints a one-line index per active entry, `--raw` prints verbatim Linear markdown, and `--get`/`--query`/`--section` filter entries across the read docs. `--brief` (also a bare `consult`) prints 1-Pager, Load-Bearing Decisions, Canon, Key Assumptions, Retro Findings and Practices, each under a `<!-- eris socrates consult: <doc> <url> -->` line. `--issue <key>` resolves `--project` from that Linear issue's project through the gateway and fails closed (`socrates-issue-no-project`) when the issue has none. `--canon` with `--project`, `--team` or `--issue` prints the team's Canon then the org's, and `--org-canon` the org's alone; when one of the two is not chosen the other prints with a `WARN` (`socrates-canon-leg-unset`) and the exit stays `0`. JSON: one bare record `{docs: [{doc, title, url, markdown, fetched_at, sources?, contract_version}], unavailable: [{doc, status, code, detail, settings?}], contract_version}`; without view/filter flags `markdown` is the server's text unmodified, and with `--index`/`--raw`/`--get`/`--query`/`--section` includes `view`, projected `markdown`/`entries`, and `missing_refs` when any `--get` ref missed. A brief skips a doc the org does not have (HTTP 404 or 409) with a `WARN` on stderr in both formats and lists it under `unavailable`; exits `0` while at least one doc was read. Every other failure, a brief that read nothing and `--canon` with no Canon doc included (its `fix:` line is the settings link), is the §4 block with no payload on stdout | accepted | experimental |
| `eris socrates export-review` | text: the compiled review-criteria markdown block (or updates the marker block in `--out`). JSON: `{criteria: [{name, instructions}], omitted}`. `--public` exports only the project's Load-Bearing Decisions (excluding org-wide Canon), omits hashes and deterministically scrubs private links, tracker keys and internal labels for public repos. When the project's `lbd` doc is not created yet (HTTP 404 `socrates_doc_not_found`), warns on stderr (`socrates-doc-unavailable`) and exports Canon alone (or an empty project-decisions block under `--public`). `--check` writes nothing and exits `1` (`socrates-export-drifted`) when `--out` differs ([SOCRATES-REVIEW.md](SOCRATES-REVIEW.md)) | accepted | experimental |
| `eris socrates status` | text: `pending candidates: <n>`, `open review Epics: <n>` and one `  <epic>  <project>  <n> open  <url>` line per Epic; with `--candidate <id>`, then `candidate <id>: <state>`, `  issue: <url>` when the candidate has one, and `  doc: <url>` and `  entry: <id>` when it was written to a living doc. A candidate the review Epic's verbosity cap holds also prints `  held by the verbosity cap until <Mon-DD HH:MMZ>` (UTC). Server text has terminal control characters removed. JSON: the endpoint's status as one bare record `{rubric_version, policy_hash, pending_candidates, open_epics: [{epic, project, url, open_children}], candidate?: {candidate_id, state, issue_url?, held_until?, held_reason?, doc_url?, entry_id?}, contract_version}`. Exits `0`; every failure, an endpoint refusal included, is the §4 block with no payload on stdout | accepted | experimental |
| `eris socrates policy` | text: `org policy: <hash12> (<rubric>)`, then `changed: <old12> -> <new12>` when the refresh moved the hash, `threshold: <n>` (with `(org <n>)` when the repo layer raised it), `enabled gates: <questions>` and `repo layer: none`, or the `eris.yaml` and what it sets. Fetches the policy and refreshes `~/.eris/socrates-policy.json`; `--cached` prints the cache with no request and fails with [`socrates-policy-not-cached`](ERRORS.md#socrates-policy-not-cached) when there is none. JSON: one bare record `{rubric_version, policy_hash, cached, fetched_at, org_policy, policy, repo_policy, repo_policy_path, changed?: {from, to}, contract_version}`, `policy` being the effective policy and `repo_policy` `null` when no layer applies. Exits `0`; every failure, a repo layer that loosens the org policy included, is the §4 block with no payload on stdout | accepted | experimental |
| `eris socrates evidence <id>` | text: `fragment: <id>`, `kind: <kind>`, `provenance: <provenance>`, `expires: <time>`, then `candidate: <id>` when linked, a blank line and the content, terminal control characters removed (newlines and tabs kept). JSON: the fragment as one bare record `{fragment_id, candidate_id?, kind, provenance, content, created_at, expires_at, contract_version}`; `content` is the server's text unmodified. A reply for another id is [`socrates-bad-response`](ERRORS.md#socrates-bad-response). Exits `0`; every failure, an endpoint refusal included, is the §4 block with no payload on stdout | accepted | experimental |
| `eris doctrine check` | text: one `<slug>\t<policy\|no-policy>` line per posture, the active one prefixed `*`, the rest a space; with `--cite`, the active posture's `<Display name> (<slug>@<policy-hash>)`. JSON: one bare record `{active, policy_hash, citation, postures: [{slug, name, line, section, policy, policy_sha256, policy_hash, citation}]}`. A doctrine with problems prints `<file>:<line>: <message>` lines then the §4 block on stderr, no payload on stdout, exit `3` ([DOCTRINE.md](DOCTRINE.md#check)) | accepted | experimental |
| `eris doctrine schema` | the `policy:` contract as one JSON Schema (draft 2020-12) document, two-space indented, with `x-eris-explain` on every explained node and `x-eris-floor` at the top ([DOCTRINE.md](DOCTRINE.md#the-policy)) | refused | experimental |
| `eris doctrine gates` | tab-separated rows: `<profile>\t<gate>\t<mode>`, then `@user-impact\t<class>\t<req,...>`, `@lift\t<door>\t<rung>`, `@remediate\t<key>\t<value>` and `@ask\t<key>\t<value>`; `--explain` adds indented lines after each. Nothing when there is no doctrine file or the active posture has no policy ([DOCTRINE.md](DOCTRINE.md#gates)) | refused | experimental |
| `eris doctrine effect` | text: one sentence per changed knob, nothing when nothing changed. JSON: one bare record `{effects: [{path, knob, before, after, direction, sentence}]}`. Bad stdin exits `2`, a side that does not decode exits `3`, each with the §4 block and no payload on stdout ([DOCTRINE.md](DOCTRINE.md#effect)) | accepted | experimental |
| `eris doctrine pull` | text: one `<orgId>\t<bundle_sha>` line. JSON: one bare record `{org, bundle_sha, dir}`. Refuses an edited tree without `--force` (`doctrine-pull-would-discard`); every failure is the §4 block with no payload on stdout, exit `3`, and the previous tree left in place ([DOCTRINE.md](DOCTRINE.md#pull-and-path)) | accepted | experimental |
| `eris doctrine push` | text: `org <orgId>\tbundle_sha <sha>\tversion <n\|unchanged>`. JSON: `{org, bundle_sha, version, changed, widened, reasons, auth_mode}` ([DOCTRINE.md](DOCTRINE.md#push)) | accepted | experimental |
| `eris doctrine settings` | text: `<key>\t<value>` rows (or `org <orgId>\tbundle_sha <sha>\tversion <n>` on `set`). JSON: the settings record or save receipt ([DOCTRINE.md](DOCTRINE.md#settings-and-history)) | accepted | experimental |
| `eris doctrine history` | text: one row per stored policy version, oldest first. JSON: the version list ([DOCTRINE.md](DOCTRINE.md#settings-and-history)) | accepted | experimental |
| `eris doctrine path` | one line: the pulled `doctrine.md` through the org's link, `~/.eris/doctrine/<orgId>/doctrine.md`, printed only after the tree verifies; none pulled or an edited tree is the §4 block, exit `3` ([DOCTRINE.md](DOCTRINE.md#pull-and-path)) | refused | experimental |
| `eris loop list` | text: one loop slug per line, sorted. JSON: one bare record `{loops: [...]}`. An edited tree is the §4 block (`doctrine-local-modified`), exit `3` ([LOOP.md](LOOP.md#list)) | accepted | experimental |
| `eris loop resolve` | text: one issue key. JSON: one bare record `{issue, yak?}`. An operand that is neither a key nor a yak id is `loop-usage`, exit `2` ([LOOP.md](LOOP.md#resolve)) | accepted | experimental |
| `eris loop launch` | text: one `delegated <ISSUE>[ (yak <8>)] → loop <slug> · <session>[ · model <model>][ · stacked on #<n>][ · on <host>]` line (the model is absent only when a build's runtime names none). JSON: one bare record `{issue, slug, session, runtime, model, claimId?, yak?, stackOn?, rex?, host?}`. An operand refused before anything is claimed is exit `2`; a runtime that failed to start is `loop-launch-failed`, exit `1`, after the claim was released ([LOOP.md](LOOP.md#launch)) | accepted | experimental |
| `eris loop resume` | text: one `resumed <ISSUE> → loop <slug> · <id>[ · on <host>]` line per session. JSON: one bare record `{lines: [...]}` ([LOOP.md](LOOP.md#resume)) | accepted | experimental |
| `eris loop stop` | text: one `stopped <ISSUE> → loop <slug> · <id>[ · on <host>]` line. JSON: one bare record `{lines: [...]}`. A tpm loop whose project has open PRs not labelled `train-ready` is `loop-tpm-open-prs`, exit `3`, unless `--force` ([LOOP.md](LOOP.md#stop)) | accepted | experimental |
| `eris loop reap` | text: one line per session stopped, idle tpm loop kept, claim released and worktree removed (`dry-run:` lines with `--dry-run`), then one `reap: …` summary line. With `--host`, each line from a host is `<label>: …`, and a host that was not swept is `loop-host-unusable`, exit `3`, after the lines. JSON: one bare record `{lines: [...]}`, each machine's summary its last line ([LOOP.md](LOOP.md#reap)) | accepted | experimental |
| `eris loop hand-back` | text: one `handed back <ISSUE> · …` line per write that landed. JSON: one bare record `{lines: [...], failed: [...]}`. A target that got nothing is `loop-hand-back-failed`, exit `1`, after the lines for what landed ([LOOP.md](LOOP.md#hand-back)) | accepted | experimental |

Additional plugin JSON surfaces (`doctor`, `advisor ask|status|set|on|off|setup|uninstall`, `org-skills install`, `gate linear-review`,
`loop open|attach`, `settings notifications`, `ask stats`, `mandate`, `bus`, `demeter`, `workbench`, `tpm audit`) are
documented in each plugin's reference doc ([docs/README.md](README.md));
`eris --help` and `eris docs --json` always print the live composed allow-list.

Everything not listed as a JSON surface in this contract or its plugin doc is a **human surface**. Its stdout may change shape in any
release. Parsing it is unsupported — ask for a machine surface instead.

### 3.1 No envelope

There is **no** `{data, meta, errors}` wrapper, and there deliberately will not
be one.

- The error half would wrap every success in a shape only a failure needs. The
  exit code already says which one happened, and a failure has its own record
  ([§4.1](#41-the-json-failure-record)) in place of the payload.
- The `meta`/version half would duplicate what consumers already pin (eris by
  version or SHA), and a payload that needs a version carries its own
  (`yak`'s `contract_version`).
- Adding one would break every existing consumer at once, to gain a field they
  would each have to learn to unwrap.

So each machine surface emits its own payload, bare. The envelope question is
**closed**, not deferred.

### 3.2 Help as JSON

Every command path describes itself as JSON, verbs without a JSON rendering
included. Under `--json` (or `--output json`), each of these prints **one help
document** on stdout, stderr empty, exit `0`:

- a help token before `--`: `eris <path> --help --json`, `eris <path> -h --json`;
- a group named with nothing after it: `eris --json socrates`, `eris socrates --json`;
- the bare program: `eris --json`, and `eris --help --json`.

Core renders it from the composed rows (`helpJson`, `src/cli/args.ts`) before
the allow-list in §2 and before the verb's handler runs, so a verb that refuses
`--output json` (`eris completion bash`, `eris login`) still serves
`--help --json`. A word that names no command (an unknown group, or an unknown
sub of a group) asks for no help document: it is refused as it is without
`--json`. In text, a verb prints its own help, as before.

One schema across the tree, `eris-help/1`; the type is `HelpJson`, exported by
`eris/sdk`:

| Field | Type | Meaning |
|---|---|---|
| `schema` | `"eris-help/1"` | the document's schema; a breaking change gets a new name |
| `path` | string | the command path, `"yak issue"`; `""` for the top level |
| `usage` | string | the usage line, starting `eris <path>`; a group with subs reads `eris <path> <command>` |
| `summary` | string | the row's summary |
| `commands` | `[{name, summary}]` | the path's direct subs, in registry order; at the top level, every composed group; `[]` for a leaf |
| `flags` | `[{name, arg?, summary?, repeatable?, alias?}]` | the row's flags then `--help` (alias `-h`); `arg` is present on a flag that takes a value and names that value, `summary` on one whose row says what it does, `repeatable` (`true`) on one that may be given more than once. At the top level, the global flags |
| `output_schema` | string, optional | where the verb's `--output json` shape is documented, present only when its row names one |

The document is one bare record, like every machine surface (§3.1).

---

## 4. The failure block

Every failure — `renderFailureBlock` (`ts/lib/eris-fail.ts`, re-exported to
plugins by the SDK) — writes this to **stderr** and exits `1`. Stdout stays
empty in text, and carries the record of §4.1 under `--output json`:

```
ERROR <what failed>
slug: <slug>
fix: <line>            ← zero or more, one per line of the fix text
docs: <local path>     ← $ERIS_HOME/<relpath>
docs: <github url>     ← https://github.com/sibylline-labs/eris/blob/main/<relpath>
```

Grammar, stated exactly because consumers line-prefix-parse it:

- Field order is fixed: `ERROR`, then `slug:`, then any `fix:` lines, then the
  two `docs:` lines. The two `docs:` lines are always both present, local first.
  The local line names a file that exists, with one exception:
  [`eris-cache-unwritable`](ERRORS.md#eris-cache-unwritable), from a compiled
  binary whose asset home could not be written, has no home on disk, so its local
  line is the bare repo-relative path and the GitHub line is the readable one.
- Prefixes are **exact and include their single trailing space**: `slug: `,
  `fix: `, `docs: `. The `ERROR` line is `ERROR ` + message, with no colon.
- Exactly **one** block per failure. A failure ends the command, so it never
  produces follow-on `ERROR` lines (`tests/output-contract.test.ts`, "one
  failure yields exactly ONE block — no cascade").
- `<slug>` is a stable machine key matching `^[a-z0-9]+(-[a-z0-9]+)+$`, and is
  the anchor of a heading in [ERRORS.md](ERRORS.md). Every emitted slug has a
  heading — pinned by `tests/errors-doc.test.ts`. Slugs are stable once
  shipped.
- `fix:` lines are literal; multi-line fixes arrive as several `fix:` lines
  whose indentation is part of the content. The last `fix:` line carries text:
  a trailing newline in the fix renders as an empty `fix: ` line.
- The `ERROR` line has exactly one rendering: plain text, emitted
  unconditionally. Its shape does not depend on a terminal or on anything being
  installed.
- No secret value ever appears in the block. Messages name the slot or path
  being resolved, never its contents.
- A refused word of the command line may be a value pasted without its quotes, so
  a refusal shows it only when it is a plain word, such as a mistyped command or
  flag. Any other word reads `<40 characters, not shown: may be a secret>`, and
  the parser adds where it sits: `(argument 4, after --reason: quote a value that
  holds spaces)`.

**Match on the `slug:` line**, not on the `ERROR` message: messages are prose
and may be reworded, slugs may not.

`die` (`src/runtime/logging.ts`) is the unslugged failure path. It writes the same `ERROR <message>` line to stderr and
exits `1`, so the stream and exit-code halves of the contract hold, but it
carries no slug. New failures use the block. A consumer must not assume every
failure has a `slug:` line.

### 4.1 The JSON failure record

Under `--output json` (or `--json`), a failing command also prints **one bare
record** on stdout:

```json
{"error": {"slug": "yak-unknown-verb", "reason": "unknown yak command 'frobnicate'", "fix": "use one of: …", "docs": "https://github.com/sibylline-labs/eris/blob/main/docs/ERRORS.md#yak-unknown-verb"}}
```

| Field | Type | Meaning |
|---|---|---|
| `error.slug` | string or `null` | the `slug:` line; `null` for a failure that carries none (an unknown flag or command, a crash) |
| `error.reason` | string | the `ERROR` line's message: prose, which may be reworded |
| `error.fix` | string or `null` | the `fix:` lines, newline-joined, indentation kept |
| `error.docs` | string or `null` | the published URL, the second `docs:` line |

- The stderr block and the exit code are the same as in text. The record is
  added beside them.
- Stdout is still one document. A command that printed its payload and then
  failed (`eris doctor` with a failed check, `eris tpm audit --strict`) prints
  no record: its payload is the answer, and the exit code says it failed.
- `eris yak issue|suggest|fatal` keep their own record
  ([YAK.md](YAK.md#--output-json)), which carries `error: {slug, reason}`.
- A verb whose row declares its own `--json` and renders JSON prints the record
  under that flag too.
- A non-zero exit that is not a failure (`2` as a no-op, `10`) prints no record.
- No record accompanies a refused format
  ([`output-format-unknown`](ERRORS.md#output-format-unknown),
  [`output-format-conflict`](ERRORS.md#output-format-conflict)): which format the
  caller wanted is what was unclear.

Core writes it once for every command (`src/cli/failure-record.ts`), from the
text the command wrote to stderr. A verb writes its block and nothing else.

---

## 5. Decisions recorded here

| # | Decision | Rationale |
|---|---|---|
| 1 | `--output text\|json`, **global**, parsed in the entrypoint | Per-command format flags drift apart and collide; one selector, parsed in one place. |
| 2 | `--output json` on a surface with no JSON rendering **fails** | A silent fallback to human text is discovered as a parse error in the consumer, at a distance from the cause. |
| 3 | **No envelope** (§3.1) | Its error half would wrap every success for the sake of failures; its version half duplicates version pinning and the payloads' own versions; adopting it breaks every consumer at once. Closed, not deferred. |
| 4 | No `ERIS_OUTPUT` env var | An exported format would silently change the output of scripts written before it existed. |
| 5 | `--json` is the global flag's alias, and help is a machine surface (§3.2) | Agents reach for `--json`; spelled as an alias of the one global selector it adds no per-command flag. A help document served by core from the rows has one shape on every path, so a caller can discover a verb's grammar without parsing prose. |
| 6 | A failure under `--output json` prints a record on stdout (§4.1) | An empty stdout and an exit code give a JSON caller nothing to parse, so each one scraped stderr. The stderr block stays, for the consumers that read it. |

Known gap, deliberately not fixed here: shell tab-completion
([COMPLETION.md](COMPLETION.md)) offers each command path's own flags from the
composed registry and does not yet offer the global `--output` or `--json`.

---

## 6. Changing this contract

1. A machine surface's shape (§3) changes only with a deprecation path. Adding a
   field is additive and safe; renaming or removing one is not.
2. A slug is stable once shipped. Add new slugs; do not repurpose old ones.
3. Anything moving between stdout and stderr is a breaking change, full stop.
4. The black-box tests in `tests/output-contract.test.ts` are the oracle: they
   invoke the real `eris` entrypoint through `tests/helpers/blackbox.ts` (PATH
   fakes and loopback fixtures) and assert the properties above. A change that
   requires editing them is a change to the contract, and needs this document
   edited in the same commit.

## See also

- [ERRORS.md](ERRORS.md) — the slug catalogue the `slug:` line indexes
- [YAK.md](YAK.md) — the `eris yak` record
- [dev/PLUGINS.md](dev/PLUGINS.md#--output-json) — how a plugin adds a machine surface
- `src/cli/output.ts` — the allow-list and its refusal
