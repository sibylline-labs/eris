# Eris documentation

Start with the [repo README](../README.md) for install and quickstart; come here for the deep references.

## Start here

| Doc | What it covers |
|-----|----------------|
| [ARCHITECTURE.md](ARCHITECTURE.md) | The current-state map: the shim, the router and registry, plugin composition, and the constraints every change must survive |
| [OUTPUT-CONTRACT.md](OUTPUT-CONTRACT.md) | What eris guarantees to a **program**: the stdout/stderr split, exit codes, `--output text\|json`, the machine surfaces and their shapes, and the parseable failure block |
| [ERRORS.md](ERRORS.md) | Every error slug eris raises, with its fix |

## Command references

| Doc | Commands | One-liner |
|-----|----------|-----------|
| [YAK.md](YAK.md) | `eris yak …`, `eris login`, `eris logout`, `eris whoami`, `eris tokens`, `eris org members`, `eris org connect-linear`, `eris org delete` | Land a durable, deduplicated observation with a Yaks endpoint |
| [DOCTOR.md](DOCTOR.md) | `eris doctor` | Offline checkup over local Claude usage, quota burn, agent setup, and any signed-in org or `eris.yaml` repo |
| [DOCTRINE.md](DOCTRINE.md) | `eris doctrine check\|schema\|gates\|effect` | Validate a doctrine file's postures, print the policy contract as JSON Schema, the active gate map, and a change as sentences |
| [GATE.md](GATE.md) | `eris gate record\|skip\|check\|monotone\|schema\|remediate\|linear-review\|ci`, `eris surface lock\|unlock\|digest` | Record a gate receipt on an issue, skip a gate on a grant, and check that every gate a change owes passes |
| [LOOP.md](LOOP.md) | `eris loop list\|resolve\|launch\|status\|resume\|stop\|reap\|hand-back` | Run the org's loops as background Claude Code sessions that hold an issue's claim until their hand-back |
| [GATES.md](GATES.md) | `eris gates init` | Scaffold the one required Gates CI check in a repo |
| [ASK.md](ASK.md) | `eris ask`, `eris ask wait\|list\|withdraw\|stats` | Ask the operator a tracked question and wait for the answer |
| [MANDATE.md](MANDATE.md) | `eris mandate use\|request\|mint\|revoke\|inspect` | Request, delegate, spend, read and end a signed, bounded permission |
| [BUS.md](BUS.md) | `eris bus run\|status\|subscribe\|unwatch\|ack\|pending\|pull\|unsubscribe\|lease\|send\|duck\|roster\|bind\|register\|channel` | Deliver tracker, pull request and alert events to agent sessions, and message between them |
| [DEMETER.md](DEMETER.md) | `eris demeter connect-github\|templates\|triggers\|run\|runs\|cancel\|attach` | Cloud agent runs, what triggers them and the repositories they may use |
| [ORG-SKILLS.md](ORG-SKILLS.md) | `eris org-skills install` | Install the org's skills repo for Claude Code and OpenCode |
| [COMPLETION.md](COMPLETION.md) | `eris completion bash\|zsh` | Shell tab completion: install and the derived command tree |
| [SKILLS.md](SKILLS.md) | `eris skills install`, `eris skills lint`, `eris docs` | Install the agent skills this build publishes; check skills against their kind's contract; print the verb reference (`--json` for agents) |
| [TPM.md](TPM.md) | `eris tpm audit` | A read-only hygiene audit of initiatives, projects, Socrates capture and review setup |
| [UPDATE.md](UPDATE.md) | `eris --version`, `eris update` | Which build this is, and replacing a binary with the newest release after checking it |

## Developing Eris

| Doc | What it covers |
|-----|----------------|
| [dev/DEVELOPMENT.md](dev/DEVELOPMENT.md) | Codebase layout, the shim → router → handler path, conventions |
| [dev/LAYOUT.md](dev/LAYOUT.md) | The annotated source tree |
| [dev/TESTING.md](dev/TESTING.md) | The `bun test` suite: layout, fixtures and goldens, loopback servers, writing new tests |
| [dev/ADDING-A-COMMAND.md](dev/ADDING-A-COMMAND.md) | Walkthrough: a new subcommand or command group, end to end |
| [dev/PLUGINS.md](dev/PLUGINS.md) | Writing a plugin: a verb group as rows plus handlers, composed at build time |
| [dev/GATES-CLIENT.md](dev/GATES-CLIENT.md) | The hosted gates API client: what it owns, its failure map, where tracker writes happen, the order the gate verbs move onto it |
| [dev/RELEASING.md](dev/RELEASING.md) | Cutting a release: the tag, the workflow, the assets, npm |
