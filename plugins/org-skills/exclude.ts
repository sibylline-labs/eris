/**
 * exclude.ts — keep a `--project` install's links out of git.
 *
 * Each linked path is appended, once, to the repository's `info/exclude` (shared by every worktree
 * of the clone, and never committed), so a project install leaves `git status` as it found it
 * without editing a tracked `.gitignore`.
 */

import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import * as Effect from "effect/Effect";
import { ErisError } from "@sibylline-labs/hera/cli";

/** The clone's `info/exclude`: `<repo>/.git/info/exclude`, or the common dir's when `.git` is a worktree file. */
function excludeFile(repo: string): string {
  const dotGit = join(repo, ".git");
  if (statSync(dotGit, { throwIfNoEntry: false })?.isFile()) {
    const gitdir = /^gitdir: (.+)$/m.exec(readFileSync(dotGit, "utf8"))?.[1]?.trim();
    if (gitdir !== undefined) {
      const abs = gitdir.startsWith("/") ? gitdir : join(repo, gitdir);
      const common = join(abs, "commondir");
      const root = existsSync(common) ? join(abs, readFileSync(common, "utf8").trim()) : abs;
      return join(root, "info", "exclude");
    }
  }
  return join(dotGit, "info", "exclude");
}

/** Append each of `paths` (absolute, under `repo`) to the exclude file unless already listed. */
export function excludeFromGit(repo: string, paths: readonly string[]): Effect.Effect<void, ErisError> {
  return Effect.try({
    try: () => appendExcludes(repo, paths),
    catch: (e) =>
      ErisError.precondition("org-skills-target-occupied", {
        what: `could not add the project links to ${excludeFile(repo)}: ${(e as Error).message}`,
        fix: `Make ${excludeFile(repo)} writable, then run 'eris org-skills install --project' again.`,
        docs: "docs/ERRORS.md#org-skills-target-occupied",
      }),
  });
}

function appendExcludes(repo: string, paths: readonly string[]): void {
  const file = excludeFile(repo);
  mkdirSync(dirname(file), { recursive: true });
  const have = new Set(existsSync(file) ? readFileSync(file, "utf8").split("\n").map((l) => l.trim()) : []);
  const add = paths.map((p) => `/${relative(repo, p)}`).filter((l) => !have.has(l));
  if (add.length === 0) return;
  const prefix = have.size > 0 && !readFileSync(file, "utf8").endsWith("\n") ? "\n" : "";
  appendFileSync(file, `${prefix}# eris org-skills install --project\n${add.join("\n")}\n`);
}
