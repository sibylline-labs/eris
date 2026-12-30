# CLAUDE.md

eris is a TypeScript CLI run under bun. A POSIX `sh` shim (`eris`) execs the router
(`src/main.ts`), which routes every command line. Core supplies the registry, argv parsing, the
output contract and shell completion; verb groups are plugins composed at build time
(`plugins/index.ts`). This build's plugins are yak
(which also holds `eris login` and `eris logout`), socrates, doctor, advisor, doctrine, org-skills, gates, gate, loop, ask,
mandate, bus, demeter, acp, workbench, tpm, settings and checks. `packages/` holds the workspace packages other repositories import, the wire
contracts among them.

## Commands

```bash
bun install --frozen-lockfile        # deps (needed in a fresh clone or worktree)
bunx tsc --noEmit                    # typecheck
bun test ./tests                     # the suite
ast-grep scan                        # rules/ over the source, error severity
ast-grep test --skip-snapshot-tests  # the rules' own cases, rule-tests/
bunx pragma lint . --strict          # the architecture rules in pragma.ts
shellcheck -s sh -S warning eris
bun scripts/build.ts                 # compiled binary -> dist/eris-<os>-<arch>
ERIS_BIN=dist/eris-<os>-<arch> bun test ./tests   # the same suite against the binary
bun scripts/scrub-check.ts --history # no private references in the tree or any reachable commit
```

Every one of these is a PR gate: `.github/workflows/ci.yml` runs them all, and CI is the
authority when this list and the workflow disagree. The suite needs `npm`, `zsh`, `git` and `script`
on PATH (`tests/required-tools.txt`).

## Rules that bite

- **The output contract binds every command** (`docs/OUTPUT-CONTRACT.md`). stdout is payload
  only; every diagnostic goes to stderr; `--output json` is global, and a verb without a JSON
  rendering refuses it. Never add a per-command output-format flag.
- **Failures are slugged.** A failure writes the `ERROR`/`slug: `/`fix: `/`docs: ` block from
  `ts/lib/eris-fail.ts` to stderr. The block is machine-parsed, so its grammar does not change.
  Every slug needs a `### <slug>` heading in `docs/ERRORS.md`; `tests/errors-doc.test.ts`
  enforces it.
- **The registry names every verb.** A handler reads its flags and operands from its row through
  the parser (`readVerbArgs` in core, `readArgs` from the SDK in a plugin), never from argv by
  hand. The `adhoc-argv-parse` rule holds this.
- **A plugin imports core only through the SDK**, `src/cli/plugin.ts`, or from handler code its
  Hera-loading half, `src/cli/gateway.ts`. Its manifest
  (`index.ts`) is data plus lazy handler thunks, because it loads on every command line,
  completion included. The `plugin-imports-sdk-only` and `plugin-manifest-lazy-handlers` rules
  hold this.
- **Read an env var by a computed name only through `readEnv`.** `env[name]` resolves
  `__proto__` and `constructor` to inherited values. The `env-read-own-property` rule holds this.
- **HTTP goes through `HeraHttp`, and shapes are `effect/Schema`.** The
  `no-raw-fetch-outside-hera` and `no-zod-imports` rules hold this. Neither Hera nor Effect loads
  before a handler runs (`tests/startup-budget.test.ts`).
- **The shell surface is frozen.** New logic goes to TypeScript, never into the shim. `tests/source-is-text.test.ts` ratchets that surface down-only against
  `tests/fixtures/ratchet-baseline.json`: growth fails, and a shrink fails until you lower the
  baseline in the same change.
- **Never background a process to draw UI, and never fan out unbounded.** An orphan holding a
  capture pipe hangs the reader forever. Subprocesses go through `src/runtime/process.ts` with a
  deadline.
- **Every bun eris launches carries `--no-env-file --config=/dev/null`**, so a directory's `.env`
  and `bunfig.toml` never load into eris.
- **This tree is public.** `bun scripts/scrub-check.ts` fails on a private organisation
  reference, internal host, secret-store path, personal email, tracker, register or review
  label, a section of a document this repo does not hold, a commit SHA this repo cannot
  resolve, or a token-shaped literal. Its rules are generic; a maintainer's private names go in
  a denylist file kept outside the repo (`--denylist <file>`). A test fixture that needs a
  token-shaped value assembles it at runtime (`"ghp" + "_…"`), so no literal trips a secret
  scanner.
- **A mandate handle is a bearer.** It is read, sent and printed only in the files the `mandate-*` rules
  name; everywhere else it is `Redacted`.
- **Tests never touch the machine's bus.** A bus test runs its daemon under its own `HOME` or
  `ERIS_BUS_DIR`; `tests/helpers/blackbox.ts` strips the caller's.
- **Tests sit at seams and pass the value gate**: each test's leading comment names the failure
  that turns it red and where that failure is observed. Loopback HTTP comes from a real
  `Bun.serve` in the test, never a PATH `curl` fake for code that calls `fetch()`. Scratch
  probes go in the gitignored `data/scratch/`, never `/tmp`.

## Where the depth lives

Read the file for the area you are touching before you change it:

| Topic | File |
|---|---|
| Current-state map | `docs/ARCHITECTURE.md` |
| Annotated source tree | `docs/dev/LAYOUT.md` |
| Setup, the request path, conventions | `docs/dev/DEVELOPMENT.md` |
| The suite, fixtures, the binary oracle | `docs/dev/TESTING.md` |
| Adding a command | `docs/dev/ADDING-A-COMMAND.md` |
| Writing a plugin | `docs/dev/PLUGINS.md` |
| Cutting a release, the tap | `docs/dev/RELEASING.md` |
| Output contract | `docs/OUTPUT-CONTRACT.md` |
| Error slugs | `docs/ERRORS.md` |
| `eris yak` | `docs/YAK.md` |
| `eris ask`, `mandate`, `bus`, `demeter` | `docs/ASK.md`, `docs/MANDATE.md`, `docs/BUS.md`, `docs/DEMETER.md` |
| `eris workbench`, `eris acp` | `docs/WORKBENCH.md` |
| `eris tpm audit` | `docs/TPM.md` |
| `eris settings notifications` | `docs/SETTINGS.md` |
| `eris checks`, check-run telemetry | `docs/CHECKS.md` |
| `eris gates init`, `eris org-skills` | `docs/GATES.md`, `docs/ORG-SKILLS.md` |
| `eris --version`, `eris update` | `docs/UPDATE.md` |
