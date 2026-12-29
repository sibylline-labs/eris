/**
 * help.ts — `eris loop`'s help texts, kept apart from the dispatch so each stays short. docs/LOOP.md
 * is the long form.
 */

import type { LoopRuntime } from "./runtime";

export const USAGE = `Usage: eris loop <command>

Launch and tend the org's loops: each runs in a Rex window (default when Rex >=
1.0 is healthy) or as a background Claude Code session on one tracker issue and
holds the issue's claim until its hand-back. Loop bodies come only from the
org's policy, pulled to ~/.eris/doctrine/<orgId>/loops/ (author them in the
org's Gates settings).

Commands:
  list                    The loops the org's policy carries
  resolve <ISSUE|YAK-ID>  The issue key an operand names
  launch <loop> <ISSUE|YAK-ID> --cwd <abs> --model <m>
         [--host <local|rex-host|demeter|auto>] [--max-loops <n>]
         [--allow-cloud-overflow] [--budget-usd <n>]
         [--runtime <name>] [--multiplexer <auto|rex|legacy>]
         [--rex-session <label>]
         [--report-to <KEY>] [--caller <name>] [--caller-session <id>]
         [--context <text>] [--stack-on <PR>] [--force] [--unclaimed]
                          Claim the issue and start the loop; prints
                          'delegated <ISSUE> → loop <slug> · <session> · model <m>'
  capacity [--host <local|rex-host|all>] [--max-loops <n>]
                          How many loops a machine runs, its cap, and whether
                          it has room for another
  open <ref> [--app <label>]
                          Focus a Rex loop's block and select its window in Rex
                          (attaches on demand for server-backed runtimes)
  attach <ref>            Alias for 'open'
  close-ui [<ref>] [--dry-run]
                          Close detachable loop Rex TUI panes without stopping
                          server sessions or touching PTY/TPM panes
  status <ref>            A session's state, detail, claim, Rex coordinates and
                          newest message
  resume <ref> | --all [--prompt <text>] [--unclaimed]
                          Continue a session, holding its claim again
  stop <ref> [--force]    Stop a session, release its claim, move an In Progress
                          issue to Todo
  reap [--host <local|rex-host|demeter|all>] [--dry-run]
       [--worktrees-only] [--repo <abs>]...
                          Stop finished sessions, release their claims, remove
                          clean finished worktrees
  hand-back <ISSUE> [--claim <id>] [--report-to <KEY>] [--outcome <o>] < body
                          Post a loop's hand-back as the org's app

A <ref> is a session id, a Rex block id, its exact name, or the issue key of a loop session.

Config: 'eris login' (the claim, the policy pull, a yak lookup). See docs/LOOP.md.
`;

const EXIT = `Exit status: 0 done; 1 the runtime or multiplexer failed to start, open or stop
(loop-launch-failed); 2 an operand was refused before anything was claimed or
spawned (loop-usage, loop-unknown, loop-host-unknown, loop-session-not-found,
loop-session-ambiguous); 3 a precondition (not signed in, the issue claimed by
another loop, the org's policy tree edited, a host that cannot be used, no
machine with room, a tpm loop with open PRs). See docs/LOOP.md.
`;

export const HELP = {
  list: `Usage: eris loop list [--output json]

Print the loops the org this directory acts as carries in its policy, one slug
per line (pulled first when this machine has no copy). An edited copy is refused
(doctrine-local-modified): 'eris doctrine push' saves it, 'eris doctrine pull --force'
restores the org's.

Flags:
  --output json  Print {"loops": [...]}

${EXIT}`,
  resolve: `Usage: eris loop resolve <ISSUE|YAK-ID> [--output json]

Print the issue key an operand names. An ABC-123 key is normalised offline; a
yak id (26-character ULID or 36-character UUID) is looked up on the 'eris login'
gateway: the observation's cluster, then the cluster's current issue.

Flags:
  --output json  Print {"issue": "...", "yak"?: "..."}

${EXIT}`,
  launch: `Usage: eris loop launch <loop> <ISSUE|YAK-ID> --cwd <abs> --model <m>
         [--host <local|rex-host|demeter|auto>] [--max-loops <n>]
         [--allow-cloud-overflow] [--budget-usd <n>]
         [--runtime <name>] [--multiplexer <auto|rex|legacy>]
         [--rex-session <label>]
         [--report-to <KEY>] [--caller <name>] [--caller-session <id>]
         [--context <text>] [--stack-on <PR>] [--force] [--unclaimed]
         [--output json]

Claim the issue, pull the org's policy when the claim names a newer one, read
the loop's body from it, and start the loop named eris-loop-<slug>-<issue> in
--cwd. Under --multiplexer auto (the default), a healthy Rex server (>= 1.0.0)
opens an interactive session in a dedicated Rex window under --rex-session
(default: eris-loops) and persists its immutable coordinates — unless the
selected runtime defaults headless (server-backed runtimes attach on demand
via 'eris loop open <ref>'); otherwise it falls back to the headless launch
(silently when rex is absent, or with one WARN line when Rex is too old or
stopped). --multiplexer rex fails closed before claiming if Rex is unavailable;
--multiplexer legacy forces headless.
Bind the claim to the session and move the issue (and an unstarted parent) to
In Progress. A failure after the claim releases it. Refused while a local
session is still at work on the issue, unless --force (which also releases this
machine's prior claim on it). With --unclaimed only a session of the same loop
counts, so follow-on loops run in parallel on distinct names. --stack-on reads
an open PR in --cwd's repo with gh before anything is claimed, and tells the
loop to branch from its head, open its own PR against that head, and write
"Stacked on #<n>" in the body.

--host <label> runs all of this on another machine you reach as a Rex host
('rex hosts list'): its eris claims the issue, holds the ledger entry and starts
the session, on its own 'eris login'. --cwd is matched there by its origin. This
machine keeps a pointer under ~/.eris/loop/pointers/. An unlisted label is
loop-host-unknown; a host that cannot take a launch is loop-host-unusable. status, open, resume and
stop then follow the pointer to the host with no --host of their own.

--host demeter runs the loop as a Demeter cloud run on --cwd's github.com repo.
It runs on OpenCode: --runtime defaults to opencode there, and any other runtime
is refused before anything is claimed. --model is optional
(<provider>/<model>[#variant]). This machine claims the issue, and 'stop' or
'reap' releases the claim once the run is stopped or has ended. A run costs
money, up to --budget-usd. When the answer to a start is lost, the claim is
released and the launch fails; run the same launch again and it takes over the
run that start made, if it made one, instead of paying for a second.

--host auto measures this machine and every Rex host at once ('eris loop
capacity') and launches on the least loaded one with room, as --host <that one>
would. A machine that is asleep, full or unfit is one WARN line. The cap is
max_loops in ~/.eris/hosts.json (default 10), and the machine checks it again
before it claims, so two such launches never both take the last slot. When no
machine has room, nothing is claimed (loop-no-capacity). It never starts a paid
cloud run unless --allow-cloud-overflow or "cloud_overflow": true in hosts.json
says so, and then only with --runtime opencode.

Flags:
  --cwd          The target repo (absolute, not $HOME); its org's policy is used
  --host         Where the loop runs: local (the default), a Rex host's label,
                 demeter for a cloud run, or auto for the least loaded of
                 your machines
  --max-loops    Refuse, before the claim, when the machine already runs this
                 many loops. With --host auto, lowers every machine's cap
  --allow-cloud-overflow
                 Let --host auto start a paid cloud run when none of your
                 machines can take the loop. Needs --runtime opencode
  --budget-usd   A cloud run's spend cap in dollars, at most 100 (default: the
                 service's own). Refused without --host demeter,
                 or --host auto when it may overflow there
  --model        Claude's model (an alias such as sonnet or opus, or a full name).
                 On demeter: <provider>/<model>[#variant], and optional
  --runtime      The runtime the session runs on: claude (the default), or one
                 this build supplies. On demeter: opencode, the default there
  --multiplexer  Where the session runs: auto (default), rex, or legacy
  --rex-session  The Rex session label loop windows open in (default: eris-loops)
  --report-to    An issue key the hand-back is also posted on
  --caller       The launching session's name, for the loop to message
  --caller-session
                 The bus session the hand-back wakes. Set for you with --host;
                 a local launch takes it from its own environment. Refused on
                 demeter, where the hand-back arrives as comments on the issue
  --context      One line of context for the loop (at most 1024 characters)
  --stack-on     An open PR (123 or #123) in the --cwd repo the loop stacks on
  --force        Launch beside a live session; release the prior claim
  --unclaimed    Run with no claim and no status write
  --output json  Print {"issue", "slug", "session", "runtime", "model",
                 "claimId"?, "yak"?, "stackOn"?: {"pr", "head", "base", "url"},
                 "rex"?: {"server", "session_id", "window_id", "block_id"},
                 "host"?, "placement"?: {"host", "hosts": [...]}}

${EXIT}`,
  capacity: `Usage: eris loop capacity [--host <local|rex-host|all>] [--max-loops <n>]
         [--output json]

Print how many loops a machine runs, its cap, its memory pressure and whether it
has room for another. It starts nothing. A machine is measured by its own eris.
With --host all, a host that cannot be measured is listed as skipped with the
reason, and the exit status is still 0.

The cap is max_loops in ~/.eris/hosts.json, 10 when unset. See docs/LOOP.md.

Flags:
  --host         local (the default), a Rex host's label, or all
  --max-loops    A cap to measure against, when lower than the machine's own
  --output json  Print {"hosts": [{"host", "loops", "starting", "max_loops",
                 "memory", "runtimes", "signed_in"} | {"host", "skipped"}]}

${EXIT}`,
  open: `Usage: eris loop open <ref> [--app <label>] [--output json]

Focus the loop's Rex block on its server and dispatch GUI selection
('rex do session.select') so the connected Rex app switches to that window.
For a headless session whose runtime supports Rex attach (or whose prior Rex
pane was closed or exited), opens a Rex window on demand, records its
coordinates, and focuses it. A ref naming a Linear Workbench session opens a
new Rex window at its checkout (the one 'linear-local-coding-worker sessions
checkout' names, else the directory it opened in). Refuses a non-attachable
headless session with loop-usage.

Flags:
  --app          The Rex app to show it in, by its label ('rex client ls').
                 Default: this machine's for a loop on another host, else the
                 only one attached
  --output json  Print {"session", "name", "rex": {"server", "session_id", "window_id", "block_id"},
                 "host"?}

${EXIT}`,
  attach: `Usage: eris loop attach <ref> [--app <label>] [--output json]

Alias for 'eris loop open': focus the loop's Rex block on its server and
dispatch GUI selection ('rex do session.select') so the connected Rex app
switches to that window, attaching on demand when the runtime supports it.
Refuses a non-attachable headless session with loop-usage.

Flags:
  --app          The Rex app to show it in, by its label ('rex client ls').
                 Default: this machine's for a loop on another host, else the
                 only one attached
  --output json  Print {"session", "name", "rex": {"server", "session_id", "window_id", "block_id"},
                 "host"?}

${EXIT}`,
  closeUi: `Usage: eris loop close-ui [<ref>] [--dry-run] [--output json]

Close Rex TUI panes for detachable server-backed loop runtimes without stopping
their server sessions, closing PTY-hosted loops (such as Claude), or touching
unrelated Rex panes (such as TPM sessions). With <ref>, closes that loop's
detachable pane (idempotent when already headless; refuses PTY-hosted sessions
with loop-usage). With no <ref>, closes every detachable loop pane indexed
under ~/.eris/loop/rex/sessions/ and prints a summary line.

Flags:
  --dry-run      Print which loop TUI panes would be closed; change nothing
  --output json  Print {"lines": [...]}

${EXIT}`,
  resume: `Usage: eris loop resume <ref> | --all [--prompt <text>] [--unclaimed] [--output json]

Continue a session with --prompt (default: carry on from where it left off).
For a live Rex-hosted Claude session, sends the continuation via
'rex send' followed by 'rex send-key enter'; for an exited or closed Rex session, opens a new Rex
window ('claude --resume <id>') and updates its coordinates. For a legacy
background session, continues a finished job. A loop session holds its issue's
claim again: this machine's claim is re-bound to it only when that claim is
bound to this very session, else a fresh one is reserved (refused while another
loop holds the issue, unless --unclaimed). --all resumes every failed loop
session here whose issue is open. A loop launched on another host is resumed
there; a cloud run cannot be resumed. Prints 'resumed <ISSUE> → loop <slug> · <id>' per
session.

Flags:
  --all          Every failed loop session on an open issue
  --prompt       The continuation prompt (one line, at most 1024 characters)
  --unclaimed    Reserve no claim
  --output json  Print {"lines": [...]}

${EXIT}`,
  status: `Usage: eris loop status [<ref>]

With no ref, print one line per session this machine knows, ending in its
cockpit: rex (a Rex window), workbench (a Linear Workbench session eris acp
registered) or headless (a background job). With a ref, print
'<id> · <name> · <state>', then cockpit:, detail:, needs:, claim: (this machine's
ledger), also: (the other sessions the ref names), rex: (the Rex session,
window, block ids and block state when hosted in Rex), one in-flight: line per
running tool call (stalled: past the 25-minute budget), and the session's newest
message. A loop launched on another host is read there, and a host: line names
it; with no ref it is listed as 'not asked'. A cloud run also prints what it has
spent, its error code and its pull request. A ref naming only a Workbench session prints its record, checkout and
the claim held for its issue. Text only: --output json is refused.

${EXIT}`,
  reap: `Usage: eris loop reap [--host <local|rex-host|demeter|all>] [--dry-run]
                      [--worktrees-only] [--repo <abs>]... [--output json]

Stop finished loop sessions (done or blocked background jobs, and exited,
closed, or unclaimed done/idle Rex windows), release their claims and
reservations a launch never bound (after 15 minutes), and remove worktrees that
are clean, idle, unused by a working loop, and merged (a closed or merged pull
request, or HEAD on main). Never --force. The last line is a summary.

A tpm loop is idle between wakes, so one that is still there is kept with its
claim and its worktree, and a 'kept' line names it. 'eris loop stop' ends one.

--host runs this on a Rex host, by its own eris, and forgets the loops launched
there that have ended. --host all reaps this machine and then every Rex host; a
host that cannot be swept is a WARN, and the verb then exits 3.

A cloud loop's claim is held here, so a reap of this machine also asks Demeter
about each cloud loop launched from it, releases the claim of a run that has
ended and forgets it. One it cannot ask about is kept, with a WARN. --host
demeter does this alone, and exits 3 when a run could not be asked about.

Flags:
  --host         local (the default), a Rex host's label, demeter, or all
  --dry-run      Print what would be done; change nothing
  --worktrees-only
                 Remove finished worktrees only: stop no session, release no
                 claim, and keep the worktree of every loop still running
  --repo         A repo whose worktrees are reaped (absolute); repeatable.
                 Default: the clones in ~/.eris/clones.json and every session's repo
  --output json  Print {"lines": [...]}

${EXIT}`,
  stop: `Usage: eris loop stop <ref> [--force] [--output json]

Stop the session (interrupting with Ctrl+C and closing the Rex block when
hosted in Rex). When this machine's claim on its issue is bound to this very
session, release it (aborted) and move the issue to Todo only while it is In
Progress (In Review, Blocked and the rest stand). A session holding no claim
touches neither. A loop launched on another host is stopped there, by its own
eris; a host that cannot be reached changes nothing. A cloud run is cancelled,
and its claim released once Demeter says it is stopping. Prints 'stopped <ISSUE> → loop <slug> · <id>'.

A tpm loop is refused (loop-tpm-open-prs, exit 3, nothing stopped) while an open
issue of its project links a GitHub PR that is open, not a draft and not labelled
train-ready. The PRs are read with gh. When the gateway or GitHub cannot be read,
one WARN says what was not checked and the loop is stopped.

Flags:
  --force        Stop a tpm loop without checking its open PRs
  --output json  Print {"lines": [...]}

${EXIT}`,
  handBack: `Usage: eris loop hand-back <ISSUE> [--claim <id>] [--report-to <KEY>]
         [--outcome handed_back|aborted] [--output json] < body

Post the hand-back on stdin as the org's app: with --claim, as the release
response of that claim; otherwise (or when the claim no longer holds the issue)
as a comment on the issue. --report-to also comments there. Each write is tried
once, and again only when the gateway rate-limited it.

Flags:
  --claim        The claim id from the loop's 'Claim:' line
  --report-to    An issue key the hand-back is also posted on
  --outcome      handed_back (default) or aborted
  --output json  Print {"lines": [...], "failed": [...]}

Exit status: 0 every target got the hand-back; 1 a target got nothing
(loop-hand-back-failed); 2 the body was blank or over 65536 characters, or an
operand was refused (loop-usage); 3 not signed in. See docs/LOOP.md.
`,
} as const;

/** `loop launch`'s help: the public text, then the runtimes this build supplies and the flags each reads. */
export function launchHelp(runtimes: ReadonlyArray<readonly [string, LoopRuntime]>): string {
  if (runtimes.length === 0) return HELP.launch;
  const lines = runtimes.map(([name, rt]) => `  ${name}${(rt.flags ?? []).length > 0 ? `  (reads ${(rt.flags ?? []).map((f) => `${f.name} <value>`).join(", ")})` : ""}`);
  return `${HELP.launch}\nRuntimes this build supplies beside claude:\n${lines.join("\n")}\n`;
}
