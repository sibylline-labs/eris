/**
 * org-skills.ts — `eris org-skills install` (docs/ORG-SKILLS.md).
 *
 * Resolve the org this directory acts as, read its Gates `skills_repo` on the `eris login` bearer,
 * fetch that repository with the user's own `git` into `~/.eris/skills/<orgId>/`, check it with
 * `eris skills lint`'s contract, and link it into `$HOME` (or, with `--project`, this repository's
 * `.claude/`). A `$HOME` linked to another org refuses unless `--switch-global` says to re-point it.
 */

import { mkdirSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { ErisError, HeraCli, fn } from "@sibylline-labs/hera/cli";
import { lintSkills, nodeRunner, type Runner } from "../../src/cli/gateway";
import { repoRoot, withoutBearers, type GitCtx } from "../../src/cli/gateway";
import { fromOutcome, acquireDirLock, releaseDirLock } from "../../src/cli/gateway";
import { HeraSchema } from "@sibylline-labs/hera/schema";
import { fetchOrgPolicy, gatesEndpoint } from "eris/gates-contract";
import { emptyBinding, guardOrg, readBinding, writeBinding } from "./binding";
import { checkoutDir, remoteUrl, skillsRepo, skillsRoot, syncCheckout } from "./checkout";
import { excludeFromGit } from "./exclude";
import { desiredLinks, wire, type Outcome, type Scope } from "./wire";
import { loginCredential } from "../../src/cli/gateway";
import { groupArgs, readVerbArgs } from "./verbs";
import { sanitizeDisplay, type VerbContext } from "../../src/cli/gateway";
import { heraCtx } from "../../src/cli/gateway";

export interface OrgSkillsDeps {
  readonly cwd?: string | undefined;
  readonly fetchImpl?: typeof globalThis.fetch | undefined;
  readonly runner?: Runner | undefined;
  readonly now?: (() => Date) | undefined;
}

const USAGE = `Usage: eris org-skills <command>

Commands:
  install [--project | --switch-global]   Install your org's skills repo for your coding agents

See docs/ORG-SKILLS.md.
`;

const INSTALL_USAGE = `Usage: eris org-skills install [--project | --switch-global]

Read your org's Gates skills_repo (blank: sibylline-labs/harness) on the 'eris login'
bearer, fetch it with your own git into ~/.eris/skills/<orgId>/, check it with the
'eris skills lint' contract, and link skills, agents, rules and opencode/ into your
home (~/.agents/skills, ~/.claude, ~/.config/opencode). A file a link would replace
is moved to ~/.eris/skills/backups/ first; a failed install undoes its links.

  --project        link into this repository's .claude/ (and .opencode/) instead,
                   kept out of git through .git/info/exclude
  --switch-global  re-point a home linked to another org at this one

Prints '<orgId>\\t<owner/repo>@<sha>' and one '  <action> <target>' line per link;
JSON: { org, repo, commit, checkout, scope, links: [{ target, source, action }] }.
`;

const NoArgs = Schema.Struct({});
const home = (ctx: VerbContext): string => ctx.env.HOME ?? homedir();
const stamp = (d: Date): string => d.toISOString().replace(/[:.]/g, "-");

/** The physical path, or the path itself when it does not exist yet. */
const physical = (p: string): string => {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
};

interface InstallResult {
  readonly org: string;
  readonly repo: string;
  readonly commit: string;
  readonly checkout: string;
  readonly scope: "home" | "project";
  readonly links: readonly Outcome[];
}

interface Flags {
  readonly project: boolean;
  readonly switchGlobal: boolean;
}

const installEffect = fn("OrgSkills.install")(function* (ctx: VerbContext, cwd: string, flags: Flags, deps: OrgSkillsDeps) {
  const h = home(ctx);
  const login = yield* loginCredential(ctx.env, h, cwd);
  const decoded = Schema.decodeUnknownExit(HeraSchema.OrgId)(login.org);
  if (login.org === null || decoded._tag !== "Success") {
    return yield* ErisError.precondition("org-skills-org-unresolved", {
      what: login.org === null ? "the eris login bearer for this directory names no org" : `the bearer's org id ${login.org} is not an org id`,
      fix: "Run 'eris login' to mint an org bearer, or set ERIS_ORG to the org this directory acts as.",
      docs: "docs/ERRORS.md#org-skills-org-unresolved",
    });
  }
  const org = decoded.value;
  const g: GitCtx = { runner: deps.runner ?? nodeRunner, env: withoutBearers(ctx.env) };

  let scope: Scope = { kind: "home", home: h };
  let bindingPath = join(skillsRoot(h), "links.json");
  if (flags.project) {
    const repo = yield* repoRoot(g, cwd);
    if (repo === null) {
      return yield* ErisError.precondition("org-skills-no-repo", {
        what: `--project links into a repository's .claude/, and ${cwd} is not inside a git repository`,
        fix: "Run it from inside the repository, or drop --project to install into your home.",
        docs: "docs/ERRORS.md#org-skills-no-repo",
      });
    }
    if (physical(repo) === physical(h) || physical(join(repo, ".claude")) === physical(join(h, ".claude"))) {
      return yield* ErisError.precondition("org-skills-project-is-home", {
        what: `--project would link into ${join(repo, ".claude")}, which is your home's .claude, past the home binding's org check`,
        fix: "Run it from the project repository, or drop --project (add --switch-global to re-point your home at this org).",
        docs: "docs/ERRORS.md#org-skills-project-is-home",
      });
    }
    scope = { kind: "project", repo };
    bindingPath = join(repo, ".claude", ".eris-org-skills.json");
  }

  const ep = yield* fromOutcome(gatesEndpoint(login.url, login.token, deps.fetchImpl !== undefined ? { fetch: deps.fetchImpl } : {}));
  const policy = yield* fromOutcome(yield* Effect.promise(() => fetchOrgPolicy(ep)));
  const repo = skillsRepo(policy.settings);
  const checkout = checkoutDir(h, org);

  const occupied = (what: string) =>
    ErisError.precondition("org-skills-target-occupied", {
      what,
      fix: `Make ${skillsRoot(h)} and the link targets writable by you, then run 'eris org-skills install' again.`,
      docs: "docs/ERRORS.md#org-skills-target-occupied",
    });
  const lock = yield* Effect.tryPromise({
    try: () => {
      mkdirSync(skillsRoot(h), { recursive: true, mode: 0o700 });
      return acquireDirLock(join(skillsRoot(h), ".install.lock"));
    },
    catch: (e) => occupied(`cannot take the install lock under ${skillsRoot(h)}: ${(e as Error).message}`),
  });
  if (lock === null) {
    return yield* ErisError.precondition("org-skills-busy", {
      what: "another 'eris org-skills install' holds the install lock",
      fix: "Wait for it to finish, then run 'eris org-skills install' again.",
      docs: "docs/ERRORS.md#org-skills-busy",
    });
  }
  return yield* Effect.ensuring(
    Effect.gen(function* () {
      // Re-read inside the lock: a concurrent install may have bound this root since.
      const bound = yield* readBinding(bindingPath);
      yield* guardOrg({ bound, org, switchGlobal: flags.switchGlobal, where: scope.kind === "home" ? `your home (${h})` : `${scope.repo}/.claude` });
      const commit = yield* syncCheckout(g, checkout, remoteUrl(repo, ctx.env));
      const lint = lintSkills(checkout);
      if (lint.findings.length > 0) {
        const shown = lint.findings.slice(0, 5).map((f) => `${f.skill}: ${f.rule}`).join("; ");
        return yield* ErisError.precondition("org-skills-lint-failed", {
          what: `${repo}@${commit.slice(0, 12)} breaks ${lint.findings.length} skill-kind contract(s) (${shown}), so nothing was linked`,
          fix: `Run 'eris skills lint ${checkout}' to list them, fix them in ${repo}, then run 'eris org-skills install' again.`,
          docs: "docs/ERRORS.md#org-skills-lint-failed",
        });
      }
      const now = (deps.now ?? (() => new Date()))();
      const want = yield* desiredLinks(checkout, scope);
      const done = yield* wire(want, bound, emptyBinding(org, checkout), join(skillsRoot(h), "backups", stamp(now)));
      const linked = done.outcomes.filter((o) => o.source !== null).map((o) => o.target);
      yield* Effect.tapError(
        Effect.gen(function* () {
          if (scope.kind === "project") yield* excludeFromGit(scope.repo, [bindingPath, ...linked]);
          yield* Effect.try({
            try: () => writeBinding(bindingPath, done.binding),
            catch: (e) => occupied(`could not record the install in ${bindingPath} (${(e as Error).message}); every link was undone`),
          });
        }),
        () => Effect.sync(done.rollback),
      );
      return { org, repo, commit, checkout, scope: scope.kind, links: done.outcomes } satisfies InstallResult;
    }),
    Effect.sync(() => releaseDirLock(lock)),
  );
});

export function runInstall(args: string[], ctx: VerbContext, deps: OrgSkillsDeps = {}): Promise<number> | number {
  const a = readVerbArgs("org-skills install", args, ctx, { help: INSTALL_USAGE });
  if (a === null) return 0;
  const flags: Flags = { project: a.flags["--project"] === true, switchGlobal: a.flags["--switch-global"] === true };
  const cwd = deps.cwd ?? process.cwd();
  const verb = HeraCli.verb({
    name: "eris org-skills install",
    slug: "org-skills-flags-exclusive",
    args: NoArgs,
    handler: (_args, hctx) => {
      if (flags.project && flags.switchGlobal) {
        return ErisError.precondition("org-skills-flags-exclusive", {
          what: "--project and --switch-global name different link roots (this repository, or your home)",
          fix: "Pass one of them.",
          docs: "docs/ERRORS.md#org-skills-flags-exclusive",
        });
      }
      return Effect.map(installEffect(ctx, cwd, flags, deps), (res) => {
        if (ctx.format === "json") {
          hctx.stdout(`${JSON.stringify(res)}\n`);
          return;
        }
        hctx.stdout(`${res.org}\t${res.repo}@${res.commit}\n`);
        for (const l of res.links) hctx.stdout(`  ${l.action} ${l.target}\n`);
      });
    },
  });
  return verb.run({}, heraCtx(ctx, cwd));
}

/** `eris org-skills <command>`. */
export async function runOrgSkills(args: string[], ctx: VerbContext, deps: OrgSkillsDeps = {}): Promise<number> {
  const g = groupArgs("org-skills", args);
  switch (g.kind) {
    case "sub":
      return runInstall(g.rest, ctx, deps);
    case "bare":
    case "help":
      ctx.stdout.write(USAGE);
      return 0;
    case "unknown":
      ctx.stderr.write(`ERROR Unknown org-skills command: ${sanitizeDisplay(g.sub)}\n`);
      return 1;
  }
}

