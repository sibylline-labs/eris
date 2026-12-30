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

/** The full sha of `rev`, or null when it does not resolve. */
export async function revParse(g: Git, rev: string, dir = "."): Promise<string | null> {
  const r = await run(g, dir, ["rev-parse", "--verify", "--quiet", `${rev}^{commit}`]);
  if (!ok(r)) return null;
  const out = captured(r.stdout);
  return out === "" ? null : out;
}

const isOptionOrEmpty = (rev: string): boolean => rev === "" || /^-/.test(rev);

/** The best common ancestor of `a` and `b`, or null when they share none. */
export async function mergeBase(g: Git, dir: string, a: string, b: string): Promise<string | null> {
  if (isOptionOrEmpty(a) || isOptionOrEmpty(b)) return null;
  const r = await inspect(g, dir, ["merge-base", a, b]);
  if (!ok(r)) return null;
  const out = captured(r.stdout);
  return out === "" ? null : out;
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

export type CommitBound = { readonly bound: true } | { readonly bound: false; readonly why: string };

const FULL_SHA = /^[0-9a-f]{40}$/i;

/** Whether commit `c` is `head`, or an ancestor of `head` with only `NOTE_PREFIX` paths changed since. Both must be full 40-hex SHAs. */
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
  return code.length === 0 ? { bound: true } : { bound: false, why: `${code.length} path(s) changed after it was recorded at ${lc.slice(0, 12)} (${code.slice(0, 3).join(", ")})` };
}

/** What changed from commit `from` to `to`, as `path -> "<modes> <blobs> <status>"`, gate notes left out; null when git failed. A path is its raw bytes as latin1, so two names that are not UTF-8 stay two. */
async function netEntries(g: Git, top: string, from: string, to: string): Promise<Map<string, string> | null> {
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

/** The one merge-base of `a` and `b`, or null when git fails or they have none or several. */
async function soleMergeBase(g: Git, top: string, a: string, b: string): Promise<string | null> {
  const r = await run(g, top, ["merge-base", "--all", a, b]);
  const found = ok(r) ? r.stdout.toString("utf8").split("\n").filter((l) => l !== "") : [];
  return found.length === 1 ? found[0]! : null;
}

/** `from`'s first-parent commits back to `stop`, each with its parents, newest first; null when git fails or `stop` is not on that chain. */
async function firstParentsTo(g: Git, top: string, from: string, stop: string): Promise<string[][] | null> {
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

/** The base a branch lands on, and which of its changed paths void a receipt recorded before a base merge (default: any). */
export interface NetBinding {
  /** The tip of the branch the change lands on, verified by the caller; null keeps the strict binding. */
  readonly base: string | null;
  readonly voids?: ((path: string) => boolean) | undefined;
  /** Whether what the receipt was judged against is the same at both merge-bases; false voids it. Omitted: not compared. */
  readonly sameBar?: ((forkThen: string, forkNow: string) => Promise<boolean>) | undefined;
}

/**
 * `commitBoundToHead`, decided across merges of `base` by the branch's own change: when only such merges
 * and gate-note commits follow `c` on `head`'s first-parent chain, `c` is bound exactly when the branch's
 * net change against its merge-base has the same blobs at both. A base commit in a file the branch
 * changes, a conflict resolution, an edit hidden in the merge and a merge that drops the base's side each
 * move an entry. Any other history keeps the strict answer.
 *
 * A merged commit and both merge-bases must be on `base`'s first-parent chain. One of the branch's own
 * commits that landed through its own merge is not, and as a merge-base it would hide the part of the
 * reviewed change that landed, reverted since or not.
 */
export async function netBoundToHead(g: Git, top: string, c: string, head: string, at: NetBinding): Promise<CommitBound> {
  const strict = await commitBoundToHead(g, top, c, head);
  if (at.base === null || ![c, head, at.base].every((s) => FULL_SHA.test(s))) return strict;
  const [lc, lh, base] = [c.toLowerCase(), head.toLowerCase(), at.base.toLowerCase()];
  if (lc === lh) return strict;
  const since = await firstParentsTo(g, top, lh, lc);
  if (since === null) return strict;
  let merges = 0;
  for (const [sha, first, second, ...more] of since) {
    if (more.length > 0) return strict;
    if (second === undefined) {
      const own = await netEntries(g, top, first!, sha!);
      if (own === null || own.size > 0) return strict;
    } else {
      if ((await firstParentsTo(g, top, base, second)) === null) return strict;
      merges++;
    }
  }
  if (merges === 0) return strict;
  const [forkThen, forkNow] = await Promise.all([soleMergeBase(g, top, base, lc), soleMergeBase(g, top, base, lh)]);
  // A receipt recorded on the base itself has no branch change to compare.
  if (forkThen === null || forkNow === null || forkThen === lc) return strict;
  for (const fork of [forkThen, forkNow]) if ((await firstParentsTo(g, top, base, fork)) === null) return strict;
  if (at.sameBar !== undefined && !(await at.sameBar(forkThen, forkNow))) {
    return { bound: false, why: `a merge of the base after it was recorded at ${lc.slice(0, 12)} changed the surface it was judged against` };
  }
  const [then, now] = await Promise.all([netEntries(g, top, forkThen, lc), netEntries(g, top, forkNow, lh)]);
  if (then === null || now === null) return { bound: false, why: `git could not compare this change at ${lc.slice(0, 12)} and ${lh.slice(0, 12)}` };
  const named = (raw: string): string => Buffer.from(raw, "latin1").toString("utf8");
  const moved = [...new Set([...then.keys(), ...now.keys()])]
    // On an unmoved tree, an entry only the earlier side has is one the base now holds as reviewed.
    .filter((p) => then.get(p) !== now.get(p) && !(strict.bound && !now.has(p)) && (at.voids?.(named(p)) ?? true))
    .map(named)
    .sort();
  return moved.length === 0
    ? { bound: true }
    : { bound: false, why: `a merge of the base after it was recorded at ${lc.slice(0, 12)} moved ${moved.length} path(s) of this change (${moved.slice(0, 3).join(", ")})` };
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
