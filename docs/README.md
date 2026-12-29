# Eris documentation

Start with the [repo README](../README.md) for install and quickstart; come here for the deep
references. For hosted guides, API references, and platform-wide walkthroughs, see
[docs.sibylline.group](https://docs.sibylline.group) ([Eris CLI docs](https://docs.sibylline.group/eris/)).
To connect a coding agent directly to the hosted tools and skills over MCP, point your client at
[mcp.sibylline.group/mcp](https://mcp.sibylline.group/mcp).

## Start here

| Doc | What it covers |
|-----|----------------|
| [ARCHITECTURE.md](ARCHITECTURE.md) | The current-state map: the shim, the router and registry, plugin composition, and the constraints every change must survive |
| [OUTPUT-CONTRACT.md](OUTPUT-CONTRACT.md) | What eris guarantees to a **program**: the stdout/stderr split, exit codes, `--output text\|json`, the machine surfaces and their shapes, and the parseable failure block |
| [ERRORS.md](ERRORS.md) | Every error slug eris raises, with its fix |

## Command references

| Doc | Commands | One-liner |
|-----|----------|-----------|
| [YAK.md](YAK.md) | `eris yak …`, `eris login`, `eris logout`, `eris whoami`, `eris tokens`, `eris org members\|connect-linear\|github\|connect-github\|disconnect-github\|billing\|webhooks\|delete`, `eris slack link\|unlink`, `eris events list\|parked` | Land durable, deduplicated observations with a Yaks endpoint, and manage sign-in, org connections, webhooks, tokens, Slack ask links, and archived events |
| [SOCRATES.md](SOCRATES.md) | `eris socrates consult\|classify\|submit\|status\|resolve\|discover\|evidence\|policy\|export-review\|enrol\|settings` | Read living docs and Canon, score and submit decision candidates, manage enrolled Linear projects and settings, and resolve review Epics |
| [SOCRATES-REVIEW.md](SOCRATES-REVIEW.md) | `eris socrates export-review` | Compile Canon and Load-Bearing Decisions into deterministic PR review criteria (`REVIEW.md` or Linear Review Criteria) |
| [CONFIG.md](CONFIG.md) | `eris.config.ts` | The repo's typed manifest: what it holds, and what eris refuses to read |
| [DOCTOR.md](DOCTOR.md) | `eris doctor` | Offline checkup over local Claude usage, quota burn, agent setup, and any signed-in org or `eris.yaml` repo |
| [CHECKS.md](CHECKS.md) | `eris checks report\|stats` | Report a check's verdict, and see runs, failures, top findings and catches |
| [SETTINGS.md](SETTINGS.md) | `eris settings notifications` | Read and change which channels (push, Slack, email) notify you |
| [ADVISOR.md](ADVISOR.md) | `eris advisor ask\|mcp\|status\|set\|on\|off\|setup\|uninstall` | Cross-harness, zero-Eris-auth advisor model consultation (CLI + stdio MCP server + harness setup) |
| [DOCTRINE.md](DOCTRINE.md) | `eris doctrine check\|schema\|gates\|effect\|set\|pull\|push\|settings\|history\|path` | Validate doctrine postures, inspect JSON Schema and effective gate maps, diff policy effects, and sync hosted org policy bundles |
| [GATE.md](GATE.md) | `eris gate record\|skip\|check\|monotone\|schema\|remediate\|linear-review\|ci`, `eris surface lock\|unlock\|digest` | Record a gate receipt on an issue, skip a gate on a grant, and check that every gate a change owes passes |
| [LOOP.md](LOOP.md) | `eris loop list\|resolve\|launch\|open\|attach\|status\|resume\|stop\|reap\|hand-back` | Run the org's loops as managed Rex or background Claude Code sessions that hold an issue's claim until their hand-back |
| [GATES.md](GATES.md) | `eris gates init` | Scaffold the one required Gates CI check in a repo |
| [ASK.md](ASK.md) | `eris ask`, `eris ask wait\|list\|withdraw\|stats` | Ask the operator a tracked question and wait for the answer |
| [MANDATE.md](MANDATE.md) | `eris mandate use\|request\|mint\|revoke\|inspect\|list` | Request, delegate, spend, read and end a signed, bounded permission |
| [BUS.md](BUS.md) | `eris bus run\|status\|subscribe\|unwatch\|ack\|pending\|pull\|machines\|recent\|unsubscribe\|lease\|send\|duck\|roster\|bind\|register\|pause\|resume\|channel` | Deliver tracker, pull request and alert events to agent sessions, and message between them |
| [DEMETER.md](DEMETER.md) | `eris demeter connect-github\|templates\|triggers\|connectors\|run\|runs\|get\|cancel\|attach` | Cloud agent runs, what triggers them and the repositories they may use |
| [WORKBENCH.md](WORKBENCH.md) | `eris workbench setup\|status\|uninstall\|doctor`, `eris acp loop\|tpm\|review` | Register and run Eris agents (`eris-loop`, `eris-tpm`, `eris-review`) in Linear Workbench over ACP |
| [ORG-SKILLS.md](ORG-SKILLS.md) | `eris org-skills install` | Install the org's skills repo for Claude Code and OpenCode |
| [COMPLETION.md](COMPLETION.md) | `eris completion bash\|zsh` | Shell tab completion: install and the derived command tree |
| [SKILLS.md](SKILLS.md) | `eris skills install`, `eris skills lint`, `eris docs` | Install the agent skills this build publishes; check skills against their kind's contract; print the verb reference (`--json` for agents) |
| [TPM.md](TPM.md) | `eris tpm audit` | A read-only hygiene audit of initiatives, projects, Socrates capture and review setup |
| [UPDATE.md](UPDATE.md) | `eris --version`, `eris update` | Which build this is, and updating `@sibylline-labs/eris` (or replacing a compiled distribution binary) |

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
