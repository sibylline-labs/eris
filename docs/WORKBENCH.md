# `eris workbench` and `eris acp`

Linear Workbench runs coding agents on your machine through the Linear coding worker. `eris workbench setup`
registers three Eris agents with that worker, so Workbench offers them in its agent picker:

| Agent | Runs | What it is for |
|---|---|---|
| `eris-loop` | `eris acp loop` | Work one issue to a pull request, with the doctrine choosing the model and the work profile |
| `eris-tpm` | `eris acp tpm` | Coordinate a project's work from a folder |
| `eris-review` | `eris acp review` | Review a pull request without changing it |

Each agent runs its sessions on [OpenCode](https://opencode.ai) (`opencode acp`), which must be installed and
signed in. No eris login is needed: signed out, the agents read the repository's own `doctrine.md`, or the
built-in defaults, and record no gate receipts.

## `eris workbench setup`

```bash
eris workbench setup [--targets tpm,loop,review] [--workspace-root <dir>] [--yes]
```

Registers each agent as a custom ACP target: `/targets/eris-<role>` in the worker's settings, whose command
is the absolute path of the eris you ran, `acp <role>`. It writes through the worker's own CLI
(`linear-local-coding-worker settings set ... --confirmed`) and changes no other agent. Run it again after
moving eris: an agent whose command changed reads `updated`, one that already matches reads `unchanged`, and
a run with nothing to change writes nothing.

It asks once before it writes, at a terminal; anywhere else pass `--yes`. The worker's CLI keeps a custom
agent to `backend`, `executable`, `args` and `allowUntrustedRefs`, so setup keeps `allowUntrustedRefs` and
warns about any other key it would drop (an `env` added by hand, say).

`--workspace-root <dir>` also adds the folder to the worker's `/locations/folders`, so a session can open in
a folder holding several repositories (`eris-tpm`'s usual place). Uninstall leaves the folder.

stdout is one line per agent, `<added|updated|unchanged>\t<name>` (and `<added|unchanged>\t<dir>` for the
folder). JSON: `{ targets: [{ name, state, command }], folder?: { path, state } }`.

## `eris workbench status`, `uninstall`, `doctor`

- `status`: the worker (path, build, running or stopped), the runtime, and each agent as `registered`,
  `stale` (registered with another eris command) or `absent`. Reads only: it starts nothing.
- `uninstall [--targets ...]`: `settings unset /targets/eris-<role>` for each agent named; prints
  `<removed|absent>\t<name>`.
- `doctor`: the same facts plus each registered agent's handshake (the worker starts it and reports
  whether it answers) and whether the doctrine for this directory reads. Prints `ok` or `FAIL` per check,
  with a `fix:` line under each failure, and exits 1 when any check fails.

All three take `--output json`.

## What a session does

`eris acp loop` sits between the worker and OpenCode, passing every frame through, with four changes:

- **`Auto (Doctrine)`** is the model list's first entry and the default. It picks the model and effort from
  the posture's `policy.routing` (`docs/DOCTRINE.md`), else the runtime's own default. The label is fixed,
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
  asks the agent to call `linear`'s `submit_diff_evidence` (or, where that server has no such tool, to put
  the evidence in the pull request's description) and `linear_workbench`'s `monitor_pull_request`, naming
  each tool only when the session has its server.

The doctrine is the first of `--doctrine <file>`, the org's pulled tree (`eris doctrine pull`, read as
pulled, never fetched), `doctrine.md` at the repository root, then the built-in `spine` and `deep`. It is
read again for every prompt. One that does not read fails that prompt with `acp-doctrine-invalid` and
leaves the session open, so fixing the file is enough.

`--trace <file>` appends every frame, with credentials removed (`AcpSanitizer`), to a file only you can read.

stdout carries ACP frames only. The verb exits 0 when the worker closes its stdin. It exits 3 with
`acp-runtime-missing`, `acp-doctrine-invalid` (a `--doctrine` that does not read), `acp-trace-unwritable` or
`acp-runtime-exited` (OpenCode stopped first; every open request is answered with that error).
