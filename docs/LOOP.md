# `eris loop` — the org's loops as managed sessions

A **loop** is an org-authored runbook: a markdown body the org keeps in its Gates settings, beside its
doctrine and profiles. `eris loop` runs one on a tracker issue — by default inside a dedicated Rex
window when a Rex server (`>= 1.0.0`) is running, or as a detached Claude Code background session
otherwise — and the session holds the issue's **claim** until it hands back. Every tracker read and
write the verbs make is a request to the gateway on the `eris login` bearer
([dev/GATES-CLIENT.md](dev/GATES-CLIENT.md)): eris holds no tracker credential.

```
eris loop list                    [--output json]
eris loop resolve <ISSUE|YAK-ID>   [--output json]
eris loop launch <loop> <ISSUE|YAK-ID> --cwd <abs> --model <m> [--host <local|rex-host|demeter|auto>]
                 [--max-loops <n>] [--allow-cloud-overflow] [--budget-usd <n>] [--runtime <name>] [--multiplexer <auto|rex|legacy>] [--rex-session <label>]
                 [--report-to <KEY>] [--caller <name>] [--caller-session <id>] [--context <text>] [--stack-on <PR>] [--force] [--unclaimed] [--output json]
eris loop capacity [--host <local|rex-host|all>] [--max-loops <n>] [--output json]
eris loop open <ref>               [--app <label>] [--output json]
eris loop attach <ref>             [--app <label>] [--output json]
eris loop close-ui [<ref>]         [--dry-run] [--output json]
eris loop status [<ref>]
eris loop resume <ref> | --all [--prompt <text>] [--unclaimed] [--output json]
eris loop stop <ref>               [--force] [--output json]
eris loop reap [--host <local|rex-host|demeter|all>] [--dry-run] [--worktrees-only] [--repo <abs>]... [--output json]
eris loop hand-back <ISSUE> [--claim <id>] [--report-to <KEY>] [--outcome handed_back|aborted] [--output json] < body
```

A `<ref>` is a session id (the job id `claude --bg` printed, Claude's `--session-id` UUID on Rex, or
a supplied runtime's session id), a Rex block id, the session's exact name, or the issue key of a
loop session. A loop session is named `eris-loop-<slug>-<issue>`.

The built-in runtime is Claude Code: on Rex it runs interactively (`claude --session-id <uuid>`) in
its own kept-open window; in legacy headless mode it runs as a `claude --bg` background job under
`~/.claude/jobs/<id>/state.json`. Every child runs under a deadline, with the caller's env less its
Claude Code session markers (`CLAUDECODE`, `CLAUDE_CODE_*`) and eris's bearers (`ERIS_YAKS_TOKEN`, `ERIS_CHECKS_TOKEN`).
A build can add other runtimes and older names beside these ([Distribution seams](#distribution-seams));
this build adds none.

## Where a loop body comes from

Only from the org's pulled, verified policy tree, `~/.eris/doctrine/<orgId>/loops/<slug>.md`
([DOCTRINE.md](DOCTRINE.md#pull-and-path)), or, when an override that carries its own loops governs the
issue, from the policy the gateway resolves for it ([DOCTRINE.md](DOCTRINE.md#scoped-policy)). Nothing on
this machine authors a loop:

- With no tree on this machine, the verb pulls the org's policy first.
- When a claim's reply names a policy (`bundle_sha`) other than the tree's, the verb pulls first, so a
  loop never starts from a body older than the gateway's view.
- An edited tree is refused (`doctrine-local-modified`): run `eris doctrine push` to save the edits as
  the org's policy, or `eris doctrine pull` to discard them. The verbs never push and never pull over
  an edited tree.
- A slug the tree's manifest does not carry is `loop-unknown`. The body must resolve inside the tree's
  `loops/` (no link out of it), be at most 256 KiB of UTF-8 with no NUL byte, and not be blank.

## list

`eris loop list` prints the slugs the org's tree carries, one per line, sorted. JSON:
`{"loops": [...]}`. The org is the tracker org the current directory acts as (`ERIS_ORG`, else
`repo.tracker_org` or `repo.org` in the nearest `eris.yaml`, else the default org).

## resolve

`eris loop resolve <ref>` prints the issue key an operand names. An issue key (`ABC-123`, any case) is
upper-cased with no request. A yak id, a 26-character ULID or a 36-character UUID, is looked up on the
gateway: `GET /v1/yaks/observations/<id>` (`/v0` for a UUID) names its cluster, and
`GET /v1/yaks/clusters/<cluster>` the cluster's current issue. The lookup never follows a redirect, so
the bearer cannot be carried to another host. JSON: `{"issue": "...", "yak"?: "..."}`. A yak with no
issue yet is `yak-unresolved` (exit 2).

## The claim

The gateway holds at most one live claim per org and issue. This machine keeps a ledger,
`~/.eris/loop/claims/<ISSUE>.json` (directory `0700`, file `0600`, written whole), naming the claim id
it holds for an issue, the loop, and the session the claim is bound to. The ledger is advisory: the
gateway is the authority, and the ledger is how `stop`, `reap` and a forced relaunch name the claim they
release. An entry is dropped only while it still names the claim being released, so a forced
successor's entry survives its predecessor's late hand-back.

## launch

`eris loop launch <loop> <ref> --cwd <abs> --model <m>` runs, in order:

1. Normalise every operand. A refusal here (`loop-usage`, exit 2) has claimed, requested and spawned
   nothing. `--cwd` must be an absolute directory that is not `$HOME`; `--model` is required.
   `repo.session_root` in `--cwd`'s `eris.yaml`, when set, is resolved here too (see
   [Session root](#session-root)).
   `--runtime` is `claude` (the default) or a runtime the build supplies; anything else is refused.
   `--multiplexer` is `auto` (the default), `rex`, or `legacy`; `--rex-session` is a single line of
   1–128 characters (`eris-loops` by default).
2. The `claude` CLI on PATH (for the built-in runtime), multiplexer resolution (refusing
   `--multiplexer rex` with `loop-launch-failed` before any claim when Rex is unavailable or a
   supplied runtime offers no `attach` command), then a yak id resolved to its issue.
3. Unless `--force`: refuse while a local loop session (legacy, Rex, or supplied runtime) on the
   issue is still at work. With `--unclaimed`, only a session of the same loop counts.
   A second launch of the same loop on the issue is also refused (`loop-usage`) while the first is
   still starting on this machine, before its session exists.
   For the `adversarial-review` loop, with or without `--force`: refuse at the [review round
   cap](#review-rounds).
   Then one `WARN` names each part of the [repo bootstrap](#repo-bootstrap) `--cwd` lacks, if any; the
   launch goes on.
4. With `--force`: release this machine's prior claim on the issue (`aborted`).
5. Unless `--unclaimed`: reserve the claim (`POST /v1/linear/issues/<key>/claim`). Another loop's claim
   is `linear-issue-claimed` (exit 3), naming the holder.
6. The org's tree for `--cwd`'s org, pulled when the claim names a newer bundle; the loop's body; the
   prompt.
7. Start the session in the session root (`--cwd` unless `repo.session_root` names another): on Rex,
   open a dedicated window labelled `<slug>-<issue>` in `--rex-session` running interactive
   `claude --session-id <uuid> --name <name> --model <m> <prompt>` (or the supplied runtime's
   `attach` command after `spawn`), and persist its immutable coordinates; otherwise run headless
   (`claude --bg <prompt> --name eris-loop-<slug>-<issue> --model <m>`). Claude Code's background
   daemon starts a session from the env of whichever `claude --bg` started the daemon, so the headless
   launch and resume also pass the session's identity names, and `launchEnv`'s, in `--settings` env,
   blank when unset. A set secret (a lease, a mandate) is never put in argv, so on a daemon that is
   already running it may not reach the session.
8. Bind the claim to the session (persisting `multiplexer: "rex"` and `rex` coordinates in the local
   ledger when on Rex; re-sending once after 3 s when the gateway opened no agent session), then
   move the issue, and its parent, to In Progress while each is unstarted. A closed issue is never
   reopened; a failed move only warns.

`--host` says which machine runs these steps, and `--runtime` which agent the session is; the two are
independent. `--host local` is the default, `--host demeter` is a [cloud run](#cloud-runs), `--host auto`
[picks a machine](#auto-placement), and any other label is [another host](#hosts).

### Review rounds

`eris loop launch adversarial-review` reads the issue's receipts first and refuses with
[`gate-review-round-cap`](ERRORS.md#gate-review-round-cap) (exit 3) once they hold `max_rounds` `BLOCKING`
`adversarial-review` receipts. `max_rounds` is the active posture's `policy.remediate.max_rounds`, or 2 when
it sets none. The count restarts at a human clear: a passing `remediate` receipt with a direct-root
`door:signoff` stamp for `door=remediate`, or a passing `door-signoff` stamped for `merge`, `deploy` or
`effect`. In an org without Mandate, before its prose cutover, a human `--authorized` grant on either does the
same. A passing review does not restart it. Receipts that cannot be listed or decoded refuse the launch. Once the issue
holds a blocking review, the launch also reads the hosted policy, and pulls it first when this machine's copy is
older; a hosted policy that cannot be read refuses too. The count is of recorded reviews, so launches that overlap below the cap can each start.

With `--host <rex-host>` that host's eris applies the cap, as it runs every other step.

### Hosts

`--host <label>` runs the launch on another machine you reach as a Rex host (`rex hosts list`; labels match
in any case). That machine's eris does all of the steps above, on its own `eris login`, so the claim, the
ledger entry, the checkout, the env file and the transcript stay together where the session runs. In order:

1. Operands are normalised here, and unless `--force` a session on this machine at work on the issue refuses
   the launch, as for a local one.
2. The host is found and checked: listed (`loop-host-unknown`, exit 2), reachable, still the machine that was
   added, and running Rex `>= 1.0.0` (`loop-host-unusable`, exit 3).
3. The host's checkout is found by its `origin`, whichever URL form each side uses. It looks at the same path,
   at the same path under the host's home, at both again for the main checkout when `--cwd` is a worktree,
   then at the entries of the host's `~/.eris/clones.json` with the repo's name. No match is `loop-usage`. A
   `--cwd` that does not exist here is taken as a path on the host.
4. The host runs `eris loop launch` with every operand, through a login shell in a Rex session of its own that
   is ended once its output is read. A refusal there is reported here with its own slug and exit code, and its
   `WARN` lines are relayed. If no result comes back within 5 minutes, or the connection drops, the launch is
   never sent again: `loop-launch-failed` says a loop may be running and names the terminal to look at.
5. This machine writes a pointer, `~/.eris/loop/pointers/<session>.json` (owner-only): the issue, loop,
   session, claim id, `host`, the checkout on the host, and `rex` with `server` set to the host's label.

The receipt ends with ` · on <label>`, and the JSON has `host` and `rex.server` set to it.

A pointer is not a claim: nothing in `~/.eris/loop/claims/` here names the host's claim. The other verbs follow
the pointer to [the loop on its host](#loops-on-another-host). `--force` releases the host's prior claim, not
this machine's: stop a loop held here first.

The hand-back wakes the launching session across machines when the build sends such a wake: the launch hands
the host this session's bus id as `--caller-session`, which reaches the loop as `ERIS_CALLER_SESSION`. No
credential is sent. A login, a token or a mandate in this environment stays here.

### Loops on another host

A `<ref>` that names a loop launched with `--host` needs no `--host` again. `status`, `open` (and `attach`),
`resume` and `stop` find its pointer and run on its host, through that machine's own eris, in the checkout the
loop was launched in. So a `stop` releases the claim and moves the issue exactly as it does there, and each
receipt ends ` · on <label>`.

- **The host cannot be used.** Down, no longer listed, another machine at its address, Rex or eris missing or
  too old, or the checkout gone: the verb refuses (`loop-host-unusable`, exit 3; an unlisted label is
  `loop-host-unknown`, exit 2). Nothing changes on either machine or in the tracker. An unreachable loop is
  never taken for a finished one.
- **The result is lost.** The command is never sent again. `loop-launch-failed` says what may have happened and
  names the terminal to look at.
- **The ref also names a session here.** `stop` and `resume` refuse with `loop-session-ambiguous`, which lists
  the ids; pass one. `status` and `open` go to the host unless the session here is working, and `status` lists
  the ones here on an `also here:` line.
- **`status`** prints the host's own text with a `host:` line second. With no ref it lists each loop on another
  host as `not asked`, without contacting the host.
- **`open`** shows the window in this machine's Rex app, which must be attached to the host. An app has the same
  label on every server it is attached to, so the one attached to the Rex server here is passed on as `--app`.
  When that is not exactly one app, a `WARN` says so and the host uses the only app attached to it.

`resume --all` and `close-ui` cover this machine only.

A pointer outlives the hand-back, because the session can still be read and resumed:

| Event | Pointer |
|---|---|
| the loop hands back, or its session is idle or exits | kept |
| `stop` succeeds | removed |
| `reap --host` finds that the host has stopped the session or no longer knows it | removed |
| `resume` continues under a new session id | moved to that id |
| the same loop is launched on the same host again without `--force` | the earlier one is removed |
| the host cannot be reached, or a result is lost | kept |

### Cloud runs

`--host demeter` runs the loop as a [Demeter](DEMETER.md) cloud run on the github.com repository `--cwd` is a checkout
of. **It costs money**: a run spends up to `--budget-usd` (at most 100; the service's own default without it, which the
launch prints). There is no eris to hand the launch to, so this machine does every step of [launch](#launch) itself, with
the run in place of the session:

```
eris loop launch one-shot ABC-123 --cwd <abs> --host demeter
```

- **Runtime.** Cloud runs use OpenCode. `--runtime` is `opencode` when you leave it out, and `claude` or any other is
  refused before anything is claimed.
- **Model.** `--model <provider>/<model>[#variant]` is optional; without it the service picks.
- **Refused, never ignored.** `--multiplexer rex`, `--rex-session`, `--caller-session` and a runtime's own flags mean
  nothing to a cloud run, so each is `loop-usage`.
- **The prompt** is the one a local loop gets, plus a `Host:` line that tells the loop which branch it may push.
  `--report-to`, `--caller`, `--context` and `--stack-on` travel in it. It is capped at 32,768 characters. Nothing else
  leaves this machine: no login, no environment, and none of what a build's `launchEnv` supplies.
- **Time.** The run may take up to four hours, the most the service allows.

**The claim is held here.** The sandbox can comment on an issue and move it, but it cannot release a claim. When the loop
hands back, its text is posted as a comment on the issue and on `--report-to`, and the claim stays until this machine
releases it: `eris loop reap` does, once the run has ended, and `eris loop stop` does when you cancel it.

**Being woken.** The hand-back is a comment, so a session subscribed to the issue it lands on is woken by it. A run that
fails hands nothing back, so subscribe to the run too. The launch prints the command:

```
eris bus subscribe --from-now linear:issue:<KEY> demeter:run:<runId>
```

**When the answer to a start is lost** (`loop-launch-failed`), a run may have started. The launch releases the claim and
keeps a record of the attempt in `~/.eris/loop/cloud/`. Run the same launch again: it claims under the same id and sends the
same idempotency key, so the service answers the run it already started, or starts it now. Either way there is one run. If
that run has already ended, the launch says so and forgets the attempt, and the next one starts afresh. `--force` starts a
new run without waiting to learn about the old one, and warns that the old one may be running.

The pointer has `host: "demeter"`, the run id as its session, and the org the run was started in. The verbs follow it:

| Verb | On a cloud run |
|---|---|
| `status` | the run's status, spend, error code, pull request and newest words, with this machine's claim |
| `open`, `attach` | a Rex window here running [`eris demeter attach`](DEMETER.md#attach); a second `open` finds the same window. Without Rex, run that command yourself. Only a running or failed run can be opened |
| `stop` | cancels the run, then releases the claim, moves the issue to Todo as [stop](#stop) does, and removes the pointer. The claim goes only once the service says the run is stopping or has ended |
| `reap` | for each run that has ended, releases the claim and removes the pointer. A bare `reap` does this for the cloud loops launched here, `--host demeter` does it alone, and `--host all` includes it |
| `resume` | refused: a cloud run ends for good. Launch the loop again |

A run counts as finished only when the service says it is. When the service does not answer, answers something eris cannot
read, or names a status this build does not know, the claim, the pointer and the issue stay as they are. `status` and `stop`
then fail with the Demeter error, a bare `reap` prints a `WARN` for each run it could not ask about, and `reap --host
demeter` or `--host all` also exits 3.

### Auto placement

`--host auto` puts the loop on the least loaded of your machines: this one and every Rex host in `rex hosts list`.

```
eris loop launch one-shot ABC-123 --cwd <abs> --model opus --host auto
```

1. Every machine is measured at once, each by its own eris ([capacity](#capacity)). A host that does not answer within 4
   seconds is passed over.
2. A machine is left out when it is at its cap, its memory pressure is critical, it has no checkout of the repo, it cannot
   run the runtime, it is not signed in to the repo's org, or `hosts.json` keeps the loop off it. Each one is a single
   `WARN` line with the reason.
3. The rest are ordered: normal memory pressure before `warn`, then the smaller share of the cap in use, then this machine
   before the others.
4. The launch runs on the first, exactly as `--host <that machine>` would. If it filled up in the meantime, the next one is
   tried. Any other refusal ends the launch, since a loop may already exist.

`--cwd` must be a directory on this machine. When no machine can take the loop, the launch refuses with
`loop-no-capacity` (exit 3) and nothing is claimed.

The JSON has `placement`: the `host` picked (`local` for this machine) and `hosts`, what each one reported, with `skipped`
on those passed over.

**Two launches at once.** The machine that runs the loop checks its cap itself, before it claims, and counts the launches
already in progress there. So two `--host auto` launches never both take the last slot, even from two different machines.
When several race, one can be refused although a slot is still free. A launch that names its host has no cap unless you
pass `--max-loops`, and is counted only once its session exists, so it can bring a machine over its cap.

**Paid cloud runs.** `--host auto` never starts one by itself. `--allow-cloud-overflow`, or `"cloud_overflow": true` in
`hosts.json`, lets it start a [cloud run](#cloud-runs) when no machine can take the loop, and only when the launch says
`--runtime opencode`, the one runtime the cloud has. The flag with any other runtime is refused; the setting then has no
effect. `--budget-usd` caps the run. The limits of a cloud run apply to it, `--caller-session` and runtime flags included.

### Capacity

`eris loop capacity [--host <local|rex-host|all>]` prints how many loops a machine runs, its cap and whether it has room:

```
local · 3 of 10 loops, memory normal · room
mini · skipped: cannot be reached: down (connection refused)
```

JSON: `{"hosts": [{"host", "loops", "starting", "max_loops", "memory", "runtimes", "signed_in"} | {"host", "skipped"}]}`.
`--host all` exits 0 whatever it finds; `eris doctor` shows the same list.

- **Loops** are this machine's loop sessions still at work: background jobs, Rex windows, and the sessions a supplied
  runtime lists (one that lists none is not counted). A finished loop still at its prompt in Rex does not count, by the rule
  [reap](#reap) closes it by: idle or done, with no claim. It still holds memory until it is reaped. A `tpm` loop counts
  while it waits, and so does a loop Rex cannot answer for.
- **`starting`** is the number of capped launches in progress.
- **Memory** is the kernel's own word on macOS, and on Linux the share of memory available: under 10% is `warn`, under 5%
  `critical`. It is null anywhere else, which rules nothing out.

The caps are in `~/.eris/hosts.json`. Every key is optional:

```json
{
  "hosts": {
    "local": { "max_loops": 4 },
    "mini": { "max_loops": 10, "runtimes": ["claude"], "repos": ["acme/widgets"] }
  },
  "cloud_overflow": false
}
```

| Key | Meaning |
|---|---|
| `max_loops` | loops the machine runs at once, 0 to 1000; 0 keeps `--host auto` off it. **10 when unset**, a guess for a 16 GB laptop, so set your own |
| `runtimes` | the only runtimes `--host auto` places there |
| `repos` | the only repositories, as `owner/repo`, `--host auto` places there |
| `cloud_overflow` | whether `--host auto` may start a paid cloud run (`false`) |

`local` is the machine the file is on; the other keys are Rex host labels. When a host's own file sets `local.max_loops`
too, the lower of the two holds. A file that cannot be read is `loop-hosts-invalid` (exit 3), never the default.

### Repo bootstrap

A loop is held to the repo's own guardrails, so a repo without them gives it nothing to be checked
against. A launch reads these in `--cwd`, the repo's root, and warns on stderr naming each one that is
missing:

| Part | Found when `--cwd` holds |
|---|---|
| agent guide | `CLAUDE.md` or `AGENTS.md` |
| ast-grep config | `sgconfig.yml` or `sgconfig.yaml` |
| lint config | an oxlint, ESLint, Biome, Ruff, golangci-lint or Clippy config file, or `[tool.ruff]` in `pyproject.toml` |
| surface registry | `.claude/surfaces.yml` (`eris gates init` writes a starter) |
| ratchet | a non-empty `ratchets:` list in `eris.yaml` ([GATE.md](GATE.md#ratchets)) |

Only presence is read: whether a lint config turns on type-aware rules is not checked. The launch is
never refused, since the loop that adds the missing parts is launched the same way. A missing surface registry is
held later instead: in a repo with a root manifest, `eris gate check` refuses a posture that turns `plan-review` off
([GATE.md](GATE.md#reviews-a-posture-cannot-turn-off)).
`eris tpm audit` reports the same list as `repo-bootstrap-incomplete` ([TPM.md](TPM.md#findings)).

## Rex

When `--multiplexer auto` (the default) or `--multiplexer rex` runs, `eris loop launch` probes `rex`
on the scrubbed `PATH`, calls `rex whoami --autostart=false --json` (never auto-starting a stopped
server), and checks that the server's `rex_version` (falling back to `rex version` when `whoami`
names none) is `>= 1.0.0` in semver order.

- Under `auto`: a healthy Rex `>= 1.0.0` runs the loop in Rex — unless the selected runtime sets
  `defaultHeadless: true` (server-backed runtimes launch headlessly under `auto` without probing
  Rex and attach on demand via `eris loop open <ref>`). When `rex` is absent on `PATH`, the
  launch falls back silently to headless; when `rex` is present but `< 1.0.0` or its server is
  stopped/unreachable, it prints one `WARN` line on stderr and falls back to headless with exit 0.
- Under `rex`: any unusable Rex (absent, `< 1.0.0`, stopped, or a supplied runtime with no `attach`
  command) fails closed with `loop-launch-failed` (exit 1) before claiming the issue.
- Under `legacy`: always launches headless without probing `rex`.

The bus remains the sole structured wake and hand-back plane; Rex owns the PTY, visibility and
interactive intervention only.

A Claude loop session carries a hook in `--settings` that wakes it when a bus event it subscribed to
arrives while it is idle, so a loop can subscribe, end its turn and wait
([Loop sessions](BUS.md#loop-sessions)).

### The container session

`--rex-session` names the Rex session that loop windows share. Its id is remembered per server and
label under `~/.eris/loop/rex/containers/` (owner-only), so renaming the session, for example from
inside a loop running in it, does not split later launches into a second one. While the remembered
session is still listed it is used, whatever it is now called; otherwise the session with that label
is used, and one is created when there is none.

### Immutable coordinates and env passing

Each Rex loop window is created through `rex -S <server> --autostart=false api call`
(`session.create` when no container session exists yet, else `session.new_window` with
`focus: false`), using Rex 1.0 `idempotency_key`, `shell: "none"`, `login: false`, and
`exit: { on_completion: false }` (equivalent to `--keep-open`).

Immutable coordinates `{server, session_id, window_id, block_id}` are written owner-only (`0700`
directory, `0600` file, temp file + rename) to `~/.eris/loop/rex/sessions/<id>.json` and, for
claimed loops, to `~/.eris/loop/claims/<ISSUE>.json` (`multiplexer: "rex"`, `rex: {...}`). Every
later verb (`open`, `status`, `resume`, `stop`, `reap`) addresses the block by those full UUIDs and
`-S <server>`, never by mutable label. When the Rex index is empty, no verb invokes `rex`.

Because Rex's persistent `options.env` is stored with the terminal and is not for secrets, the child's
scrubbed environment (plus `ERIS_LOOP_REX_SESSION` set to the shared session label, and any names
`LoopDefaults.launchEnv` supplies) is written to an owner-only
file under `~/.eris/loop/rex/env/<random>.env`. The terminal starts `/bin/sh -c` with a wrapper that
sources the file, removes it (`rm -f`), and `exec`s the command — never placing secrets in argv or
Rex options, and explicitly `unset`ting scrubbed names (including `ERIS_LOOP_REX_SESSION` on non-Rex
children) so the Rex server's own environment cannot
leak through. `REX_*`, `TERM*`, `COLORTERM`, `PWD`, `OLDPWD`, `SHLVL` and `_` are left to Rex.

## open (alias `attach`)

`eris loop open <ref>` (and its alias `eris loop attach <ref>`) focuses the loop's Rex block on its
server (`rex -S <server> --autostart=false focus <block_id> -s <session_id>`) and dispatches GUI
selection (`rex -S <server> --autostart=false do session.select session_id=<sid> window_id=<wid>`)
so the connected Rex app switches straight to that window. Rex refuses to choose when several apps are
attached to the server; `--app <label>` (`rex client ls`) names one. When `<ref>` names a headless session of
a runtime that offers `attach` (or one whose prior Rex pane was closed or exited), `open` resolves
Rex (`--multiplexer rex` rules), opens a Rex window running the runtime's `attach` command under
`eris-loops`, persists its immutable coordinates in `~/.eris/loop/rex/sessions/<id>.json`, cleans up
any prior exited block best-effort, and focuses and selects the new window. Calling `open` while a
live Rex block already exists reuses and focuses it without opening a duplicate. Text output:
`opened <ISSUE> → loop <slug> · <session> · <block_id>[ · on <host>]`; JSON: `{"session", "name", "rex", "host"?}`. A
non-attachable headless session with no Rex coordinates refuses with `loop-usage` (exit 2).

## close-ui

`eris loop close-ui [<ref>] [--dry-run]` closes Rex TUI panes for detachable server-backed loop
runtimes (`LoopRuntime.defaultHeadless === true`) without stopping their underlying server sessions,
closing PTY-hosted loops (`claude`), or touching unrelated Rex sessions (such as TPM panes).

- With no `<ref>`, it scans `~/.eris/loop/rex/sessions/` (invoking no `rex` process when the index
  is empty), skips PTY-hosted and unknown runtimes (`skipped_pty`), closes each detachable block via
  `rex block close` without `ctrl+c` and without calling `rt.stop()`, drops its Rex index record,
  clears `rex` and `multiplexer` from any bound local claim ledger entry, and ends with
  `close-ui: closed=<n> skipped_pty=<n> failed=<n>`. If any close fails (`failed > 0`), the index
  record stays for retry and the verb exits 1 (`loop-launch-failed`) after printing the lines that
  did close.
- With `<ref>`, it resolves one session: a detachable runtime with an attached Rex pane closes that
  pane; one already headless prints `already headless <ISSUE> → loop <slug> · <id>` and exits 0; a
  PTY-hosted session (such as `claude`) refuses with `loop-usage` (exit 2) so closing UI can never
  kill a live session.
- `--dry-run` prints `dry-run: close UI …` lines and mutates nothing. JSON: `{"lines": [...]}`.

### Session root

Claude Code takes its project settings, hooks and skills from the directory a session starts in. When
an org keeps those in a workspace directory above its repos (a non-git `~/Development/<org>/.claude`),
the repo says so in its `eris.yaml`:

```yaml
repo:
  session_root: ..        # relative to the main checkout; also absolute or ~/…
```

`--cwd` stays the repo: the org, its tree, the origin and the build's env still read it. Only the
session starts in the root, and its prompt gains a `Repo:` line naming the repo to work in. A relative
value resolves against the repo's main checkout, so a worktree `--cwd` (whose `.git` file names the main
checkout) resolves `..` to the same directory. The root must exist, must be the main checkout or a
directory above it, and must sit below `$HOME`; anything else, or an `eris.yaml` that does not parse,
is `loop-usage` before any claim. With no key the session starts in `--cwd`.

Any failure during or after step 5 releases the reserved claim (`aborted`, best-effort by its claim id)
before the verb stops, except `linear-issue-claimed` (another holder owns the issue).
The receipt is `delegated <ISSUE>[ (yak <8>)] → loop <slug> · <session>[ · model <m>][ · stacked on #<n>][ · on <host>]`
(Claude always names its model).

## hand-back

`eris loop hand-back <ISSUE> --claim <id> < body` is how a loop reports. With `--claim` (the id its
prompt's `Claim:` line carries) the body is the claim's release response; when the claim no longer
holds the issue (`superseded`, `not_claimed`), or with no `--claim`, it is a comment on the issue.
`--report-to <KEY>` also comments there. The body is refused before anything is sent when it is blank or
over 65,536 characters. Each write is tried once, and again (bounded, waiting the reply's
`Retry-After`) only when the gateway shed it with a 429. A target that got nothing fails the verb with
`loop-hand-back-failed` (exit 1) after the lines for what did land are printed.

## stop

`eris loop stop <ref>` stops the session: for a Rex-hosted session it interrupts cleanly
(`rex send-key ctrl+c`) and closes the block (`rex block close`), removing its Rex index record; for
a legacy Claude job it runs `claude stop`; for a supplied runtime it calls the runtime's `stop` (and
closes any attached Rex block). When this machine's claim on its issue is bound to that very
session, it releases the claim (`aborted`) and moves the issue back to Todo, but only while it is In
Progress: In Review, Blocked and every other state stand. A session that holds no claim touches
neither. The receipt is `stopped <ISSUE> → loop <slug> · <id>`.

A `tpm` loop lands its project's pull requests, so stopping one can leave them with nobody to merge
them. Before it stops a loop whose slug is `tpm`, the verb reads the TPM's issue and every open issue of
that issue's project (with no project, its open sub-issues), takes the `github.com` pull requests linked
on them, and asks GitHub (`gh pr list`, one call per repo) which are open. If any is not a draft and not
labelled `train-ready`, it refuses with [`loop-tpm-open-prs`](ERRORS.md#loop-tpm-open-prs) (exit 3),
lists them, and stops nothing. `--force` skips the check. A pull request linked to no issue, or only to a
closed one, is not seen.

The check never strands an operator: when the gateway or GitHub cannot be read (offline, signed out, no
`gh`), one WARN names what was not checked and the loop is stopped. Pull requests that were found before
the failure still refuse. Every other loop stops without any of these reads.

## status

`eris loop status` with no ref lists every session this machine knows, one per line, ending in its
cockpit: `rex` (a Rex window), `workbench` (a Linear Workbench session, see
[Workbench sessions](#workbench-sessions)) or `headless` (a working background job).

`eris loop status <ref>` prints `<id> · <name> · <state>`, then `cockpit:`, then, each when present, `detail:`,
`needs:`, `claim:` (this machine's ledger: the claim id's first 8 characters, the issue, the bound
session, since when), `also:` (the other sessions the ref names), `rex:` (for a Rex-hosted or
Rex-attached session: `<session_id> · <window_id> · <block_id> · <state>`, read from
`rex block call process` and `program_status`), one `in-flight:` line per running tool call (from
the job's `fan`, else the transcript's unanswered tool calls), a `stalled:` line for a call running
past the 25-minute budget or a Claude job whose `state.json` says `working` while
`claude agents --json` reports `idle` for 10 minutes (a resumed session waiting on a background shell
completion is never woken, which is why a Claude resume prompt forbids `run_in_background`), and the
newest message (its last 4,000 characters). When a ref names several sessions it shows the one
working, else the newest; two working is `loop-session-ambiguous`. Text only.

## Workbench sessions

`eris acp` records each Linear Workbench session it runs in `~/.eris/workbench/sessions/<id>.json`
(session id, role, the issue its first prompt names, directory, runtime, created and last-prompt times;
dir 0700, file 0600). The record ends when the host closes the session (`session/close`), on
`eris workbench uninstall`, or after seven days without a prompt (pruned when any agent starts and by
`eris loop reap`).

- `eris loop status` lists these sessions as `cockpit: workbench`; a ref naming one prints its record, its
  checkout and the claim this machine holds for its issue.
- `eris loop open <ref>` on a ref that names only a Workbench session opens a new Rex window at its
  checkout: the path `linear-local-coding-worker sessions checkout <id>` names, else the directory the
  record holds. It needs Rex (`--multiplexer rex` rules) and never touches the Workbench session.
- `eris loop reap` keeps the worktree of every registered session (the record's directory and the
  worker's checkout), counted in `kept_working_loop`.
- A Workbench `eris-loop` prompt naming an issue that a loop on this machine holds is refused with
  [`loop-claim-active`](ERRORS.md#loop-claim-active), unless the holder's Rex block is gone. The guard reads
  the primary claim ledger directory only.

## reap

`eris loop reap` tidies up after finished loops:

- It stops each background loop session in `done` or `blocked` (`claude stop`), and closes and drops
  each Rex-hosted loop window whose block has exited, is already closed, or is live reporting
  `done`/`idle` with no claim bound to it. Working sessions are kept (protecting their worktrees),
  and sessions that are not loops are never touched.
- It never stops a tpm loop that is still there. A tpm loop is done or idle whenever it waits for its
  next wake, so reap keeps it, its claim and its worktree, whether or not its project has open pull
  requests, counts it in `kept_working` and prints
  `kept session <id> (<name>, <state>): a tpm loop waits between wakes; end it with 'eris loop stop <ISSUE>'`
  (`kept Rex session …` in Rex). One whose Rex block has exited or closed, or whose job is gone, is
  tidied like any other loop.
- It releases (`aborted`) each ledger claim for `claude` whose legacy session is done, blocked or
  gone (only when `claude agents --json` was read) or whose Rex block is `exited` or `closed` (never
  when `live` or `unknown`). A reservation a launch never bound is released once its `claimed_at` is
  15 minutes old, so a launch between its reserve and its bind keeps its claim.
- It removes each worktree of the repos (`--repo`, repeatable; default the clones in
  `~/.eris/clones.json` and every session's repo) that is a directory no process has its cwd in, no
  working loop runs in, `git status --porcelain` shows clean, has no open pull request, and is merged (a
  closed or merged pull request on its branch, or `HEAD` an ancestor of `origin/main` or `main` whose
  worktree gitdir metadata and `<git-dir>/eris/` entries are at least two hours old — so a freshly
  created worktree with no pull request yet is kept as `kept_unmerged` until it ages out or a pull
  request merges).
  Live interactive Claude Code sessions (`kind: "interactive"` in `claude agents --json`), registered
  Workbench sessions, unarchived OpenCode sessions in `~/.local/share/opencode/opencode.db`
  (`session_v2`, busy, suspended, or updated within seven days), and any active claim still held in the
  ledger (matching a worktree's repo-relative path, branch name, or `<git-dir>/eris/<ISSUE>`) protect
  their worktrees too, counted in `kept_working_loop`.
  Removal is `git worktree remove` under a ten-minute deadline, never `--force`; a worktree whose
  directory is gone is pruned. A worktree whose status is only unstaged deletions (a removal an
  earlier deadline cut short; every file is still in `HEAD`) is treated as clean, and removal resumes
  with `--force`, which still refuses a locked tree.
  A worktree whose only untracked files are loop exhaust (regular files directly under `.claude/`,
  `thoughts/` or `data/scratch/`) is also removable: reap first copies them to
  `<git-dir>/eris/reap-archive/<date>/<worktree>-<n>/`, checks the copies, then removes the tree
  without `--force`. It never deletes exhaust, and a failed archive keeps the tree and counts
  `failed`. Any tracked edit, staged change or other untracked path (`src/foo.ts`, a nested
  `.claude/x/y`) keeps the tree `kept_dirty`.

`--worktrees-only` does the last step alone: it stops, closes and drops no session, releases no claim
or reservation, and prunes no Workbench record. A loop session it finds running, a finished one
included, is counted in `kept_working` and keeps its worktree, so stop a session first
(`eris loop stop <ref>`) to have its worktree removed.

It also tends the [cloud runs](#cloud-runs) launched from this machine, whose claims are in this ledger: the claim of one that
has ended is released, and so is a cloud reservation no start ever bound, after the same 15 minutes. With no cloud loop
launched here, no request is made.

`--host <label>` runs all of this on a Rex host instead, through its own eris, and `--host all` on this machine
and then on every host `rex hosts list` prints or a pointer names. A bare `reap` never leaves this machine. The
host reaps as the org this directory names (else its default org), its lines are printed as `<label>: …`, and a
`forgot` line names each pointer dropped for a loop that has ended. With `all`, a host with no eris and no
pointer to it is skipped with a line; any other host that cannot be swept is a `WARN`, the rest are still swept,
and the verb then fails with `loop-host-unusable` (exit 3). `--repo` names a path on the reaped machine, so it
is refused with `all`.

`--dry-run` prints `dry-run:` lines for what it would do and changes nothing. The last line is the
summary: `reap: sessions stopped=… failed=… kept_working=… · worktrees removed=… failed=… pruned_missing=…
kept_dirty=… kept_open_pr=… kept_busy=… kept_working_loop=… kept_unmerged=… · claims released=… failed=…`,
with `· stalled=<n>` when a working session has a call past its budget.

## resume

`eris loop resume <ref> [--prompt <text>]` continues a session:

- For a live Rex-hosted Claude session, it dispatches the continuation prompt directly into the block
  via `rex send` (on stdin) followed by `rex send-key enter`. If the Rex block has exited or closed, it opens a new Rex
  window running `claude --resume <id> <prompt>`, updates the Rex index record, closes the old exited
  block, and re-binds the claim with the new coordinates.
- For a legacy Claude job (`claude --bg --resume`) or supplied runtime, a working session is refused;
  a finished session resumes through its owning runtime (re-opening an exited Rex attachment when
  Rex is healthy and the runtime offers `attach`).

The session holds its issue's claim again: this machine's claim is re-bound to the resumed session
when it is bound to this very session; otherwise a fresh claim is reserved first (refused while
another loop holds the issue, unless `--unclaimed`), and released if the resume fails. A resumed
Claude session's continuation prompt appends a foreground-only instruction forbidding Bash
`run_in_background=true` (supplied runtimes' prompts are unchanged), plus the claim's `Claim:` and
`Hand-back:` lines when a claim is held. `--all` resumes every failed loop session (including
non-zero exited or errored Rex Claude sessions) whose issue is open, reading every issue before
resuming any. The receipt is `resumed <ISSUE> → loop <slug> · <id>`.

## The prompt

A session starts from a generic header, then a blank line, then the loop's body. The header carries
only what every loop needs to keep its contract; a house rule (how to comment, which CI runners, what a
pull request body cites) belongs in the org's loop body.

```
Loop <slug> · target issue <ISSUE>
Yak: <id>                                  (when launched from a yak id)
Report to: <KEY> — the hand-back command below also posts your hand-back on <KEY>.
Caller: <name>                             (--caller)
Model: <model>                             (--model)
Host: demeter — you run in a cloud sandbox, ... push that branch with `git push origin HEAD` ... (--host demeter)
Rex: this loop runs in window `<slug>-<ISSUE>` of the shared Rex session `<label>`. Do not run `rex session rename` ... (when launched in Rex)
Repo: <--cwd> — this session starts in <root> (repo.session_root); do the issue's work in the repo.
Stack on: #<n> <url> — branch from origin/<head>, open your PR with `gh pr create --base <head>`, ... (--stack-on)
Context: <one line>                        (--context)
Profile: <spine|deep> — <reason>           (when the body pins spine and doctrine escalate_on names a U-class)
Claim: <id> — this loop holds <ISSUE>'s claim until its hand-back.
Hand-back: post your hand-back once, with `eris loop hand-back <ISSUE> --claim <id> [--report-to <KEY>] < <file>` (the body on stdin): ...
```

Each line but the first and the last appears only when its value was given. The whole prompt is one
argv word, so it is capped at 256 KiB (`loop-usage`); a cloud run's is capped at 32,768 characters.

## Stacking on an open pull request

`--stack-on <PR>` (`123` or `#123`) starts a loop on top of a pull request that is still open, so
a slice blocked by another slice's PR need not wait for it to merge. Before the live check and the
claim, the verb reads the PR in the `--cwd` repo with
`gh pr view <n> --json number,state,headRefName,baseRefName,url,isCrossRepository`. A PR that is not
open, comes from a fork, or cannot be read is refused with `loop-stack-on-unresolved` (exit 2), and
nothing is claimed. The prompt's `Stack on:` line tells the loop to branch from `origin/<head>`, open
its pull request with `gh pr create --base <head>`, write `Stacked on #<n>` in its body, and, once
`#<n>` merges, retarget to `<base>`, merging `origin/<base>` in only when the pull request is not
mergeable or still shows `#<n>`'s changes. It never rebases or force-pushes after recording a gate
receipt, because receipts link commits by SHA. The receipt ends ` · stacked on #<n>`, and JSON adds
`"stackOn": {"pr", "head", "base", "url"}`.

## Distribution seams

`loopPlugin(defaults)` (from `eris/sdk`) takes, beside `policy`, the seams a distribution uses to run
its own loops through these verbs. Each one left out behaves as described above, so a build that
supplies none behaves exactly as this one.

| `LoopDefaults` field | What it does |
|---|---|
| `runtimes` | Runtimes beside the built-in `claude`, keyed by the name `--runtime` takes. Each implements `LoopRuntime`: `prepare` (normalise the model and its flags before any request, refusing with `loop-usage`), `spawn`, `live`, `find`, `stop`, `resume`, `failed`, `status`, `working`, and optionally `defaultHeadless` (when `true`, `--multiplexer auto` launches headlessly without probing Rex, `resume` stays headless when no live Rex pane exists, and `close-ui` may close its Rex pane without stopping the session), `overview` (active sessions listed by bare `eris loop status` as `cockpit: headless`, deduplicated against Rex records), and `attach` (an argv to open in a Rex window on `--multiplexer rex`, `open`, or non-`defaultHeadless` `auto`/`resume`; omitting it keeps the runtime headless under `auto` and refuses under `--multiplexer rex`). Its `flags` join the `loop launch` row, and each is refused unless that runtime is selected. A runtime named `claude`, or a flag that is a built-in launch flag, is a build error. |
| `promptLines` | Lines the launch prompt carries after its `Hand-back:` line, before the blank line and the body. It is handed the header's values (`hostLine` is set only for a cloud run), `--cwd`, and the policy tree (`LoopTree`) the body was read from. The lines count toward the 256 KiB cap. |
| `legacy` | Older session-name prefixes (`<prefix><slug>-<issue>`) and claim-ledger directories. Status, stop, resume, reap and the live check read them beside `eris-loop-` and `~/.eris/loop/claims`. Nothing is named or written with them: a re-bound claim moves to the primary ledger, and a released one is removed from whichever directory held it. Reap treats each ledger file as its own record. |
| `claimless` | Loop slugs that launch and resume as if `--unclaimed`: no claim, no status write, and only a session of the same loop counts in the live check. |
| `scrubEnv` | Env names no loop child inherits, beside the built-in ones. An entry ending `*` drops every name it prefixes. It applies to every `claude` child and to the env a supplied runtime is handed. |
| `launchEnv` | Names a launch or a resume adds to the session's env, told the issue, slug, cwd and runtime. They are added after the scrub, so a name `scrubEnv` drops from the launcher's env can still be set here for the child. Not called for a cloud run, which takes no environment. A failed outcome stops the verb with its failure block and releases the claim it reserved, before anything is spawned. |
| `extraSecretRules` | Rules of the distribution's own, added to the built-in secret scan of a `hand-back` body: given the text, the ids of the rules that match. It can only refuse more: a match is [`loop-secret-detected`](ERRORS.md#loop-secret-detected), and so is a function that throws or answers no list. A rule id is printed, so it must not quote the text. |
| `afterHandBack` | Runs once a hand-back reached every target. A failure prints a `WARN` line and the verb still exits 0. |

With runtimes supplied, a `<ref>` resolves over the Claude jobs and every runtime's `find` together:
several matches are `loop-session-ambiguous` for `stop` and `resume`, and `status` shows the one
working, else the newest. The owning runtime stops, resumes and renders its own session. `stop`
releases the claim and `resume` re-binds it, as for a Claude job. `resume --all` adds each runtime's
`failed` sessions. The ledger and the receipt name the runtime. `reap` stops only Claude jobs and
releases only claims recorded for `claude`.

A distribution verb that starts a loop itself calls `launchLoopSession(ctx, defaults, input, deps)`.
It runs the launch above without argv and returns the receipt's record, and it throws `LoopFailure`
on a refusal. A supplied runtime refuses the same way. The runtime contract is exported as
`LoopRuntime`, `LoopRuntimeEnv` and `LoopRuntimeSession`, and the prompt input as `ComposePromptInput`.

## Exit status

`0` done; `1` the runtime failed to start or stop (`loop-launch-failed`) or a hand-back reached no
target (`loop-hand-back-failed`); `2` an operand was refused before anything was claimed or spawned
(`loop-usage`, `loop-unknown`, `loop-host-unknown`, `loop-session-not-found`, `loop-session-ambiguous`,
`yak-unresolved`); `3` a precondition (not signed in, the issue claimed by another loop, the org's policy
tree edited, the claim ledger unwritable, a host that cannot be used, an issue at its review round cap). Every failure is the slugged block on stderr ([ERRORS.md](ERRORS.md)), with
no payload on stdout.
