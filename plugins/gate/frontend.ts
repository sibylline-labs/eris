/**
 * frontend.ts — which of a change's paths sit under a frontend root, for the floor's `e2e` row.
 *
 * The roots are `repo.frontend_roots` in the checkout's root manifest, read from both the target
 * head (working tree when `headSha` is omitted, or the committed `headSha` tree when explicit
 * `--head-sha` is supplied) and the merge-base of `base` and that head, so a change cannot drop its
 * own root. Without `headSha`, the changed paths are the working tree against that merge-base plus
 * untracked files; with explicit `headSha`, the changed paths are the committed `merge-base..headSha`
 * diff. A list that cannot be read, a symlinked/non-regular manifest, an invalid/unknown `headSha`,
 * or listed roots with no diffable base is refused rather than read as "no frontend change".
 * Outside a git checkout there is no change to read, and nothing is touched.
 */

import { posix } from "node:path";
import { manifestSyntax, parseManifestText } from "../../src/cli/plugin";
import { precondition } from "./failure";
import { changedPaths, type Fork, forkOf, type Git, ok, repoRoot, revParse, run, untrackedFiles } from "./git";
import { headManifest, manifestAt, type RootManifest } from "./manifest";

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

/** The `repo.frontend_roots` of one side's root manifest (none: `[]`). */
function declaredRoots(label: string, { name, text }: RootManifest): string[] {
  let doc: unknown;
  try {
    doc = parseManifestText(name, text);
  } catch (e) {
    return unresolved(`${name} (${label}) is ${manifestSyntax(name)}: ${e instanceof Error ? e.message.split("\n")[0] : "parse failed"}`);
  }
  const at = (v: unknown, key: string): unknown => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>)[key] : undefined);
  const list = at(at(doc, "repo"), "frontend_roots");
  if (list === undefined || list === null) return [];
  const bad = () => unresolved(`${name} (${label}): repo.frontend_roots must be a list of repo-relative directories`);
  if (!Array.isArray(list)) return bad();
  return list.map((entry) => (typeof entry === "string" ? (normRoot(entry) ?? bad()) : bad()));
}

/** The frontend roots listed at any of `revs`. */
async function rootsAt(g: Git, top: string, revs: ReadonlyArray<string>): Promise<string[]> {
  const docs = await Promise.all(revs.map((rev) => manifestAt(g, top, rev, unresolved)));
  return docs.flatMap((doc, i) => (doc === null ? [] : declaredRoots(`base ${revs[i]!.slice(0, 12)}`, doc)));
}

/** Stops when the change cannot be measured from `tip` and some side lists a root; otherwise nothing frontend is at stake. */
async function refuseUnmeasured(g: Git, top: string, base: string, tip: string, fork: Exclude<Fork, { readonly sha: string }>, head: ReadonlyArray<string>): Promise<void> {
  if (head.length === 0 && (await rootsAt(g, top, [tip, ...fork.bases])).length === 0) return;
  unresolved(`the root manifest lists repo.frontend_roots, but base ${base} ${fork.why}${fork.fix === undefined ? "" : `. ${fork.fix}`}`);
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
    const headDoc = await manifestAt(g, top, targetHead, unresolved);
    const head = headDoc === null ? [] : declaredRoots(`head ${targetHead.slice(0, 12)}`, headDoc);
    const tip = await revParse(g, base, top);
    if (tip === null) {
      return unresolved(`base ${base} does not name a commit in this checkout, so frontend roots cannot be verified for --head-sha ${targetHead.slice(0, 12)}`);
    }
    const left = await forkOf(g, top, tip, targetHead);
    if (left.sha === undefined) {
      await refuseUnmeasured(g, top, base, tip, left, head);
      return none;
    }
    const fork = left.sha;
    const baseDoc = await manifestAt(g, top, fork, unresolved);
    const before = baseDoc === null ? [] : declaredRoots("merge-base", baseDoc);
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
  const headDoc = headManifest(top, unresolved);
  const head = headDoc === null ? [] : declaredRoots("working tree", headDoc);
  const tip = await revParse(g, base, top);
  if (tip === null) {
    if (head.length > 0) return unresolved(`the root manifest lists repo.frontend_roots, but base ${base} names no commit in this checkout`);
    return none;
  }
  const left = await forkOf(g, top, tip, "HEAD");
  if (left.sha === undefined) {
    await refuseUnmeasured(g, top, base, tip, left, head);
    return none;
  }
  const fork = left.sha;
  const baseDoc = await manifestAt(g, top, fork, unresolved);
  const before = baseDoc === null ? [] : declaredRoots("merge-base", baseDoc);
  const roots = [...new Set([...head, ...before])];
  if (roots.length === 0) return none;
  const tracked = await changedPaths(g, top, fork);
  const untracked = await untrackedFiles(g, top);
  if (tracked === null || untracked === null) return unresolved(`git could not list the changes since ${base}`);
  const under = (file: string, root: string) => root === "." || file.startsWith(`${root}/`);
  const paths = [...new Set([...tracked, ...untracked])].filter((f) => roots.some((r) => under(f, r))).sort();
  return { roots: roots.filter((r) => paths.some((f) => under(f, r))).sort(), paths };
}
