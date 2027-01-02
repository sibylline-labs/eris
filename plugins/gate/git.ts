/**
 * git.ts — the git reads the gate verbs make, through the SDK's `runCommand` (argv only, a deadline
 * on every call): where a checkout's top is, what a ref names, what changed since a base, which
 * worktree has a branch, a remote's `owner/name`, and the clone-root map (`~/.eris/clones.json`) that
 * says where a repo slug is checked out.
 *
 * Every call is directory-scoped with `-C`. Outcomes are values: a failed git read is null or an
 * empty list, and the verb decides what that means.
 */

// lift-candidate: git-read-helpers — checkout top, rev-parse, merge-base, changed paths, worktree-for-branch, remote slug

import { readFileSync, statSync } from "node:fs";
import { remoteSlug, withoutBearers } from "../../src/cli/gateway";
import { runCommand, type RunResult } from "../../src/cli/plugin";

export { remoteSlug };

export type Env = Record<string, string | undefined>;

/** How git is run: a command line and its environment. Tests read git for real; `memoReads` shares identical reads. */
export interface Git {
  readonly env: Env;
  run(argv: readonly string[], opts?: { readonly env?: Env; readonly timeoutMs?: number }): Promise<RunResult>;
}

const TIMEOUT_MS = 600_000;
const INSPECT_TIMEOUT_MS = 60_000;

/**
 * Git, and `gh`, through the SDK's subprocess adapter. A child runs without any eris bearer or capability
 * (`GH_TOKEN` stays); `env` is the verb's own, for what reads it in this process.
 */
export function liveGit(env: Env): Git {
  return { env, run: (argv, opts) => runCommand(argv, { env: withoutBearers(opts?.env ?? env), timeoutMs: opts?.timeoutMs ?? TIMEOUT_MS }) };
}

/**
 * `g` with each distinct git invocation run once: a later identical call (same argv, `g`'s own env)
 * shares the first one's result. For a verb that only reads git while it runs (`gate check`, whose
 * artifact checks probe the same repo once per receipt); never for one that writes.
 */
export function memoReads(g: Git): Git {
  const seen = new Map<string, Promise<RunResult>>();
  return {
    env: g.env,
    run: (argv, opts) => {
      if (opts?.env !== undefined && opts.env !== g.env) return g.run(argv, opts);
      const key = JSON.stringify(argv);
      let r = seen.get(key);
      if (r === undefined) {
        r = g.run(argv, opts);
        seen.set(key, r);
      }
      return r;
    },
  };
}

/** `$( … )`: every trailing newline removed. */
const captured = (b: Buffer): string => b.toString("utf8").replace(/\n+$/, "");

export const ok = (r: RunResult): boolean => r.kind === "ok";

/** `git -C <dir> …`, or plain `git …` for an empty dir. */
export function run(g: Git, dir: string, args: readonly string[]): Promise<RunResult> {
  return g.run(dir !== "" ? ["git", "-C", dir, ...args] : ["git", ...args]);
}

/** A read that takes no repository lock. */
function inspect(g: Git, dir: string, args: readonly string[]): Promise<RunResult> {
  return g.run(["git", "-C", dir, ...args], { env: { ...g.env, GIT_OPTIONAL_LOCKS: "0" }, timeoutMs: INSPECT_TIMEOUT_MS });
}

/** The enclosing checkout's physical toplevel, or null. */
export async function repoRoot(g: Git, dir = "."): Promise<string | null> {
  const r = await run(g, dir, ["rev-parse", "--show-toplevel"]);
  return ok(r) ? captured(r.stdout) : null;
}

/** The lowercased 12-hex HEAD SHA when HEAD in `dir`'s checkout is a merge commit (2+ parents), else null. */
export async function mergeCommitHead(g: Git, dir: string): Promise<string | null> {
  const root = await repoRoot(g, dir);
  if (root === null) return null;
  const r = await run(g, root, ["cat-file", "-p", "HEAD"]);
  if (!ok(r)) return null;
  const text = r.stdout.toString("utf8");
  const headerEnd = text.indexOf("\n\n");
  const header = headerEnd === -1 ? text : text.slice(0, headerEnd);
  const parents = header.split("\n").filter((line) => line.startsWith("parent ") && FULL_SHA.test(line.slice("parent ".length)));
  if (parents.length < 2) return null;
  const head = await revParse(g, "HEAD", root);
  if (head === null || !FULL_SHA.test(head)) return null;
  return head.slice(0, 12).toLowerCase();
}

/** The full sha of `rev`, or null when it does not resolve. */
export async function revParse(g: Git, rev: string, dir = "."): Promise<string | null> {
  const r = await run(g, dir, ["rev-parse", "--verify", "--quiet", `${rev}^{commit}`]);
  if (!ok(r)) return null;
  const out = captured(r.stdout);
  return out === "" ? null : out;
}

const isOptionOrEmpty = (rev: string): boolean => rev === "" || /^-/.test(rev);

/** Where two commits left each other, or why no one commit says: `why` completes "<base> ...", and `bases` holds every merge-base there is. */
export type Fork =
  | { readonly sha: string }
  | { readonly sha?: undefined; readonly bases: ReadonlyArray<string>; readonly why: string; readonly fix?: string };

const MERGE_THE_BASE = "Merge the base into the branch, which leaves one merge-base, then re-run. If --base is not the branch this change targets, pass that one.";

/**
 * The one merge-base of `a` and `b`. Two branches that have merged each other can have several, and each
 * shows another change: judged from one of them, a merge that throws the base's work away reads as no
 * change at all. git lists them in date order, so none is picked.
 */
// lift-candidate: git-read-helpers — the sole merge-base, or why there is none
export async function forkOf(g: Git, dir: string, a: string, b: string): Promise<Fork> {
  const r = isOptionOrEmpty(a) || isOptionOrEmpty(b) ? null : await inspect(g, dir, ["merge-base", "--all", a, b]);
  const bases = r !== null && ok(r) ? r.stdout.toString("utf8").split("\n").filter((l) => l !== "") : [];
  if (bases.length === 1) return { sha: bases[0]! };
  const other = FULL_SHA.test(b) ? b.slice(0, 12) : b;
  if (bases.length === 0) return { bases, why: `shares no history with ${other}` };
  return { bases, why: `has ${bases.length} merge-bases with ${other} (${bases.map((s) => s.slice(0, 12)).join(", ")}), and each shows a different change`, fix: MERGE_THE_BASE };
}

/** Whether `ancestor` is `descendant` or in its history; no when either does not resolve. */
export async function isAncestor(g: Git, dir: string, ancestor: string, descendant: string): Promise<boolean> {
  return ok(await run(g, dir, ["merge-base", "--is-ancestor", ancestor, descendant]));
}

/** Every path the working tree changes against `rev` (deletes, both sides of a rename, and submodule gitlink updates), or null when git failed. */
export async function changedPaths(g: Git, dir: string, rev: string): Promise<string[] | null> {
  if (isOptionOrEmpty(rev)) return null;
  const r = await inspect(g, dir, ["-c", "core.quotePath=false", "diff", "--name-only", "--no-renames", "-z", "--no-ext-diff", "--ignore-submodules=dirty", rev, "--"]);
  return ok(r) ? r.stdout.toString("utf8").split("\0").filter((p) => p !== "") : null;
}

/** Untracked, non-ignored paths relative to `dir` (the toplevel), or null when git failed. */
export async function untrackedFiles(g: Git, dir: string): Promise<string[] | null> {
  const r = await inspect(g, dir, ["ls-files", "--others", "--exclude-standard", "-z"]);
  return ok(r) ? r.stdout.toString("utf8").split("\0").filter((p) => p !== "") : null;
}

/** Every path git knows under `dir` (tracked, or untracked and not ignored), or null when git failed. */
export async function knownFiles(g: Git, dir: string): Promise<string[] | null> {
  const r = await inspect(g, dir, ["ls-files", "--cached", "--others", "--exclude-standard", "-z"]);
  return ok(r) ? r.stdout.toString("utf8").split("\0").filter((p) => p !== "") : null;
}

/** The worktree with `branch` checked out, or null. */
export async function worktreeForBranch(g: Git, repo: string, branch: string): Promise<{ readonly path: string } | null> {
  const r = await run(g, repo, ["worktree", "list", "--porcelain"]);
  if (!ok(r)) return null;
  let path = "";
  let hit = false;
  for (const line of r.stdout.toString("utf8").split("\n")) {
    if (line === "") {
      if (hit) return { path };
      path = "";
      continue;
    }
    if (line.startsWith("worktree ")) path = line.slice("worktree ".length);
    else if (line === `branch refs/heads/${branch}`) hit = true;
  }
  return hit ? { path } : null;
}

/** The `origin` remote's `owner/repo`, or null when the checkout has no hosted origin. */
export async function originSlug(g: Git, cwd: string): Promise<string | null> {
  const r = await run(g, cwd, ["remote", "get-url", "origin"]);
  return ok(r) ? remoteSlug(r.stdout.toString("utf8").trim()) : null;
}

/** The last path component of a slug or remote URL, minus `.git`, lowercased. */
export function repoName(raw: string): string {
  let s = raw.replace(/\/+$/, "");
  if (s.endsWith(".git")) s = s.slice(0, -4);
  s = s.replace(/\/+$/, "");
  s = s.slice(s.lastIndexOf("/") + 1);
  s = s.slice(s.lastIndexOf(":") + 1);
  return s.replace(/[A-Z]/g, (c) => c.toLowerCase());
}

const isCheckout = (p: string): boolean => {
  try {
    statSync(`${p}/.git`);
    return true;
  } catch {
    return false;
  }
};

/** The clone-root map's path: `ERIS_CLONES_FILE`, else `~/.eris/clones.json`. */
const clonesFile = (env: Env): string => env.ERIS_CLONES_FILE || `${env.HOME ?? ""}/.eris/clones.json`;

/** The clone-root map's `slug -> path` rows, or none when the file is absent or not a map. */
function cloneRows(env: Env): Array<[string, string]> {
  let doc: unknown;
  try {
    doc = JSON.parse(readFileSync(clonesFile(env), "utf8"));
  } catch {
    return [];
  }
  const clones = doc !== null && typeof doc === "object" && !Array.isArray(doc) ? (doc as { clones?: unknown }).clones : undefined;
  if (clones === null || typeof clones !== "object" || Array.isArray(clones)) return [];
  const rows = Object.entries(clones as Record<string, unknown>);
  return rows.every(([, v]) => typeof v === "string") ? (rows as Array<[string, string]>) : [];
}

/** The recorded checkout of `slug` (its exact key, else the one entry with the same repo name), or null. */
export function cloneRoot(env: Env, slug: string): string | null {
  if (slug === "") return null;
  const rows = cloneRows(env);
  let path = rows.find(([k]) => k === slug)?.[1].replace(/\n+$/, "") ?? "";
  if (path === "" || path === "null") {
    const want = repoName(slug);
    const matches = want === "" ? [] : rows.filter(([k]) => repoName(k) === want);
    if (matches.length !== 1) return null;
    path = matches[0]![1];
  }
  if (path === "" || path === "null") return null;
  return isCheckout(path) ? path : null;
}

/** The directory gate notes are committed under: a commit that changes only these stays bound to its head. */
export const NOTE_PREFIX = "thoughts/";

/** `sameCode`: unbound by something other than the change's code, which is the same outside `NOTE_PREFIX`. */
export type CommitBound = { readonly bound: true } | { readonly bound: false; readonly why: string; readonly sameCode?: true };

export const FULL_SHA = /^[0-9a-f]{40}$/i;

/**
 * Whether commit `c` is `head`, or an ancestor of `head` with only `NOTE_PREFIX` paths changed since and
 * no merge between them. Both must be full 40-hex SHAs. An equal tree across a merge can mean the other
 * side's work was thrown away (`-s ours`, a merge then reverted, a side commit that dropped it first), and
 * nothing here knows which side is the base; `gateBoundToHead` (landing.ts) does.
 */
export async function commitBoundToHead(g: Git, top: string, c: string, head: string): Promise<CommitBound> {
  if (!FULL_SHA.test(c)) return { bound: false, why: `recorded commit '${c.slice(0, 40)}' is not a full 40-hex commit sha` };
  if (!FULL_SHA.test(head)) return { bound: false, why: `head '${head.slice(0, 40)}' is not a full 40-hex commit sha` };
  const lc = c.toLowerCase();
  const lh = head.toLowerCase();
  if (lc === lh) return { bound: true };
  if (!ok(await run(g, top, ["merge-base", "--is-ancestor", lc, lh]))) {
    return { bound: false, why: `recorded at ${lc.slice(0, 12)}, which is not an ancestor of the head ${lh.slice(0, 12)}` };
  }
  const diff = await run(g, top, ["-c", "core.quotePath=false", "diff", "--name-only", "--no-renames", "-z", "--no-ext-diff", "--ignore-submodules=none", lc, lh, "--"]);
  if (!ok(diff)) return { bound: false, why: `git could not diff ${lc.slice(0, 12)}..${lh.slice(0, 12)}` };
  const code = diff.stdout.toString("utf8").split("\0").filter((p) => p !== "" && !p.startsWith(NOTE_PREFIX));
  if (code.length > 0) return { bound: false, why: `${code.length} path(s) changed after it was recorded at ${lc.slice(0, 12)} (${code.slice(0, 3).join(", ")})` };
  const merges = await run(g, top, ["rev-list", "--min-parents=2", "--max-count=1", lh, `^${lc}`, "--"]);
  if (!ok(merges)) return { bound: false, why: `git could not list the commits ${lc.slice(0, 12)}..${lh.slice(0, 12)}` };
  const merge = captured(merges.stdout);
  return merge === "" ? { bound: true } : { bound: false, why: `a merge (${merge.slice(0, 12)}) came after it was recorded at ${lc.slice(0, 12)}, and may have dropped the other side's work`, sameCode: true };
}

/** What changed from commit `from` to `to`, as `path -> "<modes> <blobs> <status>"`, gate notes left out; null when git failed. A path is its raw bytes as latin1, so two names that are not UTF-8 stay two. */
export async function netEntries(g: Git, top: string, from: string, to: string): Promise<Map<string, string> | null> {
  const r = await run(g, top, ["diff-tree", "-r", "--raw", "-z", "--no-abbrev", "--no-renames", "--ignore-submodules=none", from, to, "--"]);
  if (!ok(r)) return null;
  const fields = r.stdout.toString("latin1").split("\0");
  if (fields.pop() !== "" || fields.length % 2 !== 0) return null;
  const out = new Map<string, string>();
  for (let i = 0; i < fields.length; i += 2) {
    const path = fields[i + 1]!;
    if (!path.startsWith(NOTE_PREFIX)) out.set(path, fields[i]!);
  }
  return out;
}

/** Every path some first-parent step from `from` to `to` changed, an edit later undone included, as `netEntries` spells paths; null when git failed. */
export async function steppedPaths(g: Git, top: string, from: string, to: string): Promise<string[] | null> {
  const r = await run(g, top, [
    ...["log", "--first-parent", "--diff-merges=first-parent", "--name-only", "--format=", "-z", "--no-renames", "--no-relative", "--no-ext-diff", "--no-show-signature", "--ignore-submodules=none"],
    ...[`${from}..${to}`, "--"],
  ]);
  return ok(r) ? [...new Set(r.stdout.toString("latin1").split("\0").filter((p) => p !== ""))] : null;
}

/** The one merge-base of `a` and `b`, or null when git fails or they have none or several. */
export async function soleMergeBase(g: Git, top: string, a: string, b: string): Promise<string | null> {
  return (await forkOf(g, top, a, b)).sha ?? null;
}

/** `from`'s first-parent commits back to `stop`, each with its parents, newest first; null when git fails or `stop` is not on that chain. */
export async function firstParentsTo(g: Git, top: string, from: string, stop: string): Promise<string[][] | null> {
  const r = await run(g, top, ["rev-list", "--first-parent", "--parents", from, `^${stop}`, "--"]);
  if (!ok(r)) return null;
  const rows = r.stdout.toString("utf8").split("\n").filter((l) => l !== "").map((l) => l.split(" "));
  let next = from;
  for (const [sha, first] of rows) {
    if (sha !== next || first === undefined) return null;
    next = first;
  }
  return next === stop ? rows : null;
}

/** Whether `merge`'s tree is git's clean merge of `first` and `second` (`merge-tree --write-tree`); any conflict or error is no. */
export async function isCleanMerge(g: Git, top: string, merge: string, first: string, second: string): Promise<boolean> {
  const [merged, tree] = await Promise.all([run(g, top, ["merge-tree", "--write-tree", first, second]), run(g, top, ["rev-parse", "--verify", `${merge}^{tree}`])]);
  if (!ok(merged) || !ok(tree)) return false;
  const oid = merged.stdout.toString("utf8").split("\n")[0]?.trim() ?? "";
  return oid !== "" && oid === tree.stdout.toString("utf8").trim();
}

/** Single-word POSIX/ANSI-C shell escaping so printed commands copy cleanly even when paths hold spaces or control chars. */
// lift-candidate: shell-quote — POSIX/ANSI-C single-word shell escaping
export function shellQuote(s: string): string {
  if (s === "") return "''";
  if (/[\x00-\x1f\x7f]/.test(s)) {
    let out = "$'";
    for (const ch of s) {
      const c = ch.codePointAt(0)!;
      if (ch === "\\") out += "\\\\";
      else if (ch === "'") out += "\\'";
      else if (ch === "\t") out += "\\t";
      else if (ch === "\n") out += "\\n";
      else if (ch === "\r") out += "\\r";
      else if (c === 0x1b) out += "\\E";
      else if (c < 0x20 || c === 0x7f) out += `\\${c.toString(8).padStart(3, "0")}`;
      else out += ch;
    }
    return `${out}'`;
  }
  let out = "";
  [...s].forEach((ch, i) => {
    if (" \t\n'\"\\|&;()<>!{}*[?]^$`,".includes(ch) || (i === 0 && (ch === "~" || ch === "#"))) out += `\\${ch}`;
    else out += ch;
  });
  return out;
}
