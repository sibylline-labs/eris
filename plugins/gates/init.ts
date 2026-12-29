/**
 * init.ts — `eris gates init`: scaffold a repo's Gates CI check. From the repo
 * root it writes `repo.org` into eris.yaml, a starter `.claude/surfaces.yml` and
 * `.github/workflows/gates.yml` (text in `_init-templates.ts`), and with `--apply-ruleset` creates the
 * ruleset that requires the `gates` check on the default branch (`gh api`, through the runner).
 *
 * Everything that can refuse runs before the first write: the org, the existing eris.yaml, the remote
 * and the ruleset listing. A write then happens only where the file is absent (an existing eris.yaml
 * gains the one key through the YAML document, so comments and layout survive). A file that already
 * has other bytes is `kept`, never overwritten; a second run prints no `wrote`.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { Document, isMap, parseDocument } from "yaml";
import { ErisError, HeraCli, fn } from "@sibylline-labs/hera/cli";
import { replaceKeepingMode } from "./replace";
import { HeraSchema } from "@sibylline-labs/hera/schema";
import { findWorker, heraCtx, loginCredential, nodeRunner, remoteSlug, repoRoot, runGit, sanitizeDisplay, selfArgv, type Runner, type RunResult, type VerbContext, withoutBearers } from "../../src/cli/gateway";
import { configValue, ERIS_CONFIG_TS, ERIS_YAML, readErisConfig, TWO_MANIFESTS } from "../../src/cli/plugin";
import { readVerbArgs } from "./verbs";
import { GATES_CHECK, GATES_WORKFLOW, RULESET_BODY, SURFACES_STARTER } from "./init-templates";

const USAGE = `Usage: eris gates init [--org <ulid>] [--apply-ruleset] [--dry-run]

Scaffold this repo's Gates CI check. From the repo root it writes, each only
where the file is absent:

  eris.yaml                    repo.org (an existing file keeps its comments;
                               a different existing org is refused)
  .claude/surfaces.yml         a starter surface registry
  .github/workflows/gates.yml  the 'gates' workflow (sibylline-labs/gates-action)

When the Linear coding worker is installed and the Eris agents are not all
registered with it, it then asks once whether to run 'eris workbench setup'
(at a terminal; elsewhere it prints a hint on stderr). With no worker it does
nothing.

Prints one line per file: wrote, unchanged (already identical), kept (exists
with other content, left alone) or, with --dry-run, would-write. A second run
writes nothing.

  --org <ulid>      The org id (default: the org 'eris login' resolves for this
                    directory; with no sign-in, the org eris.yaml already names)
  --apply-ruleset   Also create a repository ruleset requiring the 'gates'
                    check on the default branch, through 'gh api' (admin rights
                    needed); an existing ruleset named gates is left as is
  --dry-run         Print what would be written or created; change nothing
  --no-workbench    Do not offer to register the Eris agents with the Linear
                    coding worker (offered only when the worker is installed)
  --help, -h        Print this usage text
`;

const Args = Schema.Struct({ org: Schema.optionalKey(HeraSchema.OrgId), applyRuleset: Schema.Boolean, dryRun: Schema.Boolean, noWorkbench: Schema.Boolean });

export interface InitDeps {
  readonly cwd?: string | undefined;
  readonly runner?: Runner | undefined;
  /** The answer to the workbench question; a terminal prompt on stderr when absent. */
  readonly confirm?: ((question: string) => Promise<boolean>) | undefined;
}

const GH_TIMEOUT_MS = 30_000;
const WORKBENCH_STATUS_MS = 30_000;
const WORKBENCH_SETUP_MS = 120_000;
const WORKBENCH_QUESTION = "The Linear coding worker is installed. Register the Eris agents (eris-tpm, eris-loop, eris-review) with it, so Linear Workbench offers them?";
const WORKBENCH_HINT = "note: the Linear coding worker is installed; run 'eris workbench setup' to register the Eris agents with it\n";

const ttyConfirm = (question: string): Promise<boolean> =>
  new Promise((done) => {
    const rl = createInterface({ input: process.stdin, output: process.stderr });
    rl.question(`${question} [y/N] `, (a) => {
      rl.close();
      done(/^y(es)?$/i.test(a.trim()));
    });
  });

/** Whether `eris workbench status --output json` reports all three agents registered with this eris. */
function allRegistered(stdout: Buffer): boolean {
  try {
    const v = JSON.parse(stdout.toString("utf8")) as { targets?: ReadonlyArray<{ state?: unknown }> };
    return Array.isArray(v.targets) && v.targets.length > 0 && v.targets.every((t) => t.state === "registered");
  } catch {
    return false;
  }
}

/**
 * Offers `eris workbench setup` when the Linear coding worker is installed, and runs it as that verb
 * (the owner of the registration) on a yes. No worker, or every agent already registered: silent.
 * A decline, a missing terminal or a failed setup never fails the scaffold, which is already written.
 */
async function offerWorkbench(ctx: VerbContext, env: VerbContext["env"], runner: Runner, confirm: InitDeps["confirm"]): Promise<void> {
  if (findWorker(env) === null) return;
  const self = selfArgv();
  const status = await runner.run([...self, "workbench", "status", "--output", "json"], { timeoutMs: WORKBENCH_STATUS_MS, env });
  if (status.kind === "ok" && allRegistered(status.stdout)) return;
  const ask = confirm ?? (process.stdin.isTTY ? ttyConfirm : undefined);
  if (ask === undefined || !(await ask(WORKBENCH_QUESTION))) {
    ctx.stderr.write(WORKBENCH_HINT);
    return;
  }
  const setup = await runner.run([...self, "workbench", "setup", "--yes"], { timeoutMs: WORKBENCH_SETUP_MS, env });
  if (setup.kind === "ok") {
    ctx.stdout.write(setup.stdout.toString("utf8"));
    return;
  }
  const why = setup.kind === "exit" ? setup.stderr.toString("utf8").trim() : ghWhy(setup).replace(/^gh/, "eris");
  ctx.stderr.write(`WARN the workbench setup did not finish; the scaffold is written. Run 'eris workbench setup' to retry.\n${why === "" ? "" : `${sanitizeDisplay(why)}\n`}`);
}

const refuse = (slug: string, what: string, fix: string) => ErisError.precondition(slug, { what, fix, docs: `docs/ERRORS.md#${slug}` });

/** The bare org ULID `repo.org` holds, from `org_<ULID>` or a bare one; null for anything else. */
function orgId(raw: string): string | null {
  const d = Schema.decodeUnknownExit(HeraSchema.OrgId)(raw);
  return d._tag === "Success" ? String(d.value).replace(/^org_/, "") : null;
}

const readIfPresent = (abs: string): string | null => (existsSync(abs) ? readFileSync(abs, "utf8") : null);

type Manifest = { readonly doc: Document | null; readonly org: unknown } | { readonly invalid: string };

/** An existing eris.yaml as a document (comments kept), or why it cannot take the one key. */
function readManifest(text: string): Manifest {
  const doc = parseDocument(text);
  if (doc.errors.length > 0) return { invalid: `it is not valid YAML (${doc.errors[0]?.message.split("\n")[0] ?? "parse error"})` };
  if (doc.contents !== null && !isMap(doc.contents)) return { invalid: "its top level is not a mapping" };
  return { doc, org: doc.getIn(["repo", "org"]) };
}

/** An existing eris.config.ts: the org it names, and no document, since eris never edits it. */
function readConfig(text: string): Manifest {
  const read = readErisConfig(text);
  if (!read.ok) return { invalid: `line ${read.line}: ${read.error}` };
  const { repo } = configValue(read.node) as { repo?: unknown };
  return { doc: null, org: typeof repo === "object" && repo !== null && "org" in repo ? repo.org : undefined };
}

/** `doc` with `repo.org` set, serialised without folding long lines; null when `repo` is not a mapping. */
function withOrg(doc: Document, org: string): string | null {
  try {
    doc.setIn(["repo", "org"], org);
  } catch {
    return null;
  }
  return doc.toString({ lineWidth: 0 });
}

type State = "write" | "edit" | "unchanged" | "kept";
interface Step {
  readonly rel: string;
  readonly state: State;
  readonly text: string;
}

/** A scaffolded file: written when absent, `unchanged` when identical, else `kept`. */
function templateStep(root: string, rel: string, text: string): Step {
  const have = readIfPresent(join(root, rel));
  return { rel, text, state: have === null ? "write" : have === text ? "unchanged" : "kept" };
}

/** Writes one planned step; false when a racing writer created a new file first (it is then kept). */
function writeStep(root: string, s: Step): boolean {
  const abs = join(root, s.rel);
  if (s.state === "edit") {
    replaceKeepingMode(abs, s.text);
    return true;
  }
  mkdirSync(dirname(abs), { recursive: true });
  try {
    writeFileSync(abs, s.text, { flag: "wx" });
    return true;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw e;
  }
}

function ghWhy(r: RunResult): string {
  if (r.kind === "spawn-failed") return `gh could not start (${r.message})`;
  if (r.kind === "timeout") return `gh did not answer within ${r.timeoutMs} ms`;
  if (r.kind === "signal") return `gh was killed by ${r.signal}`;
  const first = r.stderr.toString("utf8").trim().split("\n")[0] ?? "";
  return first === "" ? "gh exited non-zero with no message" : first;
}

/** Whether `gh api repos/<o>/<r>/rulesets` lists one named `gates`; null when the reply is not a list. */
function listsGates(stdout: Buffer): boolean | null {
  try {
    const v: unknown = JSON.parse(stdout.toString("utf8"));
    return Array.isArray(v) ? v.some((r) => typeof r === "object" && r !== null && (r as { name?: unknown }).name === GATES_CHECK) : null;
  } catch {
    return null;
  }
}

const gatesInit = fn("Gates.init")(function* (a: typeof Args.Type, ctx: VerbContext, cwd: string, runner: Runner, out: (line: string) => void, confirm: InitDeps["confirm"]) {
  const env = withoutBearers(ctx.env);
  const g = { runner, env };
  const root = yield* repoRoot(g, cwd);
  if (root === null) {
    return yield* refuse("gates-init-not-a-repo", `${sanitizeDisplay(cwd)} is not inside a git checkout`, "Run 'eris gates init' from inside the repo to scaffold.");
  }

  const configText = readIfPresent(join(root, ERIS_CONFIG_TS));
  const yamlText = readIfPresent(join(root, ERIS_YAML));
  if (configText !== null && yamlText !== null) {
    return yield* refuse("gates-init-eris-yaml-invalid", TWO_MANIFESTS, "Delete the one this repo no longer uses, then run 'eris gates init' again.");
  }
  const named = configText !== null ? ERIS_CONFIG_TS : ERIS_YAML;
  const manifest = configText !== null ? readConfig(configText) : yamlText === null ? null : readManifest(yamlText);
  if (manifest !== null && "invalid" in manifest) {
    return yield* refuse("gates-init-eris-yaml-invalid", `${named} cannot take repo.org: ${manifest.invalid}`, `Fix ${named} (or move it aside), then run 'eris gates init' again.`);
  }
  const have = manifest?.org;

  const login = a.org === undefined ? yield* Effect.exit(loginCredential(ctx.env, ctx.env.HOME ?? homedir(), root)) : null;
  const signedIn = login !== null && login._tag === "Success" ? login.value.org : null;
  const org = a.org !== undefined ? orgId(a.org) : signedIn !== null ? orgId(signedIn) : typeof have === "string" ? orgId(have) : null;
  if (org === null) {
    const why =
      a.org !== undefined ? `--org ${sanitizeDisplay(a.org)} is not an org id (26 characters, as 'eris whoami' prints)`
      : "no --org, and 'eris login' names no org for this directory";
    return yield* refuse("gates-init-org-unknown", why, "Pass --org <ulid> (the id 'eris whoami' prints), or run 'eris login' first.");
  }
  if (have !== undefined && have !== null && String(have) !== org) {
    return yield* refuse(
      "gates-init-org-conflict",
      `${named} already names repo.org ${sanitizeDisplay(String(have))}, not ${org}`,
      `Run without --org (or with the org ${named} names); to change the repo's org, edit repo.org in ${named} yourself.`,
    );
  }

  let yamlStep: Step;
  if (manifest === null) yamlStep = { rel: "eris.yaml", state: "write", text: new Document({ repo: { org } }).toString() };
  else if (have === org) yamlStep = { rel: named, state: "unchanged", text: "" };
  else if (manifest.doc === null) {
    return yield* refuse("gates-init-eris-yaml-invalid", `${named} names no repo.org, and eris does not edit TypeScript`, `Add repo: { org: "${org}" } to ${named}, then run 'eris gates init' again.`);
  }
  else {
    const edited = withOrg(manifest.doc, org);
    if (edited === null) {
      return yield* refuse("gates-init-eris-yaml-invalid", "eris.yaml cannot take repo.org: its 'repo' key is not a mapping", "Fix eris.yaml (or move it aside), then run 'eris gates init' again.");
    }
    yamlStep = { rel: "eris.yaml", state: "edit", text: edited };
  }
  const steps = [yamlStep, templateStep(root, ".claude/surfaces.yml", SURFACES_STARTER), templateStep(root, ".github/workflows/gates.yml", GATES_WORKFLOW)];

  let ruleset: { readonly slug: string; readonly exists: boolean } | null = null;
  if (a.applyRuleset) {
    const remote = yield* Effect.promise(() => runGit(g, root, ["remote", "get-url", "origin"]));
    const slug = remote.kind === "ok" ? remoteSlug(remote.stdout.toString("utf8")) : null;
    if (slug === null) {
      return yield* refuse("gates-init-ruleset-failed", "the 'origin' remote is absent or is not a GitHub repository", "Set origin to the GitHub repo (git remote add origin <url>), then run with --apply-ruleset again.");
    }
    const listed = yield* Effect.promise(() => runner.run(["gh", "api", `repos/${slug}/rulesets?per_page=100`], { timeoutMs: GH_TIMEOUT_MS, env }));
    const exists = listed.kind === "ok" ? listsGates(listed.stdout) : null;
    if (exists === null) {
      return yield* refuse(
        "gates-init-ruleset-failed",
        `could not list ${slug}'s rulesets: ${listed.kind === "ok" ? "gh returned something that is not a list" : sanitizeDisplay(ghWhy(listed))}`,
        "Install and sign in 'gh' (gh auth login) with a token that can administer the repo's rulesets, then run with --apply-ruleset again; nothing was written.",
      );
    }
    ruleset = { slug, exists };
  }

  for (const s of steps) {
    if (s.state === "unchanged" || s.state === "kept") out(`${s.state}\t${s.rel}`);
    else if (a.dryRun) out(`would-write\t${s.rel}`);
    else {
      const wrote = yield* Effect.try({
        try: () => writeStep(root, s),
        catch: (e) =>
          refuse("gates-init-unwritable", `could not write ${s.rel}: ${sanitizeDisplay((e as Error).message)}`, "Make the path writable and run 'eris gates init' again; it is idempotent."),
      });
      out(`${wrote ? "wrote" : "kept"}\t${s.rel}`);
    }
  }

  if (ruleset !== null) {
    if (ruleset.exists) out(`unchanged\truleset ${GATES_CHECK}`);
    else if (a.dryRun) out(`would-write\truleset ${GATES_CHECK}`);
    else {
      const { slug } = ruleset;
      const posted = yield* Effect.promise(() =>
        runner.run(["gh", "api", "--method", "POST", `repos/${slug}/rulesets`, "--input", "-"], { timeoutMs: GH_TIMEOUT_MS, env, input: JSON.stringify(RULESET_BODY) }),
      );
      if (posted.kind !== "ok") {
        return yield* refuse(
          "gates-init-ruleset-failed",
          `could not create the ${GATES_CHECK} ruleset on ${slug}: ${sanitizeDisplay(ghWhy(posted))}`,
          "The files above are written. Fix the 'gh' sign-in or the token's rights and run with --apply-ruleset again; it is idempotent.",
        );
      }
      out(`wrote\truleset ${GATES_CHECK}`);
    }
  }

  if (!a.dryRun && !a.noWorkbench) yield* Effect.promise(() => offerWorkbench(ctx, env, runner, confirm));
});

/** `eris gates init`; `deps` lets a test pick the directory and the process runner. */
export async function runGatesInit(args: string[], ctx: VerbContext, deps: InitDeps = {}): Promise<number> {
  const a = readVerbArgs("gates init", args, ctx, { help: USAGE });
  if (a === null) return 0;
  const cwd = deps.cwd ?? process.cwd();
  const org = a.flags["--org"];
  const verb = HeraCli.verb({
    name: "eris gates init",
    slug: "gates-init-usage",
    args: Args,
    handler: (parsed, hctx) => gatesInit(parsed, ctx, cwd, deps.runner ?? nodeRunner, (line) => hctx.stdout(`${line}\n`), deps.confirm).pipe(Effect.asVoid),
  });
  return verb.run(
    { ...(org !== undefined ? { org } : {}), applyRuleset: a.flags["--apply-ruleset"], dryRun: a.flags["--dry-run"], noWorkbench: a.flags["--no-workbench"] },
    heraCtx(ctx, cwd),
  );
}
