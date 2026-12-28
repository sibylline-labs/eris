/**
 * frontend.ts — which of a change's paths sit under a frontend root, for the floor's `e2e` row.
 *
 * The roots are `repo.frontend_roots` in the checkout's root `eris.yaml`, read from both the target
 * head (working tree when `headSha` is omitted, or the committed `headSha` tree when explicit
 * `--head-sha` is supplied) and the merge-base of `base` and that head, so a change cannot drop its
 * own root. Without `headSha`, the changed paths are the working tree against that merge-base plus
 * untracked files; with explicit `headSha`, the changed paths are the committed `merge-base..headSha`
 * diff. A list that cannot be read, a symlinked/non-regular manifest, an invalid/unknown `headSha`,
 * or listed roots with no diffable base is refused rather than read as "no frontend change".
 * Outside a git checkout there is no change to read, and nothing is touched.
 */

import { lstatSync, readFileSync } from "node:fs";
import { posix } from "node:path";
import { precondition } from "./failure";
import { changedPaths, type Git, mergeBase, ok, repoRoot, revParse, run, untrackedFiles } from "./git";

const FULL_SHA = /^[0-9a-f]{40}$/i;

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

/** The working tree's root `eris.yaml`, or null when there is none; refuses symlinks and non-regular files. */
function headManifest(top: string): string | null {
  const path = `${top}/eris.yaml`;
  try {
    const st = lstatSync(path);
    if (!st.isFile()) return unresolved("eris.yaml is not a regular file");
    return readFileSync(path, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    return unresolved(`eris.yaml could not be read: ${(e as Error).message}`);
  }
}

/** Read a committed regular-file root `eris.yaml` at `rev`, or null when absent; refuses symlinks, gitlinks, and git errors. */
async function readRegularRootManifest(g: Git, top: string, rev: string): Promise<string | null> {
  const ls = await run(g, top, ["ls-tree", "-z", rev, "--", "eris.yaml"]);
  if (!ok(ls)) return unresolved(`git could not list eris.yaml at ${rev.slice(0, 12)}`);
  const entries = ls.stdout.toString("utf8").split("\0").filter((rec) => rec !== "");
  if (entries.length === 0) return null;
  const rec = entries[0]!;
  if (rec.startsWith("120000 ") || rec.startsWith("160000 ")) {
    return unresolved(`eris.yaml at ${rev.slice(0, 12)} is a symlink or gitlink`);
  }
  const tab = rec.indexOf("\t");
  if (tab === -1 || rec.slice(tab + 1) !== "eris.yaml" || !rec.slice(0, tab).includes(" blob ")) {
    return unresolved(`eris.yaml at ${rev.slice(0, 12)} is not a regular file`);
  }
  const shown = await run(g, top, ["show", `${rev}:eris.yaml`]);
  if (!ok(shown)) return unresolved(`git could not read eris.yaml at ${rev.slice(0, 12)}`);
  return shown.stdout.toString("utf8");
}

/** What the change since `base` touches under the frontend roots (against explicit `headSha` when given, else checkout working tree); empty when no side lists a root. */
export async function frontendTouch(g: Git, cwd: string, base: string, headSha?: string): Promise<FrontendTouch> {
  const none: FrontendTouch = { roots: [], paths: [] };
  const top = await repoRoot(g, cwd);
  if (top === null) {
    if (headSha !== undefined) {
      return unresolved(`--head-sha was passed outside a git checkout (${cwd}), so frontend roots cannot be verified`);
    }
    return none;
  }
  if (headSha !== undefined) {
    if (!FULL_SHA.test(headSha)) {
      return unresolved(`--head-sha '${headSha.slice(0, 40)}' is not a full 40-hex commit sha`);
    }
    const targetHead = await revParse(g, headSha.toLowerCase(), top);
    if (targetHead === null) {
      return unresolved(`--head-sha ${headSha.slice(0, 12)} does not name a commit in this checkout`);
    }
    const headText = await readRegularRootManifest(g, top, targetHead);
    const head = headText === null ? [] : declaredRoots(`head ${targetHead.slice(0, 12)}`, headText);
    const tip = await revParse(g, base, top);
    if (tip === null) {
      return unresolved(`base ${base} does not name a commit in this checkout, so frontend roots cannot be verified for --head-sha ${targetHead.slice(0, 12)}`);
    }
    const fork = await mergeBase(g, top, tip, targetHead);
    if (fork === null) {
      const tipText = await readRegularRootManifest(g, top, tip);
      const tipRoots = tipText === null ? [] : declaredRoots(`base ${base}`, tipText);
      if (head.length > 0 || tipRoots.length > 0) {
        return unresolved(`eris.yaml lists repo.frontend_roots, but base ${base} shares no history with ${targetHead.slice(0, 12)}`);
      }
      return none;
    }
    const baseText = await readRegularRootManifest(g, top, fork);
    const before = baseText === null ? [] : declaredRoots("merge-base", baseText);
    const roots = [...new Set([...head, ...before])];
    if (roots.length === 0) return none;
    const diff = await run(g, top, [
      "-c",
      "core.quotePath=false",
      "diff",
      "--name-only",
      "--no-renames",
      "-z",
      "--no-ext-diff",
      "--ignore-submodules=none",
      fork,
      targetHead,
      "--",
    ]);
    if (!ok(diff)) return unresolved(`git could not list the changes between ${base} and ${targetHead.slice(0, 12)}`);
    const tracked = diff.stdout.toString("utf8").split("\0").filter((p) => p !== "");
    const under = (file: string, root: string) => root === "." || file.startsWith(`${root}/`);
    const paths = [...new Set(tracked)].filter((f) => roots.some((r) => under(f, r))).sort();
    return { roots: roots.filter((r) => paths.some((f) => under(f, r))).sort(), paths };
  }
  const text = headManifest(top);
  const head = text === null ? [] : declaredRoots("working tree", text);
  const tip = await revParse(g, base, top);
  const fork = tip === null ? null : await mergeBase(g, top, tip, "HEAD");
  if (fork === null) {
    if (head.length > 0) {
      return unresolved(`eris.yaml lists repo.frontend_roots, but base ${base} names no commit sharing history with HEAD`);
    }
    if (tip !== null) {
      const tipText = await readRegularRootManifest(g, top, tip);
      const tipRoots = tipText === null ? [] : declaredRoots(`base ${base}`, tipText);
      if (tipRoots.length > 0) {
        return unresolved(`eris.yaml at base ${base} lists repo.frontend_roots, but base ${base} shares no history with HEAD`);
      }
    }
    return none;
  }
  const baseText = await readRegularRootManifest(g, top, fork);
  const before = baseText === null ? [] : declaredRoots("merge-base", baseText);
  const roots = [...new Set([...head, ...before])];
  if (roots.length === 0) return none;
  const tracked = await changedPaths(g, top, fork);
  const untracked = await untrackedFiles(g, top);
  if (tracked === null || untracked === null) return unresolved(`git could not list the changes since ${base}`);
  const under = (file: string, root: string) => root === "." || file.startsWith(`${root}/`);
  const paths = [...new Set([...tracked, ...untracked])].filter((f) => roots.some((r) => under(f, r))).sort();
  return { roots: roots.filter((r) => paths.some((f) => under(f, r))).sort(), paths };
}
