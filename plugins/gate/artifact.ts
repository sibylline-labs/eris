/**
 * artifact.ts — where a receipt's artifact lives, independent of the directory a verb runs in.
 *
 * record: a file inside a checkout whose `origin` is a hosted remote becomes `{git, repo: <owner/name>,
 * ref: <branch, or HEAD's sha when detached>, commit, path: <repo-relative>}`, after checking its bytes
 * are committed at HEAD and HEAD is pushed; anything else is `{file, path: <absolute>}`.
 *
 * check reads the bytes back the same way from any cwd. `ref` only locates them; drift is judged on
 * the bytes:
 *   1. candidate checkouts of `repo`: the cwd's checkout, the clone-root map's clone
 *      (`~/.eris/clones.json`), and the harness clone (`ERIS_HARNESS_CLONE`, else `~/.eris/harness`),
 *      each verified to have origin slug `repo`, ranked so a checkout holding `commit` (or a newer tip
 *      on `ref`, or dirty edits on `ref`) leads a stale checkout on another branch;
 *   2. at `ref` across ranked checkouts: a worktree with `ref` checked out gives its working file
 *      (unless clean and strictly behind `origin/<ref>`, where `origin/<ref>` answers); otherwise
 *      `git show` of `ref` (`origin/<ref>` before a stale local branch that is its strict ancestor);
 *   3. only when `ref` holds no file at `path` in any checkout: the checkout's working file and each
 *      of the issue's branches (a local or `origin/` branch whose name has the issue key after `/` or
 *      at its start and before `-` or its end). Every copy found must carry the recorded sha256: one
 *      that differs is returned, so it reads `drift` whatever the branch names.
 * Nothing found is `unresolved`, never a guess.
 */

import { existsSync, lstatSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { type GateArtifact, type GateReceipt, headMatches, isSafeGitArtifactPath, sha256Hex } from "eris/gates-contract";
import { precondition } from "./failure";
import { cloneRoot, type CommitBound, commitBoundToHead, type Git, isAncestor, ok, remoteSlug, repoRoot, revParse, run, soleMergeBase, worktreeForBranch } from "./git";

const real = (p: string): string => {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
};

const sameRepo = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

async function originSlug(g: Git, dir: string): Promise<string | null> {
  const r = await run(g, dir, ["remote", "get-url", "origin"]);
  return ok(r) ? remoteSlug(r.stdout.toString("utf8")) : null;
}

const statusArgs = (path: string) => ["-c", "core.quotePath=false", "status", "--porcelain", "--untracked-files=all", "--", path];

/** The push check's deadline per git call: past it the commit reads as not pushed. */
const PUSH_CHECK_TIMEOUT_MS = 60_000;
/** Tips per `rev-list` call, so its argv stays under the OS limit. */
const TIPS_PER_CALL = 1000;

/**
 * Whether `origin` holds `commit`. Local `refs/remotes/origin/*` refs answer first; a detached
 * worktree built from a sibling's object store can hold a pushed commit while none of them does, so
 * only then `git ls-remote origin` is queried (read-only, no fetch): a tip equal to `commit`, or a
 * tip present locally that descends from it. An unreachable origin or a tip this checkout lacks
 * proves nothing, so it reads as not pushed.
 *
 * A tip is never named to git before the local object list shows it is present: in a partial clone,
 * git fetches an absent object it is asked about, and an origin can advertise thousands of tips. The
 * number of git calls therefore does not grow with each tip.
 */
async function pushedToOrigin(g: Git, root: string, commit: string): Promise<boolean> {
  const local = await run(g, root, ["for-each-ref", `--contains=${commit}`, "--format=%(refname)", "refs/remotes/origin"]);
  if (ok(local) && local.stdout.toString("utf8").trim() !== "") return true;
  const bounded = (args: readonly string[]) => g.run(["git", "-C", root, ...args], { timeoutMs: PUSH_CHECK_TIMEOUT_MS });
  const remote = await bounded(["ls-remote", "origin"]);
  if (!ok(remote)) return false;
  const tips = new Set(remote.stdout.toString("utf8").split("\n").map((l) => l.split("\t")[0]!.trim()).filter((sha) => sha !== ""));
  if (tips.has(commit)) return true;
  // Lists only the objects this checkout (and its alternates) already holds.
  const held = await bounded(["cat-file", "--batch-all-objects", "--unordered", "--batch-check=%(objectname) %(objecttype)"]);
  if (!ok(held)) return false;
  const heldTips = new Set<string>();
  for (const line of held.stdout.toString("utf8").split("\n")) {
    const [sha, type] = line.split(" ");
    if (type === "commit" && tips.has(sha!)) heldTips.add(sha!);
  }
  const candidates = [...heldTips];
  for (let i = 0; i < candidates.length; i += TIPS_PER_CALL) {
    // Prints `commit` unless one of these tips reaches it.
    const unreached = await bounded(["rev-list", "--max-count=1", commit, "--not", ...candidates.slice(i, i + TIPS_PER_CALL)]);
    if (ok(unreached) && unreached.stdout.toString("utf8").trim() === "") return true;
  }
  return false;
}

/** record's view of `path`: a `git` locator for a committed, pushed file in a hosted checkout, else an absolute `file`. */
export async function locateArtifact(g: Git, cwd: string, path: string, sha256: string): Promise<GateArtifact> {
  const abs = real(isAbsolute(path) ? path : resolve(cwd, path));
  const root = await repoRoot(g, dirname(abs));
  const slug = root === null ? null : await originSlug(g, root);
  const rel = root === null ? "" : relative(real(root), abs).split("\\").join("/");
  if (root === null || slug === null || rel === "" || rel.startsWith("..") || isAbsolute(rel) || rel === ".git" || rel.startsWith(".git/")) {
    return { _tag: "file", path: abs, sha256 };
  }
  const commit = await revParse(g, "HEAD", root);
  const status = commit === null ? null : await run(g, root, statusArgs(rel));
  const blob = commit === null ? null : await run(g, root, ["show", `HEAD:${rel}`]);
  if (commit === null || status === null || !ok(status) || status.stdout.toString("utf8").trim() !== "" || blob === null || !ok(blob) || sha256Hex(blob.stdout) !== sha256) {
    return precondition(
      "gate-artifact-uncommitted",
      `--artifact ${path}: in-repo artifact ${rel} is not committed at HEAD (commit and push first)`,
      `Commit and push first:\n  git add ${rel} && git commit -m "..." && git push`,
    );
  }
  if (!(await pushedToOrigin(g, root, commit))) {
    return precondition(
      "gate-artifact-uncommitted",
      `--artifact ${path}: commit ${commit.slice(0, 12)} holding ${rel} is not pushed to origin (commit and push first)`,
      "Commit and push first:\n  git push -u origin HEAD",
    );
  }
  const branch = await run(g, root, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
  const b = ok(branch) ? branch.stdout.toString("utf8").trim() : "";
  return { _tag: "git", repo: slug, ref: b !== "" ? b : commit, commit, path: rel, sha256 };
}

/** The evidence line that lets `check` re-derive an oversized `final-gates.diff` from git. */
const REBUILD_LINE = /^diff-rebuild: repo=(\S+) base=([0-9a-f]{40}) head=([0-9a-f]{40})$/;
const GIT_DIFF_ARGS = ["diff", "--no-ext-diff", "--no-color"] as const;

/**
 * `git diff base head` whose bytes hash to `sha256`, or null. An abbreviated `index a..b` width follows
 * the object count of the checkout (`core.abbrev=auto`), so the same diff reads differently across
 * clones. Full-index bytes are width-independent and tried first; the checkout's default and every fixed
 * width then cover receipts recorded with abbreviated hashes.
 */
async function diffMatching(g: Git, root: string, base: string, head: string, sha256: string): Promise<Buffer | null> {
  const variants: ReadonlyArray<ReadonlyArray<string>> = [
    ["--full-index"],
    [],
    ...Array.from({ length: 33 }, (_, i) => [`--abbrev=${7 + i}`]),
  ];
  for (const extra of variants) {
    const diff = await run(g, root, [...GIT_DIFF_ARGS, ...extra, base, head]);
    if (ok(diff) && sha256Hex(diff.stdout) === sha256) return diff.stdout;
  }
  return null;
}

/**
 * record's rebuild evidence for a `file` artifact named `final-gates.diff` with a `final-gates.base`
 * beside it: the `diff-rebuild:` line, or null when the base is absent, `origin` is not hosted, or
 * `git diff <base> HEAD` in the checkout does not match `sha256`.
 */
export async function rebuildEvidence(g: Git, cwd: string, path: string, sha256: string): Promise<string | null> {
  const abs = real(isAbsolute(path) ? path : resolve(cwd, path));
  if (basename(abs) !== "final-gates.diff") return null;
  const baseBytes = readOr(join(dirname(abs), "final-gates.base"));
  const base = baseBytes === null ? "" : Buffer.from(baseBytes).toString("utf8").trim();
  if (!/^[0-9a-f]{40}$/.test(base)) return null;
  const root = await repoRoot(g, cwd);
  const slug = root === null ? null : await originSlug(g, root);
  const head = root === null ? null : await revParse(g, "HEAD", root);
  if (root === null || slug === null || head === null) return null;
  return (await diffMatching(g, root, base, head, sha256)) !== null ? `diff-rebuild: repo=${slug} base=${base} head=${head}` : null;
}

/**
 * `check`'s last resort for a `file` artifact with no live bytes and no stored copy: the diff a
 * `diff-rebuild:` evidence line names, re-derived in a local checkout of its repo. Null unless the
 * bytes hash to `sha256`.
 */
export async function rebuildDiff(g: Git, cwd: string, evidence: ReadonlyArray<string>, sha256: string): Promise<Uint8Array | null> {
  for (const line of evidence) {
    const m = REBUILD_LINE.exec(line);
    if (m === null) continue;
    for (const root of await candidateRoots(g, cwd, m[1]!)) {
      const diff = await diffMatching(g, root, m[2]!, m[3]!, sha256);
      if (diff !== null) return diff;
    }
  }
  return null;
}

/** The gate a slice's last proof is recorded under. */
export const FINAL_GATES = "final-gates";

/** The evidence item that says where a `final-gates` or file-backed `define-future`/`understand-scope` receipt was recorded: a branch pushed under another name carries both. */
const RECORDED_AT_LINE = /^recorded-at: repo=(\S+) head=([0-9a-f]{40})(?: branch=([^ \x00-\x1f\x7f]+))?(?: pushed=([^ \x00-\x1f\x7f]+))?$/;

/** The branch checked out in `top`, and the `origin` branch it tracks; undefined where it has none. */
export async function checkedOutBranch(g: Git, top: string): Promise<{ readonly local?: string | undefined; readonly upstream?: string | undefined }> {
  const name = async (args: readonly string[], prefix: string): Promise<string | undefined> => {
    const r = await run(g, top, args);
    const full = ok(r) ? r.stdout.toString("utf8").trim() : "";
    return full.startsWith(prefix) ? full.slice(prefix.length) : undefined;
  };
  const local = await name(["symbolic-ref", "--quiet", "HEAD"], "refs/heads/");
  if (local === undefined) return {};
  return { local, upstream: await name(["rev-parse", "--symbolic-full-name", "@{upstream}"], "refs/remotes/origin/") };
}

/** The names of the branches, local or on `origin`, whose tip is `head`; `where` narrows them. */
export async function branchesAt(g: Git, top: string, head: string, where: readonly string[] = ["refs/heads", "refs/remotes/origin"]): Promise<ReadonlyArray<string>> {
  const refs = await run(g, top, ["for-each-ref", `--points-at=${head}`, "--format=%(refname)", ...where]);
  if (!ok(refs)) return [];
  const names = refs.stdout.toString("utf8").split("\n").map((x) => x.replace(/^refs\/(?:heads|remotes\/origin)\//, ""));
  return [...new Set(names.filter((x) => x !== "" && x !== "HEAD"))];
}

/**
 * Whether the branch being checked goes by one of `branches`: it is the event's (`headBranch`), else the
 * checked-out one, else, for a detached or explicit head, any branch whose tip it is. `unknown` when nothing
 * says: no branch is at the head, or one of `branches` is what the checked-out one tracks and `origin` has
 * none of its own name, since a renamed checkout of that branch and a new branch cut from it look the same.
 */
export async function isCheckedBranch(
  g: Git,
  top: string,
  head: string,
  headBranch: string | undefined,
  branches: ReadonlyArray<string>,
): Promise<"yes" | "no" | "unknown"> {
  if (headBranch !== undefined) return branches.includes(headBranch) ? "yes" : "no";
  const lh = head.toLowerCase();
  const { local, upstream } = await checkedOutBranch(g, top);
  if (local !== undefined && (await revParse(g, "HEAD", top)) === lh) {
    // A local name used again and pushed under a new one is the new one's.
    const pushedAs = upstream !== undefined && upstream !== local && (await revParse(g, `refs/remotes/origin/${upstream}`, top)) === lh ? upstream : local;
    if (branches.includes(pushedAs)) return "yes";
    return upstream !== undefined && branches.includes(upstream) && (await revParse(g, `refs/remotes/origin/${local}`, top)) === null ? "unknown" : "no";
  }
  const names = await branchesAt(g, top, lh);
  return names.length === 0 ? "unknown" : names.some((n) => branches.includes(n)) ? "yes" : "no";
}

/**
 * record's `recorded-at:` evidence: the repo, HEAD and checked-out branch of `dir`'s checkout (a committed
 * artifact's own, else where record runs); null outside a checkout with a hosted `origin`. `pushed` is the
 * pull request's name when that differs: the branch it tracks, or with none of its own name on `origin` the
 * only one there, and only when that is at HEAD. `unsure` lists the names it may go by when that cannot be
 * told, for record to warn: a tracked branch not at HEAD (this is its next push, or is stacked on it), or
 * several at HEAD.
 */
export async function recordedAtEvidence(
  g: Git,
  dir: string,
  pinnedHead?: string,
): Promise<{ readonly line: string; readonly branch: string | undefined; readonly pushed: string | undefined; readonly unsure: ReadonlyArray<string> } | null> {
  const root = await repoRoot(g, dir);
  const slug = root === null ? null : await originSlug(g, root);
  const head = root === null ? null : (pinnedHead ?? (await revParse(g, "HEAD", root)));
  if (root === null || slug === null || head === null) return null;
  const { local: branch, upstream } = await checkedOutBranch(g, root);
  const at = branch === undefined ? "" : ` branch=${branch}`;
  const done = (pushed?: string, unsure: ReadonlyArray<string> = []) => ({ line: `recorded-at: repo=${slug} head=${head}${at}${pushed !== undefined ? ` pushed=${pushed}` : ""}`, branch, pushed, unsure });
  if (branch === undefined || upstream === branch) return done();
  const atOrigin = await branchesAt(g, root, head, ["refs/remotes/origin"]);
  if (upstream !== undefined && atOrigin.includes(upstream)) return done(upstream);
  if ((await revParse(g, `refs/remotes/origin/${branch}`, root)) !== null) return done();
  if (atOrigin.length === 1) return done(atOrigin[0]);
  return done(undefined, upstream !== undefined ? [upstream] : atOrigin);
}

/** Where a receipt says it was recorded; `branches` is every name its branch goes by, none when it names none. */
export interface RecordedAt {
  readonly repo: string;
  readonly commit: string;
  readonly branches: ReadonlyArray<string>;
}

/** The last `recorded-at:` evidence item on `r` (so one the caller passed is superseded by what `record` appended), or null when none is present. */
export function recordedAtOf(r: Pick<GateReceipt, "evidence">): RecordedAt | null {
  let last: RecordedAt | null = null;
  for (const e of r.evidence) {
    if (e.kind !== "text") continue;
    const m = RECORDED_AT_LINE.exec(e.content);
    if (m !== null) last = { repo: m[1]!, commit: m[2]!, branches: [m[3], m[4]].filter((b): b is string => b !== undefined) };
  }
  return last;
}

/**
 * Every place a receipt names: the `recorded-at:` evidence record appended (the last, so one the caller
 * passed is not it), else its `git` artifact's commit and ref and its `diff-rebuild:` line.
 */
export function recordedCommits(r: GateReceipt): ReadonlyArray<RecordedAt> {
  const at = recordedAtOf(r);
  if (at !== null) return [at];
  const texts = r.evidence.flatMap((e) => (e.kind === "text" ? [e.content] : []));
  const a = r.artifact;
  const own: RecordedAt[] = a._tag === "git" && a.commit !== undefined ? [{ repo: a.repo, commit: a.commit, branches: /^[0-9a-f]{40}$/i.test(a.ref) ? [] : [a.ref] }] : [];
  const rebuilt = texts.flatMap((t): RecordedAt[] => {
    const m = REBUILD_LINE.exec(t);
    return m === null ? [] : [{ repo: m[1]!, commit: m[3]!, branches: [] }];
  });
  return [...own, ...rebuilt];
}

export type Resolved = { readonly kind: "bytes"; readonly bytes: Uint8Array } | { readonly kind: "unresolved"; readonly why: string };

const readOr = (p: string): Uint8Array | null => {
  try {
    return readFileSync(p);
  } catch {
    return null;
  }
};

/**
 * Read a repo-relative regular file strictly confined inside `root`: rejects unsafe paths,
 * symlinks at any ancestor or leaf component, non-regular files, and any `realpathSync` escape
 * outside `root`.
 */
function readConfinedGitFile(root: string, relPath: string): Uint8Array | null {
  if (!isSafeGitArtifactPath(relPath)) return null;
  const parts = relPath.split("/");
  let cur = root;
  for (let i = 0; i < parts.length; i++) {
    cur = join(cur, parts[i]!);
    try {
      const st = lstatSync(cur);
      if (st.isSymbolicLink()) return null;
      if (i < parts.length - 1 ? !st.isDirectory() : !st.isFile()) return null;
    } catch {
      return null;
    }
  }
  try {
    const realRoot = realpathSync(root);
    const realTarget = realpathSync(cur);
    const rel = relative(realRoot, realTarget).split("\\").join("/");
    if (rel === "" || rel === ".." || rel.startsWith("../") || isAbsolute(rel)) return null;
  } catch {
    return null;
  }
  return readOr(cur);
}

const nonEmpty = (v: string | undefined): string | undefined => (v !== undefined && v.trim() !== "" ? v : undefined);

/** The harness clone the installer keeps: `ERIS_HARNESS_CLONE`, else `~/.eris/harness`. */
const harnessClone = (env: Record<string, string | undefined>): string => nonEmpty(env.ERIS_HARNESS_CLONE) ?? join(nonEmpty(env.HOME) ?? homedir(), ".eris", "harness");

/** Distinct local checkouts of `repo`, in priority order: the cwd's, the clone-root map's, then the harness clone. */
export async function candidateRoots(g: Git, cwd: string, repo: string): Promise<ReadonlyArray<string>> {
  const toAbs = (p: string | null): string | null => (p === null || p.trim() === "" ? null : isAbsolute(p) ? p : isAbsolute(cwd) ? resolve(cwd, p) : null);
  const hc = toAbs(harnessClone(g.env));
  const raw = [cwd.trim() !== "" ? await repoRoot(g, cwd) : null, cloneRoot(g.env, repo), hc !== null && existsSync(join(hc, ".git")) ? hc : null];
  const seen = new Set<string>();
  const roots: string[] = [];
  for (const candidate of raw) {
    const dir = toAbs(candidate);
    if (dir === null) continue;
    const key = real(dir);
    if (seen.has(key)) continue;
    if (!sameRepo((await originSlug(g, dir)) ?? "", repo)) continue;
    seen.add(key);
    roots.push(dir);
  }
  return roots;
}

/** Candidate refs for `ref`: `origin/<ref>` leads when the local branch is its strict ancestor (an unpulled fast-forward). */
async function orderedBranchRevs(g: Git, root: string, ref: string): Promise<ReadonlyArray<string>> {
  const local = `refs/heads/${ref}`;
  const remote = `refs/remotes/origin/${ref}`;
  const localSha = await revParse(g, local, root);
  const remoteSha = await revParse(g, remote, root);
  if (localSha !== null && remoteSha !== null && localSha !== remoteSha && (await isAncestor(g, root, localSha, remoteSha))) return [remote, local, ref];
  return [local, remote, ref];
}

/** The bytes at `path` as `branch` (or `explicitRevs`) holds them, per step 2; null when it holds no file there. */
async function atRef(g: Git, root: string, branch: string, path: string, explicitRevs?: readonly string[]): Promise<Uint8Array | null> {
  const wt = await worktreeForBranch(g, root, branch);
  if (wt !== null) {
    if (explicitRevs === undefined) {
      const remoteSha = await revParse(g, `refs/remotes/origin/${branch}`, root);
      if (remoteSha !== null) {
        const wtHead = await revParse(g, "HEAD", wt.path);
        if (wtHead !== null && wtHead !== remoteSha && (await isAncestor(g, root, wtHead, remoteSha))) {
          const status = await run(g, wt.path, statusArgs(path));
          if (ok(status) && status.stdout.toString("utf8").trim() === "") {
            const remoteBlob = await run(g, root, ["show", `refs/remotes/origin/${branch}:${path}`]);
            return ok(remoteBlob) ? remoteBlob.stdout : null;
          }
        }
      }
    }
    return readConfinedGitFile(wt.path, path);
  }
  for (const rev of explicitRevs ?? (await orderedBranchRevs(g, root, branch))) {
    if ((await revParse(g, rev, root)) === null) continue;
    const r = await run(g, root, ["show", `${rev}:${path}`]);
    return ok(r) ? r.stdout : null;
  }
  return null;
}

/** Ranks several checkouts of one repo by (holds `commit` at or before its tip, tip dominance, has a worktree on `ref`, has `commit`, order). */
async function rankRoots(g: Git, roots: ReadonlyArray<string>, ref: string, path: string, commit?: string) {
  if (roots.length <= 1) return { roots, dirtyWorktreeFiles: [] as ReadonlyArray<{ readonly root: string; readonly path: string }> };
  const scored: Array<{ root: string; idx: number; wtPath: string | null; tipSha: string | null; dirtyWorktree: boolean; atOrAfterCommit: boolean; dominatedBy: number; hasWorktree: boolean; hasCommit: boolean }> = [];
  for (const [idx, root] of roots.entries()) {
    const wt = await worktreeForBranch(g, root, ref);
    let dirtyWorktree = false;
    let tipSha: string | null = null;
    if (wt !== null) {
      const wtHead = await revParse(g, "HEAD", wt.path);
      const remoteSha = await revParse(g, `refs/remotes/origin/${ref}`, root);
      const status = await run(g, wt.path, statusArgs(path));
      dirtyWorktree = ok(status) && status.stdout.toString("utf8").trim() !== "";
      tipSha = !dirtyWorktree && wtHead !== null && remoteSha !== null && wtHead !== remoteSha && (await isAncestor(g, root, wtHead, remoteSha)) ? remoteSha : wtHead;
    } else {
      for (const rev of await orderedBranchRevs(g, root, ref)) {
        tipSha = await revParse(g, rev, root);
        if (tipSha !== null) break;
      }
    }
    const hasCommit = commit !== undefined && (await revParse(g, `${commit}^{commit}`, root)) !== null;
    const atOrAfterCommit = commit !== undefined && hasCommit && tipSha !== null && (tipSha === commit || (await isAncestor(g, root, commit, tipSha)));
    scored.push({ root, idx, wtPath: wt?.path ?? null, tipSha, dirtyWorktree, atOrAfterCommit, dominatedBy: 0, hasWorktree: wt !== null, hasCommit });
  }
  for (let i = 0; i < scored.length; i++) {
    for (let j = 0; j < scored.length; j++) {
      if (i === j) continue;
      const older = scored[j]!;
      const newer = scored[i]!;
      if (older.tipSha !== null && newer.tipSha !== null && older.tipSha !== newer.tipSha && (await isAncestor(g, newer.root, older.tipSha, newer.tipSha))) older.dominatedBy++;
    }
  }
  scored.sort(
    (x, y) =>
      Number(y.atOrAfterCommit) - Number(x.atOrAfterCommit) ||
      x.dominatedBy - y.dominatedBy ||
      Number(y.hasWorktree) - Number(x.hasWorktree) ||
      Number(y.hasCommit) - Number(x.hasCommit) ||
      x.idx - y.idx,
  );
  const dirtyWorktreeFiles = scored
    .filter((s) => s.dirtyWorktree && s.wtPath !== null && (commit !== undefined ? s.atOrAfterCommit : s.dominatedBy === 0))
    .map((s) => ({ root: s.wtPath!, path }));
  return { roots: scored.map((s) => s.root) as ReadonlyArray<string>, dirtyWorktreeFiles: dirtyWorktreeFiles as ReadonlyArray<{ readonly root: string; readonly path: string }> };
}

/** The issue's branches, local before `origin/`, each in refname order. */
async function issueBranches(g: Git, root: string, issue: string): Promise<ReadonlyArray<{ readonly branch: string; readonly ref: string }>> {
  const r = await run(g, root, ["for-each-ref", "--format=%(refname)", "refs/heads", "refs/remotes/origin"]);
  if (!ok(r)) return [];
  const key = issue.toLowerCase().replace(/[^a-z0-9-]/g, "");
  const keyed = new RegExp(`(^|/)${key}(-|$)`, "i");
  const out: Array<{ branch: string; ref: string }> = [];
  for (const prefix of ["refs/heads/", "refs/remotes/origin/"]) {
    for (const ref of r.stdout.toString("utf8").split("\n").filter((l) => l.startsWith(prefix)).sort()) {
      const branch = ref.slice(prefix.length);
      if (branch !== "HEAD" && keyed.test(branch)) out.push({ branch, ref });
    }
  }
  return out;
}

/** check's read of an artifact's current bytes. A `file` path that is gone is null (drift's business). */
export async function resolveArtifact(g: Git, cwd: string, a: GateArtifact, issue: string): Promise<Resolved | null> {
  if (a._tag === "file") {
    const bytes = readOr(isAbsolute(a.path) ? a.path : resolve(cwd, a.path));
    return bytes === null ? null : { kind: "bytes", bytes };
  }
  if (!isSafeGitArtifactPath(a.path)) {
    return { kind: "unresolved", why: "invalid git artifact path: must be a repo-relative path without '..', '.', backslashes, '.git', or a leading '/'" };
  }
  const roots = await candidateRoots(g, cwd, a.repo);
  if (roots.length === 0) return { kind: "unresolved", why: `no checkout of ${a.repo} here or in the clone-root map` };
  const { roots: ranked, dirtyWorktreeFiles } = await rankRoots(g, roots, a.ref, a.path, a.commit);
  for (const root of ranked) {
    const atRecorded = await atRef(g, root, a.ref, a.path);
    if (atRecorded !== null) {
      if (sha256Hex(atRecorded) === a.sha256) {
        for (const dirtyFile of dirtyWorktreeFiles) {
          const dirtyBytes = readConfinedGitFile(dirtyFile.root, dirtyFile.path);
          if (dirtyBytes !== null && sha256Hex(dirtyBytes) !== a.sha256) return { kind: "bytes", bytes: dirtyBytes };
        }
      }
      return { kind: "bytes", bytes: atRecorded };
    }
  }
  const copies: Uint8Array[] = [];
  for (const root of ranked) {
    const checkout = readConfinedGitFile(root, a.path);
    if (checkout !== null) copies.push(checkout);
    for (const b of await issueBranches(g, root, issue)) {
      const bytes = await atRef(g, root, b.branch, a.path, [b.ref]);
      if (bytes !== null) copies.push(bytes);
    }
  }
  if (copies.length > 0) return { kind: "bytes", bytes: copies.find((c) => sha256Hex(c) !== a.sha256) ?? copies[0]! };
  return { kind: "unresolved", why: `${a.path} is not at ${a.ref} in ${ranked[0]!}, nor in its checkout or an ${issue} branch` };
}

/** The primary checkout of `repo` (the first candidate), or null. */
export async function targetRoot(g: Git, cwd: string, repo: string): Promise<string | null> {
  return (await candidateRoots(g, cwd, repo))[0] ?? null;
}

export interface TargetHead {
  readonly headSha: string;
  readonly diffSha256?: string | undefined;
}

type RecordedReviewBase =
  | { readonly kind: "base"; readonly base: string }
  | { readonly kind: "absent" }
  | { readonly kind: "invalid" };

const INVALID_BASE_CHARS = /[\s\u0000-\u001f\u007f]/;

/**
 * The base recorded in `<git-dir>/eris/review-<pr>/context.json`.
 * A merged PR's head is an ancestor of origin/main, so its diff digest is only reproducible against
 * its recorded base. Distinguishes absent (`ENOENT`) from corrupt, unreadable, or malformed
 * `context.json` (including option-shaped or control-character `base` values), failing closed on
 * the latter instead of falling back to `origin/main`.
 */
async function recordedReviewBase(g: Git, root: string, pr: number): Promise<RecordedReviewBase> {
  if (!Number.isSafeInteger(pr) || pr <= 0) return { kind: "invalid" };
  const gd = await run(g, root, ["rev-parse", "--absolute-git-dir"]);
  if (!ok(gd)) return { kind: "invalid" };
  const gitDir = gd.stdout.toString("utf8").trim();
  if (gitDir === "") return { kind: "invalid" };
  const file = join(gitDir, "eris", `review-${pr}`, "context.json");
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (e) {
    const code = (e as { code?: unknown } | null)?.code;
    return code === "ENOENT" ? { kind: "absent" } : { kind: "invalid" };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { kind: "invalid" };
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw) || !Object.hasOwn(raw, "base")) return { kind: "invalid" };
  const b = (raw as { base?: unknown }).base;
  if (typeof b !== "string" || b === "" || /^-/.test(b) || INVALID_BASE_CHARS.test(b)) return { kind: "invalid" };
  return { kind: "base", base: b };
}

/**
 * Resolves `rev` (default HEAD) to a sha (and, when a merge-base with `base`, else the base recorded
 * for `pr`, else `origin/main` exists in the checkout, the sha256 of its diff to `rev`) for a review
 * report's `target.repo`, using the same repo lookup as `resolveArtifact`. When `reportHead` resolves
 * to a commit `bind` holds to `rev` (default `commitBoundToHead`), resolves to that recorded commit and
 * its diff. Returns null when no checkout of `repo` is present. When the commit, `base`, merge-base,
 * or diff cannot be verified in the checkout (including option-shaped `rev` or `base`), fails closed
 * with `diffSha256: ""`, which no report matches.
 */
export async function resolveTargetHead(
  g: Git,
  cwd: string,
  repo: string,
  base?: string,
  rev?: string,
  reportHead?: string,
  pr?: number,
  bind: (top: string, recorded: string, head: string) => Promise<CommitBound> = (top, recorded, head) => commitBoundToHead(g, top, recorded, head),
): Promise<TargetHead | null> {
  const roots = await candidateRoots(g, cwd, repo);
  if (roots.length === 0) return null;
  if (rev !== undefined && (rev === "" || /^-/.test(rev))) return { headSha: rev, diffSha256: "" };
  const target = rev ?? "HEAD";
  let headRoot = roots[0]!;
  let prHead = await revParse(g, target, headRoot);
  if ((prHead === null || prHead === "") && rev !== undefined) {
    for (const alt of roots.slice(1)) {
      const found = await revParse(g, target, alt);
      if (found !== null && found !== "") {
        headRoot = alt;
        prHead = found;
        break;
      }
    }
  }
  if (prHead === null || prHead === "") return rev !== undefined ? { headSha: rev, diffSha256: "" } : null;
  let headSha = prHead;
  if (reportHead !== undefined && reportHead !== "" && !/^-/.test(reportHead) && !headMatches(reportHead, prHead)) {
    const recorded = await revParse(g, reportHead, headRoot);
    if (recorded !== null && headMatches(reportHead, recorded)) {
      const bound = await bind(headRoot, recorded, prHead);
      if (bound.bound) headSha = recorded;
    }
  }
  const unverified: TargetHead = { headSha, diffSha256: "" };
  if (base !== undefined && (base === "" || /^-/.test(base))) return unverified;
  let baseRef: string;
  if (base !== undefined) {
    baseRef = base;
  } else if (pr !== undefined) {
    const recorded = await recordedReviewBase(g, headRoot, pr);
    if (recorded.kind === "invalid") return unverified;
    baseRef = recorded.kind === "base" ? recorded.base : "origin/main";
  } else {
    baseRef = "origin/main";
  }
  if (baseRef === "" || /^-/.test(baseRef)) return unverified;
  const fork = await soleMergeBase(g, headRoot, baseRef, headSha);
  if (fork === null) return unverified;
  const diff = await run(g, headRoot, ["diff", "--no-ext-diff", "--no-color", "--ignore-submodules=none", fork, headSha, "--"]);
  return ok(diff) ? { headSha, diffSha256: sha256Hex(diff.stdout) } : unverified;
}
