# eris

eris is a small, plugin-composed command-line tool written in TypeScript on
[Bun](https://bun.sh). Core supplies the router, the verb registry, argument
parsing, the output contract (`--output text|json`, slugged failure blocks)
and shell completion; every verb group beyond that is a plugin composed in at
build time.

This build is the command line for a team running AI coding agents (and for the
agents themselves). Hosted guides and API references live at
[docs.sibylline.group](https://docs.sibylline.group) ([Eris CLI docs](https://docs.sibylline.group/eris/)),
and coding agents can also connect directly to the hosted tools and skills over
MCP at [mcp.sibylline.group/mcp](https://mcp.sibylline.group/mcp).

| Commands | What they do |
|---|---|
| [`eris yak`](docs/YAK.md), `eris login\|logout\|whoami\|org\|tokens\|slack\|events` | File an observation about the tooling itself, sign in, and manage org members, Linear/GitHub connections, webhooks, billing, tokens, Slack ask links, and archived events |
| [`eris doctor`](docs/DOCTOR.md) | Local checkup over Claude usage, quota burn, prompts and agent setup (no account or Linear required), plus signed-in org/repo checks |
| [`eris checks`](docs/CHECKS.md) | See which checks run, what they catch and what gets fixed, and report your own check's verdict |
| [`eris settings`](docs/SETTINGS.md) | Read and change your own notification channels (push, Slack, email) |
| [`eris advisor`](docs/ADVISOR.md) | Cross-harness, zero-account advisor model consultation (CLI, stdio MCP server, and one-command setup for Claude Code, OpenCode, Cursor, Codex) |
| [`eris socrates`](docs/SOCRATES.md) | Read the team's living docs and Canon, score and submit decisions for review, resolve review Epics, and [export them as review criteria](docs/SOCRATES-REVIEW.md) |
| [`eris doctrine`](docs/DOCTRINE.md), [`eris gate`](docs/GATE.md), [`eris surface`](docs/GATE.md#surface), [`eris gates init`](docs/GATES.md) | The org's review policy, gate receipts, per-surface kill switches, and the CI check that requires them |
| [`eris loop`](docs/LOOP.md) | Run an issue as a managed Rex or background Claude Code session that holds the issue's claim |
| [`eris ask`](docs/ASK.md) | Put a question to the operator and wait for the answer |
| [`eris mandate`](docs/MANDATE.md) | Request, delegate, spend, inspect, list and revoke a signed, bounded permission |
| [`eris bus`](docs/BUS.md) | Subscribe an agent session to tracker, pull request and alert events, and message other sessions |
| [`eris demeter`](docs/DEMETER.md) | Start, list, attach to, cancel and trigger cloud agent runs |
| [`eris workbench`](docs/WORKBENCH.md), `eris acp` | Run Eris agents (`eris-loop`, `eris-tpm`, `eris-review`) in Linear Workbench: the doctrine picks the model and profile, and the live plan streams to Workbench |
| [`eris tpm audit`](docs/TPM.md) | Read-only hygiene audit of Linear initiatives, projects, Socrates capture, and repository review setup |
| [`eris org-skills install`](docs/ORG-SKILLS.md) | Install your org's skills repo for your coding agents |
| [`eris skills`](docs/SKILLS.md), `eris docs`, [`eris completion`](docs/COMPLETION.md), [`eris update`](docs/UPDATE.md) | Install bundled agent skills, lint skill trees, print the machine-readable verb reference (`eris docs --json`), emit shell completions, and inspect version/update commands |

`eris login` signs in to a hosted service; each command's doc says what works
offline and what needs a sign-in.

## Install

eris is published to npm as `@sibylline-labs/eris` and runs on Bun, which must be on
PATH. npm is the only install path:

```bash
npx @sibylline-labs/eris@latest --help      # run the latest release, no install
bunx @sibylline-labs/eris@latest --help     # the same, through bun
bun add -g @sibylline-labs/eris@latest      # install `eris` globally
```

### From source

You need Bun (the version in `.bun-version`) and git.

```bash
git clone https://github.com/sibylline-labs/eris && cd eris
bun install --frozen-lockfile
./eris --help
```

Put the checkout on your `PATH` to run it as `eris`. To build a standalone binary,
run `bun scripts/build.ts`; it writes `dist/eris-<os>-<arch>`, which runs without Bun.

### Version and updates

```bash
eris --version                      # eris v0.3.0 (sibylline-labs/eris)
eris update                         # prints the npx / bunx / bun add -g commands for the latest release
```

`eris update` changes nothing: the package manager that installed eris updates it.
[docs/UPDATE.md](docs/UPDATE.md) has the details.

## Quickstart

Start locally — no account or sign-in required:

```bash
eris --help                         # the commands this build composes
eris --version                      # build version and release repository
eris doctor --usage                 # offline checkup of local Claude usage and setup
eris advisor setup                  # wire a cross-harness advisor MCP server (no Eris login required)
eris docs --json                    # machine-readable verb and flag reference (eris-docs/1)
source <(eris completion zsh)       # or bash; see docs/COMPLETION.md
```

### Sign in and file a yak

Sign in once with a device code. `eris login` shows a code to approve in the
browser, writes the token to `~/.eris/yaks.json` (mode `0600`), and pulls your
org's doctrine policy tree:

```bash
eris login
eris whoami                         # verify which org this directory acts as
```

For a new org, `eris --help` shows the first-run setup order (`eris org
connect-linear`, `eris org connect-github`, `eris doctrine settings`, `eris
socrates settings`, `eris org webhooks logfire`).

`eris login` signs in to `https://api.sibylline.group`. For another endpoint, pass
`--url`, or configure it with environment variables:

```bash
export ERIS_YAKS_URL=https://yaks.example.com     # your Yaks endpoint
export ERIS_YAKS_TOKEN=<bearer token>
```

Signed in to more than one org? Each `eris login` to another org is added
beside the first, a repo picks its org with `repo: {org: <org id>}` in its
`eris.yaml` (or `ERIS_ORG`), and `eris whoami` shows which org the current
directory acts as ([docs/YAK.md](docs/YAK.md#more-than-one-org-repoorg-and-eris-whoami)).

Or, for a self-hosted endpoint without device login, mint a bearer into
`~/.eris/yaks.json` from a checkout. The script prints the entry your endpoint's
operator needs to register:

```bash
bun plugins/yak/yak-setup.ts --url https://yaks.example.com
```

Then file reports:

```bash
eris yak issue   --summary "completion fails on Alpine" --body "busybox sh lacks compgen"
eris yak suggest --summary "a --dry-run for completion" --body-file notes.md
eris yak fatal   --summary "eris exits before any verb runs" --body-file - < log.txt
eris yak issue   --summary "…" --body "…" --repro "bun test tests/foo.test.ts" --repo acme/widgets
eris --output json yak issue --summary "…" --body "…"    # one JSON record on stdout
```

A delivered yak prints `recorded: <id>`. A missing URL or token, an
unreachable endpoint or a timeout prints a `WARN` line with its slug and still
exits 0. Only misuse (a missing `--summary`, an over-long field, an unknown
flag) exits 1. [docs/YAK.md](docs/YAK.md) has the full reference.

### Agent skill

[`skills/eris-yaks`](skills/eris-yaks/SKILL.md) is an agent skill that walks a coding agent
through setting up Yaks for its user: running eris, the browser steps to connect Linear and
create a token, a test yak, and the global instructions block that teaches later sessions to file.
[`skills/yak-filing`](skills/yak-filing/SKILL.md) fires when an agent's tooling fights back, so it files
without a prompt. Install both globally with `-g` using the [skills](https://github.com/vercel-labs/skills)
CLI; without it the skills CLI installs at project scope and writes `.agents/`, `.claude/skills/` and
`skills-lock.json` into the repository you run it from, so filing works in that repo only:

```bash
npx skills add sibylline-labs/eris -g --skill eris-yaks
npx skills add sibylline-labs/eris -g --skill yak-filing
```

With eris installed, `eris skills install eris-yaks yak-filing` writes the same files without npm
([docs/SKILLS.md](docs/SKILLS.md)).

Socrates has four skills. [`skills/eris-socrates`](skills/eris-socrates/SKILL.md) gets a coding agent
signed in; [`skills/socrates-consult`](skills/socrates-consult/SKILL.md) reads the living docs and Canon
before the agent plans or decides; [`skills/socrates-capture`](skills/socrates-capture/SKILL.md) offers to
file what a session decided when the stint ends; [`skills/socrates-resolve`](skills/socrates-resolve/SKILL.md)
applies a closed review Epic, reading each entry's comments first. Install them globally with `-g`; without it the skills
CLI installs at project scope and writes `.agents/`, `.claude/skills/` and `skills-lock.json` into the
repository you run it from:

```bash
npx skills add sibylline-labs/eris -g --skill eris-socrates
npx skills add sibylline-labs/eris -g --skill socrates-consult
npx skills add sibylline-labs/eris -g --skill socrates-capture
npx skills add sibylline-labs/eris -g --skill socrates-resolve
```

With eris installed, `eris skills install eris-socrates socrates-consult socrates-capture socrates-resolve` writes the
same files without npm.

[`skills/eris-bus`](skills/eris-bus/SKILL.md) teaches coding agents how to arm `eris bus` quietly,
filter noisy tracker and CI chatter at the daemon, re-arm a noisy session cleanly, and manage the
local bus daemon and channels. Install it globally with `-g`:

```bash
npx skills add sibylline-labs/eris -g --skill eris-bus
```

[`skills/eris-doctor`](skills/eris-doctor/SKILL.md) audits recent Claude Code and Claude Desktop usage locally (no account and no Linear required), spots what is burning quota or causing retry loops, rewrites high-burn prompts, and installs tailored `CLAUDE.md` and local session-guard hooks with user confirmation:

```bash
npx skills add sibylline-labs/eris -g --skill eris-doctor
```

With eris installed, `eris skills install eris-bus` or `eris skills install eris-doctor` (or bare `eris skills install` for all 8 bundled
skills) writes the same files without npm. `eris docs --json` prints every verb with its flags and summary, for an agent
that needs the reference ([docs/SKILLS.md](docs/SKILLS.md)).

### Hosted MCP

Coding agents that support streamable HTTP MCP (Claude Code, OpenCode, VS Code,
Linear) can also connect directly to the hosted MCP server at
`https://mcp.sibylline.group/mcp` (OAuth 2.1 with browser consent) to use
hosted tools and skills alongside or without local CLI setup. Linear, and Claude
Code on the web or mobile, should use `https://mcp.sibylline.group/org/mcp`
instead: it signs in when you add it.

## Writing a plugin

A plugin is registry rows plus lazily loaded handlers, written against the SDK
in `src/cli/plugin.ts`. Start with [docs/dev/PLUGINS.md](docs/dev/PLUGINS.md)
and copy the worked example in [`examples/plugins/widgets/`](examples/plugins/widgets).
A build's plugin list is `plugins/index.ts`.

To ship your own binary with plugins of your own, write a distribution: depend
on this repository, import `eris/sdk`, compose, and build with `build()`
([docs/dev/PLUGINS.md#distributions](docs/dev/PLUGINS.md#distributions); the
worked example is [`examples/distribution/`](examples/distribution)).

## The Yaks wire contract

[`packages/yak-contract`](packages/yak-contract) is `@sibylline-labs/yak-contract`:
the Yaks submission contract v2 as Effect Schemas, their TypeScript
types, and the JSON Schema they emit (`schema/yak-v2.schema.json`) for
consumers in other languages. A repository that depends on this one (a git
dependency pinned to a merge commit on `main`) imports the TypeScript contract
as `eris/yak-contract`. The `eris yak` client in this build imports it and
posts contract v2 submissions.

The client's outbound secret scanner and redaction pass live in
[`packages/outbound-scan`](packages/outbound-scan) (exported as
`eris/outbound-scan`), and [`packages/outbound-scan/src/redact.ts`](packages/outbound-scan/src/redact.ts) is
also exported standalone as `eris/yak-redact` (`redact`, `redactDeep`), so a
server that redacts a submission before it commits runs the same rules. The
redaction module imports nothing.

The event bus wire contract, [`packages/bus-contract`](packages/bus-contract),
is exported as `eris/bus-contract` (Effect Schemas for `bus-envelope@1`,
`bus-wire@3`, `bus-channel@1`, subject globs, and the credential-prefix screen).

## Socrates doc surgery

[`packages/socrates-core`](packages/socrates-core), exported as `eris/socrates-core`, writes a
Socrates living doc in Linear through a client the caller injects. Linear takes a document body
only whole, so a write fetches the doc, splices it locally (append or supersede an entry, replace
a section, replace one decision-register row, patch prose that occurs once), checks the live body
has not changed, writes the full body and fetches it again to verify. A frozen doc, a truncated
fetch, a splice that would drop an entry or a register row, and a title Linear would autolink all
refuse with a typed reason before anything is written. How an entry is identified is a function
the caller passes.

## Doctrine

`eris doctrine` reads a doctrine file: named postures (a prototype, business as usual, a lock-in),
one of them active, each with an optional `policy:` block that sets which review gates run, who
signs off which kind of change, and what evidence each user-impact class owes. No posture can lower
the U2/U3 floor. `check`, `gates`, `schema` and `effect` are offline; `pull` fetches the org's
hosted policy on the `eris login` bearer and `path` names the file it wrote.

```sh
eris doctrine check --file doctrine.md      # validate every posture; one line each
eris doctrine gates --file doctrine.md      # the active posture's effective gate map
eris doctrine schema                        # the contract as JSON Schema, with each knob explained
eris doctrine effect < change.json          # one plain-English sentence per changed knob
eris doctrine pull                          # fetch the org's hosted policy to ~/.eris/doctrine/<orgId>/
eris doctrine check --file "$(eris doctrine path)"   # check the pulled doctrine
```

The contract is [`packages/gates-contract`](packages/gates-contract), exported as
`eris/gates-contract`; [docs/DOCTRINE.md](docs/DOCTRINE.md) is the reference.

## Loops

`eris loop` runs the org's loops, runbooks kept in its hosted policy, inside dedicated Rex
windows (or as background Claude Code sessions) on tracker issues. Each session holds its
issue's claim until it hands back; every claim, comment and state move is a request to the
gateway on the `eris login` bearer.

```sh
eris loop list                                              # the loops the org's policy carries
eris loop launch one-shot ABC-123 --cwd "$PWD" --model sonnet   # claim the issue and start the loop
eris loop open ABC-123                                      # focus the loop's Rex window (alias: attach)
eris loop status ABC-123                                    # the session's state, claim and newest message
eris loop hand-back ABC-123 --claim <id> < result.md        # release the claim with the hand-back
eris loop reap --dry-run                                    # what a tidy-up would stop, release and remove
```

[docs/LOOP.md](docs/LOOP.md) is the reference.

## Documentation

- [docs/README.md](docs/README.md) indexes the in-repo references: the architecture,
  the output contract every command follows, every error slug, every verb reference, and the
  developer guides.
- [docs.sibylline.group](https://docs.sibylline.group) ([Eris CLI](https://docs.sibylline.group/eris/))
  hosts the full public documentation portal, product walkthroughs, and API references.
- [mcp.sibylline.group/mcp](https://mcp.sibylline.group/mcp) is the hosted MCP endpoint for
  connecting coding agents directly to hosted tools and skills.

## Contributing and security

We do not accept outside contributions; see [CONTRIBUTING.md](CONTRIBUTING.md).
Report vulnerabilities privately as described in [SECURITY.md](SECURITY.md).

## Licence

Apache License, Version 2.0. See [LICENSE](LICENSE) and [NOTICE](NOTICE).
