/**
 * reap-worktrees.ts — the worktree half of `eris loop reap`.
 *
 * Invariants:
 *  - a worktree is removed only when it is a directory, no process has its cwd inside it, no working
 *    loop runs in it, no active claim matches its relative path, branch or `<gitdir>/eris/<ISSUE>`,
 *    `git status --porcelain` is clean, no pull request on its branch is open, and its branch has a
 *    closed or merged pull request or its HEAD is an ancestor of `origin/main` or `main` with worktree
 *    gitdir activity at least `FRESH_WORKTREE_GRACE_MS` old (failing closed when gitdir metadata cannot
 *    be read);
 *  - removal is `git worktree remove <path>` under a ten-minute deadline (a large tree outlives the
 *    default child deadline, and a kill mid-removal leaves the tree half-deleted), so git itself refuses
 *    a dirty or locked tree;
 *  - a tree whose only status entries are unstaged deletions (` D`) is a removal an earlier deadline cut
 *    short: every deleted file is still in `HEAD`, so nothing is lost, and removal resumes with a single
 *    `--force` (which still refuses a locked tree) once the tree passes the same merged checks;
 *  - a tree whose only other status entries are untracked regular files directly under `.claude/`,
 *    `thoughts/` or `data/scratch/` (loop exhaust) is removable once that exhaust is copied to
 *    `<git-common-dir>/eris/reap-archive/<date>/<worktree>-<n>/` and the copies verified; a failed
 *    archive keeps the tree and counts `failed`, and removal stays without `--force` unless the tree
 *    also resumes an interrupted removal;
 *  - a worktree path that is gone is counted `pruned_missing` and pruned (`git worktree prune`), never removed;
 *  - per-worktree inspection runs through the SDK's bounded `runPool`; removals and prunes run one at a
 *    time, in listing order.
 */

import { Database } from "bun:sqlite";
import { copyFileSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, unlinkSync } from "node:fs";
import { basename, dirname, isAbsolute, join, sep } from "node:path";
import * as Schema from "effect/Schema";
import { readEnv, resolveConcurrency, runPool } from "../../src/cli/plugin";
import { type AgentRow, listJobs } from "./claude";
import { type Run, runChild, which } from "./deps";
import { decodeOr, decodeRows } from "./status";

export interface WorktreeReapSummary {
  removed: number;
  failed: number;
  pruned_missing: number;
  kept_dirty: number;
  kept_open_pr: number;
  kept_busy: number;
  kept_working_loop: number;
  kept_unmerged: number;
}

/** `path` resolved, or `path` itself when it cannot be. */
export const realpathOr = (path: string): string => {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
};

const kindOf = (path: string): "dir" | "file" | "denied" | "missing" => {
  try {
    const st = statSync(path);
    return st.isDirectory() ? "dir" : st.isFile() ? "file" : "missing";
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    return code === "EACCES" || code === "EPERM" ? "denied" : "missing";
  }
};

/** The per-worktree git admin dir named by `<path>/.git` (`gitdir: <dir>`), or null when unreadable or not a worktree. */
function worktreeGitDir(path: string): string | null {
  const dotGit = join(path, ".git");
  if (kindOf(dotGit) !== "file") return null;
  let first: string;
  try {
    first = (readFileSync(dotGit, "utf8").split(/\r?\n/)[0] ?? "").trim();
  } catch {
    return null;
  }
  if (!first.startsWith("gitdir:")) return null;
  const raw = first.slice("gitdir:".length).trim();
  return raw === "" ? null : realpathOr(isAbsolute(raw) ? raw : join(path, raw));
}

/** The primary checkout `path` belongs to: itself when it holds a `.git` dir, its main repo when its `.git` file points into `<root>/.git/worktrees/`. */
export function primaryRepoRoot(path: string): string | null {
  const dotGit = join(path, ".git");
  const k = kindOf(dotGit);
  if (k === "dir") return realpathOr(path);
  const gitdir = worktreeGitDir(path);
  if (gitdir === null) return null;
  const parent = dirname(gitdir);
  if (!parent.endsWith(`${sep}worktrees`) || !dirname(parent).endsWith(`${sep}.git`)) return null;
  const primary = dirname(dirname(parent));
  return kindOf(join(primary, ".git")) === "dir" ? realpathOr(primary) : null;
}

const Clones = Schema.Struct({ clones: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)) });

/**
 * The primary repos to reap: the (already checked) `--repo` dirs when given, else the clones eris
 * recorded (`~/.eris/clones.json`) and the repos of every job's, agent's and Rex session's cwd.
 * Sorted, deduplicated by real path.
 */
export function discoverRepoRoots(
  run: Run,
  explicit: ReadonlyArray<string>,
  rows: ReadonlyArray<AgentRow>,
  extraCwds: ReadonlyArray<string> = [],
): ReadonlyArray<string> {
  if (explicit.length > 0) return [...new Set(explicit.map(realpathOr))].sort();
  const roots = new Set<string>();
  const add = (p: unknown) => {
    const primary = typeof p === "string" && p !== "" ? primaryRepoRoot(p) : null;
    if (primary !== null) roots.add(primary);
  };
  let clones: unknown = null;
  try {
    clones = JSON.parse(readFileSync(join(run.home, ".eris", "clones.json"), "utf8"));
  } catch {
    clones = null;
  }
  for (const p of Object.values(decodeOr(Clones, clones)?.clones ?? {})) add(p);
  for (const job of listJobs(run.home)) add(job.state.cwd);
  for (const row of rows) add(row.cwd);
  for (const p of extraCwds) add(p);
  return [...roots].sort();
}

/** A child's exit code and output; one that never ran reads as code 1 with its reason on stderr. */
async function git(run: Run, argv: readonly string[], cwd?: string, timeoutMs?: number): Promise<{ code: number; stdout: string; stderr: string }> {
  const r = await runChild(run, argv, { ...(cwd !== undefined ? { cwd } : {}), ...(timeoutMs !== undefined ? { timeoutMs } : {}) });
  return r.kind === "exited" ? r : { code: 1, stdout: "", stderr: r.why };
}

/**
 * The cwd of every process `lsof -d cwd -Fn` lists; empty when lsof is absent or says nothing.
 * `lsof` reports resolved vnode paths, so none is re-resolved: `realpathSync` on a macOS
 * TCC-protected container cwd blocks indefinitely.
 */
export async function busyProcessCwds(run: Run): Promise<ReadonlyArray<string>> {
  const lsof = which("lsof", run.env);
  if (lsof === null) return [];
  const r = await git(run, [lsof, "-d", "cwd", "-Fn"]);
  return r.stdout.split(/\r?\n/).flatMap((l) => (l.startsWith("n/") ? [l.slice(1)] : []));
}

/** How long an idle unarchived OpenCode session keeps its worktree protected from reap (matches Workbench). */
export const OPENCODE_SESSION_IDLE_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Directories of unarchived OpenCode sessions that are busy, suspended, or updated within
 * `OPENCODE_SESSION_IDLE_MS`, read from `~/.local/share/opencode/opencode.db` (`session_v2`).
 * Best effort: a missing, unreadable or incompatible database returns an empty list.
 */
export function openCodeSessionCwds(run: Run): ReadonlyArray<string> {
  const dbPath = join(run.home, ".local", "share", "opencode", "opencode.db");
  if (kindOf(dbPath) !== "file") return [];
  let db: Database | null = null;
  try {
    db = new Database(dbPath, { readonly: true });
    const cutoff = run.now() - OPENCODE_SESSION_IDLE_MS;
    const rows = db
      .query(
        `SELECT DISTINCT directory FROM session_v2
         WHERE time_archived IS NULL
           AND directory != ''
           AND (
             time_suspended IS NOT NULL
             OR (time_busy IS NOT NULL AND (time_idle IS NULL OR time_busy > time_idle))
             OR time_updated >= ?
           )`,
      )
      .all(cutoff) as ReadonlyArray<{ directory?: unknown }>;
    const out: string[] = [];
    for (const row of rows) {
      const dir = typeof row.directory === "string" ? row.directory.trim() : "";
      if (dir !== "" && kindOf(dir) === "dir") out.push(realpathOr(dir));
    }
    return out;
  } catch {
    return [];
  } finally {
    try {
      db?.close();
    } catch {
      // Closing a read-only handle has nothing to undo.
    }
  }
}

/** `owner/repo` from a GitHub remote URL, or null. */
export function githubSlug(url: string): string | null {
  const u = url.trim();
  const at = u.indexOf("github.com");
  if (at < 0) return null;
  const tail = u
    .slice(at + "github.com".length)
    .replace(/^[:/]+/, "")
    .replace(/\.git$/, "")
    .replace(/^\/+|\/+$/g, "");
  return tail.includes("/") ? tail : null;
}

/** `git worktree list --porcelain` as one record per worktree. */
export function parseWorktreesPorcelain(text: string): ReadonlyArray<Readonly<Record<string, string>>> {
  const entries: Array<Record<string, string>> = [];
  let cur: Record<string, string> = {};
  for (const line of [...text.split(/\r?\n/), ""]) {
    if (line === "") {
      if (Object.keys(cur).length > 0) entries.push(cur);
      cur = {};
      continue;
    }
    const at = line.indexOf(" ");
    cur[at < 0 ? line : line.slice(0, at)] = at < 0 ? "" : line.slice(at + 1);
  }
  return entries;
}

/** How long a no-PR `on-main` worktree stays protected after creation or `<gitdir>/eris/` writes. */
export const FRESH_WORKTREE_GRACE_MS = 2 * 60 * 60 * 1000;

/** `git worktree remove` outlives `CHILD_TIMEOUT_MS` on a large tree; killing it mid-way is what leaves a tree half-deleted. */
export const REMOVE_TIMEOUT_MS = 600_000;

/** Every `git status --porcelain` line is an unstaged deletion: the footprint of a `git worktree remove` that was cut short. */
export const isInterruptedRemoval = (porcelain: string): boolean => {
  const lines = porcelain.split(/\r?\n/).filter((l) => l !== "");
  return lines.length > 0 && lines.every((l) => l.startsWith(" D "));
};

const EXHAUST_PATH = /^(?:\.claude|thoughts|data\/scratch)\/[^/"\\]+$/;

/** Split `git status --porcelain --untracked-files=all` into resume deletions and loop exhaust, or null when any other entry is present. */
export const classifyStatus = (porcelain: string): { readonly resume: boolean; readonly exhaust: ReadonlyArray<string> } | null => {
  const lines = porcelain.split(/\r?\n/).filter((l) => l !== "");
  const exhaust: string[] = [];
  let resume = false;
  for (const l of lines) {
    if (l.startsWith(" D ")) resume = true;
    else if (l.startsWith("?? ") && EXHAUST_PATH.test(l.slice(3))) exhaust.push(l.slice(3));
    else return null;
  }
  return { resume, exhaust };
};

/** Copy each exhaust file under `dest`, verify the sizes, then unlink the originals; any failure leaves every original in place. */
function archiveExhaust(wt: string, files: ReadonlyArray<string>, dest: string): string | null {
  try {
    for (const f of files) {
      const src = join(wt, f);
      const st = lstatSync(src);
      if (!st.isFile()) return `${f} is not a regular file`;
      mkdirSync(dirname(join(dest, f)), { recursive: true });
      copyFileSync(src, join(dest, f));
      if (lstatSync(join(dest, f)).size !== st.size) return `${f} copy differs in size`;
    }
    for (const f of files) unlinkSync(join(wt, f));
    return null;
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}

const within = (candidate: string, root: string): boolean => candidate === root || candidate.startsWith(root + sep);
const ISSUE_TOKEN_RE = /[A-Z]+-[0-9]+/g;
const isAlnum = (ch: string): boolean => (ch >= "A" && ch <= "Z") || (ch >= "0" && ch <= "9");

/** Upper-case `ABC-123` issue-key tokens in `text` bounded by non-alphanumeric characters (no lookbehind). */
function issueTokensIn(text: string): ReadonlyArray<string> {
  const upper = text.toUpperCase();
  const out: string[] = [];
  for (const m of upper.matchAll(ISSUE_TOKEN_RE)) {
    const start = m.index;
    const end = start + m[0].length;
    const prev = start > 0 ? upper[start - 1]! : "";
    const next = end < upper.length ? upper[end]! : "";
    if ((prev === "" || !isAlnum(prev)) && (next === "" || !isAlnum(next))) out.push(m[0]);
  }
  return out;
}

/** True when the worktree's repo-relative path (or basename outside root), branch or `<gitdir>/eris/<KEY>` names an active claimed issue. */
function worktreeMatchesClaim(path: string, real: string, root: string, branch: string, claimedIssues: ReadonlySet<string>): boolean {
  if (claimedIssues.size === 0) return false;
  const rel = within(real, root) ? real.slice(root.length + 1) : basename(real);
  for (const token of [...issueTokensIn(rel), ...issueTokensIn(branch)]) {
    if (claimedIssues.has(token)) return true;
  }
  const gitdir = worktreeGitDir(path);
  if (gitdir === null) return false;
  try {
    for (const entry of readdirSync(join(gitdir, "eris"))) {
      if (claimedIssues.has(entry.toUpperCase())) return true;
    }
  } catch {
    // No eris/ gate-notes directory in this worktree's gitdir.
  }
  return false;
}

const GITDIR_STATIC_FILES = ["gitdir", "HEAD", "commondir"] as const;

/**
 * Latest mtime among the worktree gitdir's static creation files (`gitdir`, `HEAD`, `commondir`) and
 * depth-2 `<gitdir>/eris/` entries, or null when unreadable (fail closed). Deliberately omits the
 * `<gitdir>` directory itself and `index`, which `git status` touches via `index.lock`.
 */
function worktreeActivityMs(path: string): number | null {
  const gitdir = worktreeGitDir(path);
  if (gitdir === null) return null;
  let latest: number | null = null;
  const record = (p: string) => {
    try {
      const m = statSync(p).mtimeMs;
      if (latest === null || m > latest) latest = m;
    } catch {
      // Missing or concurrently removed entry.
    }
  };
  for (const name of GITDIR_STATIC_FILES) record(join(gitdir, name));
  if (latest === null) return null;
  const erisDir = join(gitdir, "eris");
  try {
    const entries = readdirSync(erisDir, { withFileTypes: true });
    record(erisDir);
    for (const e of entries) {
      const child = join(erisDir, e.name);
      record(child);
      if (!e.isDirectory()) continue;
      try {
        for (const grand of readdirSync(child)) record(join(child, grand));
      } catch {
        // Unreadable or removed child directory.
      }
    }
  } catch {
    // No eris/ directory in this worktree's gitdir.
  }
  return latest;
}

const PrRow = Schema.Struct({ state: Schema.optionalKey(Schema.NullOr(Schema.String)) });

async function prStates(run: Run, gh: string | null, slug: string | null, branch: string, cwd: string): Promise<ReadonlyArray<string>> {
  if (gh === null || slug === null || branch === "") return [];
  const r = await git(run, [gh, "pr", "list", "--repo", slug, "--head", branch, "--state", "all", "--json", "state"], cwd);
  if (r.code !== 0 || r.stdout.trim() === "") return [];
  let raw: unknown;
  try {
    raw = JSON.parse(r.stdout);
  } catch {
    return [];
  }
  return decodeRows(PrRow, raw).flatMap((p) => ((p.state ?? "") !== "" ? [p.state!.trim().toUpperCase()] : []));
}

async function isAncestorOfMain(run: Run, wt: string): Promise<boolean> {
  for (const ref of ["origin/main", "main"]) if ((await git(run, ["git", "merge-base", "--is-ancestor", "HEAD", ref], wt)).code === 0) return true;
  return false;
}

type Kept = Exclude<keyof WorktreeReapSummary, "removed" | "failed">;
type Verdict = { readonly keep: Kept } | { readonly remove: string; readonly resume?: true; readonly exhaust?: ReadonlyArray<string> } | null;

interface InspectCtx {
  readonly gh: string | null;
  readonly slug: string | null;
  readonly root: string;
  readonly busy: ReadonlyArray<string>;
  readonly working: ReadonlyArray<string>;
  readonly claimedIssues: ReadonlySet<string>;
}

async function inspect(run: Run, wt: Readonly<Record<string, string>>, ctx: InspectCtx): Promise<Verdict> {
  const path = wt.worktree ?? "";
  if (path === "") return null;
  const k = kindOf(path);
  if (k === "denied") return { keep: "kept_dirty" };
  if (k !== "dir") return { keep: "pruned_missing" };
  const real = realpathOr(path);
  if (ctx.busy.some((b) => within(b, real))) return { keep: "kept_busy" };
  if (ctx.working.some((w) => within(w, real))) return { keep: "kept_working_loop" };
  const branch = (wt.branch ?? "").replace(/^refs\/heads\//, "");
  if (worktreeMatchesClaim(path, real, ctx.root, branch, ctx.claimedIssues)) return { keep: "kept_working_loop" };
  const st = await git(run, ["git", "status", "--porcelain", "--untracked-files=all"], path);
  const cls = st.code === 0 ? classifyStatus(st.stdout) : null;
  if (cls === null) return { keep: "kept_dirty" };
  const extra = { ...(cls.resume ? { resume: true as const } : {}), ...(cls.exhaust.length > 0 ? { exhaust: cls.exhaust } : {}) };
  const states = await prStates(run, ctx.gh, ctx.slug, branch, ctx.root);
  if (states.includes("OPEN")) return { keep: "kept_open_pr" };
  if (states.length > 0) return { remove: `pr:${states.join(",")}`, ...extra };
  if (!(await isAncestorOfMain(run, path))) return { keep: "kept_unmerged" };
  const activity = worktreeActivityMs(path);
  if (activity === null || run.now() - activity < FRESH_WORKTREE_GRACE_MS) return { keep: "kept_unmerged" };
  return { remove: "on-main", ...extra };
}

async function archiveFor(run: Run, root: string, wt: string, files: ReadonlyArray<string>): Promise<string | null> {
  const common = await git(run, ["git", "rev-parse", "--path-format=absolute", "--git-common-dir"], root);
  if (common.code !== 0 || common.stdout.trim() === "") return "cannot resolve the git directory";
  const day = join(common.stdout.trim(), "eris", "reap-archive", new Date().toISOString().slice(0, 10));
  const base = wt.split(sep).pop() ?? "worktree";
  try {
    mkdirSync(day, { recursive: true });
    for (let i = 1; ; i++) {
      const dest = join(day, `${base}-${i}`);
      try {
        mkdirSync(dest);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "EEXIST") continue;
        throw e;
      }
      return archiveExhaust(wt, files, dest);
    }
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}

/** Remove (or, dry-run, list) every finished worktree under `roots`; each action is a line on `out`. */
export async function reapWorktrees(
  run: Run,
  input: {
    readonly roots: ReadonlyArray<string>;
    readonly busy: ReadonlyArray<string>;
    readonly working: ReadonlyArray<string>;
    readonly claimedIssues?: ReadonlySet<string>;
    readonly dryRun: boolean;
    readonly out: string[];
  },
): Promise<WorktreeReapSummary> {
  const n: WorktreeReapSummary = { removed: 0, failed: 0, pruned_missing: 0, kept_dirty: 0, kept_open_pr: 0, kept_busy: 0, kept_working_loop: 0, kept_unmerged: 0 };
  const gh = which("gh", run.env);
  const concurrency = resolveConcurrency(readEnv(run.env, "ERIS_BATCH_CONCURRENCY"));
  const claimedIssues = input.claimedIssues ?? new Set<string>();
  for (const root of input.roots) {
    const list = await git(run, ["git", "worktree", "list", "--porcelain"], root);
    if (list.code !== 0) continue;
    const slug = githubSlug((await git(run, ["git", "remote", "get-url", "origin"], root)).stdout);
    const wts = parseWorktreesPorcelain(list.stdout).slice(1);
    const ctx: InspectCtx = { gh, slug, root, busy: input.busy, working: input.working, claimedIssues };
    const verdicts = await runPool(wts, concurrency, (wt) => inspect(run, wt, ctx));
    let prune = false;
    for (const [i, v] of verdicts.entries()) {
      if (v === null) continue;
      if ("keep" in v) {
        n[v.keep] += 1;
        if (v.keep === "pruned_missing") prune = true;
        continue;
      }
      const wt = wts[i]!;
      const label = `${wt.worktree} (${(wt.branch ?? "").replace(/^refs\/heads\//, "") || "detached"}, ${v.remove}${v.resume ? ", resuming interrupted removal" : ""}${v.exhaust ? `, archiving ${v.exhaust.length} exhaust file${v.exhaust.length === 1 ? "" : "s"}` : ""})`;
      if (input.dryRun) {
        input.out.push(`dry-run: remove worktree ${label}`);
        n.removed += 1;
        continue;
      }
      if (v.exhaust) {
        const failure = await archiveFor(run, root, wt.worktree!, v.exhaust);
        if (failure !== null) {
          n.failed += 1;
          run.warn(`eris loop: kept worktree ${wt.worktree}: could not archive its loop exhaust: ${failure.slice(0, 200)}`);
          continue;
        }
      }
      const rm = await git(run, ["git", "worktree", "remove", ...(v.resume ? ["--force"] : []), wt.worktree!], root, REMOVE_TIMEOUT_MS);
      if (rm.code === 0) {
        input.out.push(`removed worktree ${label}`);
        n.removed += 1;
        prune = true;
      } else {
        n.failed += 1;
        run.warn(`eris loop: could not remove worktree ${wt.worktree}: ${rm.stderr.trim().slice(0, 200)}`);
      }
    }
    if (prune && !input.dryRun) await git(run, ["git", "worktree", "prune"], root);
  }
  return n;
}
