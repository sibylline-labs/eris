# `eris gate` — gate receipts

A **gate** is a review step a change passes through: a premise check, a plan review, the final
gates before merge. A **gate receipt** records that a gate ran (or was skipped, and on whose
grant), what it judged, and the evidence it relied on. `eris gate` writes receipts to an issue
through the hosted gates store and reads them back to decide whether a change may close.

```
eris gate record <gate> --issue <KEY> [--verdict PASS|AMENDED|BLOCKING] (--artifact <path> | --review-report <file>...) [--rubric <name@version>]... [evidence flags] [--no-comment]
eris gate skip   <gate> --issue <KEY> --reason <why> (--authorized <grant> | --mandate <handle>) --artifact <path>
eris gate check  --issue <KEY> (--gates <a,b,...> | --profile <name> | --unlock merge|deploy|effect [--base <ref>]) [--expect <id,...>] [--ids] [--effort <level>] [--repo <owner/repo>] [--head-sha <sha>] [--diff-sha256 <sha256>]
eris gate ci     [--event <file>] [--registry <path>]
eris gate monotone  --base <ref> [--registry <file>] [--issue <KEY>]
eris gate schema    [profiles|ladder|review-report|surfaces]
eris gate linear-review --issue <KEY> --pr <N> [--repo <owner/repo>] [--wait|--no-wait] [--timeout <sec>] [--poll <sec>] [--no-request] [--dry-run] [--actor <who>]
eris gate parity    --old <cmd> --new <cmd> --corpus <file.jsonl> --mode identical|redesign [--normalize <cmd>] [--out <path>] [--input-mode stdin|arg] [--timeout <sec>]
eris gate remediate --issue <KEY> --on final-gates-fail|unlock-gate-fail [--doctrine <file>] [--cwd <dir>] [--actor <who>]

eris surface lock   <name> --reason <why> --authorized <grant> [--registry <path>]
eris surface unlock <name> (--authorized <grant> | --mandate <handle>) [--reason <why>] [--registry <path>]
eris surface digest [--since <n>h|<n>d] [--registry <path>]
```

Every verb signs in with `eris login` (the tracker org this directory acts as: `ERIS_ORG`, else
`repo.tracker_org` or `repo.org` in the nearest `eris.yaml`, else the default org); `ERIS_YAKS_TOKEN`, a `sib_` service token, wins when
set. No `eris.yaml` is needed. The store writes the issue's comment itself, with the org's own tracker
connection: eris never holds a tracker credential ([dev/GATES-CLIENT.md](dev/GATES-CLIENT.md)).

When the org's policy is pulled (`eris doctrine pull`, which `eris login` runs once), `--doctrine` and
`--profiles` default to the pulled, verified tree, and every receipt call names the bundle this
machine holds. A reply saying it is not the live one prints one
`WARN this machine's copy of the org's policy is not the live one ...: run 'eris doctrine pull'`; an
org that requires the live policy refuses the write (`doctrine-out-of-date`). An edited tree stops
every verb before anything is sent (`doctrine-local-modified`).

## record

Hashes the artifact, snapshots the active doctrine posture when there is one, uploads each media
file, and appends one `gate-receipt@v2` record. stdout is the new comment's id, which
`check --expect` takes.

- An artifact inside a git checkout with a hosted `origin` is recorded as repo, branch, commit and
  repo-relative path, so `check` finds it from any directory. It must be committed at HEAD and HEAD
  pushed (`gate-artifact-uncommitted` otherwise). Any other file is recorded by absolute path.
- A PASS or AMENDED receipt carries a gzip copy of the artifact (up to 48 KiB encoded) that `check`
  re-hashes once the file itself is gone. No copy is carried when the bytes are not UTF-8 text or the
  secret scan matches; a `WARN` names why. A `final-gates.diff` too large to carry, or withheld by the
  secret scan, is bound to git instead: the receipt carries a `diff-rebuild: repo=… base=… head=…`
  evidence line (no diff bytes) and `check` re-derives the diff from it.
- A `final-gates` receipt (and a file-backed `define-future` receipt, such as a note under `<git-dir>/eris/`)
  also carries `recorded-at: repo=… head=… branch=… pushed=…`: the HEAD and branch of
  the checkout that holds a committed artifact, else of the one `record` runs in (any caller-supplied
  `recorded-at:` text evidence is stripped before appending). `pushed` is the name the
  branch has on `origin` at that commit, when it differs. `check` needs them to tell
  [which branch](#one-issue-several-pull-requests) the final gates ran on, and `--unlock merge` uses them
  to prove a file-backed `define-future` receipt was recorded on this branch and PR (`fork..head`).
  For `final-gates`, a `WARN` says when the receipt names
  no branch (a detached HEAD), or cannot name the pull request's (it tracks another branch and is not pushed,
  or tracks none and `origin` has several there).
- Evidence: `--evidence <text>` (repeatable), `--log`, `--test-run`, `--e2e` (text files up to 16 KiB,
  carried inline with their sha256), `--review-report <file>` (a `review-report@1` file: YAML
  frontmatter with no `verdict` key plus prose body, strictly validated before anything is sent,
  stored with its canonical sha256, and rendered with a findings summary and prose preview),
  `--screenshot`, `--video` (up to 25 MiB, uploaded; `check` re-reads the stored asset's digest).
  Everything carried inline, `--authorized`, `--reason` and `--why` pass the secret scan first: a match refuses the record
  ([`gate-secret-detected`](ERRORS.md#gate-secret-detected), exit 2) and names the rule, never the text.
- A passing `understand-scope` may cross at most 3 surfaces registered in `.claude/surfaces.yml`. `record`
  counts those the branch changes since `--base` (default `origin/main`; the registry is read at the fork, the base's
  tip, `HEAD` and in the working tree) and the registered names on a `surfaces: <name>, ...` evidence line, which is how a
  scope recorded before any code declares what it will touch. More is refused before anything is sent
  ([`gate-mega-slice-uncarved`](ERRORS.md#gate-mega-slice-uncarved), exit 3) unless a
  `carve-override: <why>` evidence line says why the work is not split.
- `--artifact <path>` is required for a plain `record`. With `--review-report`, `--artifact` defaults to the first report file, `--actor` is refused ([`gate-actor-override`](ERRORS.md#gate-actor-override), exit 3, before any network call: the recording actor is bound to the runtime session or local user), and `--verdict` may be
  omitted: `record` derives `PASS` or `BLOCKING` from the report's findings, reviewer independence,
  actor binding, and refutation endorsements across the issue's prior receipts. Inside an active
  runtime session (`CLAUDE_CODE_SESSION_ID` or `OPENCODE_SESSION_ID`), passing an `--actor` that
  differs from that session is likewise refused (`gate-actor-override`, exit 3) on every gate and
  surface verb.
- In a build that computes a change's impact ([A distribution's gate](#a-distributions-gate)), the
  class, external doors, and replaced targets are read from the diff since `--base` (default
  `origin/main`): an `--impact` below the computed floor is refused before anything is sent
  (`gate-impact-below-floor`) unless `--authorized` carries a human grant (and `record` binds that
  waiver to `impact-floor-waived: <floor>`, rejecting caller-forged waivers that do not match the
  computed floor so waivers never silently survive later floor escalation); a floor gate's receipt
  (`final-gates`, `user-impact`) gains one `ingress: <door>` line per door the change adds or widens
  (so `deployed` owes its `first-contact`), and one `replaces: <ref>` line per detected replacement
  not already declared on the issue (unless a passing receipt explicitly declares `replaces: none <reason>`),
  printing a `WARN` on stderr naming each auto-appended `replaces:` target so callers know a `parity`
  receipt is now owed.
- A passing floor-gate receipt supersedes the one before it, so `record` carries that receipt's
  `replaces:` targets onto the new one and names them in a `WARN` on stderr. Pass
  `--evidence "replaces: none <reason>"` to withdraw them. A superseded `replaces: none <reason>` is
  not carried, since it spoke for an earlier change: give it again, or declare the targets.
- A passing receipt for a gate with an [evidence shape](#evidence-shapes) is refused before anything is
  sent when `check` would read it as `incomplete`
  ([`gate-evidence-incomplete`](ERRORS.md#gate-evidence-incomplete), exit 3), naming each bad or
  missing key. Each key takes its own line: `mode: identical; corpus: 95` is one line with one key.
- A passing (`PASS` or `AMENDED`) `define-future` receipt over a non-empty `eris.graph-target` delta
  with no `--screenshot` still records (exit 0) and prints the same `WARN burden:` line on stderr
  that `check` raises, pointing at `eris graph diff ... --image <png>`.
- `--mandate <handle>` (or `ERIS_MANDATE` when `--authorized` is absent and `--review-report` carries
  one unendorsed refuted `blocking`/`major` finding with no open `blocking`/`major` findings):
  validates handle shape, `session:<id>` actor, and canonical
  `sr:us:mandate:review:endorse?finding=<id>&work_ref=linear:<KEY>` scope locally before sending,
  holds the handle redacted until serialization, sends `mandate_handle` on `POST /v1/gates/receipts`
  for the gateway to spend one direct-root passkey use and stamp `gate-receipt@v3`, and fails closed
  (`mandate-not-stamped`, exit 3) if the gateway keeps v2 unstamped. When `--verdict` is omitted,
  `record` derives `PASS` with that pending endorsement (still requiring reviewer independence,
  fresh context, and matching recording actor). A `--authorized` flag beside `--mandate` is stored
  as context only; `--authorized` without `--mandate` ignores `ERIS_MANDATE`. Clean or non-report
  records never spend an ambient `ERIS_MANDATE`.
- `--mandate <handle>` on any other passing record covers the human acceptance the record makes. Each
  record makes at most one, and one that makes none is refused before anything is sent
  (`mandate-act-unsupported`):

  | Record | Scope the use must cover |
  |---|---|
  | `door-signoff` with exactly one `--evidence 'door: <door>'` | `door:signoff?door=<door>` |
  | `remediate`, `surface-widen` or `bleed-reducing` | `door:signoff?door=<gate>` |
  | `--review-report` with `--evidence 'door: review-stale:<gate>'` | `door:signoff?door=review-stale:<gate>` |
  | any other record with `--impact <class>` and no `--review-report` | `gate:lower_impact?impact=<class>` |

  A record `gate check` would ignore is refused the same way: an `AMENDED` `remediate`, a `door-signoff`
  naming a door from another row of this table, `--impact U3` (nothing is above it), or a
  `--review-report` with open blocking or major findings or not recorded by its own independent reviewer.
  `surface-widen` also needs a committed artifact (`gate-artifact-uncommitted`).

  Every scope also carries `work_ref=linear:<KEY>`. `door:signoff` needs a direct passkey root;
  `gate:lower_impact` may be delegated, on a handle whose scope names exactly that class. No
  `--authorized` is needed beside it, and a `gate:lower_impact` mandate also waives a computed impact
  floor. `ERIS_MANDATE` is never read for these: pass the handle in `--mandate`.

  When Mandate or prose cutover is active on the org (`mandate_active: true`, at or after
  `prose_cutover_at`, or server time cannot be verified against `prose_cutover_at`), `eris gate record`
  refuses to write a prose-only `--authorized` (or unstamped) passing receipt for `door-signoff`,
  `surface-widen`, `bleed-reducing`, `remediate` (`PASS`), or `--review-report` carrying
  `door: review-stale:<gate>` before uploading assets or posting anything
  ([`gate-door-signoff-unauthorized`](ERRORS.md#gate-door-signoff-unauthorized), exit 3), and refuses
  prose-only `--authorized` impact lowerings (`gate-impact-below-floor`, exit 3), rather than recording
  a receipt that `eris gate check` and `--unlock` reject as `prose-grant-retired`. Request a direct-root
  passkey mandate and record with `--mandate`:

  ```bash
  eris mandate request --scope "sr:us:mandate:door:signoff?door=<door>&work_ref=linear:<KEY>" --wait
  eris gate record door-signoff --issue <KEY> --verdict PASS --artifact <committed-note-on-pr-branch> --evidence "door: <door>" --mandate <handle>
  ```
- `--rubric <name@version>` (repeatable) records each rubric the artifact was judged against.
- `--why <reason>` appends a sanitized single-line `why: <reason>` text evidence entry explaining why
  the receipt was recorded (rejected if empty/whitespace, over 16 KiB, or secret-bearing). When
  `--why` is omitted and no caller `why:` line is supplied, `record` checks whether `HEAD` is a merge
  commit (2+ parents) and the issue already has an earlier receipt for the same gate; when both hold,
  it appends `why: main-merge (<12-hex HEAD sha>)`. Git and listing errors fail open (omitting `why:`)
  so recording is never blocked, and non-merge commits make no extra receipt listing call. Existing
  `gate-receipt@v2` and `gate-receipt@v3` schemas are unchanged.
- `--impact U0|U1|U2|U3` proposes the issue's user-impact class. A later receipt lowers a U2 or U3
  class only with `--authorized <grant>` or a `gate:lower_impact` mandate.
- `--no-comment` sends `no_comment: true` on `POST /v1/gates/receipts` so the store records the
  receipt without posting a Linear receipt comment (the field is omitted when `--no-comment` is not
  passed). stdout still prints the stored receipt id, stderr notes `no Linear comment posted` when
  the gateway replies `comment_posted: false` (and warns if the gateway did not confirm
  `comment_posted: false`), and `eris gate check` reads the stored receipt unchanged.
- A write the store rate-limits is retried a bounded number of times under the same comment id,
  which the store dedupes on.

## skip

Records a SKIPPED receipt: why the gate is not run (`--reason`, 12 characters or more), and the
grant behind the decision. A grant is one of:

| Grant | Holds when |
|---|---|
| a human one, `'<name> asked: <request>'` | always; it is recorded as given |
| `doctrine:<posture>` with `--doctrine <file>` | that posture is the active one and sets `gates.<gate>: off` |
| `repo:no-eris-yaml` | the gate is `define-future` and the git repo has no root manifest (`eris.config.ts` or `eris.yaml`) |
| a signed mandate, `--mandate <handle>` (or `ERIS_MANDATE` when `--authorized` is absent) | the actor is `session:<id>`, the handle is valid, and the gateway spends one use covering `gate:skip` for `<gate>` and `linear:<KEY>` and stamps `gate-receipt@v3` |

A grant that reads as a doctrine or repo grant in any other spelling is refused
(`gate-skip-unauthorized`). In a build that computes a change's impact, passing `--impact` below
the computed floor on `skip` is always refused (`gate-impact-below-floor`) before spending a mandate
or writing a receipt: skip receipts cannot waive a computed impact floor. `check` re-judges a doctrine or repo grant every time it reads the
receipt, so the skip counts only while the posture (or the repo) still bears it out.

When `--mandate` (or `ERIS_MANDATE`) is used, eris validates handle shape, session actor, and scope
locally before sending, holds the handle redacted until serialization, sends `mandate_handle` on
`POST /v1/gates/receipts`, and fails closed (`mandate-not-stamped`, exit 3) unless the gateway
returns a stamped v3 record hash. A `--authorized` flag beside `--mandate` is stored as context
only, while `--authorized` without `--mandate` ignores `ERIS_MANDATE`. The handle is never echoed.

### Cutover off prose skip authority

An org can set a cutover instant after which a skip is authorized only by a gateway-stamped mandate
use. The receipt listing names it as `prose_cutover_at` (an ISO timestamp; absent or `null` means
no cutover for the org). Past it:

- the store refuses a SKIPPED that carries no `mandate_handle` with 422 `prose_authority_retired`,
  so `skip --authorized '<name> asked: ...'` and `skip --authorized doctrine:<posture>` exit 3
  ([`gate-skip-prose-retired`](ERRORS.md#gate-skip-prose-retired)) and store nothing; `--mandate`
  stores `gate-receipt@v3` as before;
- `check` verifies every v3 `SKIPPED` receipt's `mandate.scope` against canonical
  `sr:us:mandate:gate:skip?gate=<gate>&work_ref=linear:<issue>` or an allowlisted covering role
  mandate scope (`sr:us:mandate:role:tpm@1?work_ref=linear:<issue>`) bound to the exact expected
  issue (mismatched, unregistered or non-skip role, non-role, unversioned, unbound, or
  extra-parameter scopes always read `unauthorized-skip`, never falling back to prose `authorized`
  or `repo:no-eris-yaml`); an
  unstamped SKIPPED created (by the store's time) at or after `prose_cutover_at` reads
  `unauthorized-skip`, while one created before it keeps the verdict it had;
- `eris gate record` refuses prose-only `--authorized` (or unstamped) passing writes on cutover gates
  (`door-signoff`, `surface-widen`, `bleed-reducing`, `remediate` `PASS`, and `--review-report` with
  `door: review-stale:<gate>`) before uploading assets or posting anything
  ([`gate-door-signoff-unauthorized`](ERRORS.md#gate-door-signoff-unauthorized), exit 3; and
  [`gate-impact-below-floor`](ERRORS.md#gate-impact-below-floor) for prose impact-class lowerings),
  printing the exact `eris mandate request --scope "sr:us:mandate:door:signoff?door=<door>&work_ref=linear:<KEY>" --wait`
  and `eris gate record ... --mandate <handle>` commands instead of recording a receipt `check` /
  `--unlock` would reject as `prose-grant-retired`;
- `check` and `check --unlock` accept a server-stamped direct-root (`id === root_id`) v3
  `door:signoff` `MandateStamp` matching
  `sr:us:mandate:door:signoff?door=<door>&work_ref=linear:<issue>` on `door-signoff` (human-before
  door class or unlock action `merge`/`deploy`/`effect`), `bleed-reducing` (`door=bleed-reducing`),
  `surface-widen`, and `remediate` `PASS` hand-off clears (`door=remediate`), always refuse
  delegated or mismatched v3 stamps (`mandate-scope-mismatch`), and reject un-stamped prose
  `--authorized` grants under `mandate_active: true` or created at or after `prose_cutover_at`
  (`prose-grant-retired`);
- `effectiveClass`, `effectiveClassForHead` (`--unlock`), and `judgeImpact` accept a server-stamped
  v3 `gate:lower_impact` `MandateStamp` matching
  `sr:us:mandate:gate:lower_impact?impact=<U0|U1|U2|U3>&work_ref=linear:<issue>` on `PASS`/`AMENDED`
  receipts to lower a guarded `U2`/`U3` class or waive a computed external-door impact floor, always
  refuse mismatched v3 stamps (never falling back to prose), and fail closed on un-stamped prose
  grants under `mandate_active: true` or created at or after `prose_cutover_at` (or with
  missing/unparseable store `created_at`);
- `lockState` (`--unlock`, `--announce`, `surface lock|unlock`, `surface digest`) accepts a
  server-stamped direct-root (`id === root_id`) v3 `surface:unlock` `MandateStamp` matching
  `sr:us:mandate:surface:unlock?surface=<surface>&work_ref=linear:<ledger>` on a `surface-lock`
  `AMENDED` receipt to lift a kill-switch lock, always refuses delegated or mismatched v3 stamps
  (staying locked), and fails closed (stays locked) on un-stamped prose lifts under
  `mandate_active: true` or created at or after `prose_cutover_at`;
- `check --profile` no longer records a doctrine skip for an `off` gate with no receipt: it prints
  `<gate>\tskipped\torg policy <posture> sets gates.<gate>: off` and records nothing, since the org's
  hosted policy is the authority for turning a gate off.

`repo:no-eris-yaml` on `define-future` (the only gate it pre-authorizes) is unaffected: its skips
are still written and judged as before; on any other gate it is refused like a prose grant.

An instant that cannot be checked never keeps a prose skip passing. A listing whose `prose_cutover_at`
or any receipt's `created_at` is not a timestamp is refused (`gate-contract-mismatch`, exit 3), and the
gateway answers 503 rather than "no cutover" when it cannot read the org's cutover setting.

## check

Reads the issue's receipts and prints one row per gate, `<gate>\t<status>\t<verdict>`; the latest
receipt per gate, ordered by the store's `created_at` UTC epoch milliseconds (ties go to the later
row), decides. An undecodable structured receipt record in `listing.receipts` (unknown schema version
or malformed receipt), an unparseable/timezone-less `created_at`, or any undecodable gate-receipt
comment marker counted in `listing.invalid` (`!Number.isSafeInteger(listing.invalid) || listing.invalid !== 0`)
fails closed (`gate-contract-mismatch`, exit 3) across `gate check`, `gate check --unlock`,
human sign-off checks, `gate record` prior-receipt lookups, and `gate remediate`, while non-receipt
comments are ignored. Exit 0 when every row passes, 3 otherwise (`gate-check-failed`).

With `--ids` (opt-in; cannot be used with `--unlock`), each gate row (named gates, forbidden gates,
derived `first-contact`, unclassified `parity`, and derived floor requirement rows) appends its
matched receipt comment id — or `-` when no receipt exists — as a fourth tab-separated column:
`<gate>\t<status>\t<verdict>\t<comment-id|->`. Auto-recorded doctrine and `repo:no-eris-yaml` skips
emit the comment id they wrote. Summary and meta rows (`burden`, `@impact`, `@parity`, `@floor`,
`@door`, `@remediate`, `@asks`) have no single receipt and keep their existing format. Callers can
rebuild `--expect` from the fourth column of non-`@`, non-`burden` rows without listing comments.

### Statuses

| Status | Meaning | Passes |
|---|---|---|
| `pass` | PASS or AMENDED, and the artifact (or its verified stored copy) hashes as recorded | yes |
| `skipped` | SKIPPED on a grant that still holds | yes |
| `deferred` | the posture runs the gate `once-at-end`, and `final-gates` is not being checked; or a declared ingress's `first-contact` has not passed, and the check names neither it nor `deployed` | yes |
| `absent` | a profile's forbidden gate with no receipt | yes |
| `missing` | no receipt | no |
| `incomplete` | it would pass, but its evidence lacks the lines its gate's shape names ([Evidence shapes](#evidence-shapes)); the WARN names each missing line | no |
| `bad-digest` | evidence no longer matches its sha256, or its stored asset is gone | no |
| `blocking` | a BLOCKING verdict, a failing review report, or review-report evidence in a build with no registered review skills | no |
| `review-stale` | a review report's skill or vocabulary moved on `main` (or could not be verified) and the receipt carries neither a matching direct-root v3 `door:signoff` stamp (`door=review-stale:<gate>`) nor (when Mandate is inactive and pre-cutover) a human grant; a vocabulary edit on `HEAD` that is strictly monotone-tighter than `main` is judged against `HEAD` | no |
| `unresolved` | the artifact's repo has no checkout here, in `~/.eris/clones.json` or the harness clone and no stored copy verifies, or a review report's target head/diff cannot be resolved from a local checkout or explicit `--head-sha` / `--diff-sha256` | no |
| `drift` | the artifact or review-report target changed after it passed | no |
| `other-branch` | a `final-gates` receipt passes, but it was recorded on another branch, or at a commit that is not the checked branch's own ([Slices](#one-issue-several-pull-requests)) | no |
| `unauthorized-skip` | SKIPPED with no grant, a v3 `SKIPPED` whose `mandate.scope` matches neither `gate:skip` for `(gate, issue)` nor an allowlisted covering role mandate (`role:tpm@1`) bound to `issue`, or an unstamped one created at or after the org's [prose cutover](#cutover-off-prose-skip-authority) | no |
| `doctrine-stale` | a doctrine or `repo:no-eris-yaml` skip the posture or repo no longer bears out, or a doctrine skip of a [review no posture can turn off](#reviews-a-posture-cannot-turn-off), or of a gate the posture's `profile_gates` raises on the `--profile` checked | no |
| `forbidden` | a profile's forbidden gate that has a receipt | no |

### One issue, several pull requests

`check` reads a gate's latest receipt on the issue, whichever pull request it was recorded for. For
`final-gates` that would let the next slice read green on the last slice's proof, so a passing receipt must
also be the checked branch's own. Otherwise the row reads `other-branch` and fails.

- **The branch** the receipt names (`recorded-at:`, else its committed artifact's) must be the one checked: the
  event's head ref under `gate ci`, else the checked-out branch, else, for a detached or `--head-sha` head, a
  branch whose tip it is. A branch pushed under another name goes by both.
- **Each commit** it names must be in the head's history and not already on the base (`--base`, or origin's
  default branch), so a branch name used again does not pass on work that is already merged. A squash merge
  hides that: keep the branch, merge the default branch back into it, and its next pull request still passes on
  the last one's receipt. Start the next slice on a new branch, locally too: a local
  name used again answers for its last receipt until it tracks, and is pushed to, the new branch.
- Commits added after the receipt do not change the answer, and neither does the merge: a head on the default
  branch is no slice, so `check` on `main` reads as it always did.

Record `final-gates` again after a rebase or a rename, or when the receipt was recorded before the work was
committed. Where the local branch and the pull request's have different names, push before recording. Record in a
checkout of the pull request's own repo: with `--head-sha`, and under `gate ci`, a receipt from a fork, from the
repo's old name, or over an artifact committed in another repo reads `other-branch`.

Only the latest receipt is read, so while two slices are open, recording one makes the other read `other-branch`
until its own is recorded again. A SKIPPED `final-gates` is not held to a branch: it covers the issue. `--pr`
picks no branch here: from a checkout of the default branch, name the pull request's head with `--head-sha`.

The row passes with a `WARN` when the question cannot be answered here:

- the receipt names no commit or no branch (recorded before receipts carried `recorded-at:`, or detached);
- no branch is known to be the one checked: a merge checkout, or a branch cut from the recorded one (`git
  checkout -b two origin/one`) and not pushed yet, which looks like a renamed checkout of it;
- the clone is shallow, so it may not show the commit or whether it is merged (a complete clone that lacks the
  commit fails the row);
- origin's default branch is not known and there is no `--base`;
- the receipt names another repo and there is no `--head-sha`, `--repo` names one with no checkout here, or the
  check runs outside a checkout with a hosted `origin`.

### Evidence shapes

A verdict alone does not show that a merged change is live or that a replacement preserves incumbent
behavior. Four gates are held to the lines their receipt carries, read from its text evidence
(`--evidence`) and its artifact, a leading `- ` and backticks ignored, keys matched
case-insensitively at the start of a line:

| Gate | Lines a passing receipt carries |
|---|---|
| `zero-downtime` | `skew old->new: <result>` (an old caller against the new callee) and `skew new->old: <result>` (a new caller against the old callee), plus `enforced-by: preflight\|fallback\|atomic <how>`: the deploy path refuses the wrong order, the caller falls back when the new callee is absent, or both ship as one deploy unit. A stated order ("deploy A, then B") is not enforcement. |
| `first-contact` | `delivery: <id>`, `status: <code>`, `log: <line>`, `effect: <downstream effect>`: one real delivery from the real sender, accepted. |
| `deployed` | `merge: <sha>`, one `version: <unit> <sha>` per deployed unit, each SHA the merge's (either a prefix of the other), and `smoke: pass <what ran>`. Or, for a repo with no deploy step, one `deploy: none <why>`. |
| `parity` | `mode: identical\|redesign`, `corpus: <N inputs, source>`, `diff: <0\|delta summary>`, `waived: <none\|delta -> ref>`, `tests-transferred: <summary>`, and `e2e: <run + observed output>`. In `identical` mode `diff` must be `0` or `none` and `waived` must be `none`; in `redesign` mode every non-zero diff requires an explicit `<delta> -> <decision/issue ref>` waiver (never `none` or uncited). |

Any receipt on the issue whose evidence carries an `ingress: <name>` line declares a new public
ingress (a webhook, an OAuth callback, a vendor push), and the issue then owes `first-contact`
whatever its class. It is owed after the deploy, because a real delivery needs the ingress live: a
check that names a floor gate (as `--profile` and `gate ci` do) reads it `deferred` until it passes,
and a check that names `deployed` (or `first-contact` itself) fails until it passes; `SKIPPED` never
meets it.

Each gate's latest `PASS` or `AMENDED` receipt on the issue (by server `created_at`, ties to the later row;
`BLOCKING` and `SKIPPED` receipts neither clear `@parity undeclared` nor erase an earlier passing target) whose evidence
carries an active `replaces: <target>` line (anything other than an explicit non-replacement
`replaces: none <reason>`, `replaces: none; <reason>`, or `replaces: none (<why>)`; punctuation
separators `;`, `,`, `.`, `-`, `–`, `—`, `:`, `(` are accepted with an alphanumeric reason, while
bare `replaces: none` and reasonless punctuation fail closed) declares a migration or replacement and
adds `parity` to the required pre-merge floor whatever the class: a floor check (`final-gates`,
`user-impact`, `--profile`) prints a `parity` row and fails until a passing shaped `parity` receipt
is recorded; `SKIPPED` (doctrine or human) never meets it. Re-recording the declaring gate as `PASS` or `AMENDED` with
`replaces: none <reason>` supersedes the earlier receipt for that gate.

`deployed` is the issue's last door: `eris gate check --issue <KEY> --gates deployed` passes once what
merged is what runs, and a declared ingress has accepted a real delivery.

### Profiles and doctrine

`--profile <name>` checks the gates a work profile requires (built in: `spine`, `deep`; else the
org's pulled `profiles.yaml`; `--profiles <file>` reads a YAML map instead, where an entry may be
`{ require: [...], forbid: [...] }`). Under a profile each gate's mode comes from the active posture:
an `off` gate with no receipt gets a doctrine SKIPPED recorded for it, a `once-at-end` gate reads
`deferred` until `final-gates` is checked, and `define-future` in a git repo with no root manifest
gets a `repo:no-eris-yaml` SKIPPED. `--dry-run` prints those skips as
`<gate>\tskipped\t<reason>` and records nothing.

### Reviews a posture cannot turn off

A posture's `off` on `plan-review` or `adversarial-review` does not hold for a tier-1 change. With no receipt
the row reads `missing`, and a doctrine skip recorded earlier reads `doctrine-stale` (under `--gates` too); the
`WARN` says why. This is judged by what the posture does, not by its name:

| The change | A posture's `off` |
|---|---|
| touches a path registered in `.claude/surfaces.yml` (and in a `--registry` you name, read beside it), read at the merge-base, the base's tip and the head, so a branch cannot unregister the surface it changes | refused |
| is in a repo with a root `eris.config.ts`, `eris.yaml` or `pragma.ts` and no registry on its base, and changes anything but `thoughts/` and the registry itself | refused |
| cannot be read: no checkout, no base, [several merge-bases](#several-merge-bases), a git failure, a `--registry` that names no file, or a registry that does not decode while no other one registers a changed path | refused |
| anything else | holds |

The change is `--base` (else origin's default branch) to `--head-sha`; with no `--head-sha`, to `HEAD` and to the
working tree with its untracked files, together. When no commit is part of it (a merged branch, or a check run from
the default branch while the work is on another), the `off` holds and a `WARN` says nothing was judged: name the work with
`--head-sha`. `gate ci` judges the pull request's head against its base. A `once-at-end` review still reads `deferred` until
`final-gates` is checked. To clear the row, run the review and record it. A human can still skip it: with `eris gate skip --mandate`, or
with an `--authorized` grant recorded before the org's [prose cutover](#cutover-off-prose-skip-authority).

A `--profile` that lists `final-gates` but not `plan-review` gains a `plan-review` row when the change touches a
registered surface or has [several merge-bases](#several-merge-bases), unless the profile forbids it; when the change cannot be read, a `WARN` says so. The merge is judged separately: a posture's `gates` never lower a
surface's [unlock bar](#unlock---unlock), so `--unlock merge` still asks for the reviews it names.

**Adopting it.** A repo with a manifest and no registry adds one with `eris gates init`, then replaces the
placeholder with its real tier-1 paths: until it does, the starter matches no file and holds nothing. Add
it in a change of its own: beside other work it cannot clear that work, since a change would then draw its own bar.
Under a posture that leaves both reviews on, nothing changes.

### In-flight issues

An org that raises its policy (say from a posture that turns `plan-review` off to one that runs it) does
not fail the issues already under way. The gateway keeps an issue whose first receipt predates the raise on
the policy it was working under, and `check` and `ci` say so on one row:

```
@grandfathered\t<first receipt>\t<posture kept> -> <live posture>
```

- The profile, the gate modes, the `doctrine:` skips, the impact floor and the unlock bar are all judged on
  the policy kept. `record` and `skip` cite it too.
- Only a raise is held off. A save that loosens the policy applies at once, and so does one that loosens
  some dials while it tightens others.
- The org's floor (`mandated.yaml`) is always today's.
- An issue with no receipt before the raise runs the live policy. There is no flag to ask for an earlier one.
- When the gateway cannot be asked and nothing [scoped](DOCTRINE.md#scoped-policy) may govern, `check` prints a `WARN` and judges on the pulled policy.

### The derived rows

After the gate rows, in this order:

- `burden\t<pass|unmet>\t<kinds>` with `--burden <rubric> --base <ref>`: the paths changed since
  `--base` (committed `merge-base..headSha` when explicit 40-hex `--head-sha` is supplied, else
  working tree plus untracked files against `merge-base(base, HEAD)`) resolve to surfaces through
  the root manifest's `discover.paths` read from both `merge-base` and target head (refusing
  symlinks/gitlinks, unioning per-side claimants so the head cannot drop or shadow a merge-base
  claim; the most specific claim per side wins), and the passing receipts must carry every evidence
  kind the rubric says those surfaces owe. An estate with leaf `eris.yaml` files on either side, or
  a non-40-hex/unknown `--head-sha`, is refused (`gate-burden-unresolved`): this build reads the
  root's claims only.
- `first-contact\t<status>\t<verdict>` when a receipt declares an ingress and the check names a floor
  gate or `deployed` ([Evidence shapes](#evidence-shapes)).
- `@impact\t<pass|refused|below|undeclared>\t<computed floor, or ->` when the check names a floor gate
  and the build computes the change's impact from its diff since the base (`--base`, the PR's base
  under `gate ci`, else `origin/main`). It fails as `refused` when the change breaks an external door
  (one that lost its auth, say), `below` when the issue has no user-impact class or its class is under
  the computed floor and no receipt at that class carries a human grant (the requirement rows and
  `@door` are then held at the computed floor), and `undeclared` when the change adds a door no gate's
  latest passing (`PASS`/`AMENDED`, ordered strictly by server `created_at`) receipt names on an
  `ingress:` line; recording `final-gates` again writes it. It never owes `first-contact` itself,
  which waits for `deployed`.
- `@parity\tundeclared\t<refs>` when the check names a floor gate and `changeImpact.replaces` names
  one or more replaced targets that no gate's latest receipt declares (and no gate's latest receipt
  clears with `replaces: none <reason>`). Recording `final-gates` again auto-appends each undeclared
  target as `replaces: <ref>`, which then requires a passing `parity` receipt on the pre-merge floor.
- Naming a floor gate (`final-gates`, `user-impact`): one row per requirement of the issue's
  user-impact class (including any active posture `policy.user_impact[class]` raises, with or without
  `--profile`, plus `parity` whenever any gate's latest receipt declares an active `replaces: <target>`),
  then `@floor\t<pass|unmet|unclassified>\t<class>`, then
  `@door\t<rung>\t<class>`. The door's rung comes from the ladder file (`--ladder`, or the build's;
  none: U0/U1 at the auto rung and U2/U3 at the human-after rung), lifted by the posture's `lifts`
  only when the latest `bleed-reducing` receipt passes AND carries a human `--authorized` grant (or,
  under `mandate_active: true` or past `prose_cutover_at`, a direct-root v3 `door:signoff` mandate
  stamp for `door=bleed-reducing`), and capped by its `ceilings`. When a change crosses multiple
  human-before surfaces, `@door` lists all human-before doors (comma-separated) and the check requires
  passing, head-bound `door-signoff` coverage for **every** human-before door (resolved chronologically per
  door so distinct v3 `door:signoff` stamps or multi-line pre-cutover prose sign-offs cover each door
  while a blanket or matching `BLOCKING` receipt revokes prior sign-offs). At the human-before rung
  the check fails unless each human-before door has a passing `door-signoff` receipt with a direct-root
  (`id === root_id`) v3 `door:signoff` mandate stamp (or, before the org's `prose_cutover_at`, a human
  `--authorized` grant plus an exact `door: <door>` text evidence line matching that door — `eris gate
  record door-signoff` refuses a `PASS`/`AMENDED` receipt missing a human grant or using prose-only
  `--authorized` while Mandate / prose cutover is active with `gate-door-signoff-unauthorized`; past
  `prose_cutover_at` or under `mandate_active: true`, un-stamped prose fails as `prose-grant-retired`,
  and any delegated or mismatched v3 stamp fails as `mandate-scope-mismatch`).
  **Human-before `door-signoff` head-binding policy:** when `--head-sha <sha>` is supplied to `check`,
  a human-before `door-signoff` requires a committed `git` artifact whose commit is bound to `--head-sha`
  (`commitBoundToHead`: `file` artifacts, missing commits, repo mismatches, or code changes after
  sign-off fail closed as `stale-head`, a [merge of the base](#merges-of-the-base) included). When `--head-sha` is omitted, a
  committed `git` `door-signoff` checked from inside a checkout of that same repository is bound to
  checkout `HEAD` (failing closed as `stale-head` if non-`thoughts/` paths changed, or a merge came, after sign-off),
  while `file`-artifact sign-offs (such as Workbench `<git-dir>/eris/` notes or out-of-tree gate
  notes) and cross-repo checks outside the artifact's repo verify artifact hash integrity only
  (`--unlock` always requires a head-bound committed `git` artifact).
- A change under a frontend root needs a browser run for its `e2e` row. The roots are
  `repo.frontend_roots` (a list of repo-relative directories) in the checkout's root manifest,
  read from both the target head (working tree when `--head-sha` is omitted, or the committed
  `--head-sha` tree when supplied, rejecting symlinks/gitlinks) and the merge-base, so a change cannot
  drop its own. When the class owes `e2e` and a changed path since the base (`--base`, the PR's base
  under `gate ci`, else `origin/main`; committed `merge-base..headSha` when `--head-sha` is given,
  else working tree plus untracked files) sits under one, a passing `e2e` receipt with no
  `--screenshot` or `--video` reads `incomplete`: a log alone, such as an API-only run, does not show
  that a page was driven. An unreadable list, non-40-hex/unknown `--head-sha`, symlinked `eris.yaml`,
  or listed roots with no diffable base fails the check (`gate-frontend-unresolved`). A check run
  outside a git checkout reads no change.
- `@remediate\t<ok|pending|violated|hand-off>\tround <n>/<max>` when the issue has a `remediate`
  receipt: partitions review reports into rounds chronologically, checks actor separation with
  canonical actor/session normalization (`normActor` / `sameActorOrSession`: a remediator or launched
  remediation session is never the original author; a re-reviewer is a valid reviewer identity who
  never authored any round `0..k` and never reviewed an earlier round) and fresh heads (normalized
  case-, whitespace-, and prefix-insensitively over valid hex OIDs), checks the remediation diff
  against `.claude/surfaces.yml`, `gates.yaml`,
  `.gates/jwks.json`, surface vocabularies, review/audit skill directories, and any configured
  `--registry` path and its declared `class_taxonomy`/`review_skills` (failing closed if git cannot
  diff the span or read the registry), and fails (`violated` or `hand-off`, exit 3) until the
  violation is fixed or a human-granted `remediate` PASS clears the hand-off.
- Naming `final-gates` (or with `--asks`): `@asks\t<clear|open>\t<n>`, the open blocking asks bound to
  the issue (and, with `--pr <N>` or under `gate ci`, to that pull request). In a PR context (`--pr <N>`
  or `gate ci` when the event carries `pull_request.number`), asks scoped to a different `binds.pr` (or
  a different `binds.repo` when both repos are known) do not block sibling PRs on the same issue, while
  issue-wide asks (no `binds.pr`) still block every PR and issue-level checks (no `--pr`) still hold on
  every open blocking ask bound to the issue. Every page of each listing is read. Any matching open
  ask fails the check; an asks API
  that cannot be read fails it too, never reading as "no asks". `--asks` also prints the result as one
  JSON line.

### Review reports

When the build composes `gatePlugin({ reviews })`, `check` (and `ci`) judges `review-report@1`
evidence on a receipt: the review skill must be registered (against `reviews.skills`, when supplied,
and the merge-base `review_skills` during `ci` unlock), the recording actor must match
`reviewer.actor` and must not be a subagent (`subagent:...`) or machine actor (`doctrine:...`,
`repo:...`), when `actor_info` is present its `kind` must agree with the actor (`session:` iff
`kind === "session"`) and `launched_by` must not name `author.actor`, no `blocking`/`major` finding
may remain open or unendorsed-refuted, the reviewer must be independent of the author in a fresh
context, `classes_checked` must cover every class in the vocabulary at `main` (or at `HEAD` when the
PR itself adds monotone-tighter class sections on top of `main`'s exact vocabulary bytes), `effort`
must meet `--effort` (or a bar gate's `:<effort>` qualifier, over `low < medium < high < xhigh < max`,
failing closed on any unknown rank), `target.repo` must be a valid `<owner>/<repo>` slug matching
the checked repository when known (`--unlock`, `gate ci`, or standalone `--repo <owner/repo>`, which
also scopes `--pr` asks context without breaking cross-repo checks when omitted), and `target.head_sha` /
`target.diff_sha256` must match `--head-sha` / `--diff-sha256` (or the target checkout's `HEAD` and
merge-base diff); if neither a local checkout of `target.repo` nor explicit `--head-sha` /
`--diff-sha256` resolves both head and diff, the gate fails closed as `unresolved`. Unbound, subagent, self-reviewed, non-fresh, author-launched, bad-digest,
unregistered-skill, or below-effort receipts never enter the issue's known-reviewers set. A `refuted` `blocking`/`major` finding holds when a second
independent reviewer records its refutation on the same gate, when a passing `gate-receipt@v3` on
the same `(issue, gate)` carries a server-stamped direct-root (`id === root_id`) `review:endorse`
`MandateStamp` matching `(finding, issue)` and the same finding row, or (when `GET /v1/gates/receipts`
reports `mandate_active` not true and the receipt's server `created_at` is strictly before any
`prose_cutover_at`, and the vouching human-grant receipt was also created before `prose_cutover_at`)
when a passing human-grant receipt's actor agrees with it. When `mandate_active: true` or the
receipt was created at or after `prose_cutover_at` (or either timestamp does not parse), un-stamped
human names fail closed (`self-refuted`), as do delegated child stamps (`id !== root_id`), wrong
findings, wrong issues, and row swaps. If the skill or vocabulary moved on `main` (or could not be
verified), the gate reads `review-stale` unless the receipt carries a direct-root (`id === root_id`)
v3 `door:signoff` `MandateStamp` for `door=review-stale:<gate>` on the issue, or (only when
`mandate_active` is not true and the receipt was created before any `prose_cutover_at`) a human
`--authorized` grant — except that when `HEAD` modifies the vocabulary strictly monotonically tighter
than `main` (matching `main`'s exact bytes, no symlinks), the review is judged against `HEAD`'s
vocabulary sha256 and class list while `skill` staleness still applies and non-tighter `@governance`
edits still require human sign-off. Without `reviews` (the public default), any `review-report`
evidence fails closed as `blocking`.

Note on trust boundary: refusing `--actor` on `--review-report` and across active runtime sessions
closes CLI-level actor spoofing, and Mandate `review:endorse` stamps (`gate-receipt@v3`) close
prose-grant spoofing on Mandate-active orgs. Because `CLAUDE_CODE_SESSION_ID` and
`OPENCODE_SESSION_ID` are local process environment variables, defending against a caller that
forges its own process environment or posts directly to the receipt API requires server-authenticated
per-session identity or cryptographic reviewer attestations.

### Merges of the base

A receipt is bound to the head when it was recorded there, or at an ancestor with only `thoughts/` paths
changed and no merge since. An unchanged tree is not enough once there is a merge: a merge with `-s ours`, or
a clean one then reverted, leaves the tree as it was and drops the base's work.

On a merge into a verified target, a `door-signoff`, `posture-check` or `adversarial-review` receipt also
stays bound across merges of the target, when all of these hold:

- **History.** Since the receipt, the head's first-parent chain holds only commits that change nothing outside
  `thoughts/`, and two-parent merges whose tree is git's own clean merge (`git merge-tree`) of the branch and a
  commit on the target's first-parent chain. The merge-base before and after is on that chain too.
- **The change.** The branch's net change (files, modes, blobs; `thoughts/` left out) is the same against both
  merge-bases, and no commit on the target since the first one touched a file the change edits, even to put it back.
- **The bar.** No commit on the target since then touched the surface registry, a class list (or any file in
  `docs/dev/surfaces/`, `docs/vocabulary/` or `thoughts/vocabulary/`), a review or audit skill, a `gates.yaml`,
  `.gates/jwks.json` or the root eris manifest.
  Nor did the branch's own notes since the receipt: a class list may sit under `thoughts/`.
- **Doors.** The registry links no external door (`entrypoints:`). Which doors reached the change at the earlier
  commit cannot be read back, so a repo that links any keeps the strict rule.

Anything else reads `stale-head` and names the first condition that failed. "On the target" means up to the
target's tip, whether or not the branch has merged that far: run `git fetch` first.

The target is verified under `--unlock merge --pr <N>`, which reads the tip of the branch the pull request
targets whatever `--base` names, and in `gate ci`, which reads it from the event. `--unlock merge` without
`--pr`, `--unlock deploy` and `effect` (which run the whole tree), and a plain `gate check` keep the strict rule.
So does every other head-bound receipt: `surface-widen`, a `user_impact` class (except file-backed `PASS`/`AMENDED` `understand-scope` carrying `recorded-at:`, which uses `understandScopeBound` for PR-range validity while still requiring strict head-binding on `recorded-at:` to lower a prior class), `linear-review` and an
`unlocked-<action>` announcement. `define-future` is a planning-stage, strictly door-closing signal: a verified
`git` artifact or a verified `file` artifact (such as a note under `<git-dir>/eris/`) carrying `recorded-at:`
provenance recorded on a commit of the PR (`fork..head`, matching a valid `<owner>/<repo>` slug and, for earlier commits naming a branch, matching the checked branch) stays bound across later PR commits
and merges of the base, while unbound file artifacts (no `recorded-at:`), missing/invalid repos, commits already on the base (including
earlier merged slices or squash-merged parent slices from another branch), off-branch commits, wrong-repo artifacts, and git errors fail closed as `stale-head`.

**The bar it was judged against.** Under `--unlock` and in the unlock leg of `gate ci`, a bound sign-off or
bar receipt must also have been judged against everything the change is held to now. CI checks out a merge
commit, so its registry can be newer than the branch's. The receipt reads `stale-head` when, since it was
recorded, a file of the change has come under a surface it was not under, a class list it is judged by has
changed, a file it edits has become a governance file, or a linked door that crosses a surface was linked. A new signature at
the same head does not help: merge the base into the branch, then record it again. Registry edits that do none of
these leave the receipt alone.

The profile leg of `gate ci` holds review reports to less. Once the branch edits a class list or other governance file
after a review, even to put it back and even under `thoughts/`, the report is no longer bound and reads `drift`. The
class list and review skill the report itself names count too, whether or not a registry lists them, and those two
hold in a plain `gate check` as well. A report that names its list by a path git does not use (absolute, `..`) or
through a symlink is not bound past its own commit. What
the base changed since is seen there through the report's freshness check and, after a merge, the conditions above.
That leg binds no receipt without a report to the head: a `posture-check` or `door-signoff` is held to it by the unlock
leg alone, and only where the merge needs one.

Not covered:

- With no merge since the receipt, the target may have edited a file the change also edits, taken part of the
  change and reverted it, or added code through which an already linked door reaches the change. CI judges the
  merged tree and prints the `@reach` rows, but the receipt still holds.
- A gate note committed after the receipt holds even where a registered surface covers `thoughts/`, though it may be
  the first file of the change that surface covers. A class list or other governance file there does not.
- Across a merge, the target may have changed code that the change calls but does not edit. Tests judge that.
- A receipt does not name the branch the pull request targeted, so record it again after a retarget.
- A branch commit pushed onto the target by fast-forward cannot be told from the target's own history.

### Unlock (`--unlock`)

`eris gate check --issue <KEY> --unlock merge|deploy|effect [--base <ref>] [--repo <owner/repo>] [--head-sha <sha>] [--registry <path>] [--target <owner/repo>] [--effect-kind <kind>] [--announce]`
evaluates whether a one-way action on the registered surfaces a change crosses may proceed without a
human, against `.claude/surfaces.yml` at the merge-base of `--base` (default `origin/main`) and
`HEAD`. It is exclusive with `--gates`, `--profile` and `--burden`, and refuses `--dry-run` (omit
`--announce` to observe `--unlock` without writing).

- `--unlock deploy` requires a non-blank `--target <owner/repo>`: deploying to a system another owner holds
  (`foreign-deploy`) never unlocks automatically, even when no registered surface, governance file, or linked door is crossed.
- `--unlock effect` requires a non-blank `--effect-kind <kind>`: a kind containing a data-destroying segment
  (`drop`, `delete`, `truncate`, `destroy`, `purge`, `wipe`; `data-destroying-effect`) never unlocks
  automatically, even when no registered surface, governance file, or linked door is crossed.
- A hard rule yields only to a passing human `door-signoff` receipt bound to the head that carries
  both `door: <action>` and `hard-rule: <id>` evidence lines (printing `@hard-rule\toverridden\t<id>`).
- Non-skipped `define-future` receipts must carry PR-range provenance matching the repo on a commit of this PR
  (`fork..head`): either a committed `git` artifact with a full 40-hex commit SHA, or a verified `file` artifact
  carrying a `recorded-at:` evidence line (automatically attached by `eris gate record define-future` and
  `eris gate record understand-scope`). Unbound file artifacts and earlier slices' commits fail closed as
  `stale-head`. An `understand-scope` receipt must likewise be bound to this PR (`fork..head`, failing closed
  on detached earlier commits or unverifiable branch provenance); one carrying a held `one-way-door` trigger
  (`trigger: one-way-door`, inline or in its verified artifact, monotonically across history) raises `@door` to
  `one-way` even when `define-future` is empty and `user_impact` is `U1`, and fails closed on tampered evidence
  digests, failing/unauthorized verdicts, unverifiable artifact bytes, or stale/unbound receipts. File-backed
  `PASS`/`AMENDED` `understand-scope` receipts carrying `user_impact` verify through the same `recorded-at:` PR-range
  and branch provenance check (`understandScopeBound`), while lowering a prior class still requires strict head-binding
  on `recorded-at:` (`commitBoundToHead`). `SKIPPED` receipts, `surface-widen`, and other `user_impact` receipts must be strictly bound to
  the PR head (a git artifact with a full 40-hex commit SHA at the head, or at an ancestor with only `thoughts/`
  gate notes changed and no merge since): stale or unbound receipts fail closed to `one-way` / uncovered, while
  earlier `define-future` history, `understand-scope` `one-way-door` triggers, and guarded `U2`/`U3` classes remain monotonic. An unreadable or invalid doctrine
  (or one with no active posture) fails closed on two-way surface crossings and governance diffs as well.
- `--announce` records idempotent `unlocked-<action>` receipts on each crossed ledger (and on the
  issue itself, unless a crossed, door-reached, or governed surface uses the issue as its ledger)
  using a deterministic comment id derived from `(ledger, action, head, baseline)` (with 40-hex SHAs
  normalized to lowercase), re-reading each distinct crossed, door-reached, and governed surface
  ledger's lock state, decoded records, and (for crossed surfaces) change budget before writing
  (refusing with zero writes if locked or exhausted on any unannounced surface or on a retry of a
  previously overshooting announcement), refreshing each crossed ledger after its write, failing
  closed deterministically by store `(created_at, comment_id)` order when concurrent runs overshoot
  `change_budget` so at most `change_budget` writers unlock, and re-reading door-reached and
  governed surface locks and budget slots after writes before returning `unlocked`.
  The announcement is also raised as one non-blocking ask on the issue
  ([ASK.md](ASK.md#asks-eris-raises-itself)); an ask that cannot be raised fails
  the command with its `asks-*` slug, and a re-run raises it.
- `--pr <N>` resolves PR `#<N>`'s head commit through `gh` against the checkout's `origin` remote and
  refuses (`gate-unlock-unresolved`, exit 3) if `gh` fails, `--head-sha` disagrees, or `HEAD` is
  neither the PR head nor the clean two-parent merge of `--base` and the PR head, or, on a
  merge, if `--base` does not leave the branch the PR targets where the PR head does — so running from an
  unrelated branch never answers `@unlock not-needed`. It is required when an external PR-scoped review
  gate (`linear-review`) sits in the bar so PR-number binding is verified, and it names the pull request
  in a `linear-review` dispatch row (`<N>` when absent).
- On `--unlock merge`, a repository-root `gates.yaml` (`schema: gates-policy@2`) is read and validated
  strictly across the merge-base, `HEAD`, and the working tree (failing closed with
  [`gate-policy-invalid`](ERRORS.md#gate-policy-invalid) when unreadable, symlinked, or malformed).
  Matching rules that require receipt gates (`receipt:<gate>` or `{ receipt: <gate>, allow_skipped?, require_human_grant?, effort? }`)
  are unioned monotonically across sides (so a PR cannot weaken or drop merge-base rules), print
  `@policy-rule\t<rule-id>\t<matched-files>` plus each required gate row, never return
  `@unlock\tnot-needed\tmerge` while any required receipt is missing, blocking, stale, or disallowed
  `SKIPPED`, emit the matching `@dispatch` row for `adversarial-review` or `linear-review`, and name
  the triggering `gates.yaml` rule and matched file(s) in refusal output.

#### Other open pull requests in the diff

An issue's receipts speak for its own pull request. A stacked one judged against `main` also carries its
parent's commits, so on `--unlock merge`, once anything is crossed or `--base` is off origin's default branch, check lists the open pull requests with
`gh` and prints one `@contains\t#<n>\t<head>` row per other one that owns a commit in `<base>..<head>`. Any
row keeps the merge human-signed, whatever this issue's door reads.

- One shared commit is enough, so a parent that gained commits, or merged this branch in, still counts.
- A child pointed at `main` before its parent merged shares the parent's commits too, so it holds the
  parent as well. Give the child its parent's branch as base, then judge it with `--base origin/<that branch>`.
- A merge train's own pull request is left out: one opened by a Bot whose login ends `merge-train`, from a `train/`
  branch of this same repository. It holds the commits of the pull requests it is testing. A `train/` branch a person, a fork or another Bot
  opened counts like any other.
- The judged pull request is `--pr`, else the only one at this head. When several are at this head and none is
  named, all count.
- What cannot be answered needs a human, never reading as "none": `gh` fails (no login, no network, a host it
  is not signed in to), the listing does not name the judged pull request, or `--base` does not leave the
  branch that pull request targets where this head does (pass `--base origin/<that branch>`). In CI, set `GH_TOKEN` to a token with `pull-requests: read`.
- Pass `--pr` whenever there is one. Without it, a diff that crosses nothing from a base on the default branch
  is answered without asking GitHub, with a `WARN`, so a pull request that targets another long-lived branch
  (`release`) can carry commits this check never saw.
- A human `door-signoff` at this head signs all of it, the carried commits included.

It is read once, at the check: a pull request opened or given another base later is not seen until the next
run, and re-running an old CI job replays the old event's base. Also not seen: a parent closed without merging, rebased after this branch left it, or given this branch as
its base, and a shared commit past the first 100 GitHub lists for a pull request. A checkout with no hosted
`origin`, when nothing else names the repo, has none to list. An open pull request from a fork counts like any
other, so one that contains this head holds it until it is closed or a human signs.

#### Doors a surface links (`entrypoints:`)

A surface may name the external doors it owns by graph id, `entrypoints: [srn:entrypoint:<host>/<door>]`
(each id linked by one surface only). On `--unlock merge`, with any merge-base surface carrying links,
check asks the build's `changeImpact` for its `doors` and prints one
`@reach\t<surface>\t<door>\t<service> (<file>)` row per linked door that reaches a service owning a
changed runtime file. Then:

- a linked door whose declaration the change removes or alters makes the merge one-way
  (`@door\tone-way\tentrypoint changed <door>`) and checks its owning surface's lock and merge bar
  even when no path glob matches: its callers depend on it;
- a surface crossed only through a door (no `paths:` glob matches) always checks its lock (even on a
  two-way merge), and on a one-way merge adds its bar (`one_way_unlock.merge`, the posture's raise and
  review gates, and `posture-check`; an unlisted action stays human-signed). Each reached surface judges
  every gate in its bar against its own surface name and `class_taxonomy`: a review report for a different
  crossed surface does not satisfy it, unless the change behind its doors is
  [known to be reviewed](#a-reached-surface-whose-files-are-all-reviewed). Its `audit-surfaces` baseline and change budget stay with changes to
  its own paths, so an announcement spends no budget on it;
- a two-way merge gains no review bar: reach never widens the review trigger, and prints `not-needed` once
  the reached surface's lock reads open;
- a build with no `changeImpact`, a link no side of the change declares, or a linked door reported twice refuses
  ([`gate-unlock-unresolved`](ERRORS.md#gate-unlock-unresolved)).

#### A reached surface whose files are all reviewed

A review is owed by the surface whose files changed. When a review gate would read `wrong-surface` for a surface
`S` that is only reached, and no receipt for that gate ever carried a report on `S`, the reviews of the crossed
surfaces stand for it when all of these hold:

- for each door of `S` the change reaches, the build places every changed file: behind the door
  (`ChangeDoor.through`: owned, bundled or configured by a service it reaches) or clear of it (`clear`). A changed
  file in neither list refuses, and so does the one `@reach` ends with, `(<file>)`, when
  `clear` lists the same spelling. `@reach` names only the first file, so it never proves this;
- each of those files is one a crossed surface of the merge-base registry matches. A file no surface registers, or
  only a surface the change itself adds, has no reviewer;
- every surface that owns one of them passes the gate as `S` asks for it, `:<effort>` and `:clean` included;
- no review of a surface that owns none of those files, however old, left a blocking or major finding open on one. A
  later clean report on that surface does not settle it; a report on `S` does, and so does a refutation endorsed at the
  higher of the efforts the two bars ask for. An owner's earlier finding is settled by its passing review.
  A finding on a file of `S`, or on a path that names no file at the head or at the commit it was reviewed at, counts as one on these files whoever
  raised it. Only
  receipts for the same gate are read;
- the change adds, removes or alters no door `S` links;
- the change edits nothing any surface is judged by: the registry, a class list, a registered review skill, a
  `gates.yaml`, `.gates/jwks.json` or the root eris manifest.

The gate then reads `pass` for `S`, followed by `@covered\t<gate>\t<S>\t<owner>[,<owner>...]`. Otherwise it stays
`wrong-surface`, naming one of these that failed. Only a review gate that eris judges by report can be
covered: `S`'s lock, `posture-check`, external reviews and an unlisted action are asked of `S` as before. Once a
review has reported on `S`, later rounds owe one too, or an
[earlier review standing](#re-reviewing-only-what-changed). An earlier round that may speak against `S` counts as
one: a `BLOCKING` receipt with no report, or an open finding on a file the head no longer has.

#### Reviews the posture asks for (`policy.review`)

When the posture has a `review` block, a merge that crosses a surface prints
`@review\t<mechanism>\t<source>`, what `resolveReviewMechanism` answers for its door, and a one-way merge's
bar unions each gate that mechanism runs which the bar does not already cover (an existing
`adversarial-review:high` covers bare `adversarial-review` or `:medium`, while a bare or weaker entry never
shadows a stricter effort, `:clean`, or unknown/compound qualifier; any unknown or compound qualifier fails
closed as `unjudged`). A posture with no `review` block prints no row and
keeps the bar `one_way_unlock` and `signoff.raise` give it. A two-way merge carries no review bar either way:
there the row says which review the posture wants and blocks nothing.

#### Re-reviewing only what changed

A re-review need not report on every surface again. When the latest receipt for a review gate passes, is
bound to the head and carries a report for some surface but none for `S`, `S` may rest on an earlier review.
The newest earlier receipt with a report for `S` decides. A newer one without is passed over only when it is
known to say nothing against `S`: its evidence verifies, each open `blocking`/`major` finding it holds names a
file, at the commit it reviewed and at the head, that `S` does not match, and a `BLOCKING` one holds a finding in
another surface's report that was open when it was recorded (at one store time, the listing's order decides which
came first). A `refuted` finding with a valid endorsement
([Review reports](#review-reports)) is not open, unless an ordinary review would refuse its report for the reviewer,
recorder, skill or repository. The effort an endorser's own review needs is
the one the bar of the report's surface asks for, not `S`'s. A `BLOCKING` receipt with no report, or a finding whose `file` names no such file (an
absolute path, a directory, a file since deleted or moved), refuses, so an older pass is never read past a newer
block that could be about `S`.

The deciding receipt stands when all of these hold, where `C` is the commit it was recorded on:

- its artifact and evidence verify, and every report it carries for `S` passes at `C`, under the same checks a
  report at the head meets, the bar's `:<effort>` included. A `BLOCKING` receipt can stand for `S` when a
  finding on another surface is what blocked it; under `:clean` only a `PASS` can;
- `C` is on the head's first-parent history;
- `git diff C..<head>` touches no path `S` matches (in the merge-base registry or the head's), nor `S`'s
  vocabulary, nor the registry;
- neither does the diff between the two commits where `C` and the head left the base. A base change to `S` that
  a merge brings in, or drops, needs a new review of `S`. Both diffs are also taken from the commit each report
  for `S` names as its `target.head_sha`, which can be earlier than `C`;
- no external door `S` links in either registry (`entrypoints:`) is reached, added, removed or altered
  between `C`, or the commit such a report names, and the head, and a surface that links one needs a new review once a merge moves where the change
  left the base. A door that cannot be compared does not stand;
- no commit since `C` edits what the review was judged by, even to put it back: the registry, any class list, the
  review skill its report names, a `gates.yaml`, `.gates/jwks.json` or the root eris manifest;
- each merge since `C` is a two-parent merge of a commit on the verified target's first-parent chain
  ([Merges of the base](#merges-of-the-base)), and no commit on the target since, up to its tip, touched that bar or a
  file of `S` the change edits, `thoughts/` included. So under `--unlock merge` without `--pr`, `deploy` and `effect`, no merge is read past.

Each surface that rests on an earlier review prints
`@carried\t<gate>\t<surface>\t<comment-id>\t<commit>` after the gate's row, and an announcement lists that
receipt under `bar:`. Otherwise the gate reads `wrong-surface` for `S`, with the reason, unless `S` is only reached and
[its files are all reviewed](#a-reached-surface-whose-files-are-all-reviewed).

#### External review gates (`linear-review`)

A bar gate may be an external review: `linear-review` (or `linear-review:clean`) in a surface's
`one_way_unlock.<action>` or the posture's `signoff.raise`. Its evidence is a review a third party
ran, so it carries no `review-report@1` and is never judged as one. It passes when its latest
receipt passes (`:clean` needs `PASS`; any other qualifier, such as `:max`, never passes) and is
bound to the head and pull request through its one `pr: <N> @ <sha>` evidence line: the sha is the head,
or an ancestor with only gate notes changed and no merge since, and `--pr <N>` must be supplied and match the receipt's
PR number. A receipt with no such line, two that differ, an omitted `--pr <N>`, or a different PR number
reads `stale-head` (and a receipt for a different PR re-dispatches `linear-review` for `--pr <N>`).

On a one-way merge whose bar holds `linear-review` without a passing head-bound receipt, the human
path prints `@dispatch\tlinear-review\teris gate linear-review --issue <KEY> --pr <N>` beside any
`adversarial-review` row. A receipt already recorded at the head (BLOCKING) is not re-dispatched:
its findings go to a builder at a new head. A two-way merge prints no dispatch (`@unlock
not-needed`), so no review is bought for it.

### Read lag

The store's reads lag its writes by seconds to about a minute. `--expect <id,...>` (the ids
`record` printed) makes `check` re-read, about 30 s in all, until one listing holds every id, and
fail closed (`gate-receipt-unseen`) if none does.

## linear-review

```
eris gate linear-review --issue <KEY> --pr <N> [--repo <owner/repo>] [--wait|--no-wait] [--timeout <sec>] [--poll <sec>] [--no-request] [--dry-run] [--actor <who>]
```

Requests a Linear Review (Manual mode) of pull request `<N>`'s head, waits for it, and records the
`linear-review` receipt. It reads the PR's head and comments through `gh` (signed in, with read and
comment access; `--repo` defaults to this checkout's `origin`) and posts `@linear review` at most
once per head, since each run bills:

| What the comments say for the head | What it does |
|---|---|
| a completed review of this head | records it, posting nothing |
| a `@linear review` comment newer than every Linear Review comment (and not older than the head commit) | waits for it, posting nothing |
| no review, or only a review of an older head (an older head's run still reading active included) | posts `@linear review` (an open PR only), then waits |
| the latest review stopped (`review-stopped.svg`) | `gate-linear-review-stopped`, exit 3 |
| the workspace is out of review credits | `gate-linear-review-credits`, exit 3 |
| anything it cannot read (bad review metadata, a count that disagrees, a new format) | `gate-linear-review-unknown`, exit 3 |

A completed review is the Linear Review comment whose `<!-- linear:sourceMetadata:<base64> -->`
payload names `pullRequestReviewMetadata.headSha` equal to the PR head, with its `findings[]`; when
the comment shows `**Linear Review** · N open`, `N` must equal the findings listed. A review of
another head is never read as this head's.

It polls every `--poll` seconds (default 15) up to `--timeout` (default 600;
`gate-linear-review-timeout`), and stops if the PR head moves meanwhile
(`gate-linear-review-head-moved`). `--no-wait` reads once and exits 3 (`gate-linear-review-pending`)
unless a completed review is already there. `--no-request` never posts `@linear review`: it waits for a run
asked for another way (Linear's `request_linear_review` tool leaves no comment, so without the flag a second
run would be bought). `--dry-run` prints the state and whether it would post,
and records nothing.

The receipt's artifact is a summary at `<git-dir>/eris/linear-review-<sha12>.md` (a file artifact;
its copy rides in the record). Its verdict is `PASS` with no open finding and `BLOCKING` otherwise,
and its evidence lines are `pr: <N> @ <headSha>` (the head binding `--unlock` reads), `review:
<url>`, `findings: <n> open`, and one `finding: <severity> <id> <title>` per finding. stdout is one
row, `linear-review\t<PASS|BLOCKING>\t<headSha>\t<n> open\t<receipt comment id>`, or one JSON
object with `--output json`.

## parity

```bash
eris gate parity --old <cmd> --new <cmd> --corpus <file.jsonl> --mode identical|redesign \
  [--normalize <cmd>] [--out <path>] [--input-mode stdin|arg] [--timeout <sec>]
```

An offline, ephemeral migration-time differential runner. Rather than committing permanent
`old(x) == new(x)` shadow tests into `tests/`, run `eris gate parity` against a corpus of real
inputs, write its report to `--out`, and record the `parity` floor receipt against that artifact.

- Each non-empty line in `--corpus` (JSONL or plain text) is fed to `--old` and `--new` via stdin
  by default, or as the trailing argv operand under `--input-mode arg`. Commands are split into argv
  arrays without invoking a shell, so one that needs a shell is refused
  ([`gate-usage`](ERRORS.md#gate-usage), exit 2) before anything runs: an unquoted operator, redirect,
  glob or newline, a word-initial `~` or `#`, or a `$` or backtick expansion, inside double quotes too.
  Write it as `sh -c 'cd app && bun run.ts'`; under `--input-mode arg` name the operand,
  `sh -c 'bun run.ts "$1" | jq .' sh`. Single quotes pass the same characters as text.
  Commands run with eris bearer environment variables stripped, bounded concurrency
  (`ERIS_BATCH_CONCURRENCY`), and a per-command timeout (`--timeout`, default 30 s).
- Optional `--normalize <cmd>` pipes each command's stdout through a normalizer before diffing (for
  example, stripping timestamps or non-semantic whitespace).
- Comparison is deterministic: when both outputs parse as JSON, objects are compared structurally
  with sorted keys and arrays by index; otherwise, outputs are compared line by line with explicit
  highlighting of added or removed header and collapsible delimiter markers (`+++`, `>>>`, `---`,
  `<details>`, `</details>`, `<summary>`, `#`, `<!--`).
- Any command failure (non-zero exit, signal, timeout, or spawn failure) fails closed
  (`gate-parity-runner-failed`, exit 3), and an empty corpus fails closed
  (`gate-parity-corpus-invalid`, exit 3).
- A side that prints nothing on every record fails closed in both modes, and no artifact is written
  (`gate-parity-empty-output`, exit 3). When only some records are silent on both sides they count as
  matched, and a `WARN` on stderr, the artifact and the JSON report's `silent` field say how many.
- stdout is `parity\t<pass|diff>\tmode=<mode>\tcorpus=<N>\tmatched=<M>\tdiffs=<D>` followed by
  concise diff lines, or one JSON report object under `--output json`.
- `--out <path>` writes a ready-to-record markdown artifact carrying `mode:`, `corpus:`, `diff:`,
  and (when 0 diffs) `waived: none`, even when `identical` mode exits 3 (`gate-parity-diff`). In
  `redesign` mode, diffs exit 0 so the artifact can be recorded with explicit
  `--evidence "waived: <delta> -> <ref>"`, `--evidence "tests-transferred: ..."`, and
  `--evidence "e2e: ..."` lines.

## remediate

```
eris gate remediate --issue <KEY> --on final-gates-fail|unlock-gate-fail [--doctrine <file>] [--cwd <dir>] [--actor <who>]
```

The doctrine remediation loop. Run it after `eris gate check` exits 3, when `eris doctrine gates` prints an
`@remediate on` row naming the failure. It reads the active posture's
`policy.remediate` ([DOCTRINE.md](DOCTRINE.md)) and the issue's
receipts, then does exactly one of:

| stdout | When | Exit |
|---|---|---|
| `remediate off <why>` | no `remediate` block, `--on` not in `remediate.on`, or a human signed off a hand-off | 0 |
| `remediate nothing <why>` | the latest `review-report@1` has no `open` `blocking`/`major` finding | 0 |
| `remediate pending <n>/<max> <session>` | round `n` has no review report yet on a head other than its launch head | 0 |
| `remediate launched <n>/<max> <session> <comment-id>` | it launched the round in process as `eris loop launch <loop> <KEY> --report-to <KEY>` ([LOOP.md](LOOP.md)): round 1 on `runtime.default`, later rounds on `runtime.escalate`. `runtime.default` defaults to `opencode/vertex`; when it is unset and this build lacks `opencode` (the public build runs `claude` only), round 1 falls back to `claude`, warns on stderr, and records `runtime: "claude"`. An explicit `remediate.runtime.default` naming an unavailable runtime still fails the launch (`gate-remediate-launch-failed`) | 0 |
| `remediate hand-off <max>/<max> <comment-id>` | round `max_rounds` was reviewed and still has open findings | 3, [`gate-remediate-exhausted`](ERRORS.md#gate-remediate-exhausted) |

A launch writes the one-line brief (finding ids, severities, classes and
`file:line` only; never the reviewer's evidence prose) to
`<git-dir>/eris/remediate-round-<n>.md` and records a `remediate` `AMENDED`
receipt on it. Its `remediate-round` evidence item holds the round as JSON
(`round`, `max_rounds`, `loop`, `runtime`, `session`, `head`, `findings`,
`report`). A hand-off writes `<git-dir>/eris/remediate-handoff.md`, listing
every round's report (comment, head, reviewer, author, open findings), and
records a `remediate` `BLOCKING` receipt on it, then raises one blocking ask for it
([ASK.md](ASK.md#asks-eris-raises-itself)). Only a later `remediate` `PASS`
with a direct-root (`id === root_id`) v3 `door:signoff` (`door=remediate`) mandate stamp — or,
when `mandate_active` is false/unset and before the org's `prose_cutover_at`, a non-doctrine human
`--authorized` grant — clears it: a bare or doctrine-granted `PASS`, a delegated or mismatched v3
stamp, a prose `PASS` under `mandate_active: true` or past cutover, or a later launch receipt leaves
it standing, and any subsequent `remediate` `BLOCKING` opens a new uncleared hand-off. One caller at
a time holds `<git-common-dir>/eris/remediate-<KEY>.lock` from planning to recording (releasing with
bounded exponential backoff against `reclaimLock` contention), so two callers in one clone never
launch one round twice. A lock older than 10 minutes is taken over (serialized through a per-inode
reclaim sentinel and verified by post-rename inode ownership). Before spawning a round, a write-ahead
`launching` journal is persisted to `<git-common-dir>/eris/remediate-<KEY>.pending.json` (removed on
clean launch failure, upgraded atomically to `launched` once a session id returns, and failing closed
with `gate-contract-mismatch` if a prior invocation crashed mid-launch so no duplicate round spawns).
A listing with `invalid > 0` or any undecodable receipt payload fails closed
(`gate-contract-mismatch`) before launching or replaying a pending round. A round whose launch
returned a session is always recorded, with that session.

Rounds are read from receipts. Round 0 is every review report recorded before
the first launch, and round k is every report recorded after the k-th launch.
When the issue has any `remediate` receipt, `eris gate check` prints
`@remediate <ok|pending|violated|hand-off> round <n>/<max>`. `violated` and
`hand-off` fail the check. `violated` means one of these:

- a receipt carries an unparseable `created_at` timestamp, an undecodable
  receipt payload, or an invalid `remediate-round` record (`round` must be a
  positive integer and `max_rounds` an integer in `1..5`);
- the number of launches (or a launch's declared `round`) exceeds the governing
  `max_rounds` cap (the minimum `max_rounds` across launches; a later launch
  cannot raise it);
- a round's reviewer authored this or an earlier round;
- a round's reviewer already reviewed an earlier round;
- a round's author is round 0's author (the remediator must be someone else);
- a round's report is bound to the round's launch head, so it is not fresh;
- the remediation diff (round 1's launch head to the latest report's head)
  widens a surface. The bar is conservative: any change to
  `.claude/surfaces.yml` or under a `skills/*review*/` directory counts as
  widening, as does a diff that git cannot compute. A human signs it.
  `eris gate monotone` compares field by field.

`gate check` never launches anything.

`eris loop launch adversarial-review` has its own bound, which holds when nobody runs `gate remediate`: it
refuses once the issue holds `max_rounds` `BLOCKING` `adversarial-review` receipts since the last human clear
([LOOP.md](LOOP.md#review-rounds)). The two count different things, a remediation launch and a blocking
review, so when every round blocks, the review after the last remediation round needs the human clear first.

## schema

```bash
eris gate schema                 # = eris gate schema profiles
eris gate schema ladder
eris gate schema review-report
eris gate schema surfaces
```

Prints a file contract as a JSON Schema (draft 2020-12) document, generated from the schema the verbs decode
with: `profiles` is the `--profiles` file, `ladder` the `--ladder` file, `review-report` the frontmatter of a
`--review-report` file, and `surfaces` is `.claude/surfaces.yml`. The last three add an `x-eris-<name>` key with
the patterns, defaults and limits JSON Schema cannot state. It needs no login or network.

## monotone: tighter allowed, wider needs a human

```bash
eris gate monotone --base origin/main [--registry .claude/surfaces.yml] [--issue <KEY>]
```

The surface bar is monotone: any actor may tighten
a surface, and anything wider, on any dimension and even when another dimension tightens, needs a
human. `monotone` compares `.claude/surfaces.yml`, each surface's vocabulary (its resolved
`class_taxonomy`, default `thoughts/vocabulary/<name>.md`), each registered review skill and each
JSON file the root manifest lists under `ratchets:` at the
merge-base of `--base` and `HEAD` against the working tree, untracked files included. It prints
one `<surface|vocabulary|review-skill|ratchet>\t<subject>\t<field>\t<tighter|wider>\t<detail>` row per
changed dimension (unchanged ones print nothing; a `monotone:` summary goes to stderr) and exits 3
(`gate-monotone-wider`) when any row is `wider`. Each verdict is recorded as a check run
([CHECKS.md](CHECKS.md)), which never changes the exit code.

| Dimension | Tighter | Wider |
|---|---|---|
| a surface | added | removed (a rename is both); the whole registry deleted |
| `paths` | patterns added | any pattern removed or rewritten (strings, so a broadening rewrite reads wider too) |
| `one_way_unlock.<action>` | the action removed (human-signed again); gates added; an effort qualifier raised (`low < medium < high < xhigh < max`) | the action added (empty `[]` is refused at schema decode); a gate dropped; an effort lowered; another qualifier changed |
| `audit_ttl` (default `30d`) | shorter (compared in hours, so `30d` = `720h`) | longer |
| `change_budget` (default 10) | lower | higher |
| `entrypoints` | a door linked | a door unlinked |
| `severity_floor` (default `low`) | lower | higher |
| `class_taxonomy` | — | the resolved path changes |
| `ledger` | — | added, removed or re-pointed |
| a vocabulary | new class sections only | anything else |
| `review_skills.<name>` | registered | unregistered; `checklist` re-pointed |
| a `ratchets:` file (`ratchet\t<file>#<json pointer>`) | a number lowered; a number key or string-list member removed; the file first declared | a number raised; a number key or string-list member (an `exempt` glob) added; the file deleted or dropped from `ratchets:`; any other change. A file that is not JSON fails closed (`gate-ratchet-invalid`). See [Ratchets](#ratchets). |
| `skills/<name>/` | its checklist, by the vocabulary rule | any other file changed, added, removed or chmod'd; the directory itself replaced (a symlink or a file) |

`description` is never compared. A vocabulary or class checklist tightens only by addition: after
CRLF and trailing-newline normalisation the base text is a prefix of the head, neither the base nor
the appended tail ends inside an unclosed CommonMark fenced code block (tracking fence character,
length, 0–3 space indent, backtick info-string rules, and closing fences), the tail starts at
a class heading (`## <ID> — `, `## <ID>:` or `## Class <ID> — `, outside fenced blocks), every `#` or `##`
heading in the tail opens a class (a `###` sub-heading may sit inside one), and no class ID
repeats. An edit, a reorder, a demoted or re-dashed heading, a class inserted mid-file, an unclosed
fence, or a symlink on either side is wider. A review skill is one the registry names:

```yaml
review_skills:
  code-quality-review:
    checklist: references/code-quality-classes.md   # inside skills/<name>/, no '..'
```

Both sides' names count, so unregistering a skill does not hide an edit to it. No registry on
either side prints nothing and exits 0; a malformed one on either side exits 3
(`gate-surfaces-invalid`, naming the side).

A widening is a human's write. The human saves the rows, records a
`surface-widen` receipt on them with a human grant, and the check passes with `--issue`:

```bash
eris gate monotone --base origin/main > widen.tsv   # exits 3
git add widen.tsv && git commit -m "docs(widen): <KEY>" && git push
eris gate record surface-widen --issue <KEY> --verdict PASS \
  --artifact widen.tsv --authorized "<name> asked: <request>"
eris gate monotone --base origin/main --issue <KEY>                                    # exits 0
```

With `--issue`, a wider diff passes only when all governance changes are committed at `HEAD` (no
uncommitted working-tree edits on governed files) and the issue's latest `surface-widen` receipt
passes (its artifact has not drifted), carries an `--authorized` grant that is not `doctrine:` (the
rule `door-signoff` uses for a human-only door), is bound to `HEAD` (a committed git artifact at
`HEAD` or an ancestor with only `thoughts/` changed and no merge since, consistent with `eris gate ci` and
`eris gate check --unlock`), and its artifact holds every current wider row verbatim. A later
widening adds a row the artifact lacks, so one grant never covers it: a wider row over file content
(a vocabulary, a checklist, a review skill file) names the head content (`head sha256:<12 hex>`,
`deleted` or `symlink -> <target>`), so another edit of the same file is another row. Rows sort by code point, so
the artifact matches on any host.

## ci

The required check a repo's CI runs on a pull request. It reads the `pull_request` event (`--event`,
default `$GITHUB_EVENT_PATH`) or, for a local preflight, fetches the pull request directly with
`--pr <N>` (`--repo <owner/repo>`, default: checkout `origin`, mutually exclusive with `--event`) via
`gh api repos/<owner>/<repo>/pulls/<N>` with eris bearers stripped from the subprocess environment.
It fetches the hosted policy that governs the PR and the org's settings on the
`eris login` bearer (`ERIS_YAKS_TOKEN` and `ERIS_YAKS_URL` on a runner), and decides under that posture: a
locally pulled tree is never read. The gateway picks the policy from the PR's issue and repository: the
org's override for that project, team or repository when there is one, held to the org's floor, else the
org default. An issue in flight before the org tightened its policy
[keeps the one it was working under](#in-flight-issues). A policy that carries a key this eris cannot enforce fails `gate-contract-mismatch`. It records nothing. Every request it sends is a `GET`; the one
gateway client it builds refuses any other method before the network, and a refusal stops it with
`gate-ci-write-refused`.

stdout, in order:

- `@policy\t<bundle_sha>\t<active posture>`
- `@scope\t<scope key|org>\t<complete|layer|->\t<fields the floor holds|->`: how the gateway chose the
  policy; absent from a gateway that resolves no scopes.
- `@grandfathered\t<first receipt>\t<posture kept> -> <live posture>`: the issue was
  [in flight](#in-flight-issues) before the org tightened its policy; absent otherwise.
- `@issue\t<KEY|->\t<ref|title|none>`: the issue key from the head ref (`<you>/abc-123-...`) first,
  then the title (`ABC-123: ...`).
- each leg's rows, then `@ci\t<leg>\t<pass|fail|skipped>`.
- `@obligation\t<id>\t<kind>\t<service>\t<subject>\t<min seeds>`, last, in a build that reads them
  (`GateDefaults.obligations`): one property the checkout's declarations require a deterministic-simulation
  suite to prove. `<id>` is the `pragma-dst-obligation@1` id a run attests to. The rows state what is owed;
  the check does not judge whether it was attested. It fails when they cannot be read.

A PR with an issue key runs three legs, each to the end, and the check fails with the first failing
leg's failure:

| Leg | What it checks |
|---|---|
| `profile` | when `settings.ci.check_profile_in_ci` is `on`: the escalated work profile recorded on the issue's `understand-scope` receipt (failing closed on tampered inline text digests or unverifiable artifact bytes) or triggered by the issue's effective `user_impact` matching `escalate_on`, joined monotonically with the hosted posture's `profile_default` (default `spine`) so neither required gates nor `profile_gates` raises drop, from the hosted bundle's profiles (failing closed with `gate-profile-unknown` when a required default or escalated profile is absent), as `check --profile --dry-run` does. A gate the posture sets `off` reads `skipped`, except a [review no posture can turn off](#reviews-a-posture-cannot-turn-off). |
| `monotone` | `.claude/surfaces.yml` (`--registry`), each surface's vocabulary, each registered review skill and each ratchet file the root manifest declares ([Ratchets](#ratchets)) at the merge-base against the head, one `@monotone\t<scope>\t<subject>\t<field>\t<tighter\|wider>\t<detail>` row per changed dimension. Any wider row fails (`gate-monotone-wider`) unless the issue's latest `surface-widen` receipt passes with a human grant, is bound to the PR head, and its artifact carries every wider row verbatim. |
| `unlock` | whether the merge may proceed without a human on each registered surface the diff crosses. When a surface is crossed it first prints `@door\t<one-way\|two-way>\t<source>`: every signal can only close the door, so it reads one-way when the latest `define-future` (bar a valid doctrine/repo skip) does not pass or is not bound to the PR (a `git` artifact, or a verified `file` artifact with `recorded-at:` provenance, matching the repo on a commit in `fork..head`), its verified artifact is a graph-target delta removing or changing anything (including sparse v1 deltas omitting empty fields) or failing strict decode, or a `door:` evidence line says `one-way` or counts `-n`, `−n` (`U+2212`), or `~n` above 0; when any earlier `define-future` on the issue (`define-future history`) has unverifiable recorded bytes, an invalid or removing/changing delta, or an inline one-way `door:` line (`text`, `log`, `test-run`, `e2e`); when any non-skipped `understand-scope` on the issue carries a held `one-way-door` trigger (`trigger: one-way-door`, inline or in its verified artifact) or fails digest, verdict, artifact-byte, or PR-range (`fork..head`) and branch provenance verification; or when the issue has no valid head-bound `user_impact` receipt or its class's unladdered rung is human-before. A clean two-way merge with no non-tighter governance path prints `@surface` and `@lock` per crossed surface (and `@lock` per door-reached surface) and `@unlock\tnot-needed\tmerge` (a locked crossed or reached surface, unreadable/invalid/active-less doctrine, or `signoff.two-way: human` keeps it human-signed); a strictly-tighter committed governance diff with no uncommitted governance edits (zero `wider` rows across every scope, at least one `tighter` row on `surface`, `vocabulary`, or `review-skill`, no `review-skill` `entry` registration, no newly added surface setting `one_way_unlock`/`ledger` or looser-than-default thresholds, no zero-class/non-class new vocabulary, and positive repo-relative added globs) prints `@governance` and `@monotone` rows and does not force human sign-off on its own, returning `not-needed` when no surface or door is crossed, doctrine is readable and valid and does not set `signoff.two-way: human`, no affected surface is locked, and no hard rule holds. A one-way merge checks the bar's gate rows (unioning stricter posture review qualifiers and failing closed `unjudged` on unknown or compound qualifiers), `@baseline`, `@budget`, `@announce`, and `@governance` plus `@monotone` rows for a governance edit; when `adversarial-review` has no receipt bound to the head (and no receipt naming no commit) it prints `@dispatch\tadversarial-review\teris loop launch ...` with the shell-quoted main clone just before `@unlock\thuman`. It reads `unlocked` when `signoff.unlock: on` and every bar gate passes bound to the head (or [rests on an earlier review](#re-reviewing-only-what-changed) of a surface unchanged since, or, for a surface only reached, on [reviews of every changed file behind its doors](#a-reached-surface-whose-files-are-all-reviewed)), or `human-signed` on a passing human `door-signoff` carrying `door: merge`; anything else fails (`gate-unlock-human`), naming every reason. |

A PR with no key: under `settings.ci.untracked_prs: block` it fails (`gate-issue-missing`). An author
on `settings.ci.bot_allowlist`, or `untracked_prs: warn` (one `WARN` line) or `allow`, runs the
`surfaces` and `monotone` legs instead: `surfaces` prints one `@surface-path\t<path>` row per path
the PR's merge-base diff changes on a registered surface (the registry at the fork, base tip, or head)
or the registry itself, plus `@reach\t<surface>\t<door>\t<via>` and
`@entrypoint-changed\t<surface>\t<door>` rows for any external door linked (`entrypoints:`) by the
base-tip registry that the change reaches or removes/alters (failing closed with
`gate-unlock-unresolved` if the checkout head disagrees or linked doors cannot be read), failing
(`gate-ci-bot-surface`) when there is any; `monotone` checks the
registry, vocabularies, registered review skills, and manifest-declared ratchets with no
`surface-widen` waiver, failing (`gate-monotone-wider`, `gate-surfaces-invalid`, or
`gate-ratchet-invalid`) on any widening or malformed governance file. Both legs report
`@ci\t<leg>\t<pass|fail>`.

The check needs the PR's base and head commits in the checkout (`fetch-depth: 0`); it accepts the
merge commit a `pull_request` workflow checks out, judging the PR head that is its second parent. The unlock
leg also needs `gh` with `GH_TOKEN` set (`${{ github.token }}` with `pull-requests: read` is enough) to list the
[other open pull requests in the diff](#other-open-pull-requests-in-the-diff); without it, a PR that crosses a
surface, or whose base is not the default branch, needs a human sign-off.

### Several merge-bases

Two branches that have merged each other (a criss-cross) can have more than one merge-base, and each shows
a different change: from one of them, a merge that throws the base's work away looks like no change at all.
git lists them by commit date, so eris picks none. A gate that measures a change from its base refuses
(exit 3), a posture's `off` on a tier-1 review does not hold, and a `final-gates` profile that leaves `plan-review` out gains it. In the merge commit CI checks out, the base's tip is
the one merge-base of the two, so a leg that reads the checkout judges what the merge lands. Merge the base into
the branch, which leaves one merge-base, and run the check again. A stacked branch meets this when it and its parent
have each merged the default branch: merge the parent in. A review report recorded before that merge does not carry over it.

### Ratchets

A repo freezes a shrink-only baseline (a per-file size budget, a citation count, an `exempt` glob
list) by listing its JSON file in the root manifest:

```yaml
ratchets:
  - scripts/size-ratchet.frozen.json
```

The monotone leg then reads each declared file at the merge-base and at the head and prints one
`ratchet\t<file>#<json pointer>\t<field>\t<tighter|wider>\t<detail>` row per changed leaf (the pointer
is RFC 6901, so `apps/a.ts` reads `apps~1a.ts`):

| Change | Field | Verdict |
|---|---|---|
| a number goes down / up | `value` | tighter / wider |
| a key holding a number is removed / added (an object of them, leaf by leaf) | `key` | tighter / wider |
| a member of a list of strings is removed / added | `member` | tighter / wider |
| the file is added / deleted | `file` | tighter / wider |
| the path is newly listed / dropped from `ratchets:` | `declaration` | tighter / wider |
| anything else (a string, a boolean, a mixed list, a type change, a non-number key removed) | `value` or `key` | wider |

A wider row passes only through the issue's human `surface-widen` receipt, exactly as a surface row
does. eris reads shape, not meaning: a consumer whose file holds ceilings decodes it strictly, so a
removed ceiling (which reads tighter here) fails its own check. A file that is not JSON, or a
`ratchets:` that is not a list of repo-relative paths, fails closed (`gate-ratchet-invalid`).

## surface

The per-surface kill switch and the unlock roll-up over the registry (`.claude/surfaces.yml`,
`--registry`). A surface that names a `ledger:` issue can be locked: `lock` records a `surface-lock`
PASS receipt on that issue, `unlock` an AMENDED one (or `gate-receipt@v3` when stamped with
`--mandate`), and the unlock leg of `eris gate ci` reads the latest of them, so a locked surface
never unlocks a merge without a human signing it. `lock` is a human write (`--authorized 'Dan asked:
<request>'`); `unlock` accepts a direct-root passkey mandate (`--mandate <handle>`, presented from a
`session:<id>` actor, covering canonical `sr:us:mandate:surface:unlock?surface=<name>&work_ref=linear:<ledger>`;
ambient `ERIS_MANDATE` is never read, and `--authorized` beside `--mandate` is stored as non-authoritative
evidence context while omitting `receipt.authorized` so an older unstamping gateway never lifts the lock) or, before the org's prose cutover when Mandate is inactive, a human `--authorized` grant. A
`doctrine:` grant or no grant/mandate stops with `surface-lock-unauthorized` before anything is sent.
Locking a locked surface, or lifting an open one, records nothing (and spends no mandate use) and
prints `-`; otherwise stdout is the receipt's comment id. An unreadable lock receipt reads locked, and so does a timestamp tie; reading, lifting, or announcing against an open surface ledger (`surface unlock`, `surface digest`, `gate check --unlock`, and `--announce`) validates every structured receipt row via `decodeListedReceipt` and fails closed on `invalid > 0` (`gate-contract-mismatch`, exit 3), while `surface lock` always permits pulling the emergency kill switch on an open ledger. Under `mandate_active: true` or past the org's `prose_cutover_at` (checked against the
gateway's HTTP `Date` server time, stored receipt timestamps, and local clock, failing closed if
server time is missing or unparseable while `prose_cutover_at` is set), `surface unlock` refuses
un-stamped prose lifts (`surface-lock-unauthorized`) and requires `--mandate <handle>`; `lockState`
keeps un-stamped prose `AMENDED` receipts locked (only a direct-root v3 `surface:unlock` mandate
stamp matching `(surface, ledger)` lifts a lock; a delegated or mismatched v3 stamp stays locked even
before cutover). When `--mandate` is presented, `surface unlock` fails closed (`mandate-not-stamped`,
exit 3) if the gateway keeps v2 unstamped. The registry is the receipt's artifact, so inside a git
checkout it must be committed and pushed first, as for `record --artifact`.

`digest` prints one row per registry surface, `<surface>\t<ledger|->\t<merge>\t<deploy>\t<effect>\t<locked|open|->`,
counting the `unlocked-<action>` receipts on its ledger inside `--since` (default `24h`, compared in
strict UTC epoch nanoseconds via `parseTimestampNs`; open ledgers validate every row with
`decodeListedReceipt`, while locked ledgers count undecodable `unlocked-*` rows fail-closed), then
one `@digest` line for the pulse.

## A distribution's gate

A distribution composes these verbs from `eris/sdk` alone:
`gatePlugin({ ladderFile, pulled, reviews, resolveActor, burdenSurfaces, changeImpact, receiptLink, extraSecretRules, subcommands, gateSummary })`
in place of this build's gate plugin:

- `pulled` (typically `pulledTree`) reads the org's verified policy tree. It is given the `--issue` a verb
  names, so a build can resolve a scoped policy: `resolution` is then stamped on each receipt's `doctrine`
  (`scope`, `mode`, `clamped_count`), and `owns(file)` makes a `--doctrine` that names the org's own file read
  the resolved one;
- `reviews` (`GateReviews`) supplies the registered review skills and `main` skill/vocabulary
  freshness reader (`ReviewFreshness`); without it, `check` and `ci` fail closed as `blocking` on
  `review-report@1` evidence;
- `ladderFile` (a static path or `(ctx) => string | undefined`) is the door-class ladder `check`
  reads with no `--ladder` (without it U0/U1 read the auto rung and U2/U3 read the human-after rung);
- `resolveActor` overrides actor resolution across `record`, `skip`, `linear-review`, `surface lock|unlock`, and
  `check --unlock --announce`;
- `burdenSurfaces` overrides `--burden` surface resolution (for multi-leaf estates), receiving
  normalized lowercase `headSha` when explicit 40-hex `--head-sha` is supplied;
- `changeImpact` (`ChangeImpactRequest` → `ChangeImpact | null`, receiving explicit `headSha` when
  `--head-sha` / PR head is supplied) reports what the diff since `base`
  owes by the external doors it reaches and the targets it replaces: the lowest class it may claim
  (`floor`, with a one-line `reason`), the doors it adds or widens (`ingress`), what it must not
  merge with (`refusals`), optional replaced targets (`replaces`, defaulting absent/empty), and every
  external door on either side with what the change does to it (`doors`: `ChangeDoor` `id`, `reaches`, `through`, `clear`,
  `change`), which `check --unlock merge` reads when the registry links doors.
  `null` makes no claim. A reader that cannot tell throws `GateFailure`, which stops the verb: an
  unreadable change is never a pass. Without it, the class is the agent's own and ingress or
  replacement declarations are written by hand;
- `receiptLink` builds an optional permalink for a receipt and notes it on stderr;
- `extraSecretRules` (`(text) => ruleIds`) adds rules of the distribution's own to the built-in secret scan,
  wherever `record`, `skip`, `linear-review`, `surface lock|unlock`, the skips `check` records itself and
  `recordGateReceipt` run it. It can only refuse more: the built-in rules always run, and a match is
  [`gate-secret-detected`](ERRORS.md#gate-secret-detected) (or a copy not carried) as for a built-in one. A
  function that throws, or answers no list, refuses the receipt. A rule id is printed, so it must not quote
  the text. The announcements `check --unlock --announce` writes, whose words eris composes, pass the
  built-in scan only;
- `subcommands` adds or overrides `eris gate <sub>` verbs (`monotone`, `schema`, `linear-review`,
  and `parity` are included by default and receive the distribution's `GateDefaults`, while colliding
  with the built-in `record`, `skip`, `check` or `ci` is refused by `gateRows`), with
  `recordGateReceipt`, `listGateReceipts`, `gateHumanSignoff`, `judgeGateMonotone`, `readGateLadder`,
  `gateHandler`, `surfaceHandler`, `linearReviewHandler`, `parityHandler`, and `GateFailure` exported
  from `eris/sdk` and pure evaluators exported from `eris/gates-contract`. `remediate` is not a default,
  since its rounds launch on the build's own loop defaults: compose it with the row
  `GATE_SUBCOMMAND_ROWS["gate remediate"]` and `remediateHandler(defaults, launch, {}, { runtimes })`, where
  `launch` (`LaunchRound`) starts the round and answers its session, typically through
  `launchLoopSession`, and `runtimes` names the runtimes the build can launch.

`loopPlugin` and `freshTree` compose the loop verbs the same way, and `examples/distribution` composes all three.
