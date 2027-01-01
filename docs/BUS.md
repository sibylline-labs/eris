# `eris bus`: the machine's event bus client

The bus delivers `bus-envelope@1` events (a Linear issue changed, a GitHub PR was
reviewed) from your org's bus hub to the agent sessions running on this machine.
One daemon per machine, `eris bus run`, holds one WebSocket to the
gateway, stores every event it is pushed, and serves a local socket. Sessions
attach to that socket, subscribe to subjects, and ack the events they handled.
No terminal or session owns the daemon. The first bus verb that needs one starts
it in the background, and the next eris to replace it takes over without losing
an event.

```
gateway /v1/bus/connect ──ws──▶ eris bus run ──▶ ~/.eris/bus.sqlite
                                      │
                                ~/.eris/bus.sock ◀── sessions (attach), eris bus subscribe, unwatch, ack
```

## Verbs

### run

```bash
eris bus run [--detach] [--replace] [--new-machine-id] [--max-sessions <n>]
```

One daemon serves each bus directory, and each org has its own
([One daemon per org](#one-daemon-per-org)): the default org's is
`$ERIS_BUS_DIR`, else `~/.eris` ([Dev and test daemons](#dev-and-test-daemons)). When one is already running,
`eris bus run` prints it on stderr and exits 0, so two concurrent starts leave
exactly one daemon and both exit 0:

```text
INFO eris bus run (pid 4242, eris v0.11.0, up 3m12s) is already running for /Users/me/.eris
```

- **`--detach`** starts the daemon in the background, owned by no terminal or
  session. The daemon runs in its own process group with no pipe to its
  starter, and its stderr is appended to `bus.log` (rotated to `bus.log.1` past
  5 MiB at a start). The command exits 0 once the daemon answers, or at once
  when one is already running.
- **`--replace`** takes over from the running daemon
  ([Replacing the daemon](#replacing-the-daemon)).
- **`--new-machine-id`** does the same under a new machine id
  ([Two machines, one id](#two-machines-one-id)).
- **`--max-sessions <n>`** takes over holding at most `n` sessions, 1 to 256.
  The default is 64. The bus directory's `bus.sqlite` remembers the value, so
  every later daemon there keeps it, including one another verb starts or an
  upgrade replaces. Set it again to change it. A store copied to another
  machine forgets it. `eris bus status` shows it: `sessions 12 of 256`.

You rarely run it by hand. `subscribe`, `unwatch`, `ack`, `pending` and `channel` start a
detached daemon themselves when nothing answers on the socket, after checking
the login, so a missing login is still `eris-login-required`.

In the foreground it runs until SIGINT (Ctrl-C) or SIGTERM, then closes the hub
socket (close code 1000), removes `bus.sock` and exits 0. It also exits 0 when a
newer `eris bus run --replace` takes over. Nothing is printed on stdout. Logs
are JSON lines on stderr, one `bus.*` event each (`bus.started`,
`bus.connected {cursor, seq_head, floor}`, `bus.acked {cursor}`, `bus.replay_requested {after}`, `bus.gap`, `bus.gap_skipped {from, to}`, `bus.seq_skipped {seq, refused_connections}` (error),
`bus.connect_failed {code, attempt, retry_ms, status?, problem_code?}` (the upgrade never opened: the gateway's HTTP status and problem `code` when it answered a probe of the same URL, none when nothing did; it retries with backoff), `bus.hub_refused {status, problem_code?, attempt, fix}` (a 401 or 403: the daemon stops retrying, stays up, and `eris bus status` shows `hub  refused`, the status and code, and the fix: re-run `eris login`, then `eris bus run --replace`; see `docs/ERRORS.md#bus-hub-refused`), `bus.hub_unsubscribed {fix}` (the hub closed an open socket `1000 "unsubscribed"`: the daemon stops reconnecting and stays up; see [A removed machine](#a-removed-machine-hub-unsubscribed)), `bus.disconnected`, `bus.hub_lost {silent_ms, attempt, retry_ms}`, `bus.session_attached`, …); they carry seqs, cursors, PIDs
and error names, never an envelope, a frame or the token.

#### One daemon per org

A machine signed in to several orgs runs one daemon per org. Every bus verb
acts as the org its directory selects (`ERIS_ORG`, else `repo.org` in the
nearest `eris.yaml`, else the machine's default org: the selection
every eris verb uses):

| The directory acts as | Bus directory | Bearer at the hub |
|---|---|---|
| the default org (the first org `eris login` signed in to), or no org | `$ERIS_BUS_DIR`, else `~/.eris` | the default org's |
| another org this machine is signed in to | `orgs/<org id>/` under that root (`~/.eris/orgs/<org id>/`) | that org's |
| no selector, but `ERIS_YAKS_TOKEN` is another org's bearer | that org's `orgs/<org id>/` | the env bearer's |
| an org this machine is not signed in to | none: `org-not-signed-in` before anything opens | — |

Each org's directory holds its own lock, socket, `bus.sqlite`, `bus.log` and
machine id, so a session in an org-B repo attaches only to B's daemon and
receives only B's events, and the default org's daemon is never touched. A
daemon started for another org (by `subscribe`, `unwatch`, `ack`, `pending`, `channel` or
`run --detach`) runs with `ERIS_ORG=<org id>` in its environment: its working
directory is its bus directory, which selects no org. `ERIS_BUS_DIR` moves
every org's directory together and never merges two orgs into one.

It signs in with the `eris login` credential: `ERIS_YAKS_TOKEN`, else
`~/.eris/yaks.json`; the host is `ERIS_YAKS_URL`, else the file's `url`, else the
gateway default. An env token with no named URL is refused
(`yak-url-unresolved`), and a URL that is not `https:`, or `http:` on
`localhost`, `127.0.0.1` or `[::1]`, is refused (`login-url-refused`) before
anything is opened. It connects to
`<wss host>/v1/bus/connect?machine=<machine id>` with `Authorization: Bearer
<token>`; the token goes nowhere else.

While connected, it sends an RFC 6455 WebSocket `ping` frame every 20 s. If no
server frame or `pong` arrives within 45 s (a half-open TCP socket after a VPN
or edge drop, or a server close that never completed TCP EOF), it logs
`bus.hub_lost {silent_ms, attempt, retry_ms}` at warn, terminates the socket,
and reconnects. A dropped or lost connection reconnects after 1 s, doubling to
a 30 s cap with ±20 % jitter; a `hello` resets the backoff, except while the
link is at fault:

- **The store refuses writes** (a full disk, a read-only or damaged
  `bus.sqlite`). Nothing is acked, the socket closes 1011 and
  `bus.store_failed {seq?, error, code}` is logged. Connecting again proves
  nothing, so the wait keeps growing until one new event is stored. See
  `docs/ERRORS.md#bus-store-unwritable`.
- **Another machine uses this machine id.** Three closes `1000 "replaced"` within
  60 s log `bus.hub_contested {replaced, window_ms, fix}`. A daemon that is handing
  over never reconnects, so `--replace` is never counted. See
  `docs/ERRORS.md#bus-machine-duplicate`.

A socket that then holds for 60 s ends either (`bus.hub_settled`). Until then
`eris bus status` names the fault, since when, and the fix, and every verb that
makes sure a daemon runs (`subscribe`, `unwatch`, `ack`, `pending`, `bind`,
`register`, …) repeats it as a `WARN` on stderr.

### status

```bash
eris bus status [--output json]
```

Shows the daemon serving this bus directory: pid, eris version and build, the
file it runs from, when it started (and uptime), the hub connection
(`connected`, `connecting`, `refused`, `unsubscribed`, or `handing_over`; `refused` adds the
gateway's HTTP status and problem code and the fix, `--output json` adds
`hub_refusal`; `unsubscribed` adds a `fix` line, `eris bus run --replace`: see
[A removed machine](#a-removed-machine-hub-unsubscribed); a store that refuses events adds a
`store` line and a machine id in use elsewhere a `machine` line, each with its fix, as
`store_fault {code, since}` and `hub_contested {since}` in `--output json`), how many sessions it holds of the most it may (`max_sessions` in `--output json`), each attached session with its patterns, and each bound channel session with its push reachability (`pid`, `push_live`, `unshown_wakes` in `--output json`, and `pid=… push=live|off [unshown_wakes=…]` in text). It never starts a daemon. With none running it fails
`bus-not-running` (exit 3). A lock held by a live PID with nothing answering
fails `bus-unresponsive`. A daemon from before `status` existed fails
`bus-protocol`.

### Replacing the daemon

`eris bus run --replace` hands over **make-before-break**:

1. It asks the running daemon to hand over.
2. That daemon answers, closes its sessions and its socket, and releases the
   lock. It keeps its hub WebSocket open and keeps storing what the hub pushes.
3. The new daemon takes the lock, binds the socket and connects to the hub.
4. The hub replaces the old WebSocket in one step, so some socket receives
   every event.
5. The old daemon stops on that close, without reconnecting, and exits 0. If no
   new daemon connects within 15 s, it stops anyway (`bus.handover_timeout`).

Stored events stay in `bus.sqlite`, and the hub cursor belongs to the machine,
not the socket. Each session's channel re-attaches on its backoff, and the new
daemon gives the session back its patterns, then the unacked events they match.

The client replaces a daemon on its own only when this eris is a compiled binary
at the same path as the daemon's, with a different build: that is the
`eris update` of the running binary. The next `subscribe`, `ack` or `channel`
then starts `eris bus run --replace` in the background. Any other mismatch is a
`WARN` naming `eris bus run --replace --detach`:

- another install path;
- a source checkout;
- a daemon too old to report its status.

So a dev build never takes the machine's daemon from the installed one.

A daemon from before this handover existed cannot hand over. `--replace` stops
it with SIGTERM and prints a `WARN`, but only after three checks:

- something answered on this directory's socket as a daemon that cannot hand
  over, or took no answer;
- the lock still names that PID;
- `ps` shows the PID's command line is `eris bus run`.

A dead socket is never a reason to signal. That is what a starting daemon and a
daemon mid-handover look like. A lock whose PID is alive but `ps` shows is not
`eris bus run` (the OS reused a crashed daemon's PID) names no daemon: a client
starts one, `--replace` finds nothing to replace, and the new daemon moves that
lock aside and takes it. Starters that race over such a lock take turns under
`bus.reclaim.lock`, so exactly one wins. A PID `ps` cannot judge (no `ps`, or it
fails) still counts as a daemon and is never signalled. `--replace` asks a daemon
answering on `bus.sock` to hand over even when the lock does not name it. With
`--detach`, a replace that cannot take over fails `bus-start-failed`, and
`bus.log` names why. Events the hub pushes in the moment before the new daemon
connects then become a gap at the hub cursor ([`bus.gap`](#acks-to-the-hub-and-what-a-busgap-means)).

### Dev and test daemons

Point `ERIS_BUS_DIR` at another directory to run a daemon that never touches
the machine's `~/.eris/bus.sock`, `bus.lock` or `bus.sqlite`. It keeps the
`eris login` from `~/.eris` (yaks.json) and its own store, so the hub sees it as
a new machine whose cursor starts at the head:

```bash
export ERIS_BUS_DIR=~/.eris/dev-bus      # every bus verb in this shell uses it
eris bus run --detach
eris bus status
kill "$(cat ~/.eris/dev-bus/bus.lock/pid)"   # stop it when done
```

The test suite gives each test its own `HOME` and strips
`ERIS_BUS_DIR` from the environment it inherits. The socket path must still fit
103 bytes (`bus-socket-path`). A relative `ERIS_BUS_DIR` resolves against the
directory you run the command from.

### subscribe

```bash
eris bus subscribe 'linear:issue:*' ['!linear:issue:ABC-1' ...] [--preset tpm|tpm-intake] [--where <field=v,...>]... [--exclude <field=v,...>]... [--type <t,...>]... [--exclude-type <t,...>]... [--from-now | --backlog] [--session <pid>] [--session-key <key>]
```

Adds each pattern, in order, to a session and prints `<pid>\t<pattern>` per
pattern for the session it bound to. The first refusal stops the run; patterns
bound before it stay bound. The session then receives every stored event that matches and that it
has not acked
(the newest 100, oldest first) and every new one. When the daemon's last hub
frame or `pong` is older than the 45 s liveness bound, prints a `WARN` line on
stderr so the caller can tell a stale hub link from an idle one. When the link is
terminal (the hub refused the login, or removed this machine), the `WARN` comes at
once, names the state and the fix, and the daemon never reconnects.

`--from-now` skips the backlog: every stored event the pattern matches is marked
handled for this session (the wire's `from_now`), so only events that arrive
after the subscribe are delivered, and `pending` does not list the older ones.
Use it when you already read the subject's history. A peer session's backlog is
untouched. A glob (`linear:issue:*`) starts from now without the flag: pass `--backlog`
to replay its stored backlog (the newest 100 matches) instead. An exact subject still
replays its backlog unless you pass `--from-now`.

When the session is Claude Code started with no channel flag (`--channels` or
`--dangerously-load-development-channels`; read from the process's command line), `subscribe`
prints a `WARN` on stderr: unless managed settings allow the channel, its events reach it only
on its next prompt or tool call, through the hooks, and an idle session is never woken. A session
`eris loop` started wakes through its own hook ([Loop sessions](#loop-sessions)) and gets no warning.
`eris bus status` marks a session whose oldest unhandled event is over 10 minutes old
(`idle with N pending, oldest 40m00s old`), whatever the cause.

**Subscribe quietly.** An exact subject's stored backlog replays into the session unless you pass `--from-now`, and each delivered event costs the receiving session a
full-context turn. Pass `--from-now` for an exact subject and read its history
yourself. Subscribe narrowly: an interactive session that launched a loop needs
one `linear:issue:<KEY> --from-now` (the issue it reports to) to be woken by the
hand-back. A `gh:pr:` subject delivers more than PR state: every `check_suite`
and `workflow_run` on the PR arrives too, a burst per push, unless a filter drops
them (`--exclude-type gh.check_suite,gh.workflow_run`, or `--preset tpm`). A repo-wide `gh:pr:<owner/repo>#*`, a `linear:project:`
or a `logfire:alert:*` glob is almost never right for an interactive session. When a
session is done with a subscription, `eris bus unwatch <subject|glob>...` (or `--all`)
stops its events.

#### Filters

A subscription is a list of terms. Besides the subjects, a session can hold filter
terms, which `eris bus run` applies before it pushes anything:

| Term | Flag | Effect |
|---|---|---|
| `!<subject\|glob>` | positional | never deliver what it selects; beats every subject |
| `where:<clause>` | `--where`, `--type` | deliver only when the clause holds; every `where` must hold |
| `exclude:<clause>` | `--exclude`, `--exclude-type` | never deliver when the clause holds |
| `exclude:<p>\|unless:<q>` | `--preset` | as `exclude`, except when `<q>` also holds; repeat `\|unless:` for several |
| `exclude:<p>\|unless-subscribed:<prefix>,…` | `--preset` | as `exclude`, except when the session also holds a subject term written under one of the prefixes (`gh:pr:`, `ci:run:`); combines with `unless:` |

A clause is `<field>=<v>[,<v>…]` joined by `&`, and holds when every predicate holds; a predicate
holds when the field holds one of its values. The value `none` holds when the envelope states
no value for the field, so `--where priority=1,2,none` also passes an event with no priority.
For example:

```sh
eris bus subscribe --from-now 'gh:pr:acme/app#*' --exclude 'type=gh.pull_request&action=opened&draft=true'
eris bus subscribe --from-now 'linear:issue:*' --where priority=1,2
eris bus subscribe --from-now 'gh:pr:acme/app#*' --exclude 'type=gh.issue_comment&actor_kind=bot|unless:review_request=comment,reviewer'
```

Fields are `type`, `action`, `actor_trust` and the facts `actor_kind` (`human` or `bot`),
`comment_kind`, `gate_verdict`, `state_type`, `from_state_type`, `changed`, `priority`
(`0` to `4`), `merged`, `draft`, `blocking`, `conclusion`, `review_state`, `review_request`,
`status`, `door`, `via`, `exported`, `has_pr` (written `facts.<name>`; the bare name is
accepted). A field or value outside
`bus-envelope@1`'s vocabularies is refused (exit 2), so a typo never filters
nothing. Each term is stored in its canonical form (predicates in field order, values in
vocabulary order, `none` last), which `status` lists beside the subjects and `unwatch <term>` removes.

Two presets are vendored with the grammar, so the daemon and the hub apply the same terms.
Presets can carry both filter exclusions and default-included subject patterns.
`--preset tpm` (for a session that manages other sessions' work) includes `host:notice:*` by
default (mute with `'!host:notice:*'` or `--exclude-type host.notice`) and wakes on new issues,
project moves, urgent and high-priority issues, moves to Todo or Done, hand-backs, failing or
blocking verdicts, reviews, ready and merged PRs, people's comments, merge-train holds, asks,
failed CI runs, alerts and host notices. It never wakes on machine comments (passing gate receipts,
doctrine broadcasts, claim notices, close ledgers, deploy waits, Socrates, ask mirrors, evidence),
`gh.check_suite` or `gh.workflow_run`, `ci.run` progress, agent-session chatter, PR churn (labels,
edits, assignments, pushes) and draft PR opens, bot PR comments, Linear field churn, or moves
within backlog, started and canceled. A `ci.run` that passed or was cancelled wakes only a session
holding a `gh:pr:` or `ci:run:` subject. `--preset tpm-intake` is `tpm` narrowed for a project
intake queue (also including `host:notice:*` by default): an issue update wakes only on a project
move, an urgent or high priority, or a move into triage, Todo or Done; a Linear comment only when
it is a hand-back, a review, a person's, or a failing or blocking verdict; a PR comment only from a
person, the merge train or a review request. `eris bus subscribe --help` prints the same
description, and the terms are in `packages/bus-contract/src/event-filter.ts`. A session subscribed
under an earlier `tpm` or `tpm-intake` expansion keeps that expansion's terms until it subscribes
again, and still counts as holding the preset. `comment_kind`, `gate_verdict` and `actor_kind` are
set by the gateway; a person's comment carries neither of the first two.

An event a filter drops is marked handled for that session alone, as it arrives
(or, for the stored backlog, when the filter is added or the session re-attaches),
so it is never pushed, never listed by `pending` and never holds the store's
prune back. Removing a filter does not bring back what it dropped. A subscribe
without `--from-now` warns on stderr with the number of stored events it
replayed.

### unwatch

```bash
eris bus unwatch <subject|glob>... | --all [--session <pid>] [--session-key <key>]
```

Removes one or more subscribed patterns (or all patterns with `--all`) from both
the attached session in `sessions` and `session_patterns` in `bus.sqlite`,
leaving `handled` acks intact so re-subscribing later does not replay events
this session already acked.

- Prints `<pid>\t<pattern>` for each removed pattern (or `<pid>\t--all\t<count>`
  when `--all` removes one or more; 0 lines when `--all` removes 0 or a named
  pattern was already absent).
- Idempotent when a pattern is already absent.
- Refuses passing both patterns and `--all`, or neither, with `bus-usage`
  (exit 2). Refuses an invalid pattern with `bus-bad-pattern` (exit 3).
- When the daemon's last hub frame or `pong` is older than the 45 s liveness
  bound, prints a `WARN` line on stderr. When the link is terminal (the hub
  refused the login, or removed this machine), the `WARN` comes at once,
  names the state and the fix, and the daemon never reconnects.

### ack

```bash
eris bus ack <id|c<seq>>... | --all [--session <pid>] [--session-key <key>] [--channel-session <id>]
```

`--all` marks every event `pending` would list for this session handled, however
many, and prints the count (the wire's `ack_all`).

Run inside the subscribed session, `ack` and `unwatch` need no `--session` or
`--session-key`: the session is the first in this process's ancestry (or the one
`$ERIS_BUS_SESSION_KEY` / `$OPENCODE_SESSION_ID` names). With a key, a process outside the
session's ancestry (a harness that detaches its shell) still reaches the one session attached
under that key; two sessions under one key refuse. When that session is not
attached right now (parked, or the daemon was replaced) but the store keeps its
rows within the restore window, the ack or unwatch lands on those rows, and the
session gets the result when it re-attaches.

A `c<seq>` id (`c12`) is a channel message, as `eris bus pending
--channel-session` prints it: it is marked handled for the bound
session `--channel-session` names, else `$CLAUDE_CODE_SESSION_ID` (the Claude
Code session a Bash call runs in), and the daemon sends the hub an advisory
`channel_ack`. A `c<seq>` the store does not hold exits 3 `bus-unknown-event`; a
session with no binding exits 3 `bus-channel-unbound`.

Marks each event handled for this session and prints the ids, one per line.
Several ids go to the daemon in batches of 100 (one request each), so draining a
replayed backlog is one process, not one per event. An id the store does not
hold exits 3 `bus-unknown-event` naming every such id, after every known id was
marked. The mark is the
session's own: the event is never pushed to this session again, and it stays in
every other session's catch-up and `pending`, so one session's ack never hides
an event from a peer. An event this session already handled is exit 0, with an
`INFO` line on stderr.

### pending

```bash
eris bus pending [--session <pid>] [--session-key <key>] [--channel-session <id> [--new | --wakes | --wait]]
```

With `--channel-session` it also prints the channel messages the
daemon stored for that bound session (`eris bus bind`), oldest first, at most 8,
each as a `channel c<seq> · <kind> · <delivery> · from <sender> · at <time>`
header, the body with every line quoted `> `, and an `ack when handled: eris bus
ack c<seq>` line. A missing local session then skips the event list instead of
failing. `--new` lists only the events and channel messages no earlier `--new`
listing showed that session, and marks those shown (the `PostToolUse` hook's
mode, so each is injected once); its events are the session's subscribed,
unhandled ones under its patterns and filters, and a shown event stays unacked
for a plain listing. A daemon older than this flag refuses the request and
`--new` lists channel messages only. `--wakes` lists only unhandled `queue` and
`steer` messages (the `Stop` hook's mode), channel messages only.

`--wait` is `--new` held open: it asks the daemon every 5 s and returns once
there is something to list. It prints nothing and exits 0 when there is nothing
to wait for: the session holds no subscription, its process ended, or a newer
`--wait` for the same session took over (`~/.eris/waiters/<id>.pid` names the
newest). It waits through a daemon restart and renews the session's binding, so a
session idle for days still wakes. An event left unacked is not listed twice.

Prints the events that match the session's subscriptions and that it has not
acked, oldest
first, at most 8 (the newest); each is the text the channel would have shown,
under an `event <id>` line, and a last line counts the older ones not shown.
Prints nothing on stdout when none are pending. When the daemon's last hub frame
or `pong` is older than the 45 s liveness bound, prints a `WARN` line on stderr
so a session or hook can tell "no events" from a dead hub link. When the link
is terminal (the hub refused the login, or removed this machine), the `WARN`
comes at once, names the state and the fix, and the daemon never reconnects. It reads only:
nothing is marked sent or handled, so `ack` and a later `subscribe`'s catch-up
behave as before. It is the fallback for a session whose channel Claude Code
drops (see below): a hook runs it and hands its stdout to the model as context.
A daemon older than this eris answers it `bus-protocol`: replace it with `eris bus run --replace --detach`.

### bind

```bash
eris bus bind --channel-session <id> [--runtime claude-code|opencode|sdk] [--cwd <dir>] [--agent <a>] [--repo <owner/name>] [--issue <KEY>] [--lane <slug>] [--caller-session <id>] [--session <pid>] [--session-key <key>]
```

Binds a runtime session to the org's `bus-wire@3` channel through this
machine's daemon and prints the session id. The
daemon sends the hub `session_attach` (the session joins `session:<id>` and the
`agent:`, `repo:`, `issue:` and `lane:` subjects named) now and again on every
hub reconnect, since the hub keeps a session only while the socket that attached
it is open and never replays a channel message. The binding lives in
`bus.sqlite` until 24 h after its last bind; binding again refreshes it. Each
channel message addressed to the session is stored once per `c_seq` for
`eris bus pending --channel-session` and `eris bus ack c<seq>`. With `--session`
(and `--session-key`), each new message is also pushed to that attached local
session's connection as a `channel_event` line.

A `claude-code` session id must be the full lowercase UUID (exit 2 otherwise).
For such a binding, a stored `queue` or `steer` message wakes the session when
it is idle: see [Claude Code sessions](#claude-code-sessions). `--cwd` (default
the current directory) is where that resume runs. `--caller-session` is the one
session, besides the operator, the hub lets wake it. A Claude Code
`UserPromptSubmit` hook can bind on every prompt.

**Identity is inherited.** A bind that omits `--agent`, `--repo`,
`--issue`, `--lane` or `--caller-session` keeps the value the session's live
binding already holds, so the hook's plain per-prompt bind (and OpenCode's
per-turn rebind) keeps an agent set by [`register`](#register). A bind that
names a field replaces it; nothing clears one until the binding expires.

**Activity and pruning.** Each binding records `last_active_at`, its
last real activity: a bind (the hook binds every prompt, OpenCode on a turn),
a `channel_ack` from the session, or, for a `claude-code` session, a pending read
(the hooks read after every tool call). A hub reconnect's re-attach is not activity.
The daemon sends it on `session_attach` only once the hub connection's `roster`
carried `last_active_at` (an older hub refuses the key and drops the attach);
the first such roster re-sends only the attaches it shows an older time for. An ack
re-sends the attach at most once a minute. A bind with `--session` (a push
target) also records that session's PID: when that local push connection closes
(with a short recheck for processes still exiting), on the daemon's periodic
sweep, before storing an inbound channel frame, and on every hub reconnect, the
daemon drops a binding whose recorded PID no longer runs (along with its stored
frames), sends `session_detach` to the hub, logs `bus.channel_pruned`
(`session`, `pid`), and never attaches it again. The hub frees a closed socket's
sessions only when this machine has no other socket open, and a `--replace`
handover overlaps two. So the daemon sends the detach again on each hub connect,
before it attaches anything, until a `roster` no longer lists the session. A hub
that already let the session go answers `session_unknown` (logged as
`bus.hub_error`), which is harmless.
A `claude-code` binding records no PID and is never pruned this way, even when
its channel bind names the Claude process: a parked Claude Code session has no
process and is woken by `claude --bg --resume` only while it stays attached. Its staleness shows as an old `last_active_at` instead.

One kind of `claude-code` or `opencode` binding is pruned anyway: a finished session. A binding with no
channel subscription, no `--agent` or `--lane`, no push connection and no unhandled wake frame (and no PID
for `claude-code`; an `opencode` binding may still carry its shared server PID) is dropped the same way
once idle for 30 minutes (`bus.channel_pruned` with `reason: idle_oneoff`, then `session_detach`), or for
2 hours when it names a `--repo`, `--issue` or `--caller-session` (`reason: idle_identified`). The sweep,
daemon start and hub open all run the check, so bindings an older build leaked go without a manual step. A
parked session that has subscribed or registered stays attached; an interactive session that was only idle
re-binds on its next prompt.

**Attach waves and `bad_frame`.** On each hub connect the daemon attaches the most recently active binding
alone, then the rest in batches of 16 once a `roster` arrives (or a second passes). If the hub answers an
attach with `bad_frame` (a full roster, say), the daemon stops the wave, sends no `session_attach` for a
backoff that doubles from 1 second to 5 minutes (`bus.attach_backoff` with `attempt` and `retry_ms`), then
retries only the bindings the roster does not list, probing one unlisted session at a time until a
`roster` lists it before resuming batches of 16. `bus.hub_error` logs the error `code`, optional `ref`,
`publishes_in_flight` when a publish awaits an answer, and recent attach context (`last_attach_session`,
`last_attach_runtime`, `last_attach_listed`, `roster_count`, `wave_remaining`, `attach_holds`).

### register

```bash
eris bus register --agent <name> [--lane <slug>] [--channel-session <id>] [--runtime claude-code|opencode|sdk] [--cwd <dir>]
```

Registers the calling runtime session on the channel as `agent:<name>` (and
`lane:<slug>`), without naming the session, so a skill step can run it as is. The session is `--channel-session`,
else `$ERIS_SESSION_ID` (runtime `sdk`), else the session of the runtime it runs
in. A shell can hold both runtimes' ids, one of them inherited: with `CLAUDECODE`
set it is `$CLAUDE_CODE_SESSION_ID` (runtime `claude-code`), else with `OPENCODE=1`
it is `$OPENCODE_SESSION_ID` (runtime `opencode`), as for
[`subscribe`](#which-session); with neither set, `$CLAUDE_CODE_SESSION_ID`, else
`$OPENCODE_SESSION_ID`. `--runtime`
overrides the runtime, which is `claude-code` for `--channel-session`, as in
`bind`. It sends one `channel_bind` carrying only the session, runtime, cwd,
agent and lane, so the repo, issue and caller the session was bound with are
inherited, and the session's later plain binds keep the agent. stdout is the
session id. Exit `2` (`bus-usage`) when no flag or variable names a session, or
a flag is refused; `3` as `bind`.

### pause and resume

```bash
eris bus pause --channel-session <id> [--output json]
eris bus resume --channel-session <id> [--output json]
```

For a tool that moves a live session to another machine of the same member and back. stdout is
`<session><TAB><state>`, or `{"session":"…","state":"…"}`. `eris bus status` lists every session that is not
`local` (`handoffs`).

| State | Meaning |
|---|---|
| `local` | delivered here |
| `paused` | delivered nowhere; still on the roster as this machine's, with its agent, issue, repo and lane |
| `away` | another machine attached it (the hub's `session_handover`); this daemon does nothing for it |

1. Run `pause` before copying the session. What arrives from then on is kept for the next owner.
2. Start the copy. When it attaches, the state becomes `away`. If the copy failed, run `resume`: the session gets
   what was held.
3. When the session is back here, run `resume`. It gets what the other owner did not ack, once, and then new events.

Any attach takes a session from its owner, so a paused or away session is never attached by a bind, an ack or a
reconnect. A pause with no new owner ends after 15 minutes, unless the hub connection dropped meanwhile: then
another machine may hold the session, and it stays `paused` until `resume`.

This works because the daemon mirrors a session to the hub when its `--session-key` is also its bound channel
session (an OpenCode session). The hub gets its patterns, and its cursor moves to the highest event with no
un-acked one below it. Two consequences:

- The next owner also gets an event you acked out of order, above one you did not ack.
- The hub applies `--preset tpm` or `tpm-intake` (its expansion on the hub, however many terms the session holds locally) and `--exclude-type`. It has no other filter, so another owner can get events that
  `--where`, `--exclude` or `!subject` dropped here.

After a session has been away once, only events the hub says it is owed are delivered to it. Patterns the other
owner added keep delivering, and `eris bus unwatch` removes them too.

`pause` exits `3` with `bus-not-running` when no daemon runs, and with `bus-channel-unbound` when the session was
never bound. `resume` starts a daemon when none runs.

### machines

```bash
eris bus machines [--output json]
```

Lists the machines subscribed to your org's hub, connected ones first
(`GET /v1/bus/machines`, with the `eris login` bearer). An org admin sees every member's
machines; a member sees their own. It needs no daemon, session or `bus.sock`.
`eris bus status` describes this machine's daemon; this verb reads the hub's record of every machine.

- **stdout**: one line per machine,
  `<machine>\t<connected|offline>\t<lag>\t<last_seen_at>\t<member>`. `lag` is how many
  events the machine has not acked. `<machine>` and `<member>` are what
  [`unsubscribe`](#unsubscribe) takes. With `--output json`, one object
  `{"head":<seq>,"machines":[{"member_id","machine_id","cursor","lag","connected","connected_at","last_seen_at"}]}`,
  where `head` is the newest event's seq. An empty list prints an `INFO` line on stderr.
- **Exit codes**: `0` listed; `2` `bus-usage`; `3` `eris-login-required` (no login, or a
  401), `bus-read-forbidden` (402 or 403), or `bus-hub-unreachable` (anything else, or no
  answer within 10 s; it tries once). See [ERRORS.md](ERRORS.md#bus-read-forbidden).

### recent

```bash
eris bus recent [--limit <n>] [--output json]
```

Lists the newest events on your org's bus, newest first (`GET /v1/bus/recent`, with the
`eris login` bearer): a header per event, not its envelope. It needs no daemon, session or
`bus.sock`, acks nothing and moves no cursor. An event on a pull request whose repo you
cannot read on GitHub is left out. [`pull`](#pull) replays whole envelopes over a WebSocket
and filters them.

- **`--limit <n>`**: the newest `n` events, 1 to 50 (default 20).
- **stdout**: one line per event, `<seq>\t<appended_at>\t<type>\t<subject>`, or with
  `--output json` one object `{"entries":[{"seq","type","subject","appended_at"}]}`. An empty
  list prints an `INFO` line on stderr.
- **Exit codes**: as [`machines`](#machines); a `--limit` outside 1 to 50 is `2` `bus-usage`, and nothing is sent.

### unsubscribe

```bash
eris bus unsubscribe <machine> [--member <ULID>] [--output json]
```

Removes a machine's subscriber row from your org's hub and closes its open
sockets. Use it to clear a stale machine that [`eris bus machines`](#machines) lists. It
calls the hub directly, through the gateway
(`DELETE /v1/bus/machines/<machine>`, with `?member=<ULID>` when `--member` is given), with the `eris login`
bearer. It needs no daemon, session or `bus.sock`, and acts as the org the directory
selects ([One daemon per org](#one-daemon-per-org)).

- **`<machine>`**: a bus machine id: letters, digits, `.` `_` `:` `-`, at most 64
  characters. The daemon's is its host's id; a pull's is `pull-<host>`.
- **`--member <ULID>`**: the member whose machine it is, 26 uppercase Crockford
  characters. Omit it for your own. Naming another member's machine needs an org
  admin; otherwise the gateway answers 402 or 403 and the verb fails
  `bus-unsubscribe-forbidden`.
- **stdout**: `<machine>\t<removed|not_found>\t<closed>` (`closed` is how many sockets
  the hub closed), or with `--output json` one object
  `{"machine":"…","removed":<bool>,"closed":<n>}`. Diagnostics go to stderr.
- **Exit codes**: `0` done, including `not_found` (a machine with no row is not an
  error); `2` `bus-usage` (a bad machine id or `--member`); `3` `eris-login-required`
  (no login, or a 401), `bus-unsubscribe-forbidden` (402 or 403), or
  `bus-hub-unreachable` (a 404, a 429, a 5xx, or no answer within 10 s; it tries once
  and never retries). See [ERRORS.md](ERRORS.md#bus-unsubscribe-forbidden).

Removing the machine a running daemon connects as closes that daemon's socket
`1000 "unsubscribed"`, and the daemon goes terminal
([A removed machine](#a-removed-machine-hub-unsubscribed)).

### lease

```bash
eris bus lease --subscribe <patterns> [--publish <patterns>] [--caller <session>] [--ttl <seconds>] [--output json]
```

Mints an `obl_` sandbox lease for your org's bus through the gateway
(`POST /v1/bus/leases`, with the `eris login` bearer): a short-lived credential that lets
a cloud sandbox connect straight to the gateway ([Direct mode](#direct-mode-sandboxes))
without a daemon or an org-wide login. It needs no daemon, session or `bus.sock`.

- **`--subscribe` / `--publish`**: comma-separated channel subjects the sandbox may
  subscribe to and publish on: `session:<id>`, `agent:<name>`, `issue:<KEY>`,
  `repo:<owner/name>`, `lane:<slug>`, or a prefix of one ending in its only `*`. `--subscribe`
  is required (1 to 32 distinct); `--publish` defaults to none. They are sent as typed once they
  decode under the vendored `bus-channel@1` grammar; the gateway and the hub hold the lease to
  its issuer's grant, and an over-wide request is refused there.
- **`--caller <session>`**: the session allowed to wake the sandbox's sessions.
- **`--ttl <seconds>`**: 60 to 86400; the hub's default (8 h) when absent.
- **stdout**: the lease alone, or with `--output json` `{"lease_id":"…","lease":"…","expires_at":"…"}`.
  The lease is shown once: the hub stores only its hash. The lease id and expiry go to stderr.
- **Exit codes**: `0` minted; `2` `bus-usage` (an invalid pattern, list or TTL; nothing is sent);
  `3` `eris-login-required` (no login, or a 401), `bus-lease-forbidden` (402 or 403),
  `bus-lease-unavailable` (404: channels are off for the org), or `bus-hub-unreachable`
  (a 429, a 5xx, a malformed answer, or no answer within 10 s; it tries once).
  See [ERRORS.md](ERRORS.md#bus-lease-forbidden).

### lease revoke

```bash
eris bus lease revoke <lease id> [--output json]
```

Ends a sandbox lease before it expires (`DELETE /v1/bus/leases/<id>`, with the `eris login`
bearer): the sandbox holding it loses its connection and cannot reconnect. It needs no daemon,
session or `bus.sock`. The id is the one `eris bus lease` printed on stderr when it minted the
lease, never the `obl_` secret. Only the member who minted the lease or an org admin may revoke it.

- **stdout**: `<lease id><TAB><sockets closed>`, or with `--output json` `{"lease_id":"…","closed":n}`.
- **Exit codes**: `0` revoked; `2` `bus-usage` (not a lease id); `3` `eris-login-required` (no login,
  or a 401), `bus-lease-revoke-forbidden` (402 or 403), `bus-lease-not-found` (404), or
  `bus-hub-unreachable` (a 429, a 5xx, a malformed answer, or no answer within 10 s).
  See [ERRORS.md](ERRORS.md#bus-lease-not-found).

### send

```bash
eris bus send --to <subject> [--kind <kind>] [--delivery <delivery>] [--reply-to <token>] [--id <publish id>] [--active-within <dur>] [<body>] [--output json]
```

Publishes one `bus-channel@1` message on your org's channel as the operator, through the gateway
with the `eris login` bearer. It needs no daemon or session. When an `eris bus run` of the same
login is connected, the message goes over its hub socket, which skips a gateway sign-in check per
publish; otherwise, and whenever the daemon gets no confirmation (no daemon, an offline or older
hub, a refusal), it goes to `POST /v1/bus/publish` under the same id, which the hub delivers once.
No daemon is started for a send, and `ERIS_BUS_DIRECT=1` sends over HTTP only. Every refusal
reported is the gateway's.

- **`--to <subject>`** (required): `session:<id>`, `agent:<name>`, `issue:<KEY>`,
  `repo:<owner/name>` or `lane:<slug>`.
- **`--kind`**: `agent.nudge` (default), `agent.steer`, `agent.handback` or `duck.context`.
- **`--delivery`**: `queue` (default), `steer` or `context`; `duck.context` defaults to, and
  must be, `context`.
- **`--reply-to <token>`**: the token the recipient replies under (default none).
- **`--id <publish id>`**: the hub's dedupe key (default a new UUID). A retry with the same id
  is answered `c_seq` 0 and delivered to nobody again, so re-running after a timeout is safe.
- **`--active-within <dur>`**: `<n>s`, `<n>m` or `<n>h`, at most `168h`. Sent as
  `active_within_seconds` on the publish request (never in the message); the hub delivers only to
  the sessions the subject reaches whose `last_active_at` is that recent, and a session with none
  is skipped. It never changes who may be woken: a refused wake is still refused. An off-grammar
  window is `bus-send-invalid` (exit 2) before anything is sent; a gateway that predates the field
  answers 400 (`bus-send-invalid`). `eris bus send --to agent:tpm --active-within 2h --kind
  agent.nudge "<msg>"` reaches the `tpm` agents that had a turn in the last two hours.
- **The body**: the argument, else stdin; 1 to 2048 UTF-8 bytes with no control character but
  tab, newline and return. It is screened before the login is read or anything is sent: a body
  that does not decode under the vendored `bus-channel@1` contract is refused, and so is one
  holding a credential prefix (`ghp_`, `gho_`, `ghu_`, `ghs_`, `ghr_`, `github_pat_`, `sk_`,
  `sib_`, `sibdc_`, `oly_`, `obl_`, `lin_api_`, `sor_`, `soc_`, `mnd_`, `mct_`). The refusal names the prefix, never the body.
- **stdout**: `<c_seq><TAB><delivered>`, or with `--output json` `{"id":"…","c_seq":<n>,"delivered":<n>}`.
  `c_seq` is the message's place in the org's channel stream; `delivered` how many live sessions
  took it. `delivered` 0 (a repeat id, or no live session for the subject) prints a `WARN` on
  stderr and still exits 0. `delivered` above 0 means the hub took the message, not that a turn
  started: when this machine's daemon holds the `--to` session with no live push connection
  (`eris bus status` shows `push=off`), a `WARN` on stderr says the message waits for the
  session's next prompt or tool call.
- **Exit codes**: `0` the hub took it; `1` `bus-send-rate-limited` (429, past the org's
  `publish_rate_per_min`; the text names the wait) or `bus-hub-unreachable` (a 5xx, a malformed
  answer, or no answer within 10 s; it tries once); `2` `bus-send-invalid` (a refused flag or body,
  or the hub's 400 or 413) or `bus-send-secret`; `3` `eris-login-required` (no login, or a 401),
  `bus-send-forbidden` (402 or 403: no grant to that subject, or to wake its session) or
  `bus-channels-disabled` (404). See [ERRORS.md](ERRORS.md#bus-send-invalid).

### duck

```bash
eris bus duck --repo <owner/name> --title <title> [--id <publish id>] [--active-within <dur>] [<text>] [--output json]
```

Announces a failure several sessions share to every live session of a repo, as passive
context. It publishes one `duck.context` message on `repo:<owner/name>` with delivery `context`
through the same path as `eris bus send` (login bearer, no daemon needed): a session reads it as context
(OpenCode as an `instructions.entry`, Claude Code through a hook's `eris bus pending --new`) and is
never woken.

- **`--repo <owner/name>`** (required): the repo whose sessions are told, lowercase. It is never
  defaulted from the working directory: a missing or malformed value is `bus-send-invalid`.
- **`--title <title>`** (required): one line naming the failure.
- **The text**: the argument, else stdin. The sent body is `Duck announcement: <title>`, an
  `expires <UTC time>` line 4 hours out, then the text, and with it the 2048-byte limit and the
  credential screen of `send` apply. `bus-channel@1` has no TTL field, so the 4 hours is that line,
  which a reader honours; the hub keeps the frame for its own 24 hours.
- **`--active-within`**, **`--id`**, **stdout** and **exit codes**: as `send`. A second announcement for the same problem
  is a second `duck` call; a reader takes the newest.

### notice

```bash
eris bus notice <topic>/<host> [--action emitted|cleared] [--tag <slug>] [--source <slug>] [--id <delivery-id>] [--output json]
```

Emits one content-free `host.notice` `bus-envelope@1` event onto your org's event bus through the
gateway (`POST /v1/bus/host-notices`, with the `eris login` bearer). It needs no running daemon,
session or `bus.sock`.

- **`<topic>/<host>`** (required): lowercase topic slug and host slug (e.g. `change/mini`,
  `horsemen/org`). Publishes both `host:notice:<topic>/<host>` and `host:machine:<host>`, so
  fleet-wide (`host:notice:*`, default-included by `--preset tpm` and `--preset tpm-intake`),
  topic-wide (`host:notice:change/*`), exact (`host:notice:change/<host>`), and host-wide
  (`host:machine:<host>`) subscriptions all match.
- **`--action`**: `emitted` (default) or `cleared`.
- **`--tag <slug>`**: optional bounded signal slug (e.g. `gcloud-auth`, `horsemen-updated`).
- **`--source <slug>`**: optional bounded emitter slug (e.g. `ares`, `horsemen`, `operator`).
- **`--id <delivery-id>`**: caller dedupe id (default a new UUID); retries with the same id are
  stored once.
- **stdout**: `<delivery_id>` (the gateway's stored dedupe key), or with `--output json`
  `{"delivery_id":"…","action":"…","subjects":[…],"facts":{…}}`.
- **Exit codes**: `0` enqueued (`202`); `1` `bus-send-rate-limited` (`429`) or
  `bus-hub-unreachable` (`5xx`, malformed answer, or timeout); `2` `bus-usage` (invalid target or
  flags, or gateway `400`/`413`); `3` `eris-login-required` (no login or `401`) or
  `bus-send-forbidden` (`402`/`403`).

### roster

```bash
eris bus roster [--active-within <dur>] [--output json]
```

Prints the org's live channel sessions as the hub last pushed them to this directory's daemon
(the `roster` frame of `bus-wire@3`, which the hub sends after `hello` and on every attach, detach
or drop). It asks the daemon over `bus.sock` (`{"op":"roster"}`) and never starts one: a fresh
daemon holds no roster until the hub sends one.

- **stdout**: one tab-separated line per session,
  `session runtime state agent issue repo lane caller_session attached_at last_active_at`, with
  `-` for a field the session did not attach with (or a hub that does not track activity);
  `last_active_at` is last, so a reader of the first nine columns is unaffected. With
  `--output json` one object `{"received_at":"…","sessions":[…]}`, each session as the hub sent it.
- **`--active-within <dur>`**: keeps only the sessions whose `last_active_at` is within
  `<n>s`, `<n>m` or `<n>h` (at most `168h`) of now; a session with none is left out. An off-grammar
  window exits `2` (`bus-usage`).
- The daemon keeps only the last roster of its current hub connection: each reconnect's `hello`
  clears it, so a roster from a dropped connection is never shown.
- **Exit codes**: `0` printed; `1` `bus-roster-unavailable`: no daemon answers (or it does not
  answer within 2 s, or predates the op), its hub connection is not `connected`, or the hub has
  sent no roster since the daemon last connected. No answer is never shown as an empty roster.
  See [ERRORS.md](ERRORS.md#bus-roster-unavailable).

### Direct mode (sandboxes)

A cloud sandbox holds no `eris login` and runs no daemon. With a lease it connects straight to
the gateway's `GET /v1/bus/connect` over `bus-wire@3`, attaches a session, subscribes and
publishes.

| Variable | Meaning |
|---|---|
| `ERIS_BUS_LEASE` | The `obl_` lease, sent only as the upgrade's `authorization` bearer |
| `ERIS_BUS_URL` | The gateway's https URL (http only on localhost, 127.0.0.1 or `[::1]`) the lease is sent to |
| `ERIS_BUS_DIRECT` | `1` selects direct mode; `0` selects the daemon; unset selects direct only when `ERIS_BUS_LEASE` is set and no daemon answers; anything else is refused (`bus-direct-env-invalid`) |
| `ERIS_SESSION_ID` | In direct mode, the session id `eris bus channel` attaches as, before `CLAUDE_CODE_SESSION_ID`: the id a sandbox loop launch assigned and its lease names |

A lease with no `ERIS_BUS_URL` is refused (`bus-direct-url-required`) and never sent to a default
host. A lease socket gets no `hello`, no event push and no roster: it hears only the channel
subjects its grant covers. A revoked or expired lease closes the socket `1008` and the next connect
is refused 401, which ends the retries. A publish is screened for credential prefixes before it is
sent and is refused, never queued, while no socket is open. With `ERIS_BUS_DIRECT=1`, the
commands that talk to the local daemon (`subscribe`, `unwatch`, `ack`, `pending`, `run --detach`)
refuse with `bus-direct-mode` instead of starting one.

### A removed machine (hub unsubscribed)

When the hub closes an open socket with code `1000` and reason `"unsubscribed"`
(`eris bus unsubscribe`, or Dash, removed this machine's row), the daemon stops
reconnecting: a reconnect would register the row again at the head and skip the events
in between. It stays up and serves its socket, and:

- logs `bus.hub_unsubscribed {fix}` once, at `WARN`;
- reports hub state `unsubscribed` in `eris bus status` (and `--output json`), with a
  `fix` line;
- answers `subscribe`, `unwatch` and `pending` with `hub_terminal:"unsubscribed"`
  ([The socket protocol](#the-socket-protocol)), so each of those verbs prints a
  `WARN` at once, not after the 45 s liveness bound.

Recover with `eris bus run --replace` (add `--detach` from a script): the new daemon
connects and registers a fresh row for this machine. A close `1000` on a socket the
daemon itself stopped, or a close before the upgrade opened, is not this state.

### pull

```bash
eris bus pull [<subject|glob>] [--since <seq|duration>] [--limit <n>] [--type <t>] [--action <a>] [--output json]
```

Prints the newest events the hub holds for your org, oldest first, and exits. It
needs no daemon, session or `bus.sock`: it reads the hub directly, through the
gateway, with the `eris login` bearer (the `bus` read scope). It is the way to
*see* the bus when no `eris bus run` is up. The org is the one the directory acts
as (`ERIS_ORG`, `repo.org`), the selection every bus verb uses
([One daemon per org](#one-daemon-per-org)); it reads that org's hub with that
org's bearer and touches no org's daemon directory.

- **`<subject|glob>`**: the grammar `subscribe` takes ([Patterns](#patterns)); an event is
  kept when any of its subjects matches. A refused pattern is `bus-bad-pattern`
  before anything connects.
- **`--since`**: a seq (`4200`: only events above it) or a duration back from now
  (`90s`, `15m`, `2h`, `3d`, matched on `occurred_at`).
- **`--limit`**: the newest *n* matching events, 1 to 200, default 20.
- **`--type`, `--action`**: an event type (`linear.issue`) and an action (`update`) the bus emits.
- **`--output json`**: the envelopes, one `bus-envelope@1` per line, nothing else on stdout.

Without `--output json`, a table: `SEQ`, `AT` (`occurred_at`), `EVENT` (`type action`),
`SUBJECT` (the first), `ACTOR` (`actor_trust`). Only these enumerated fields are
printed, each sanitised: an `external` actor's event is data. An empty result is exit 0
and `no matching events` on stderr.

**How it reads.** It connects as its own machine id, `pull-<host>` (one hub
subscriber row per member and host, never the daemon's, so a pull never replaces the
daemon's socket), reads `hello {seq_head, floor}`, and asks for `replay` pages from
`max(floor, head - n)`: with no filter and no `--since` the newest *limit* rows, else
the newest 2000 (20 pages) or above `--since <seq>`. It connects with `&ephemeral=1`
([Ephemeral connects](#ephemeral-connects)) and sends **no `ack`**, so no cursor
moves: the `pull-<host>` row keeps the head the hub gave it on its first connect, the
daemon's cursor and every session's pending events are unchanged. When a filtered pull
did not fill `--limit` and older events exist, an `INFO` line on stderr says which seqs
were scanned; widen with `--since <seq>`.

Refusals (exit 3, each with a `fix:`): `eris-login-required` (no login, or a 401),
`bus-pull-forbidden` (402, 403 or 404 from the gateway), `bus-bad-pattern`,
`bus-hub-unreachable` ([ERRORS.md](ERRORS.md#bus-usage)). A bad flag value is
`bus-usage` (exit 2). It tries once and never retries.

### channel

```bash
eris bus channel [--session <pid>]
```

The Claude Code channel. Claude Code runs it over stdio as an MCP server (a plugin
whose `.mcp.json` command is `eris bus channel`); it is not run by hand. It answers the MCP handshake declaring the
`claude/channel` capability, and after `notifications/initialized` attaches to
`bus.sock` as its parent's PID, the Claude Code process (`--session` overrides
the PID). Each event pushed to that session becomes one
`notifications/claude/channel` notification, which the session sees on its next
turn as:

```text
<channel source="eris-bus" id="42" type="linear.issue" action="update" subject="linear:issue:ABC-1" actor_trust="operator">
linear.issue update · linear:issue:ABC-1
actor: trust=operator actor=cbeb2b49-4949-432d-83ac-e03c02c91079 · at 2026-11-05T21:52:48Z
facts: state_type=started from_state_type=unstarted changed=state
ack when handled: eris bus ack 42
</channel>
```

Everything in it comes from the envelope, which carries no prose: the
session reads the details itself (the Linear MCP, `gh`). The `actor:` line names the trust class and the
actor (`linear-code[bot]` or a login, `actor_kind=bot|human` when the source states it), so a session tells a bot from a person without a lookup. `facts:` lists only the
facts the source stated, and is absent when it stated none.

With no daemon it starts one in the background, as `eris bus run --detach` does
(a failed start is `bus.channel_ensure_failed {slug}`; a daemon from another
eris is `bus.channel_daemon_stale`). When the daemon goes away (a restart, or
a handover) it retries with the hub backoff (1 s doubling to 30 s), and the
daemon gives the re-attached session back its patterns; the attempt count resets only after a session held for
30 s, so two channels attached as one PID (each re-attach closes the other)
swap at most once per 30 s. It exits 0 when stdin closes or on SIGINT/SIGTERM.
stdout is the MCP stream; logs are `bus.channel_*` JSON lines on stderr
(`bus.channel_attached`, `bus.channel_attach_failed {reason, code?}`,
`bus.channel_event {id}`, `bus.channel_detached`, `bus.channel_stopped
{reason}`), carrying PIDs, ids and reason codes only.

### Channel frames

The channel also forwards `bus-wire@3` channel messages, so a
`queue`, `steer` or `context` message wakes an idle interactive session as a
`<channel source="eris-bus" type="channel" id="c<seq>" actor_trust="untrusted">`
turn. The text is a header (`c_seq`, kind, delivery, sender, time), the body
with every line quoted `> `, and the `eris bus ack c<seq>` line; the body is the
sender's and is untrusted.

The session id is `CLAUDE_CODE_SESSION_ID`, which Claude Code sets in the
channel's environment (a full lowercase UUID; without one the channel forwards
events only). After each attach the channel runs `channel_bind` with its attach
ancestry and `keep_identity` (a stored agent, repo, issue, lane and caller are
kept; a first bind records the session alone), so the daemon pushes each new
frame to it and marks it shown (`eris bus pending --new` skips it), then shows
the session's not-yet-shown frames once. With `ERIS_BUS_DIRECT=1`, or a lease and
no daemon, it holds the lease socket for `session:<id>` (`openDirect`) and
forwards what the hub pushes; no store runs there. A body is never in a log line:
`bus.channel_event {id: "c<seq>"}` names the frame.

### Which session

A session is `(pid, session_key)`. One Claude Code process is one session, so
its shim attaches keyless. A host that runs several sessions in one process
(`opencode serve`) attaches each of them under that PID with its own key, such as
the OpenCode `sessionID`, over one connection per session. A key is 1 to 128
characters of `A-Z a-z 0-9 . _ : -`.

`subscribe`, `unwatch`, `ack` and `pending` bind to the first PID in their own process
ancestry (from one `ps -Ao pid=,ppid=` snapshot, itself first, up to PID 1) that
has a session attached under exactly their key, or to `--session`'s PID alone.
With `--session-key`, only the session with that key matches. Without it (and
without `--session`), the key is `$ERIS_BUS_SESSION_KEY` when set, else, inside
OpenCode (`OPENCODE=1` and no `CLAUDECODE`), `$OPENCODE_SESSION_ID`, so a `shell`
call binds to its own session with no flag; with none of those, only a keyless
session matches. `eris loop` children never inherit these variables. The Claude Code shim attaches under its parent PID, the
harness, so a command run from inside the session finds it without `--session`.

### Patterns

A pattern is an exact subject (`linear:issue:ABC-1`, `linear:document:<slug>`,
`gh:pr:owner/repo#12`, `logfire:alert:<alert uuid>`, `logfire:project:<slug>`,
`executor:app:<slug>`, `executor:event:<app>.<event>`, `demeter:run:<ulid>`,
`demeter:template:<ulid>`, `gates:policy:<slug>`, `ci:run:<id>`), or
a glob: a `gh:`, `linear:`, `logfire:`, `yak:`, `executor:`, `demeter:`, `gates:` or `ci:` prefix ending in its only `*`
(`linear:issue:*`, `linear:document:*`, `logfire:alert:*`, `logfire:*`, `executor:*`, `demeter:*`, `gates:*`, `ci:*`).
`*` alone and `g*` are refused (`bus-bad-pattern`). A glob is a plain prefix
match: `linear:issue:ABC-1*` also selects `linear:issue:ABC-12`. An event reaches
a session when any of its subjects matches any of the session's patterns, once.

### Ephemeral connects

`/v1/bus/connect?machine=<id>&ephemeral=1` (the value is exactly `1`) asks for a
one-shot read. The hub sends `hello`, pushes and replays as it does for any connect,
but keeps **no cursor row**: the connection is not listed as a machine and moves no
head. Its `ack` is refused. `eris bus pull` connects this way; the daemon
never does. The gateway marks a
forwarded ephemeral upgrade with `x-bus-ephemeral: 1`.

## Files and modes

| Path | What | Mode |
|---|---|---|
| `~/.eris/` | Created 0700 when absent; an existing directory's mode is left as it is | 0700 when created |
| `~/.eris/bus.sqlite` (and `-wal`, `-shm`) | Every pushed event (`seq`, `delivery_id`, the envelope, `received_at`), with its subjects indexed in `event_subjects`. Events at or below the cursor the hub confirmed are pruned past the newest 10,000 or after 30 days, except an event a kept session pattern selects that the session has not acked. Each session's patterns (`session_patterns`) and acks (`handled`: one row per session and event), keyed by `(pid, session_key)`, where `''` is the keyless session: both are kept across a restart or handover for a 10-minute re-attach window. A keyless session's are deleted when it closes and pruned for dead PIDs at start; a keyed session's are orphaned when it closes and adopted by the same key attaching under any PID within the window (an `opencode serve` restart), then expire. And `meta` (`schema`, `machine_id`, `machine_device`, the mirrored hub cursor and head) | 0600 |
| `~/.eris/bus.sock` | The local socket, present only while `eris bus run` runs; bound in a 0700 staging directory (`.s`), made 0600, then moved into place | 0600 |
| `~/.eris/bus.lock` | The one-per-directory lock; its `pid` file names the daemon; stale when that PID is dead or `ps` shows it is not `eris bus run` | — |
| `~/.eris/bus.log` (and `bus.log.1`) | A detached daemon's stderr: JSON `bus.*` lines, plus a failure block when its start fails | 0600 |

Every path is under `$ERIS_BUS_DIR` instead when it is set. Another org's
daemon keeps the same files under `orgs/<org id>/` in that root
(`~/.eris/orgs/<org id>/`, created 0700), its own machine id included
([One daemon per org](#one-daemon-per-org)).

The machine id is minted once, as `<hostname-slug>-<8 hex>`, and kept in `meta`.
The hub keys its cursor by (member, machine), so a fresh `bus.sqlite` is a new
machine to the hub, whose cursor starts at the head.

#### Two machines, one id

A machine restored from a backup of another, or cloned from its disk, holds a copy
of that machine's `bus.sqlite`, and with it its machine id. The hub keeps one socket
per id, so the two daemons replace each other for as long as both run, and each
misses events.

- **At start.** `meta.machine_device` records `~/.eris/device-id` as it was when the
  id was bound. When the file now names another device, the daemon mints a new id,
  logs `bus.machine_rekeyed {replaced, reason}` and drops the copied channel
  bindings, which are the other machine's sessions. With no `device-id`, or a store
  from before this record, the id is kept.
- **While running.** A copy that carried `device-id` with it looks the same as the
  original, so the replaced sockets give it away
  (`docs/ERRORS.md#bus-machine-duplicate`). Run `eris bus run --new-machine-id
  --detach` on one of the two, the copy by preference.

A new id starts at the head: events the old id had not yet received are not sent to
it. Stored events and their acks stay, and each session binds again on its next prompt.

The socket path must fit a unix socket address (103 bytes on macOS);
`bus-socket-path` refuses a longer `bus.sock` path.

## The socket protocol

One JSON object per line, UTF-8, over `bus.sock`. Requests are at most 4096 bytes;
a reply line at most 64 KiB. Every line is decoded strictly (an undeclared key is
refused): any local process can write to the socket.

| Request | Reply |
|---|---|
| `{"op":"attach","pid":<pid>,"session_key"?:"<k>"}` | `{"op":"attached","pid":<pid>,"session_key"?:"<k>"}`, then `event` lines until the connection closes |
| `{"op":"subscribe","ancestry":[<pid>…],"session_key"?:"<k>","pattern":"<p>","from_now"?:true}` | `{"op":"subscribed","pid":<pid>,"session_key"?:"<k>","pattern":"<p>","stale_ms"?:<ms>,"hub_terminal"?:"refused"\|"unsubscribed"}` |
| `{"op":"unwatch","ancestry":[<pid>…],"session_key"?:"<k>","pattern":"<p>"}` or `"all":true` | `{"op":"unwatched","pid":<pid>,"session_key"?:"<k>","removed":[<p>…],"stale_ms"?:<ms>,"hub_terminal"?:"refused"\|"unsubscribed"}` |
| `{"op":"ack","ancestry":[<pid>…],"session_key"?:"<k>","id":<seq>}` | `{"op":"acked","id":<seq>,"state":"handled"\|"already"}` |
| `{"op":"pending","ancestry":[<pid>…],"session_key"?:"<k>"}` | `{"op":"pending","events":[{"id":<seq>,"envelope":{…}}…],"more":<n>,"stale_ms"?:<ms>,"hub_terminal"?:"refused"\|"unsubscribed"}` (at most 8 events, `more` older ones not listed) |
| `{"op":"status"}` | `{"op":"status","pid","version","build","exe","started_at","hub","sessions":[{"pid","session_key"?,"patterns":[…]}],"channel_sessions"?:[{"session","runtime","pid"?:<pid>\|null,"push_live"?:<bool>,"unshown_wakes"?:<n>}],"handoffs"?:[{"session","state"}]}` (a line of at most 1 MiB) |
| `{"op":"roster"}` | `{"op":"roster","hub","received_at":"…"\|null,"sessions":[…]\|null}`: the hub's last `roster` on the current connection, null until one arrives (a line of at most 512 KiB) |
| `{"op":"session_pause","session":"<id>"}` or `session_resume` | `{"op":"session_state","session":"<id>","state":"local"\|"paused"\|"away"}` ([pause and resume](#pause-and-resume)) |
| `{"op":"channel_publish","login":"<sha256 of url and token>","id":"<publish id>","message":{…},"active_within_seconds":<n>}` (`active_within_seconds` optional) | `{"op":"channel_published","id":"<publish id>","c_seq":<n>,"delivered":<n>}`, or `{"op":"channel_publish_unsent","id":"<publish id>"}` when the daemon has no confirmation (another login, hub offline or older, refused, or no answer within 5 s): publish over HTTP under the same id |
| `{"op":"handover"}` | `{"op":"handing_over","pid":<pid>}`, then the daemon closes every connection and the socket ([Replacing the daemon](#replacing-the-daemon)) |
| (pushed to an attached session) | `{"op":"event","id":<seq>,"envelope":{…}}` |
| any refusal | `{"op":"error","code":"no_session"\|"bad_pattern"\|"unknown_event"\|"bad_request"\|"too_many_sessions"\|"too_many_patterns"}` |

A session is the attach connection, keyed by `(pid, session_key)`. A line with
no `session_key` names the PID's keyless session, so a keyless client means what
it always did. Its subscriptions die when it closes. Attaching a key that
already has a session closes the old connection. Attaching the same PID under
another key opens a separate session. An attach restores the patterns and acks
stored for that session, then sends the events its patterns match that it has
not acked. Those patterns and acks survive the daemon restarting or handing over,
but not the session's own close. A new daemon gives them back only to a session
that re-attaches within 10 minutes of its start, and deletes them after that. A
PID the OS reuses later therefore never inherits an old session's subscriptions
or acks. A keyed line sent to a daemon older than keyed sessions is refused
`bad_request` (`bus-protocol`): replace it with `eris bus run --replace --detach`. A line that does not decode is answered `bad_request` and its
connection closed. A session that stops reading is dropped once 1 MiB of event
lines is queued for it (`bus.session_dropped`). Limits: 64 sessions unless `eris bus run --max-sessions`
set another number (keyed and keyless together), 32 patterns per session, 100 events of catch-up per subscribe.
Log lines name a keyed session's key as `session`.

The CLI maps a refusal to a slug: `no_session` → `bus-no-session`, `bad_pattern`
→ `bus-bad-pattern`, `unknown_event` → `bus-unknown-event`, `too_many_*` →
`bus-limit`, `bad_request` or an unreadable reply → `bus-protocol`, and no answer
on the socket → `bus-not-running` ([ERRORS.md](ERRORS.md#bus-usage)).

## Acks to the hub, and what a `bus.gap` means

The hub keeps one cursor per machine, moved by the client's `{"t":"ack","seq"}`
frame with `MAX`: an ack of `seq` claims every seq up to it is safely stored. So
`eris bus run` writes the event to `bus.sqlite`, and only after the write
commits acks the **contiguous stored prefix**: the highest `s` such that every
seq above the hub cursor up to `s` has a row. A write that fails sends no ack;
the hub socket is closed (1011) and reconnected.

Acks are batched: the daemon sends one once 10 stored seqs are unacked, else 1
second after the first of them, so the hub cursor can trail `bus.sqlite` by up to
that. It acks at once on a `hello`, a skipped floor or refused row, on stop, and
at and during a handover. An ack lost with the socket is resent at the next `hello`.

On every connect the hub says `hello {cursor, seq_head, floor}` (`bus-wire@2`);
the client acks whatever prefix it already holds above `cursor` (an ack lost in
flight is resent here). When the prefix is still below `seq_head`, the client
asks the hub to **replay** (`replay {after: prefix}`): the hub answers up to 100
stored events above it, oldest first, then `replayed {through, floor, more}`,
and while `more` holds the client asks again from `through`. The hub sends that
socket no live push between pages, and the client holds every event that
arrives while its replay is open (a push the hub sent before it read the
request can precede the page), applying the held events at each `replayed` in
seq order. So a machine that was down stores every event it missed, once, in
order, and acks each stored prefix as it goes.
The only seqs skipped are those at or below `floor`, the highest seq the hub no
longer stores: the client acks `floor` and logs `bus.gap_skipped {from, to}`,
and the line says which events are lost. Nothing deletes from the hub's log
today, so `floor` is 0.

When a seq above the cursor is missing mid-connection (a frame did not decode and
was dropped, or a push was lost), the ack stops below it and `bus.gap` is logged
once for that gap; events past the gap are still stored and delivered to
sessions. A new gap asks for one replay from the stored prefix, which fills a
lost push without a reconnect. A seq the client refuses again stays missing and
the hub cursor waits below it: it is never acked as stored.

A row the client refuses on every decode (contract skew, or a frame over the
size bound) would hold the cursor for good, and every reconnect would replay the
log above it. So every seq that a replay page covered, and that is still not
stored, on two distinct replaying connections of one daemon is recorded as
skipped (a `skipped` row holding the seq and a reason, no envelope), logged
`bus.seq_skipped {seq, refused_connections}` at error, and the cursor passes it.
The event is never stored or delivered. A skipped row stays skipped until
retention prunes its prefix at or below the confirmed cursor, when the row is
deleted.

## Claude Code sessions

Inside a session with the channel, subscribe from a Bash call and ack each
event once handled; both find the session through their ancestry:

```bash
eris bus subscribe linear:issue:ABC-1
eris bus ack 42
```

The session needs three things: `eris login` (the channel starts the daemon itself), a Claude Code
plugin or MCP entry named `eris-bus` whose command is `eris bus channel`, and `eris` on the `PATH`
Claude Code starts with. A Claude Code started from a GUI may not have your shell's `PATH`: `/mcp`
then shows `eris-bus` failed.

Claude Code channels are a research preview, and whether one reaches the model depends on how the
session started. An interactive session registers a plugin's channel under
`claude --dangerously-load-development-channels plugin:<plugin>@<marketplace>`, or when managed
settings allow the plugin. `--channels` does not help a plugin outside Claude Code's approved list:
the session starts, says so in its banner, and drops the events. `claude --bg`, `claude -p` and the Agent SDK do not register it without
such an allowlist. There the server still starts and attaches, so `eris bus subscribe` works and
events are stored, but Claude Code drops the notifications silently.

The fallback is a hook. `UserPromptSubmit` runs `eris bus bind --channel-session <id>` and returns the
output of `eris bus pending --channel-session <id>` as `additionalContext`. `PostToolUse` runs
`pending --channel-session <id> --new`, which lists each event and channel message once. `Stop` runs
`pending --channel-session <id> --wakes` and blocks once while an unhandled wake is listed.

### Loop sessions

A Claude session that `eris loop launch` or `eris loop resume` starts, on Rex or headless, wakes
without a channel. Its `--settings` carry a `Stop` hook with `asyncRewake` that runs
`eris bus pending --channel-session <id> --wait` in the background and exits 2 with the listing on
stderr, which gives an idle session a turn. The text is headed as untrusted. Each event wakes the
session once. The hook adds to the session's other hooks. It needs the `UserPromptSubmit` hook above
to have bound the session, and `subscribe` prints no channel warning for such a session. A session
resumed with its own `--settings` keeps those and gets no hook. Claude Code ends the hook after 7
days, so a loop idle for longer sleeps until its next prompt.

### The wake bridge

`eris bus run` wakes an idle `claude --bg` session that a stored `queue` or
`steer` channel message names, by running
`claude --bg --resume <full uuid> "<fixed prompt>"` in the binding's `--cwd`:

- It resumes only a parked session: one `claude agents --json` does not list.
  A resume on a live session forks a copy that gets the turn instead, so a live
  session is held (`bus.wake_held`) and checked every 20 s until it parks, for
  up to 30 min (`bus.wake_expired`). Meanwhile the hooks above deliver the
  message to the live turn.
- One check or resume per session at a time; a wake meanwhile coalesces. A
  session is resumed at most once per newest unhandled wake, and the newest is
  read again just before the resume, so a message handled meanwhile is not
  resumed for.
- The prompt is fixed text; the message body reaches the session only through
  the hook's untrusted context. The child gets the daemon's env without
  `CLAUDECODE`, `CLAUDE_CODE_*`, `CLAUDE_JOB_DIR` and `CLAUDE_PID`.
- `bus.wake_resumed` logs a wake; `bus.wake_forked` (error) logs a resume that
  still started a copy (the session went live between the check and the
  resume), with the copy's id to stop; `bus.wake_failed` logs a `claude` that
  could not be asked or exited non-zero. A restarted daemon re-drives every
  bound Claude session with an unhandled wake.

## What it does not do

- **A launchd agent.** Nothing restarts a daemon that crashed until the next bus
  verb (or a channel's next attach) starts one. There is no `eris bus install`.
- **Re-checking the token.** The gateway checks the bearer on the upgrade; an
  open socket is not re-verified.
