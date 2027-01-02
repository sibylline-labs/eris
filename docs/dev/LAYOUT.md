# Source Layout

The annotated tree of the eris repo. Read the part for the area you are editing.

## Project Structure

```
eris                    # POSIX sh shim: unsets BUN_CONFIG_VERBOSE_FETCH, execs bun src/main.ts
bin/eris.ts             # the package's `eris` command (package.json `bin`, for an npm or bun install): an
                        #   `env -S bun --no-env-file --config=/dev/null` shebang, refuses BUN_CONFIG_VERBOSE_FETCH
                        #   (eris-verbose-fetch-set), then runs src/main.ts's runProgram; tests/bin.test.ts
eris.config.ts          # how eris and the harness run this repo (conventions, ci.local gates, ratchets)
pragma.ts               # the architecture rules `pragma lint --strict` holds
REVIEW.md               # what a pull request review checks
package.json            # @sibylline-labs/eris: `bin`, `exports`, and `files`, the allow-list of what the npm
                        #   tarball holds (tests/package.test.ts reads `npm pack --dry-run`)
src/                    # The TS program the shim and the bin run
├── main.ts             #   the entry: composes core with the build's plugins (defaultCli), HANDLERS, main, runProgram
├── sdk.ts              #   `eris/sdk`, the one module through which another repository reaches core (package.json exports):
│                       #   the plugin SDK, composition, runProgram, the runtime, build()
├── build.ts            #   build(): compiles a distribution's entry into one binary (eris:assets, stubs,
│                       #   the build id and release repository); scripts/build.ts calls it for this repo
├── cli/registry.ts     #   core's verbs (subs, flags, impl, json); the derivations
│                       #   (router table, json allow-list) every plane reads
├── cli/compose.ts      #   core rows + plugin rows → table, allow-list, handlers, json fix text;
│                       #   collision and completion-slot refusals; the menu option; entitlement locks
├── cli/plugin.ts       #   the plugin SDK: what a plugin's manifest and handlers import
├── cli/gateway.ts      #   the SDK plus what a handler calling a hosted service needs (login bearer, httpAnswer, Hera ctx, git)
├── cli/router.ts       #   the per-verb route, from the derived table
├── cli/args.ts         #   the registry-driven argv parser, the global --output/--json pre-pass, help as JSON
├── cli/output.ts       #   the --output json allow-list and its refusal block
├── cli/failure-record.ts # the JSON record a failing command prints under --output json
├── cli/ts-verb.ts      #   runTsVerb: pre-pass → help JSON → allow-list → lock → handler; eris-deps-not-installed
├── cli/commands/       #   completion.ts + completion/ (emit.ts generates the bash/zsh script from the
│                       #   composed registry; it imports the registry only, because every shell start
│                       #   runs it; domain.ts checks a row's completion domains), usage.ts (the
│                       #   top-level usage: bare eris, -h, --help), version.ts (--version),
│                       #   update.ts (eris update: prints the npm commands), update/ (RELEASE_UPDATE,
│                       #   the in-place verb a distribution opts into: opt-in.ts the row and thunk,
│                       #   release.ts the verb, github.ts the releases API and the download,
│                       #   replace.ts the staged rename and its restore, semver.ts), docs.ts (eris docs:
│                       #   the verb reference from the composed rows), skills.ts + skills/install.ts
│                       #   + skills/lint.ts (eris skills install|lint, docs/SKILLS.md)
└── runtime/            #   logging, process (the one spawn adapter), batch (the ERIS_BATCH_* limits and the bounded fan-out), settings (~/.eris/settings.json),
                        #   env (readEnv), credentials (~/.eris/yaks.json and the url/token
                        #   resolvers every bearer client shares), home (the install root: the checkout, a distribution's own root
                        #   when its entry names one, or a compiled binary's
                        #   per-build asset home), skills (the skills an install root publishes,
                        #   and installing one where `npx skills add -g` does), skills-lint (the
                        #   skill-kind contract check, exported from the SDK)
ts/lib/eris-fail.ts     # the ERROR/slug/fix/docs failure block, and the WARN lines
plugins/index.ts        # the plugins this build compiles in, composed by src/main.ts (docs/dev/PLUGINS.md)
plugins/checks/         # `eris checks report|stats` (docs/CHECKS.md): index.ts (manifest), checks.ts (the handlers). The client every
                        #   check reports through is src/cli/check-run.ts, over the wire shapes in src/cli/checks-contract.ts
plugins/settings/       # `eris settings notifications` (docs/SETTINGS.md): index.ts (manifest), settings.ts (the GET and PUT of
                        #   /v1/doorbell/preferences on the login bearer), contract.ts (the wire shapes)
plugins/advisor/        # `eris advisor ask|mcp|status|set|on|off|setup|uninstall` (docs/ADVISOR.md, plugins/advisor/README.md):
                        #   zero-Eris-auth cross-harness advisor — index.ts (manifest), advisor.ts (handlers), backends.ts
                        #   (HTTP via HeraHttp + local CLI subscriptions), config.ts (~/.eris/advisor.json), mcp.ts (stdio MCP server),
                        #   prompt.ts, setup.ts (Claude Code, OpenCode, Cursor, Codex wiring), transcript.ts (JSONL + git diff + redaction)
plugins/doctrine/       # `eris doctrine check|schema|gates|effect|pull|path`: index.ts (the manifest, and doctrinePlugin(defaults), the
                        #   same plugin reading a distribution's doctrine and profiles files), doctrine.ts (the
                        #   handlers), pull.ts (pull and path, and freshTree, the tree the loop verbs read), org-tree.ts (the pulled tree: write, verify, swap), governed.ts (the policy that governs a verb's work: the org's tree, or the gateway's resolution); the contract is packages/gates-contract, imported by name (docs/DOCTRINE.md)
plugins/loop/           # `eris loop list|resolve|launch|capacity|status|resume|stop|reap|hand-back`: index.ts (the manifest, and loopPlugin(defaults): the org's verified
                        #   tree and the distribution seams a build supplies, and loopRows), runtime.ts (the LoopRuntime contract a
                        #   build's runtime implements), sessions.ts (a ref resolved over every runtime), handlers.ts (the dispatch and the one failure render), help.ts, deps.ts (the
                        #   endpoint, the child env and the subprocess seam), names.ts (operand normalisers), target.ts (key or
                        #   yak id), claims.ts (the claim and its ledger, primary and legacy directories), body.ts (a body from the verified tree), prompt.ts
                        #   (the header), claude.ts (the background-job runtime: ~/.claude/jobs, claude --bg, stop, agents),
                        #   transitions.ts (In Progress and Todo moves), launch.ts, host.ts, delegate.ts and pointers.ts (a launch
                        #   on another Rex host: reaching it, running it there, the pointer kept here), route.ts (the other verbs on that host, and reap --host), cloud.ts and cloud-verbs.ts (--host demeter: the start of a cloud run, and the verbs on one), capacity.ts and place.ts (loops against a machine's cap, and --host auto over every host), hand-back.ts, stop.ts, open-prs.ts (the PRs a tpm loop would leave open), resume.ts, status.ts
                        #   (a job's state, in-flight calls, newest message), reap.ts and reap-worktrees.ts (docs/LOOP.md)
plugins/gate/           # `eris gate record|skip|check|monotone|schema|remediate|linear-review|ci`: index.ts (the manifest, and gatePlugin(defaults): the ladder file and the
                        #   org's pulled tree a build supplies), gate.ts (the command line and the one failure render), record.ts
                        #   (record and skip), check.ts (the statuses and the derived rows), artifact.ts and git.ts (where an
                        #   artifact lives, read through git), floor.ts, ladder.ts, burden.ts, surfaces.ts (the floor, the door rung,
                        #   the evidence burden and the surfaces a change crosses), tier-one.ts (whether a posture may turn a review off for the change), impact.ts (the class and doors a build computes from the change), shape.ts (the lines a zero-downtime,
                        #   first-contact or deployed receipt carries), slice.ts (how many surfaces a recorded scope may cross), actor.ts (who recorded it), store.ts (the endpoint); `ci`: ci.ts (the event,
                        #   the route, the GET-only fetch), ci-verb.ts (the verb and its legs), registry.ts (.claude/surfaces.yml read
                        #   and matched), monotone.ts (the monotone leg), unlock.ts (the unlock leg), landing.ts (whether a receipt outlives a merge of the base), contained.ts (the open pull requests a merge carries), ledger.ts (lock and budget
                        #   reads off a surface's ledger) (docs/GATE.md); `eris surface lock|unlock|digest`: surface-verb.ts (the command
                        #   line), surface-lock.ts (a lock and its lift as ledger receipts), surface-digest.ts (the roll-up);
                        #   subcommands.ts (monotone, schema included by default and overridable; remediate composed through GateDefaults.subcommands) and
                        #   remediate-run.ts (one bounded round: plan, launch, record); linear-review.ts (`eris gate linear-review`,
                        #   included by default and overridable, also exported via `linearReviewHandler` on `eris/sdk`:
                        #   request a Linear Review of a PR head once, wait, record the head-bound receipt)
plugins/gates/          # `eris gates init` and the org's Gates reads: index.ts, gates.ts (the group), init.ts, init-templates.ts (the files it
                        #   writes), replace.ts, reads.ts (recent, attestations, show, usage, retention, archive, linear-teams,
                        #   linear-projects over the gates client; docs/GATES.md)
plugins/acp/            # `eris acp <loop|tpm|review>` (docs/WORKBENCH.md): index.ts (acpPlugin(defaults): the pulled tree,
                        #   known checkouts), acp.ts (the verb), proxy.ts (the session between worker and runtime), context.ts
                        #   (doctrine, surfaces, sign-in), routing.ts (Auto, operator text, model matching), stages.ts (the
                        #   live plan; stage, door and quiet lines), brief.ts, tpm.ts (workspace, initiatives, per-child words,
                        #   child reports), stall.ts (children owed a report, the stall check), doors.ts (door forms and door-signoff), pull-request.ts (the PR under
                        #   review and its door), review.ts (findings, risk, the posted review and its receipt),
                        #   linear-extension.ts (riskScore, onBehalfOf), runtime.ts (opencode, the Claude Code adapter), checks.ts (for workbench); contract.ts (frames,
                        #   sessions, Workbench form subset, door sign-off), sanitizer.ts (AcpSanitizer), fakes.ts
plugins/ask/            # `eris ask`: index.ts (askPlugin(defaults): the asker and the pulled doctrine a build supplies),
                        #   ask.ts (the verbs), contract.ts (ask@1 and its failures), gateway.ts (HTTP), service.ts,
                        #   adapter.ts (docs/ASK.md)
plugins/mandate/        # `eris mandate`: mandate.ts (the group and `use`), issue.ts (request, mint, revoke), inspect.ts,
                        #   list.ts (list, tree), admin.ts (status, signers, break-glass, requests, passkeys),
                        #   policy.ts (policy get|set and passkey widening handoff), handle.ts (the one reader of a handle),
                        #   handoff.ts (the one print of a bearer), gateway.ts (HTTP), contract.ts (refusals),
                        #   wire.ts (the vendored service contract), client.ts (what `mandateClient()` in `eris/sdk` loads) (docs/MANDATE.md)
plugins/bus/            # `eris bus`: bus.ts (the group), verb-<name>.ts (one per verb), daemon.ts (`eris bus run`), hub.ts
                        #   (the gateway socket), store.ts (bus.sqlite), local-wire.ts (the bus.sock protocol), singleton.ts (one daemon per org),
                        #   session-sync.ts (a session's hub mirror and its handoff between machines), direct.ts (a lease with no daemon) (docs/BUS.md)
plugins/demeter/        # `eris demeter`: demeter.ts (the verbs), call.ts (the shape each verb takes), run-start.ts (what a start may carry, shared with `loop launch`), connectors.ts (`demeter connectors`),
                        #   connector-args.ts (what create and update share), connector-edit.ts and trigger-edit.ts (`update`, in place), edit.ts (the
                        #   change an edit states before it sends), secret.ts (a connector's secret, from stdin or a hidden prompt), contract.ts,
                        #   gateway.ts, labels.ts (label names to ids), opencode.ts (attach) (docs/DEMETER.md)
plugins/workbench/      # `eris workbench setup|status|uninstall|doctor` (docs/WORKBENCH.md): workbench.ts (the verbs),
                        #   worker.ts (the Linear coding worker's CLI and settings file)
plugins/org-skills/     # `eris org-skills install`: org-skills.ts, checkout.ts (the skills repo through your git), wire.ts
                        #   (the links), binding.ts (which org a home is linked to), exclude.ts (docs/ORG-SKILLS.md)
plugins/tpm/            # `eris tpm audit` (docs/TPM.md): index.ts (the manifest), audit.ts (the verb: scope, legs, exit,
                        #   rendering), contract.ts (the snapshot, finding and report Schemas, the check catalogue and
                        #   the exit rule), engine.ts (`auditTpm`: every family over one snapshot), containers.ts
                        #   (container and pulse checks), socrates.ts, review.ts, execution.ts and starvation.ts (the
                        #   other families), shared.ts (the finding builder and thresholds), olympus.ts (the signed-in
                        #   /v1/linear and /v1/socrates reads), local.ts (repos, gh PRs, Workbench sessions),
                        #   fakes.ts (builders for tests only)
plugins/socrates/       # `eris socrates submit|classify|resolve|harmonize|revert|discover|consult|export-review|dream|status|policy|evidence|scope|settings`: index.ts (the manifest), submit.ts
                        #   (submit, its unfit and stamp rules, and the group dispatch), client.ts (the credentialed GET,
                        #   POST or PUT every endpoint verb shares), classify.ts (local rubric scoring, HAL override
                        #   links), answers.ts (the --answer/--override parsers classify and submit share), policy.ts
                        #   (the cached org policy in ~/.eris/socrates-policy.json, refetched when over an hour old,
                        #   merged with eris.yaml's stricter-only socrates.policy layer), policy-verb.ts (`policy`:
                        #   the effective policy, and the change a refresh made), status.ts (`status`: pending count,
                        #   open review Epics, one candidate's state), unfit.ts (the --evidence-file a submit --unfit
                        #   sends), fragment.ts (the committed line range a submit --fragment reads, under its
                        #   repo@sha:path#L provenance), evidence.ts (`evidence`: one stored fragment, read back),
                        #   resolve.ts (a closed review Epic, resolved on the server), harmonize.ts (`settings harmonize`,
                        #   `harmonize` and `revert` for exception-only auto-harmonize and entry supersede), discover.ts (first-parent
                        #   commits after the per-repo cursor in ~/.eris/socrates/cursors.json), consult.ts (a living
                        #   doc, or a brief of six, read whole over the consult route), export-review.ts (`export-review`: Canon and the
                        #   decisions compiled into review criteria, docs/SOCRATES-REVIEW.md), settings.ts (`settings team`, and the group's routing) and
                        #   settings-panels.ts (`settings policy|enrolment|projects|health|usage|canon` over the settings read model, `detail`, `teams` and `assets` over their own routes, and `enrol` and `scope`),
                        #   socrates-contract.v1.ts (the vendored submit contract, unfit included) and
                        #   socrates-contract.v1.verbs.ts (classify, policy, evidence, consult, resolve,
                        #   status, settings, assets, scope, harmonize, revert); their golden file is tests/fixtures/socrates-contract-v1.json
plugins/yak/            # `eris yak` as a plugin: index.ts (the manifest: rows + handler thunks), handlers.ts
                        #   (the dispatcher), yak.ts (the core), points.ts, extension.ts and usage.ts (the hook points a distribution extends the verbs at, what runs them, and their help lines), yak-{identity,context,submit}.ts, yak-reports.ts (`eris yak reports`, the org's own vendor reports with their Linear state), yak-clusters.ts (`eris yak clusters` and `eris yak show`, the hot clusters and one cluster or observation),
                        #   login.ts (`eris login`/`logout`, the device-code client), whoami.ts (`eris whoami`, the org a directory acts as), tokens.ts (`eris tokens ls|create|revoke`, an org's API tokens), org.ts (`eris org members [deactivate <id>]`, `eris org connect-linear` and `eris org delete --export|--confirm`, over the gateway's bearer `/v1/org/members`, `/v1/org/linear/connect`, `/v1/org/me`, `/v1/org/tokens` and `/v1/org/deletion` routes), yak-setup.ts (mints the bearer; docs/YAK.md); the wire contract is packages/yak-contract, imported by name
packages/outbound-scan/ # what runs over text before it leaves the machine, `eris/outbound-scan`: src/redact.ts
                        #   (our redaction classes, and the formats of eris's own credentials, which scan.ts refuses on; imports nothing; package.json also exports it as `eris/yak-redact`),
                        #   src/gitleaks-rules.ts (generated by scripts/vendor-gitleaks.ts from a pinned gitleaks tag, MIT),
                        #   src/scan.ts (the secret scan, never overridable, and prepareOutbound)
packages/yak-contract/  # the Yaks wire contract v2, a bun workspace package that builds standalone;
                        #   `eris/yak-contract` (package.json exports) is its src/index.ts.
                        #   src/v2.ts (Effect Schemas + their types), scripts/emit-json-schema.ts →
                        #   schema/yak-v2.schema.json (committed; `bun run emit-schema` in the package re-emits)
packages/gates-contract/ # the doctrine policy: contract, `eris/gates-contract`: src/doctrine.ts (the base Schema and
                        #   the gate-mode, gate-map, requirement, lift and remediation evaluators), src/policy.ts
                        #   (DoctrinePolicy: sign-off composed on), src/ask.ts (the ask controls), src/explains.ts and
                        #   src/explain.ts (each knob's explanation and the machinery that reads it),
                        #   src/surfaces.ts (the .claude/surfaces.yml Schema), src/file.ts (the doctrine.md
                        #   reader), src/active.ts, src/profile.ts, src/effect.ts (one sentence per changed knob),
                        #   src/schema.ts (the JSON Schema document), src/decode.ts (value-stripping decode),
                        #   src/bundle.ts (the hosted policy bundle, bundle_sha, its files), src/client.ts (the
                        #   hosted gates API client, docs/dev/GATES-CLIENT.md), src/linear.ts (the /v1/linear and
                        #   yak lookup replies), src/retry.ts (the bounded 429 retry the verbs share), src/linear-review.ts (the Linear Review comment
                        #   parser and the external review gates), src/tpm-policy.ts (policy.tpm, the hygiene audit's thresholds, a TPM's child deadline)
packages/bus-contract/  # the event bus wire contract, `eris/bus-contract`: src/envelope.ts (events, subjects and globs),
                        #   src/wire.ts (hub frames), src/channel.ts (session messages, leases, the credential screen)
packages/socrates-core/ # Socrates living-doc surgery, `eris/socrates-core`: src/doc-surgery.ts (applyOps, the pure
                        #   splices and guards; writeDoc, the fetch-splice-check-write-verify pipe over an injected
                        #   LinearDocPort; ensureDoc; parseTitle; parseDocTitle), src/review-export.ts (the review-criteria compiler). Web APIs only: its tsconfig has no Bun/Node types.
                        #   src/rubric/definition.ts (the rubric shape, answers schema, pure scorer), v1.ts, v2.ts, v3.ts (rubric@v1, @v2, @v3);
                        #   src/index.ts also serves RUBRICS / rubricFor(version)
                        # `eris skills install` (src/runtime/skills.ts) writes them where the skills CLI does;
                        #   build() carries every skills/<name>/ into the binary (`skillRoots`)
skills/eris-yaks/       # SKILL.md: the agent skill that sets up Yaks (`npx skills add sibylline-labs/eris -g
                        #   --skill eris-yaks`); the skills CLI discovers skills/<name>/SKILL.md
skills/yak-filing/      # SKILL.md: file a yak when the agent's own tooling fights back (`-g --skill yak-filing`)
skills/eris-socrates/   # SKILL.md: the agent skill that installs (`-g`) and signs an agent in to Socrates
                        #   (`--skill eris-socrates`); setup only
skills/socrates-consult/  # SKILL.md: read the living docs and Canon before planning or deciding
skills/socrates-capture/  # SKILL.md: offer to file a session's decisions when a stint ends
skills/socrates-resolve/  # SKILL.md: apply a closed review Epic, reading each entry's comments first
                        #   tests/skills.test.ts holds the Socrates skills and yak-filing to the registry's verbs and flags, their triggers
                        #   and the global install
examples/plugins/widgets/  # the worked plugin example tests/plugins.test.ts composes
examples/distribution/  # the worked distribution: an entry importing eris/sdk alone, a demo plugin with a
                        #   completion domain, a menu, and build.ts; tests/distribution.test.ts builds and runs it
testing/                # `eris/sdk/testing` (package.json exports): the test helpers a distribution's suites
                        #   reuse. fake-runner.ts (createFakeRunner), build-child.ts (buildInChild: build() in a
                        #   child bun, from a module exporting BUILD). Outside src/, so no binary carries it
scripts/build.ts        # `bun scripts/build.ts` → dist/eris-<os>-<arch> (gitignored): this repo's binary,
                        #   through src/build.ts; exports its options as BUILD
scripts/emit-types.ts   # `bun run emit-types` → types/: emits .d.ts declarations for all `exports` targets
types/                  # emitted .d.ts declarations shipped in npm tarballs and git deps (`--check` in tests/package.test.ts)
.github/workflows/      # ci.yml (the PR gates, including gates-action@v2 and npm tarball install) · release.yml (tag → build, oracle, publish, npm)
gates.yaml              # Composable Gates v2 (`gates-policy@2`) surface policy for the public `auth` risk surface
.gates/                 # zero-SaaS Composable Gates v2 assets: public ES256 JWKS (`jwks.json`) and PR-keyed local receipts (`receipts/`)
sgconfig.yml            # the code-quality rules over eris's OWN source (ruleDirs: rules; cases in rule-tests/):
rules/                  #   adhoc-argv-parse (one argv parser), env-read-own-property(-plugin) (env names
rule-tests/             #   are read through readEnv), plugin-manifest-lazy-handlers + plugin-imports-sdk-only
                        #   (the plugin contract), distribution-imports-sdk-only (eris/sdk alone),
                        #   runtime-imports-no-testing (the program never imports testing/),
                        #   mandate-handle-* and mandate-* (a mandate bearer is read, sent and printed in named files only),
                        #   no-raw-fetch-outside-hera + no-zod-imports (HTTP through HeraHttp, shapes as Effect Schemas),
                        #   regex-no-lookbehind (bun 1.3 interprets a lookbehind pattern)
tests/                  # `bun test ./tests` — the whole suite. helpers/blackbox.ts drives the real
                        #   `./eris` in a physical per-test sandbox (PATH fakes, hideReal); helpers/plugins/
                        #   holds a tripwire plugin; helpers/release-fixture.ts is GitHub's releases API
                        #   on loopback, for eris update; helpers/socrates-fake.ts is a fake Socrates endpoint
                        #   (the SocratesDeps.fetch seam) and a temp HOME, for the socrates verbs; helpers/loopback.ts records requests for the asks,
                        #   mandate and org-skills suites, and helpers/bus-hub.ts is a loopback bus hub
docs/                   # ARCHITECTURE.md, OUTPUT-CONTRACT.md, ERRORS.md, the verb docs, dev/ (including dev/surfaces/{secrets,auth}.md)
```
