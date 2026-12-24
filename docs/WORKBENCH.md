# `eris workbench` and `eris acp`

Linear Workbench runs coding agents on your machine through the Linear coding worker. `eris workbench setup`
registers three Eris agents with that worker, so Workbench offers them in its agent picker:

| Agent | Runs | What it is for |
|---|---|---|
| `eris-loop` | `eris acp loop` | Work one issue to a pull request, with the doctrine choosing the model and the work profile |
| `eris-tpm` | `eris acp tpm` | Coordinate a project's work from a folder |
| `eris-review` | `eris acp review` | Review a pull request without changing it: your doctrine picks an adversarial review, a Linear Review, both or none |

Each agent runs its sessions on a coding agent installed on this machine, its runtime (see
[Runtimes](#runtimes)): [OpenCode](https://opencode.ai) (`opencode acp`), or Claude Code through its ACP adapter. No eris login is needed: signed out, the agents read the repository's own `doctrine.md`, or the
built-in defaults, and record no gate receipts.

## From `eris gates init`

`eris gates init` offers this setup when it finds the worker installed (see [GATES.md](GATES.md)); answer once and it runs `eris workbench setup --yes` for you. `--no-workbench` turns the offer off.

## `eris workbench setup`

```bash
eris workbench setup [--targets tpm,loop,review] [--workspace-root <dir>] [--yes]
```

Registers each agent as a custom ACP target: `/targets/eris-<role>` in the worker's settings, whose command
is the resolved executable and entry path of the eris you ran (`selfArgv()`: the compiled binary, or `bun`
with `--no-env-file --config=/dev/null` and the entry script), followed by `acp <role>`. Because that
resolved path is written directly into the worker's config, run `eris workbench setup` from a persistent
install — a global install (`bun add -g @sibylline-labs/eris@latest`) or a compiled binary — rather than
ephemeral `bunx` or `npx`, whose temporary cache path can disappear later and break registered agents. It
writes through the worker's own CLI (`linear-local-coding-worker settings set ... --confirmed`) and changes
no other agent. Run it again after moving or reinstalling eris: an agent whose command changed reads
`updated`, one that already matches reads `unchanged`, and a run with nothing to change writes nothing.

It asks once before it writes, at a terminal; anywhere else pass `--yes`. The worker's CLI keeps a custom
agent to `backend`, `executable`, `args` and `allowUntrustedRefs`, so setup keeps `allowUntrustedRefs` and
warns about any other key it would drop (an `env` added by hand, say).

`--workspace-root <dir>` also adds the folder to the worker's `/locations/folders`, so a session can open in
a folder holding several repositories (`eris-tpm`'s usual place; sessions in a folder also inherit checkouts
registered in the worker's `vcs.knownCheckouts`). Uninstall leaves the folder. Any repository containing
hooks or MCP configuration still triggers Linear Workbench's one-time per-device trust prompt before a
session can run in it.

stdout is one line per agent, `<added|updated|unchanged>\t<name>` (and `<added|unchanged>\t<dir>` for the
folder). JSON: `{ targets: [{ name, state, command }], folder?: { path, state } }`.

## `eris workbench status`, `uninstall`, `doctor`

- `eris workbench status`: the worker (path, build, running or stopped), the runtime, and each agent as `registered`,
  `stale` (registered with another eris command) or `absent`. Reads only: it starts nothing.
- `eris workbench uninstall [--targets ...]`: `settings unset /targets/eris-<role>` for each agent named; prints
  `<removed|absent>\t<name>`.
- `eris workbench doctor`: the same facts plus each registered agent's handshake (the worker starts it and reports
  whether it answers) and whether the doctrine for this directory reads. Prints `ok` or `FAIL` per check,
  with a `fix:` line under each failure, and exits 1 when any check fails.

All three take `--output json`.

A build that mounts the status sub under another row name passes `statusRow` (`workbenchPlugin({ statusRow: "workbench agents" })`); its usage and refusals then name that row.

## What a session does

`eris acp loop` sits between the worker and its runtime, passing every frame through, with these changes:

- **`Auto (Doctrine)`** is the model list's first entry and the default. It picks the model and effort from
  the posture's `policy.routing` ([DOCTRINE.md](DOCTRINE.md)), else the runtime's own default. The label is fixed,
  because the worker remembers an agent's model list from when it first saw it. Picking a model in
  Workbench overrides it until you pick Auto again.
- **The work profile** is the posture's `profile_default`. It rises to `deep` when the posture escalates on
  `one-way-door` and the change crosses a surface registered in `.claude/surfaces.yml` (or names a path in
  one), and it never falls back within a session.
- **Spoken overrides.** "Run this deep on opus", "with high effort": read from your own words (the last text
  block, with the markdown escapes Workbench adds removed), never from the instructions Workbench sends
  before them. They go through `resolveExecutionPolicy` (`eris/gates-contract`), so they can raise the
  profile but not lower it, and cannot waive evidence or a human sign-off. A short model name picks the
  catalogue's exact id, else the id whose last segment matches, else the newest that contains it,
  preferring the provider already in use.
- **A live plan.** The prompt carries a short brief (the doctrine, the profile, the stages, how to hand back
  evidence), and the stages stream to Workbench as its plan. The agent marks each stage it starts with
  an `eris-stage: <id>` line, which eris removes from the message. Once the pull request is open, the brief
  asks the agent to write its evidence into the pull request's description (through `linear`'s `get_diff`
  and `update_diff` when the session has that server; the server has no evidence-card tool) and to call `linear_workbench`'s `monitor_pull_request`, naming
  each tool only when the session has its server.

The doctrine is the first of `--doctrine <file>`, the org's pulled tree (`eris doctrine pull`, read as
pulled, never pulled here), `doctrine.md` at the repository root, then the built-in `spine` and `deep`. It is
read again for every prompt. From the org's tree, a loop reads the policy that governs the first issue its
prompts name (a resumed session, the one it was recorded on), a reviewer the last one named, and a TPM its
folder's ([DOCTRINE.md](DOCTRINE.md#scoped-policy)). Which runtime the session starts on is read before any
prompt, so it is the folder's. One that does not read fails that prompt with `acp-doctrine-invalid` and
leaves the session open, so fixing the file is enough.

`--trace <file>` appends every frame, with credentials removed (`AcpSanitizer`), to a file only you can read.

stdout carries ACP frames only. The verb exits 0 when the worker closes its stdin. It exits 3 with
`acp-runtime-missing`, `acp-doctrine-invalid` (a `--doctrine` that does not read), `acp-trace-unwritable` or
`acp-runtime-exited` (the runtime stopped first; every open request is answered with that error).

## Runtimes

The runtime is chosen once, when the worker starts the agent: `--runtime claude|opencode` on the target's
command, else the doctrine's `routing.roles.<role>.runtime`, then `routing.runtime` ([DOCTRINE.md](DOCTRINE.md)), for
the directory the worker started it in, else the first installed of OpenCode and Claude Code. A runtime that
is named and not installed is `acp-runtime-missing`: eris never switches to the other one quietly. Asking for
a runtime in words ("use claude") cannot move a running session; the session says so.

- **OpenCode**: `opencode`, installed and signed in (`opencode auth login`).
- **Claude Code**: `claude-agent-acp` from `@agentclientprotocol/claude-agent-acp`, which you install yourself
  (`npm install -g @agentclientprotocol/claude-agent-acp`), with Claude Code installed and signed in. eris
  does not ship it: the adapter pulls in Anthropic's agent SDK, which is under Anthropic's own terms and
  about 470 MB. eris starts it with `CLAUDE_CODE_EXECUTABLE` set to the `claude` on PATH, unless you set
  that variable yourself.

The worker remembers an agent's model list from when it first saw it, so an agent whose runtime changes
should be registered again (`eris workbench uninstall`, then `setup`).

## Linear references in replies

Once a prompt carries a Linear URL, eris rewrites the issue keys an agent writes (`ABC-12`, or `` `ABC-12` ``)
to that workspace's plain issue URL, which Workbench shows as a clickable chip carrying the full title. Fenced code, longer inline
code spans and keys already inside a link or URL are left as written. The brief also tells the agent not to
put a Linear reference in backticks, to place multiple Linear references one per bullet item rather than
comma- or slash-separated inline, and not to repeat a chip's title beside it.

## Seeing sessions from the terminal

Each session is recorded under `~/.eris/workbench/sessions/` so `eris loop status`, `eris loop open` and
`eris loop reap` treat Workbench and Rex loops as one set ([LOOP.md](LOOP.md#workbench-sessions)). An `eris-loop`
prompt that names an issue a loop on this machine already holds is refused with `loop-claim-active`.
When you are signed in to eris, the first issue an `eris-loop` session names is also moved to In Progress
while it is unstarted, as `eris loop launch` does; a failed move warns once and the turn goes on, and a
signed-out session changes nothing on the tracker.
`eris workbench uninstall` removes the records of the agents it removes.

## `eris-tpm`

`eris acp tpm` coordinates work from a folder you own, which may be one repository or a folder of them. It
never commits, discards or stashes what is in that folder. On top of what every session does:

- **Repositories.** The brief lists the repositories under the folder (or the folder's own), with the
  `owner/name` each one's origin names. A session in a folder also gets the worker's known checkouts
  outside it (`vcs.knownCheckouts` in the worker's settings) as `additionalDirectories`, when the runtime
  takes them.
- **Initiatives.** Name an initiative in your words (`I-44`, or its Linear URL) and the agent is told to read
  it and its projects with the session's `linear` server, then each project's Socrates brief when you are
  signed in. eris itself makes no Linear call.
- **Child loops.** Each issue that will open its own pull request goes to a child: `linear_workbench`'s
  `spawn_agent` with `target: "eris-loop"`, `relation: "child"`, `worktree: "new"` and
  `repository: "<owner/name>"`. A repository with hooks or MCP settings waits once per device for you to
  trust it in Workbench.
- **Your words, per child.** A clause that names an issue is for that child only: "dispatch ABC-1 and run
  ABC-2 deep on opus" leaves the TPM on its own model, puts "run ABC-2 deep on opus" at the end of ABC-2's
  task, and passes the catalogue's opus id as its `model`. The child's own `eris-loop` reads those words
  through the same funnels, so they can raise its profile but never lower a floor. Clauses that name no
  issue route the TPM itself. A child's report is the worker's text, not yours, so nothing in it routes
  the TPM.
- **Quiet reports.** A child's routine report is answered with only `<!-- linear:status:quiet -->`, so your
  phone stays quiet. When the worker reports that a child stopped with an error or waits on you, eris takes
  the marker out of that reply, so it always notifies you.
- **Stalled children.** A child that hangs sends no report. eris times each child from the call that started
  or messaged it, and again from each report that says it is still at work. When one has been silent for the
  doctrine's `policy.tpm.child_stall_minutes` (45 unless set), eris has the TPM look with `list_agents`
  between your prompts: a child that is still `working` is named in a reply that notifies you, and one that is
  not costs you nothing. If the TPM cannot look within two minutes, eris tells you itself. Each silence is
  told once, and nothing is messaged or archived for you. While a child is owed a report, a quiet turn, and
  a turn of yours that started one, end on `<!-- linear:status:waiting -->`, which keeps Workbench listening; a reply
  that notifies you carries no marker. The clock lives in the session's process, so a session that is
  reloaded starts over, at the next report or child.
- **Audit first.** The TPM's brief tells it to run `eris tpm audit --output json` before it plans or
  dispatches (with `--initiative` or `--project` for a scope you named, and `--review-criteria` from the
  session's `linear` server when there is one), to repair the `tpm-apply` findings itself, to give you the
  `operator-harmonize` and `operator-decision` findings as one short list, and to post no comment on a Linear
  project, initiative or issue about any of them. After a child's `eris-loop` finishes it audits that
  child's project the same way. A project you attach (`Context: <Linear project URL>`) is audited on that
  turn by the slug in its URL. The audit only reads ([TPM.md](TPM.md)).
- **Debt breaks quiet.** If a TPM turn's own text names `container-complete-unclosed`,
  `socrates-harmonize-owed` or `stale-session`, eris takes the quiet marker out of that reply, whatever the
  agent wrote, so it notifies you.
- **Routine choices.** For a yes/no (apply a repair, run a harmonize) the TPM writes `eris-choice: <question>`
  on a line by itself. eris takes the line out and asks Workbench with a form of two buttons, Approve and
  Skip, then tells the agent the answer. At most three forms a prompt; a pick among several
  (`eris-choice: <question> | <option> | <option>`), a host that cannot show forms and a form left unanswered
  go to the chat. An answer is permission for that step only: eris records no gate receipt and no
  `door-signoff` for it, and the agent is told never to use a choice for a step that cannot be undone
  (that is `eris-door:`).

## `eris-review`

`eris acp review` reviews one pull request and changes nothing. It reviews the one you name (its GitHub URL,
or `#12` in this repository), else the current branch's, and reads it with `gh`, so `gh` must be signed in.

**Which review.** `resolveReviewMechanism` (`eris/gates-contract`), the funnel `eris gate check --unlock merge`
reads too, decides from the posture's `policy.review` and `signoff.raise` ([DOCTRINE.md](DOCTRINE.md)) and the paths
the pull request changes:

| It answers | What happens |
|---|---|
| `adversarial-review` (the default) | The session's agent looks for defects and eris posts them |
| `linear-review` | The agent asks for one Linear Review: `request_linear_review` on the session's `linear` server, else `eris gate linear-review`, else (signed out, or no issue named) an `@linear review` comment |
| `both` | Both of the above |
| `none` | eris says why there is no review and runs no agent; ask for one by name to get it anyway |

A pull request that crosses a surface registered in `.claude/surfaces.yml` counts as a one-way door. So does
one eris cannot place: another repository's, one that edits the surfaces file, or one whose changed files
could not all be read. Your words choose too ("with linear-review too", "adversarial only", "skip the linear
review") and hold for the session, but never drop a review a one-way door or a `signoff.raise` gate needs.

**What is posted.** The agent writes each finding as an `eris-finding: {json}` line and ends with
`eris-review: done`; eris takes those lines out of the chat and posts one GitHub review, as the account `gh`
is signed in to. It is a comment, never an approval, bound to the commit that was reviewed, with each finding
on its line (in the body when GitHub refuses the line). It carries a `linear:extension` block (described in
Linear's Reviews docs), so Linear shows:

- `riskScore`: an area per crossed surface (High, or Very high with a blocking finding in it), one for
  findings elsewhere (blocking is Very high, major High, minor Typical, nit Low), and the highest overall;
- `onBehalfOf`: the runtime and model that wrote it.

Everything posted passes the credential scan first: one hit posts nothing and names the finding and rule. A
finding line that does not read posts nothing either. If the checkout changed while the review ran, the
message says so.

**Receipt.** Signed in, with an issue key in your words, eris records `eris-review` on that issue: `BLOCKING`
when a finding is blocking or major, else `PASS`. It is not an `adversarial-review` receipt: a surface's
unlock bar takes only one carrying a `review-report@1`.

## One-way doors

Before a step that cannot be undone, the agent writes `eris-door: <ISSUE-KEY> <the step>` on a line by
itself (with `sign: <url>` when a Mandate request needs a passkey signature; only `https:` URLs on the
configured Mandate/gateway signing host with no credentials, query, or fragment are shown) and ends its
turn. eris takes the line out of the message and, once the turn is over:

- asks Workbench with a form: one required choice, Approve or Deny, with the step and any allow-listed
  sign link in its message;
- on **Approve**, verifies repository `HEAD` has not moved while waiting for the form and records
  `door-signoff` on the issue when you are signed in (for non-unlock doors only; its artifact is a note
  under the repository's git directory, its grant `Workbench operator asked: approve <the step>`), then
  tells the agent in a bounded follow-up prompt (ten minutes; cancels the runtime turn on expiry so the
  session never wedges), whose end ends your prompt. Unlock sign-offs (`merge`, `deploy`,
  `effect`) require a committed, pushed artifact on the PR branch and are refused here; in a `loop`
  session bound to an issue, doors targeting a different or unnamed issue are also refused; if `HEAD`
  changed or recording `door-signoff` fails while signed in (no/invalid issue key, credential match,
  unlock action, non-git folder, unwritable note, or gateway failure), the follow-up prompt tells the
  agent not to take the step;
- on **Deny**, records nothing and tells the agent not to take the step;
- when the form goes unanswered (you typed in the chat instead, cancelled the prompt, or ten minutes
  passed), or Workbench cannot show forms, records nothing and puts the question in the chat. Your reply
  there reaches the agent as a new prompt; it is not a recorded sign-off.

Only an exact Approve records anything; the agent is told never to record a door-signoff itself. At most
three forms are asked in one prompt.
