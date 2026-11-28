/**
 * frontend.ts — which of a change's paths sit under a frontend root, for the floor's `e2e` row.
 *
 * The roots are `repo.frontend_roots` in the checkout's root `eris.yaml`, read from both the working
 * tree and the merge-base of the base and HEAD, so a change cannot drop its own root. The changed
 * paths are the working tree against that merge-base plus the untracked ones. A list that cannot be
 * read, or listed roots with no diffable base, is refused rather than read as "no frontend change".
 * Outside a git checkout there is no change to read, and nothing is touched.
 */

import { readFileSync } from "node:fs";
import { posix } from "node:path";
import { precondition } from "./failure";
import { changedPaths, type Git, mergeBase, ok, repoRoot, revParse, run, untrackedFiles } from "./git";

export interface FrontendTouch {
  /** The roots the change touches, sorted. */
  readonly roots: ReadonlyArray<string>;
  /** The changed paths under them, sorted. */
  readonly paths: ReadonlyArray<string>;
}

function unresolved(what: string): never {
  return precondition(
    "gate-frontend-unresolved",
    what,
    "Run check from a checkout of the changed repo that has its base branch (fetch it in a shallow clone), with repo.frontend_roots a list of repo-relative directories.",
  );
}

/** A root as written, normalized (`./apps/web/` is `apps/web`); null for blank, absolute or `..`-escaping. */
function normRoot(raw: string): string | null {
  const t = raw.trim();
  if (t === "" || t.startsWith("/")) return null;
  const n = posix.normalize(t).replace(/\/+$/, "");
  return n === ".." || n.startsWith("../") ? null : n;
}

/** The `repo.frontend_roots` of one side's root `eris.yaml` text (none: `[]`). */
function declaredRoots(label: string, text: string): string[] {
  let doc: unknown;
  try {
    doc = Bun.YAML.parse(text.replace(/^﻿/, ""));
  } catch (e) {
    return unresolved(`eris.yaml (${label}) is not YAML: ${e instanceof Error ? e.message.split("\n")[0] : "parse failed"}`);
  }
  const at = (v: unknown, key: string): unknown => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>)[key] : undefined);
  const list = at(at(doc, "repo"), "frontend_roots");
  if (list === undefined || list === null) return [];
  const bad = () => unresolved(`eris.yaml (${label}): repo.frontend_roots must be a list of repo-relative directories`);
  if (!Array.isArray(list)) return bad();
  return list.map((entry) => (typeof entry === "string" ? (normRoot(entry) ?? bad()) : bad()));
}

/** The working tree's root `eris.yaml`, or null when there is none. */
function headManifest(top: string): string | null {
  try {
    return readFileSync(`${top}/eris.yaml`, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    return unresolved(`eris.yaml could not be read: ${(e as Error).message}`);
  }
}

/** What the change since `base` touches under the frontend roots; empty when no side lists a root. */
export async function frontendTouch(g: Git, cwd: string, base: string): Promise<FrontendTouch> {
  const none: FrontendTouch = { roots: [], paths: [] };
  const top = await repoRoot(g, cwd);
  if (top === null) return none;
  const text = headManifest(top);
  const head = text === null ? [] : declaredRoots("working tree", text);
  const tip = await revParse(g, base, top);
  const fork = tip === null ? null : await mergeBase(g, top, tip, "HEAD");
  if (fork === null) {
    return head.length === 0 ? none : unresolved(`eris.yaml lists repo.frontend_roots, but base ${base} names no commit sharing history with HEAD`);
  }
  let before: string[] = [];
  if (ok(await run(g, top, ["cat-file", "-e", `${fork}:eris.yaml`]))) {
    const shown = await run(g, top, ["show", `${fork}:eris.yaml`]);
    if (!ok(shown)) return unresolved(`git could not read eris.yaml at the merge-base ${fork.slice(0, 12)}`);
    before = declaredRoots("merge-base", shown.stdout.toString("utf8"));
  }
  const roots = [...new Set([...head, ...before])];
  if (roots.length === 0) return none;
  const tracked = await changedPaths(g, top, fork);
  const untracked = await untrackedFiles(g, top);
  if (tracked === null || untracked === null) return unresolved(`git could not list the changes since ${base}`);
  const under = (file: string, root: string) => root === "." || file.startsWith(`${root}/`);
  const paths = [...new Set([...tracked, ...untracked])].filter((f) => roots.some((r) => under(f, r))).sort();
  return { roots: roots.filter((r) => paths.some((f) => under(f, r))).sort(), paths };
}
