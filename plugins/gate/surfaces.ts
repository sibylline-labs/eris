/**
 * surfaces.ts — which surfaces a change crosses, for `eris gate check --burden`.
 *
 * Without an explicit `headSha`, the changed paths are the working tree against the merge-base of
 * `<base>` and HEAD: every tracked path the diff names (a delete, and both sides of a rename) plus
 * the untracked ones. With an explicit 40-hex `headSha`, the changed paths are the committed diff
 * between the merge-base of `<base>` and `headSha` and `headSha` itself (working-tree and untracked
 * edits are ignored). Each path resolves to the service holding the most specific `discover.paths`
 * claim over it on either side (`merge-base` or target head, unioned per side so a head edit cannot
 * drop or shadow a merge-base claim; an identical-path tie yields every tied service); a path no
 * claim covers crosses nothing.
 *
 * This build reads the claims of the checkout's root `eris.yaml` only (refusing symlinks and
 * gitlinks). An estate with leaf manifests under the root on either side is refused
 * (`gate-burden-unresolved`) rather than resolved from the root alone: a leaf's narrower claim would
 * own its paths, so the root's answer could name the wrong surface. An estate that opts no manifest
 * into discovery is refused too: no claims means the crossing is unknowable, not empty.
 */

import { lstatSync, readFileSync } from "node:fs";
import { posix } from "node:path";
import { parse as parseYaml } from "yaml";
import { precondition } from "./failure";
import { changedPaths, type Git, knownFiles, mergeBase, ok, repoRoot, revParse, run, untrackedFiles } from "./git";
import { changedBetween } from "./monotone";

const FULL_SHA = /^[0-9a-f]{40}$/i;

export interface Crossed {
  /** Every changed path, git-top-relative, sorted. */
  readonly changed: ReadonlyArray<string>;
  /** The surfaces those paths cross, sorted and distinct. */
  readonly surfaces: ReadonlyArray<string>;
  /** Every surface the estate claims, crossed or not (a rubric name outside it is likely a typo). */
  readonly known: ReadonlyArray<string>;
}

const unresolved = (what: string, fix: string): never => precondition("gate-burden-unresolved", what, fix);

const NEED_DISCOVER = "Opt the repo's eris.yaml docs into discovery (discover.language + discover.paths), or drop --burden.";

/** A repo-relative path, normalized: `./src/` is `src`, `./` is `.`; "" for blank, absolute or `..`-escaping. */
const canonPath = (p: string): string => {
  const t = p.trim();
  if (t === "" || t.startsWith("/")) return "";
  const n = posix.normalize(t).replace(/\/+$/, "");
  if (n === ".." || n.startsWith("../")) return "";
  return n === "" ? "." : n;
};
const normPath = (p: string): string => canonPath(p) || ".";

interface Claim {
  readonly service: string;
  readonly path: string;
}

/** The services holding the most specific claim that covers `file`, sorted and distinct. */
function claimantsOf(file: string, claims: readonly Claim[]): string[] {
  let best = -1;
  let holders = new Set<string>();
  for (const c of claims) {
    const p = normPath(c.path);
    if (!(p === "." || file === p || file.startsWith(`${p}/`))) continue;
    const depth = p === "." ? 0 : p.split("/").length;
    if (depth > best) {
      best = depth;
      holders = new Set([c.service]);
    } else if (depth === best) holders.add(c.service);
  }
  return [...holders].sort();
}

const field = (doc: unknown, path: readonly string[]): unknown =>
  path.reduce<unknown>((v, k) => (v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>)[k] : undefined), doc);
const text = (v: unknown): string => (typeof v === "string" || typeof v === "number" || typeof v === "boolean" ? String(v) : "");

/** Parse a root manifest's claims: none when it does not opt into discovery, else its `discover.paths` under its `service`; fails closed on malformed discover blocks. */
function parseRootClaims(label: string, content: string): Claim[] {
  let doc: unknown;
  try {
    doc = parseYaml(content.replace(/^\uFEFF/, ""));
  } catch (e) {
    return unresolved(`the estate's eris.yaml docs do not parse (${label}): ${e instanceof Error ? e.message.split("\n")[0] : String(e)}`, "Fix the manifest ('eris lint' names it).");
  }
  const paths = field(doc, ["discover", "paths"]);
  if (paths !== undefined && paths !== null && !Array.isArray(paths)) {
    return unresolved(`the estate's discover blocks cannot be read: discover.paths in ${label} must be a list of repo-relative paths`, NEED_DISCOVER);
  }
  const opted = Array.isArray(paths) && paths.length > 0;
  if (!opted) return [];
  const language = text(field(doc, ["discover", "language"]));
  if (language === "") {
    return unresolved(`the estate's discover blocks cannot be read: doc with discover.paths has no discover.language: ${label}`, NEED_DISCOVER);
  }
  if (language !== "python" && language !== "typescript") {
    return unresolved(`the estate's discover blocks cannot be read: unsupported discover.language '${language}' in ${label} (packs: python, typescript)`, NEED_DISCOVER);
  }
  const service = text(field(doc, ["service"]));
  if (service === "") return unresolved(`the estate's discover blocks cannot be read: doc with a discover: block has no service: ${label}`, NEED_DISCOVER);
  const claims: Claim[] = [];
  for (const p of paths) {
    if (p === null || (typeof p !== "string" && typeof p !== "number")) {
      return unresolved(`the estate's discover blocks cannot be read: discover.paths in ${label} contains a non-path entry`, NEED_DISCOVER);
    }
    const normalized = canonPath(String(p));
    if (normalized === "") {
      return unresolved(`the estate's discover blocks cannot be read: invalid discover.paths entry '${String(p)}' in ${label}`, NEED_DISCOVER);
    }
    claims.push({ service, path: normalized });
  }
  return claims;
}

/** Read the working tree's root `eris.yaml`, or null when absent; refuses symlinks and non-regular files. */
function readWorkingTreeRootManifest(top: string): string | null {
  const root = `${top}/eris.yaml`;
  try {
    const st = lstatSync(root);
    if (!st.isFile()) return unresolved(`eris.yaml at ${top} is not a regular file`, "Replace eris.yaml with a regular file.");
    return readFileSync(root, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    return unresolved(`eris.yaml at ${top} could not be read: ${(e as Error).message}`, "Check eris.yaml permissions.");
  }
}

/** Read a committed regular-file root `eris.yaml` at `rev`, or null when absent; refuses symlinks, gitlinks, and git errors. */
async function readRegularRootManifest(g: Git, top: string, rev: string): Promise<string | null> {
  const ls = await run(g, top, ["ls-tree", "-z", rev, "--", "eris.yaml"]);
  if (!ok(ls)) return unresolved(`git could not list eris.yaml at ${rev.slice(0, 12)}`, "Re-run; check git works in this checkout.");
  const entries = ls.stdout.toString("utf8").split("\0").filter((rec) => rec !== "");
  if (entries.length === 0) return null;
  const rec = entries[0]!;
  if (rec.startsWith("120000 ") || rec.startsWith("160000 ")) {
    return unresolved(`eris.yaml at ${rev.slice(0, 12)} is a symlink or gitlink`, "Replace eris.yaml with a regular file.");
  }
  const tab = rec.indexOf("\t");
  if (tab === -1 || rec.slice(tab + 1) !== "eris.yaml" || !rec.slice(0, tab).includes(" blob ")) {
    return unresolved(`eris.yaml at ${rev.slice(0, 12)} is not a regular file`, "Replace eris.yaml with a regular file.");
  }
  const shown = await run(g, top, ["show", `${rev}:eris.yaml`]);
  if (!ok(shown)) return unresolved(`git could not read eris.yaml at ${rev.slice(0, 12)}`, "Re-run; check git works in this checkout.");
  return shown.stdout.toString("utf8");
}

/** Every committed leaf `eris.yaml` below the repo root at `rev`, sorted; fails closed on git errors. */
async function committedLeafManifests(g: Git, top: string, rev: string): Promise<string[]> {
  const r = await run(g, top, ["-c", "core.quotePath=false", "ls-tree", "-r", "-z", "--name-only", rev]);
  if (!ok(r)) {
    return unresolved(
      `the estate under ${top} has git could not list the estate's manifests at ${rev.slice(0, 12)}; this build resolves surfaces from the root eris.yaml's discover.paths only`,
      "Run check --burden with an eris build that walks the whole estate, or drop --burden.",
    );
  }
  return r.stdout
    .toString("utf8")
    .split("\0")
    .filter((f) => f !== "" && f !== "eris.yaml" && posix.basename(f) === "eris.yaml")
    .sort();
}

function refuseLeafManifests(top: string, leaves: readonly string[]): never {
  const named = `leaf manifest(s) ${leaves.slice(0, 3).join(", ")}${leaves.length > 3 ? ", ..." : ""}`;
  return unresolved(
    `the estate under ${top} has ${named}; this build resolves surfaces from the root eris.yaml's discover.paths only`,
    "Run check --burden with an eris build that walks the whole estate, or drop --burden.",
  );
}

/** The surfaces the change since `base` crosses (against explicit 40-hex `headSha` when given, else working tree), by the root `eris.yaml`'s `discover.paths`. */
export async function discoverPathsSurfaces(g: Git, cwd: string, base: string, headSha?: string): Promise<Crossed> {
  if (headSha !== undefined && !FULL_SHA.test(headSha)) {
    return unresolved(`--head-sha '${headSha.slice(0, 40)}' is not a full 40-hex commit sha`, 'Pass the PR head\'s full sha: --head-sha "$(git rev-parse HEAD)".');
  }
  const top = await repoRoot(g, cwd);
  if (top === null) return unresolved(`--base ${base}: ${cwd} is not inside a git checkout`, "Run check from a checkout of the changed repo.");
  const tip = await revParse(g, base, top);
  if (tip === null) return unresolved(`--base ${base}: does not name a commit in this checkout`, "Name a branch, tag or sha this checkout has (fetch it first in a shallow clone).");

  if (headSha !== undefined) {
    const wanted = headSha.toLowerCase();
    const targetHead = await revParse(g, wanted, top);
    if (targetHead === null || targetHead.toLowerCase() !== wanted) {
      return unresolved(`--head-sha ${headSha.slice(0, 12)}: does not name a commit in this checkout`, "Fetch the PR head commit in this checkout, or pass a valid 40-hex --head-sha.");
    }
    const fork = await mergeBase(g, top, tip, targetHead);
    if (fork === null) return unresolved(`--base ${base}: shares no history with ${targetHead.slice(0, 12)}`, "Name the branch this change forked from.");
    const tracked = await changedBetween(g, top, fork, targetHead);
    if (tracked === null) {
      return unresolved(`--base ${base}: git could not list the changes between ${base} and ${targetHead.slice(0, 12)}`, "Re-run; check git works in this checkout.");
    }
    const headLeaves = await committedLeafManifests(g, top, targetHead);
    const baseLeaves = fork === targetHead ? [] : await committedLeafManifests(g, top, fork);
    const leaves = [...new Set([...headLeaves, ...baseLeaves])].sort();
    if (leaves.length > 0) return refuseLeafManifests(top, leaves);

    const headText = await readRegularRootManifest(g, top, targetHead);
    const baseText = fork === targetHead ? headText : await readRegularRootManifest(g, top, fork);
    if (headText === null && baseText === null) {
      return unresolved(`no eris.yaml at ${targetHead.slice(0, 12)} or merge-base ${fork.slice(0, 12)}, so no discover.paths to resolve surfaces from`, NEED_DISCOVER);
    }
    const headClaims = headText === null ? [] : parseRootClaims(`eris.yaml (${targetHead.slice(0, 12)})`, headText);
    const baseClaims = baseText === null ? [] : parseRootClaims(`eris.yaml (merge-base ${fork.slice(0, 12)})`, baseText);
    if (headClaims.length === 0 && baseClaims.length === 0) {
      return unresolved(`no eris.yaml at ${targetHead.slice(0, 12)} or merge-base claims discover.paths`, NEED_DISCOVER);
    }
    const changed = [...new Set(tracked)].sort();
    const surfaces = [...new Set(changed.flatMap((f) => [...claimantsOf(f, baseClaims), ...claimantsOf(f, headClaims)]))].sort();
    const known = [...new Set([...baseClaims, ...headClaims].map((c) => c.service))].sort();
    return { changed, surfaces, known };
  }

  const fork = await mergeBase(g, top, tip, "HEAD");
  if (fork === null) return unresolved(`--base ${base}: shares no history with HEAD`, "Name the branch this change forked from.");
  const tracked = await changedPaths(g, top, fork);
  const untracked = await untrackedFiles(g, top);
  if (tracked === null || untracked === null) return unresolved(`--base ${base}: git could not list the changes`, "Re-run; check 'git status' works in this checkout.");

  const files = await knownFiles(g, top);
  if (files === null) {
    return unresolved(
      `the estate under ${top} has git could not list the estate's manifests; this build resolves surfaces from the root eris.yaml's discover.paths only`,
      "Run check --burden with an eris build that walks the whole estate, or drop --burden.",
    );
  }
  const wtLeaves = files.filter((f) => f !== "eris.yaml" && posix.basename(f) === "eris.yaml");
  const baseLeaves = await committedLeafManifests(g, top, fork);
  const leaves = [...new Set([...wtLeaves, ...baseLeaves])].sort();
  if (leaves.length > 0) return refuseLeafManifests(top, leaves);

  const headText = readWorkingTreeRootManifest(top);
  const baseText = await readRegularRootManifest(g, top, fork);
  if (headText === null && baseText === null) return unresolved(`no eris.yaml at ${top}, so no discover.paths to resolve surfaces from`, NEED_DISCOVER);
  const headClaims = headText === null ? [] : parseRootClaims(`${top}/eris.yaml`, headText);
  const baseClaims = baseText === null ? [] : parseRootClaims(`eris.yaml (merge-base ${fork.slice(0, 12)})`, baseText);
  if (headClaims.length === 0 && baseClaims.length === 0) return unresolved(`no eris.yaml under ${top} claims discover.paths`, NEED_DISCOVER);

  const changed = [...new Set([...tracked, ...untracked])].sort();
  const surfaces = [...new Set(changed.flatMap((f) => [...claimantsOf(f, baseClaims), ...claimantsOf(f, headClaims)]))].sort();
  const known = [...new Set([...baseClaims, ...headClaims].map((c) => c.service))].sort();
  return { changed, surfaces, known };
}
