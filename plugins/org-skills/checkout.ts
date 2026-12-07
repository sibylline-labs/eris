/**
 * checkout.ts — the org's skills checkout at `~/.eris/skills/<orgId>/`.
 *
 * The repository is the org's Gates `skills_repo` (blank: `sibylline-labs/harness`), fetched with the
 * user's own `git` and credentials: no eris token ever reaches git, so a private fork installs for
 * anyone who can clone it. The checkout is a managed cache: a rerun fetches and resets it to the
 * remote's default branch, and refuses a checkout carrying local edits rather than discard them.
 */

import { existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import * as Effect from "effect/Effect";
import { ErisError } from "@sibylline-labs/hera/cli";
import type { GatesSettings } from "eris/gates-contract";
import { runGit, statusPorcelain, type GitCtx } from "../../src/cli/gateway";

export const DEFAULT_SKILLS_REPO = "sibylline-labs/harness";
const DEFAULT_REMOTE_BASE = "https://github.com/";

/** The `owner/repo` an org installs: its setting, else the public template. */
export const skillsRepo = (settings: GatesSettings): string => settings.skills_repo ?? DEFAULT_SKILLS_REPO;

/** `~/.eris/skills`, the root every org's checkout and the `$HOME` binding live under. */
export const skillsRoot = (home: string): string => join(home, ".eris", "skills");

export const checkoutDir = (home: string, org: string): string => join(skillsRoot(home), org);

/** The clone URL for `repo`. `ERIS_SKILLS_REMOTE_BASE` replaces `https://github.com/` (a mirror, or a test's bare repos). */
export function remoteUrl(repo: string, env: Readonly<Record<string, string | undefined>>): string {
  const base = env.ERIS_SKILLS_REMOTE_BASE?.trim() || DEFAULT_REMOTE_BASE;
  return `${base.endsWith("/") ? base : `${base}/`}${repo}.git`;
}

const text = (b: Buffer): string => b.toString("utf8").trim();

const cloneFailed = (url: string, why: string) =>
  ErisError.precondition("org-skills-clone-failed", {
    what: `git could not fetch ${url}: ${why}`,
    fix: `Check you can run 'git clone ${url}' yourself (eris uses your own git credentials), then run 'eris org-skills install' again.`,
    docs: "docs/ERRORS.md#org-skills-clone-failed",
  });

function git(g: GitCtx, dir: string, args: readonly string[], url: string): Effect.Effect<string, ErisError> {
  return Effect.flatMap(
    Effect.promise(() => runGit(g, dir, args)),
    (r) => (r.kind === "ok" ? Effect.succeed(text(r.stdout)) : Effect.fail(cloneFailed(url, text(r.stderr) || `git ${args[0]} failed`))),
  );
}

/** Clone `url` into `dir`, or bring an existing checkout to the remote's default branch. Returns the checked-out commit. */
export function syncCheckout(g: GitCtx, dir: string, url: string): Effect.Effect<string, ErisError> {
  return Effect.gen(function* () {
    if (!existsSync(join(dir, ".git"))) {
      if (existsSync(dir)) {
        return yield* ErisError.precondition("org-skills-checkout-dirty", {
          what: `${dir} exists but is not a git checkout`,
          fix: `Move ${dir} aside, then run 'eris org-skills install' again.`,
          docs: "docs/ERRORS.md#org-skills-checkout-dirty",
        });
      }
      mkdirSync(dirname(dir), { recursive: true, mode: 0o700 });
      yield* git(g, "", ["clone", "--quiet", url, dir], url);
    } else {
      const changed = yield* statusPorcelain(g, dir);
      if (changed === null || changed.length > 0) {
        return yield* ErisError.precondition("org-skills-checkout-dirty", {
          what: `the skills checkout ${dir} has local changes (${changed === null ? "git status failed" : `${changed.length} path(s)`}), and a reinstall would discard them`,
          fix: `Commit them to your skills repo (or 'git -C ${dir} stash'), then run 'eris org-skills install' again.`,
          docs: "docs/ERRORS.md#org-skills-checkout-dirty",
        });
      }
      const current = yield* git(g, dir, ["remote", "get-url", "origin"], url);
      if (current !== url) yield* git(g, dir, ["remote", "set-url", "origin", url], url);
      yield* git(g, dir, ["fetch", "--quiet", "--prune", "origin"], url);
      yield* git(g, dir, ["remote", "set-head", "origin", "--auto"], url);
      yield* git(g, dir, ["reset", "--quiet", "--hard", "origin/HEAD"], url);
    }
    return yield* git(g, dir, ["rev-parse", "HEAD"], url);
  });
}
