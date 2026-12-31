/**
 * `eris loop reap` (plugins/loop/reap.ts, reap-worktrees.ts): stop finished loop sessions, release
 * their claims and orphaned reservations, and remove finished worktrees.
 *
 * The seam is the loop handler over the loopback gateway, sandbox HOME and fake `claude` of
 * tests/helpers/loop-fixture.ts, with real git repositories and worktrees under the gitignored
 * `data/scratch/`. `gh` and `lsof` are pinned by fakes on PATH (`gh` lists no pull request; `lsof`
 * reports the one directory a test names as some process's cwd), so neither branch depends on the
 * machine.
 */

import { Database } from "bun:sqlite";
import { afterAll, afterEach, beforeEach, describe, expect, it, setDefaultTimeout } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { LOOP_DEFAULTS } from "../plugins/index";
import { claimPath, readClaim, writeClaim } from "../plugins/loop/claims";
import { runOf } from "../plugins/loop/deps";
import { busyProcessCwds, FRESH_WORKTREE_GRACE_MS, OPENCODE_SESSION_IDLE_MS } from "../plugins/loop/reap-worktrees";
import { listRexRecords } from "../plugins/loop/rex";
import { ageWorktree, BUNDLE, loop, LOOP_BODY, loopWorld, type LoopWorld, REPO, slugOf, stopServer } from "./helpers/loop-fixture";

setDefaultTimeout(60_000);

let w: LoopWorld;
let wt: (name: string) => string;

const git = (cwd: string, ...args: string[]) => {
  const r = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "init.defaultBranch=main", ...args], { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout;
};

beforeEach(async () => {
  w = await loopWorld();
  wt = (name) => join(w.dir, name);
  const bin = join(w.dir, "bin");
  writeFileSync(join(bin, "gh"), "#!/bin/sh\necho '[]'\n", { mode: 0o755 });
  writeFileSync(join(bin, "lsof"), '#!/bin/sh\n[ -n "$FAKE_LSOF_CWD" ] && echo "n$FAKE_LSOF_CWD"\nexit 0\n', { mode: 0o755 });
  git(w.repo, "init", "-q");
  writeFileSync(join(w.repo, "a.txt"), "a\n");
  git(w.repo, "add", "a.txt");
  git(w.repo, "commit", "-qm", "init");
  git(w.repo, "worktree", "add", "-q", wt("wt-merged"), "-b", "merged");
  ageWorktree(wt("wt-merged"));
  git(w.repo, "worktree", "add", "-q", wt("wt-dirty"), "-b", "dirty");
  ageWorktree(wt("wt-dirty"));
  writeFileSync(join(wt("wt-dirty"), "scratch.txt"), "uncommitted\n");
  git(w.repo, "worktree", "add", "-q", wt("wt-unmerged"), "-b", "unmerged");
  ageWorktree(wt("wt-unmerged"));
  writeFileSync(join(wt("wt-unmerged"), "b.txt"), "b\n");
  git(wt("wt-unmerged"), "add", "b.txt");
  git(wt("wt-unmerged"), "commit", "-qm", "work");
  git(w.repo, "worktree", "add", "-q", wt("wt-busy"), "-b", "busy");
  ageWorktree(wt("wt-busy"));
  git(w.repo, "worktree", "add", "-q", wt("wt-gone"), "-b", "gone");
  rmSync(wt("wt-gone"), { recursive: true, force: true });
  w.issues.set("ABC-7", { state: { name: "Todo", type: "unstarted" } });
  w.issues.set("ABC-8", { state: { name: "Todo", type: "unstarted" } });
  w.issues.set("ABC-9", { state: { name: "Todo", type: "unstarted" } });
});
afterEach(() => w.close());
afterAll(() => stopServer());

const worktrees = () =>
  git(w.repo, "worktree", "list", "--porcelain")
    .split("\n")
    .filter((l) => l.startsWith("worktree "))
    .map((l) => l.slice("worktree ".length));

/** A finished loop on ABC-7 (its claim bound), a working one on ABC-8 inside wt-unmerged, and two unbound reservations: one stale, one fresh. */
async function sessions() {
  expect((await loop(w, ["launch", "one-shot", "ABC-7", "--cwd", w.repo, "--model", "sonnet"])).rc).toBe(0);
  expect((await loop(w, ["launch", "one-shot", "ABC-8", "--cwd", wt("wt-unmerged"), "--model", "sonnet"])).rc).toBe(0);
  w.setJob("job00001", { state: "done" });
  w.claims.set("ABC-9", { claimId: "stale-reserve-01", loop: "fixer", runtime: "claude", session_id: null, agent_session_id: null });
  writeClaim(w.home, { issue: "ABC-9", claim_id: "stale-reserve-01", loop: "fixer", runtime: "claude", session_id: null, claimed_at: "2026-11-17T11:40:00+00:00" });
  w.issues.set("ABC-10", { state: { name: "Todo", type: "unstarted" } });
  writeClaim(w.home, { issue: "ABC-10", claim_id: "fresh-reserve-1", loop: "fixer", runtime: "claude", session_id: null, claimed_at: "2026-11-17T11:55:00+00:00" });
}

/** Add the tpm loop to the org's policy, so a test can launch one. */
const tpmPolicy = () => w.setBundle({ ...BUNDLE, loops: { ...BUNDLE.loops, tpm: LOOP_BODY } });

/** Launch a loop in a Rex window; its session id and block. */
async function launchRex(slug: string, issue: string, cwd: string, extra: string[] = []) {
  if (!w.issues.has(issue)) w.issues.set(issue, { state: { name: "Todo", type: "unstarted" } });
  const r = await loop(w, ["launch", slug, issue, "--cwd", cwd, "--model", "sonnet", ...extra], { format: "json" });
  expect(r.rc).toBe(0);
  return JSON.parse(r.stdout) as { session: string; rex: { block_id: string } };
}

/** Make `claude agents --json` list exactly one interactive session, as Claude Code prints one: no `id`, no `state`. */
function interactiveRow(sessionId: string, name: string, cwd: string) {
  const row = JSON.stringify([{ pid: 123, cwd, kind: "interactive", sessionId, name, status: "idle" }]);
  writeFileSync(join(w.dir, "bin", "claude"), `#!/bin/sh\n[ "$1" = agents ] || exit 9\ncat <<'ROWS'\n${row}\nROWS\n`, { mode: 0o755 });
}

describe("eris loop reap", () => {
  it("with --dry-run prints what it would do and changes nothing", async () => {
    /** When --dry-run stops, releases, removes or prunes anything, an operator previewing a reap loses work: observed on the job states, the gateway's claims, the ledger and the worktree list. */
    await sessions();
    const before = worktrees();
    w.seen.length = 0;
    const r = await loop(w, ["reap", "--dry-run", "--repo", w.repo], { env: { FAKE_LSOF_CWD: wt("wt-busy") } });
    expect(r.rc).toBe(0);
    expect(r.stdout).toContain(`dry-run: stop session job00001 (eris-loop-one-shot-abc-7, done)\n`);
    expect(r.stdout).toContain("dry-run: release claim stale-re on ABC-9 (its launch never bound a session)\n");
    expect(r.stdout).toContain(`dry-run: remove worktree ${wt("wt-merged")} (merged, on-main)\n`);
    expect(w.job("job00001").state).toBe("done");
    expect(w.seen.filter((s) => s.method === "POST")).toEqual([]);
    expect(readClaim(w.home, "ABC-9")).not.toBeNull();
    expect(worktrees()).toEqual(before);
    expect(existsSync(wt("wt-merged"))).toBe(true);
  });

  it("stops finished loops, releases their claims and stale reservations, and removes only clean, idle, merged worktrees", async () => {
    /** When reap removes a dirty, busy, working or unmerged worktree, or releases a live loop's claim or a fresh reservation, it destroys work or frees an issue a launch is about to bind: observed on every kept tree, the gateway's claims, the ledger and the summary. */
    await sessions();
    const r = await loop(w, ["reap", "--repo", w.repo], { env: { FAKE_LSOF_CWD: wt("wt-busy") } });
    expect(r.rc).toBe(0);
    expect(w.job("job00001").state).toBe("stopped");
    expect(w.job("job00002").state).toBe("working");
    expect(w.claims.has("ABC-7")).toBe(false);
    expect(w.claims.has("ABC-9")).toBe(false);
    expect(w.claims.has("ABC-8")).toBe(true);
    expect(readClaim(w.home, "ABC-10")).not.toBeNull();
    expect(existsSync(wt("wt-merged"))).toBe(false);
    for (const kept of ["wt-dirty", "wt-unmerged", "wt-busy"]) expect([kept, existsSync(wt(kept))]).toEqual([kept, true]);
    expect(worktrees().map((p) => p.split("/").pop()).sort()).toEqual(["repo", "wt-busy", "wt-dirty", "wt-unmerged"]);
    expect(r.stdout.trimEnd().split("\n").at(-1)).toBe(
      "reap: sessions stopped=1 failed=0 kept_working=1 · worktrees removed=1 failed=0 pruned_missing=1 kept_dirty=1 kept_open_pr=0 kept_busy=1 kept_working_loop=1 kept_unmerged=0 · claims released=2 failed=0",
    );
  });

  // admits: boundary-io: the half-deleted tree is a real git worktree with files rm'd the way a killed `git worktree remove` leaves it; no cheaper rung reproduces git's own refusal of that tree.
  it("resumes a removal an earlier deadline cut short, and keeps a tree with anything beyond deletions", async () => {
    /** When a merged worktree left half-deleted by a killed `git worktree remove` stays `kept_dirty` forever, reap never frees it; when a deletion plus an untracked file is treated as interrupted, reap destroys work: observed on the worktree list and the directories. */
    for (const name of ["wt-half", "wt-half-untracked"]) {
      git(w.repo, "worktree", "add", "-q", wt(name), "-b", name);
      ageWorktree(wt(name));
      rmSync(join(wt(name), "a.txt"));
    }
    writeFileSync(join(wt("wt-half-untracked"), "scratch.txt"), "uncommitted\n");
    const r = await loop(w, ["reap", "--repo", w.repo]);
    expect(r.rc).toBe(0);
    expect(r.stdout).toContain(`removed worktree ${wt("wt-half")} (wt-half, on-main, resuming interrupted removal)\n`);
    expect(existsSync(wt("wt-half"))).toBe(false);
    expect(existsSync(wt("wt-half-untracked"))).toBe(true);
    expect(worktrees()).toContain(wt("wt-half-untracked"));
  });

  // admits: boundary-io: the archive move, git's own untracked-file refusal and the real worktree list are what decide whether a note survives; no cheaper rung reproduces them.
  it("archives loop exhaust before removing a merged worktree, and keeps a tree holding anything else", async () => {
    /** When reap removes a tree holding `.claude/hb-1.md` without archiving it, an uncommitted loop note is lost; when `src/foo.ts`, a tracked edit or a nested exhaust path reads as exhaust, reap destroys work: observed on the archive folder, the worktree list and the directories. */
    const exhaust = (name: string) => {
      git(w.repo, "worktree", "add", "-q", wt(name), "-b", name);
      ageWorktree(wt(name));
      mkdirSync(join(wt(name), ".claude"), { recursive: true });
      mkdirSync(join(wt(name), "data", "scratch"), { recursive: true });
      writeFileSync(join(wt(name), ".claude", "hb-1.md"), "note\n");
      writeFileSync(join(wt(name), "data", "scratch", "probe.py"), "print(1)\n");
    };
    exhaust("wt-exhaust");
    exhaust("wt-src");
    mkdirSync(join(wt("wt-src"), "src"));
    writeFileSync(join(wt("wt-src"), "src", "foo.ts"), "x\n");
    exhaust("wt-edit");
    writeFileSync(join(wt("wt-edit"), "a.txt"), "edited\n");
    exhaust("wt-nested");
    mkdirSync(join(wt("wt-nested"), ".claude", "deep"));
    writeFileSync(join(wt("wt-nested"), ".claude", "deep", "x.md"), "x\n");

    const dry = await loop(w, ["reap", "--dry-run", "--repo", w.repo]);
    expect(dry.stdout).toContain(`dry-run: remove worktree ${wt("wt-exhaust")} (wt-exhaust, on-main, archiving 2 exhaust files)\n`);
    expect(existsSync(join(wt("wt-exhaust"), ".claude", "hb-1.md"))).toBe(true);

    const r = await loop(w, ["reap", "--repo", w.repo]);
    expect(r.rc).toBe(0);
    expect(existsSync(wt("wt-exhaust"))).toBe(false);
    for (const kept of ["wt-src", "wt-edit", "wt-nested"]) expect([kept, existsSync(wt(kept))]).toEqual([kept, true]);
    const day = join(w.repo, ".git", "eris", "reap-archive");
    const [date] = readdirSync(day);
    const [dir] = readdirSync(join(day, date!));
    expect(readFileSync(join(day, date!, dir!, ".claude", "hb-1.md"), "utf8")).toBe("note\n");
    expect(readFileSync(join(day, date!, dir!, "data", "scratch", "probe.py"), "utf8")).toBe("print(1)\n");
  });

  // admits: boundary-io: a failed archive must leave every file in the tree; only a real unwritable destination shows it.
  it("keeps the tree and every file when the archive cannot be written", async () => {
    /** When a failed archive still lets the tree be removed, the notes are gone with no copy: observed on the directory, its files and the failed count. */
    git(w.repo, "worktree", "add", "-q", wt("wt-exhaust"), "-b", "wt-exhaust");
    ageWorktree(wt("wt-exhaust"));
    mkdirSync(join(wt("wt-exhaust"), ".claude"));
    writeFileSync(join(wt("wt-exhaust"), ".claude", "hb-1.md"), "note\n");
    mkdirSync(join(w.repo, ".git", "eris"), { recursive: true });
    writeFileSync(join(w.repo, ".git", "eris", "reap-archive"), "a file where the archive folder belongs\n");
    const r = await loop(w, ["reap", "--repo", w.repo]);
    expect(r.stdout).toContain("failed=1 pruned_missing");
    expect(readFileSync(join(wt("wt-exhaust"), ".claude", "hb-1.md"), "utf8")).toBe("note\n");
  });

  it("releases no session-bound claim when the session listing cannot be read", async () => {
    /** When an unreadable `claude agents` reads as "no sessions", reap frees the claim of every loop still working: observed on the gateway's claims. */
    await sessions();
    const r = await loop(w, ["reap", "--repo", w.repo], { env: { FAKE_CLAUDE_AGENTS_FAIL: "1" } });
    expect(r.rc).toBe(0);
    expect(w.claims.has("ABC-7")).toBe(true);
    expect(w.claims.has("ABC-8")).toBe(true);
    expect(w.claims.has("ABC-9")).toBe(false);
  });

  it("refuses a --repo that is not an absolute directory before any child runs", async () => {
    /** When a bad --repo is checked late, reap has already stopped sessions and released claims on a command line the operator mistyped: observed on the slug and the empty spawn log. */
    mkdirSync(join(w.dir, "x"));
    const r = await loop(w, ["reap", "--repo", "x"]);
    expect([r.rc, slugOf(r.stderr)]).toEqual([2, "loop-usage"]);
    expect(w.calls()).toEqual([]);
    expect(existsSync(claimPath(w.home, "ABC-9"))).toBe(false);
  });

  // admits: boundary-io: calling realpathSync on lsof process cwds hangs indefinitely on macOS TCC-protected container directories; a symlink emitted by fake lsof proves paths pass through verbatim without realpath.
  it("returns lsof process cwds verbatim without calling realpath", async () => {
    /** When busyProcessCwds re-resolves every lsof path with realpathSync, reap hangs indefinitely on macOS TCC-protected container cwds: observed by passing a symlink through fake lsof and asserting the returned path is not resolved to its target. */
    const target = join(w.dir, "cwd-target");
    const link = join(w.dir, "cwd-link");
    mkdirSync(target);
    symlinkSync(target, link);
    const run = runOf(
      { erisDir: REPO, env: { ...w.env, FAKE_LSOF_CWD: link }, format: "text", stdout: { write: () => true }, stderr: { write: () => true } },
      LOOP_DEFAULTS,
      { home: w.home, cwd: w.repo },
    );
    const cwds = await busyProcessCwds(run);
    expect(cwds).toEqual([link]);
    expect(cwds[0]).not.toBe(realpathSync(target));
  });

  // admits: boundary-io: OpenCode TUI/server sessions keep OS cwd off the worktree, so only reading session_v2 protects busy, suspended, and recently paused worktrees while archived or stale ones still reap.
  it("keeps worktrees of busy, suspended, or recently paused OpenCode sessions and reaps archived or stale ones", async () => {
    /** When reap ignores ~/.local/share/opencode/opencode.db session_v2 rows (or keeps archived/stale rows forever), a paused OpenCode session loses its worktree mid-session or finished worktrees leak indefinitely: observed on worktree existence and the reap summary. */
    const now = Date.parse("2026-11-17T12:00:00Z");
    for (const name of ["wt-oc-busy", "wt-oc-suspended", "wt-oc-paused", "wt-oc-archived", "wt-oc-stale"]) {
      git(w.repo, "worktree", "add", "-q", wt(name), "-b", name);
      ageWorktree(wt(name));
    }
    const dbDir = join(w.home, ".local", "share", "opencode");
    mkdirSync(dbDir, { recursive: true });
    const db = new Database(join(dbDir, "opencode.db"));
    db.exec(
      "CREATE TABLE session_v2 (id TEXT PRIMARY KEY, directory TEXT NOT NULL, time_updated INTEGER NOT NULL, time_busy INTEGER, time_idle INTEGER, time_archived INTEGER, time_suspended INTEGER)",
    );
    const ins = db.query("INSERT INTO session_v2 (id, directory, time_updated, time_busy, time_idle, time_archived, time_suspended) VALUES (?, ?, ?, ?, ?, ?, ?)");
    const old = now - OPENCODE_SESSION_IDLE_MS - 60_000;
    ins.run("ses_busy", wt("wt-oc-busy"), old, old, null, null, null);
    ins.run("ses_suspended", wt("wt-oc-suspended"), old, null, old, null, old);
    ins.run("ses_paused", wt("wt-oc-paused"), now - 3600_000, now - 7200_000, now - 3600_000, null, null);
    ins.run("ses_archived", wt("wt-oc-archived"), now - 1000, now - 1000, null, now - 500, now - 1000);
    ins.run("ses_stale", wt("wt-oc-stale"), old, old - 1000, old, null, null);
    db.close();

    const r = await loop(w, ["reap", "--repo", w.repo]);
    expect(r.rc).toBe(0);
    for (const kept of ["wt-oc-busy", "wt-oc-suspended", "wt-oc-paused"]) expect([kept, existsSync(wt(kept))]).toEqual([kept, true]);
    for (const gone of ["wt-merged", "wt-oc-archived", "wt-oc-stale"]) expect([gone, existsSync(wt(gone))]).toEqual([gone, false]);
    expect(r.stdout.trimEnd().split("\n").at(-1)).toContain("kept_working_loop=3");
  });

  // admits: boundary-io: a corrupt or incompatible opencode.db must degrade to no OpenCode protections rather than aborting reap.
  it("continues reaping when opencode.db is corrupt", async () => {
    /** When openCodeSessionCwds throws on an unreadable SQLite file, reap aborts instead of tidying finished loops and worktrees: observed on exit code 0 and wt-merged removal. */
    const dbDir = join(w.home, ".local", "share", "opencode");
    mkdirSync(dbDir, { recursive: true });
    writeFileSync(join(dbDir, "opencode.db"), "not a sqlite database");
    const r = await loop(w, ["reap", "--repo", w.repo]);
    expect(r.rc).toBe(0);
    expect(existsSync(wt("wt-merged"))).toBe(false);
  });

  // admits: boundary-io: interactive rows from `claude agents --json` omit `id` and `state`; requiring `id` drops them silently and exposes live interactive worktrees to reap.
  it("decodes interactive Claude rows without id or state, keeps their worktrees and claims, and never stops them", async () => {
    /** When AgentRow requires `id` or reap only protects `state === "working"`, a live idle interactive Claude session's worktree is removed between turns and its claim is released as gone: observed on worktree existence, claim survival, and reap summary. */
    w.claims.set("ABC-11", { claimId: "interactive-clm", loop: "one-shot", runtime: "claude", session_id: "int-uuid-1", agent_session_id: null });
    writeClaim(w.home, { issue: "ABC-11", claim_id: "interactive-clm", loop: "one-shot", runtime: "claude", session_id: "int-uuid-1", claimed_at: "2026-11-17T11:00:00+00:00" });
    interactiveRow("int-uuid-1", "eris-loop-one-shot-abc-11", wt("wt-merged"));
    const r = await loop(w, ["reap", "--repo", w.repo]);
    expect(r.rc).toBe(0);
    expect(existsSync(wt("wt-merged"))).toBe(true);
    expect(w.claims.has("ABC-11")).toBe(true);
    expect(r.stdout.trimEnd().split("\n").at(-1)).toContain("kept_working=1");
    expect(r.stdout.trimEnd().split("\n").at(-1)).toContain("kept_working_loop=1");
  });

  // admits: integration: whether a tpm loop outlives a reap is decided across the claude listing, the Rex block, the ledger, the gateway and git; no type or lint sees that a `done` state means "waiting".
  it("keeps a tpm loop waiting between wakes, its claim and its worktree, headless or in Rex, and still reaps one whose block has exited", async () => {
    /** When reap reads a tpm loop's done or idle as finished, the session that would land its project's pull requests is ended between two wakes: observed on the job, the Rex blocks and index, the gateway's claims, the worktrees and the kept lines. */
    await tpmPolicy();
    git(w.repo, "worktree", "add", "-q", wt("wt-tpm-rex"), "-b", "tpm-rex");
    expect((await loop(w, ["launch", "tpm", "ABC-7", "--cwd", wt("wt-merged"), "--model", "sonnet"])).rc).toBe(0);
    expect((await loop(w, ["launch", "one-shot", "ABC-8", "--cwd", w.repo, "--model", "sonnet"])).rc).toBe(0);
    w.setJob("job00001", { state: "done" });
    w.setJob("job00002", { state: "done" });
    const rex = w.installRex();
    const idle = await launchRex("tpm", "ABC-11", wt("wt-tpm-rex"), ["--unclaimed"]);
    const exited = await launchRex("tpm", "ABC-12", w.repo);
    rex.setBlock(idle.rex.block_id, { program: "idle" });
    rex.setBlock(exited.rex.block_id, { last_exit: { exit_code: 0 } });

    const r = await loop(w, ["reap", "--repo", w.repo]);
    expect(r.rc).toBe(0);
    expect(r.stdout).toContain("kept session job00001 (eris-loop-tpm-abc-7, done): a tpm loop waits between wakes; end it with 'eris loop stop ABC-7'\n");
    expect(r.stdout).toContain(`kept Rex session ${idle.session} (eris-loop-tpm-abc-11, idle): a tpm loop waits between wakes; end it with 'eris loop stop ABC-11'\n`);
    expect([w.job("job00001").state, w.job("job00002").state]).toEqual(["done", "stopped"]);
    expect([w.claims.has("ABC-7"), w.claims.has("ABC-8"), w.claims.has("ABC-12")]).toEqual([true, false, false]);
    expect(rex.state().blocks[idle.rex.block_id]!.closed).toBe(false);
    expect(rex.state().blocks[exited.rex.block_id]!.closed).toBe(true);
    expect(listRexRecords(w.home).map((rec) => rec.id)).toEqual([idle.session]);
    expect([existsSync(wt("wt-merged")), existsSync(wt("wt-tpm-rex"))]).toEqual([true, true]);
  });

  // admits: integration: a session renamed in Claude no longer reads as a loop, so only the ledger record still says its claim is a tpm loop's.
  it("keeps the claim of a tpm loop whose session was renamed", async () => {
    /** When the claim step tells a tpm loop by its session's name alone, renaming the session gives its issue away on the next reap: observed on the gateway's claims. */
    await tpmPolicy();
    expect((await loop(w, ["launch", "tpm", "ABC-7", "--cwd", w.repo, "--model", "sonnet"])).rc).toBe(0);
    w.setJob("job00001", { state: "blocked", name: "my tpm" });
    expect((await loop(w, ["reap", "--repo", w.repo])).rc).toBe(0);
    expect(w.job("job00001").state).toBe("blocked");
    expect(w.claims.has("ABC-7")).toBe(true);
  });

  // admits: integration: the flag's promise is about what is absent from three systems (claude, Rex, the gateway) while git still loses a tree; only a run across them shows it.
  it("with --worktrees-only removes finished worktrees and touches no session, claim or reservation", async () => {
    /** When --worktrees-only still stops a session, releases a claim or removes the directory of a session it left running, a caller cleaning up one merge ends somebody else's loop: observed on the claude and Rex calls, the gateway's writes, the ledger, the Rex index and the worktrees. */
    await sessions();
    git(w.repo, "worktree", "add", "-q", wt("wt-idle"), "-b", "idle");
    const rex = w.installRex();
    const idle = await launchRex("one-shot", "ABC-11", wt("wt-idle"), ["--unclaimed"]);
    const exited = await launchRex("one-shot", "ABC-12", w.repo);
    rex.setBlock(idle.rex.block_id, { program: "idle" });
    rex.setBlock(exited.rex.block_id, { last_exit: { exit_code: 0 } });
    w.seen.length = 0;

    const r = await loop(w, ["reap", "--worktrees-only", "--repo", w.repo]);
    expect(r.rc).toBe(0);
    expect(w.calls().filter((c) => c[0] === "stop")).toEqual([]);
    expect([w.job("job00001").state, w.job("job00002").state]).toEqual(["done", "working"]);
    expect(w.seen.filter((s) => s.method === "POST")).toEqual([]);
    for (const issue of ["ABC-7", "ABC-8", "ABC-9", "ABC-10", "ABC-12"]) expect([issue, readClaim(w.home, issue) !== null]).toEqual([issue, true]);
    for (const l of [idle, exited]) expect(rex.state().blocks[l.rex.block_id]!.closed).toBe(false);
    expect(listRexRecords(w.home).map((rec) => rec.id).sort()).toEqual([idle.session, exited.session].sort());
    expect([existsSync(wt("wt-merged")), existsSync(wt("wt-idle"))]).toEqual([false, true]);
    expect(r.stdout.split("\n")[0]).toStartWith("removed worktree ");
    expect(r.stdout.trimEnd().split("\n").at(-1)).toStartWith("reap: sessions stopped=0 failed=0 ");
    expect(r.stdout.trimEnd()).toEndWith("claims released=0 failed=0");
  });

  // admits: integration: one session shows up both as a Rex block and as an interactive Claude row; only running both listings shows which one decides.
  it("frees the worktree of a finished Rex loop that Claude also lists as interactive", async () => {
    /** When the interactive row of a loop reap has just closed still protects its directory, a finished loop's worktree is never removed in the run that ends it: observed on the block and the worktree. */
    const rex = w.installRex();
    const done = await launchRex("one-shot", "ABC-11", wt("wt-merged"), ["--unclaimed"]);
    rex.setBlock(done.rex.block_id, { program: "done" });
    interactiveRow(done.session, "eris-loop-one-shot-abc-11", wt("wt-merged"));
    expect((await loop(w, ["reap", "--repo", w.repo])).rc).toBe(0);
    expect(rex.state().blocks[done.rex.block_id]!.closed).toBe(true);
    expect(existsSync(wt("wt-merged"))).toBe(false);
  });

  // admits: boundary-io: exercises real git worktree `.git` admin file mtimes, `gh` PR lookup, and `git worktree remove`; no type or lint can express OS mtime grace window vs PR state.
  it("keeps a freshly created on-main worktree with no PR, removes it once past the grace window, and removes a fresh worktree immediately when its PR is merged", async () => {
    /** When reap deletes a fresh worktree whose HEAD is still on main before its first commit, an active loop loses its checkout and gate notes; when a merged PR also waits out the grace window, finished trees linger unnecessarily: observed on worktree existence and reap output. */
    const now = Date.parse("2026-11-17T12:00:00Z");
    git(w.repo, "remote", "add", "origin", "git@github.com:acme/widgets.git");
    writeFileSync(
      join(w.dir, "bin", "gh"),
      '#!/bin/sh\ncase "$*" in *"--head fresh-merged-pr"*) echo \'[{"state":"MERGED"}]\';; *) echo \'[]\';; esac\n',
      { mode: 0o755 },
    );

    git(w.repo, "worktree", "add", "-q", wt("wt-fresh"), "-b", "fresh-no-pr");
    ageWorktree(wt("wt-fresh"), now - FRESH_WORKTREE_GRACE_MS + 60_000);
    git(w.repo, "worktree", "add", "-q", wt("wt-aged"), "-b", "aged-no-pr");
    ageWorktree(wt("wt-aged"), now - FRESH_WORKTREE_GRACE_MS);
    git(w.repo, "worktree", "add", "-q", wt("wt-fresh-pr"), "-b", "fresh-merged-pr");
    ageWorktree(wt("wt-fresh-pr"), now - 60_000);

    const r = await loop(w, ["reap", "--repo", w.repo]);
    expect(r.rc).toBe(0);
    expect(existsSync(wt("wt-fresh"))).toBe(true);
    expect(existsSync(wt("wt-aged"))).toBe(false);
    expect(existsSync(wt("wt-fresh-pr"))).toBe(false);
    expect(r.stdout).toContain(`removed worktree ${wt("wt-aged")} (aged-no-pr, on-main)\n`);
    expect(r.stdout).toContain(`removed worktree ${wt("wt-fresh-pr")} (fresh-merged-pr, pr:MERGED)\n`);
    expect(r.stdout.trimEnd().split("\n").at(-1)).toContain("kept_unmerged=2");
  });

  // admits: boundary-io: pins that real `git status --porcelain` updating `<gitdir>` dir mtime via `index.lock` does not prevent aging, whereas writing `<gitdir>/eris/<KEY>/scope.md` refreshes the grace window.
  it("refreshes the grace window when gate notes are written under <gitdir>/eris/, while repeated git status runs do not keep an aged worktree alive", async () => {
    /** When reap stats `<gitdir>` itself, `git status` refreshing `index.lock` keeps every aged worktree alive forever; when reap ignores `<gitdir>/eris/` notes, an active public-repo loop recording gate notes before its first commit loses its tree: observed across real git worktrees and repeated reaps. */
    const now = Date.parse("2026-11-17T12:00:00Z");
    const gitdirOf = (p: string) => {
      const raw = (readFileSync(join(p, ".git"), "utf8").split(/\r?\n/)[0] ?? "").trim().replace(/^gitdir:\s*/, "");
      return raw.startsWith("/") ? raw : resolve(p, raw);
    };

    git(w.repo, "worktree", "add", "-q", wt("wt-notes"), "-b", "public-topic");
    ageWorktree(wt("wt-notes"), now - FRESH_WORKTREE_GRACE_MS - 60_000);
    const notesDir = join(gitdirOf(wt("wt-notes")), "eris", "ABC-30");
    mkdirSync(notesDir, { recursive: true });
    const noteFile = join(notesDir, "scope.md");
    writeFileSync(noteFile, "# scope\n");
    const recent = new Date(now - 5 * 60_000);
    utimesSync(noteFile, recent, recent);
    utimesSync(notesDir, recent, recent);
    utimesSync(join(gitdirOf(wt("wt-notes")), "eris"), recent, recent);

    git(w.repo, "worktree", "add", "-q", wt("wt-status"), "-b", "aged-status");
    ageWorktree(wt("wt-status"), now - FRESH_WORKTREE_GRACE_MS - 60_000);
    // Run `git status` twice before reap: git touches `<gitdir>/index.lock`, updating `<gitdir>` dir mtime.
    git(wt("wt-status"), "status", "--porcelain", "--untracked-files=all");
    git(wt("wt-status"), "status", "--porcelain", "--untracked-files=all");

    const r = await loop(w, ["reap", "--repo", w.repo]);
    expect(r.rc).toBe(0);
    expect(existsSync(wt("wt-notes"))).toBe(true);
    expect(existsSync(wt("wt-status"))).toBe(false);
  });

  // admits: integration: spans multi-dir claim ledger decoding, `reapClaims` dry-run vs real release, gitdir `eris/` scanning, and `reapWorktrees` removal.
  it("keeps worktrees matching an active claim by path, branch, or <gitdir>/eris/<KEY> (including non-claude runtimes and --worktrees-only), respects issue-key boundaries, and reaps once released", async () => {
    /** When reap ignores active claims for worktrees created outside the launch cwd, a live loop's aged worktree (including public-repo worktrees identified only by `<gitdir>/eris/<KEY>`) is deleted mid-run; when prefix matching lacks token boundaries, `ABC-20` leaks protection to `ABC-200`: observed across claim ledger, dry-run, --worktrees-only, and post-release reap. */
    const now = Date.parse("2026-11-17T12:00:00Z");
    const gitdirOf = (p: string) => {
      const raw = (readFileSync(join(p, ".git"), "utf8").split(/\r?\n/)[0] ?? "").trim().replace(/^gitdir:\s*/, "");
      return raw.startsWith("/") ? raw : resolve(p, raw);
    };

    const wtByPath = join(w.repo, ".claude", "worktrees", "ABC-20");
    mkdirSync(join(w.repo, ".claude", "worktrees"), { recursive: true });
    git(w.repo, "worktree", "add", "-q", wtByPath, "-b", "path-only");
    git(w.repo, "worktree", "add", "-q", wt("wt-by-branch"), "-b", "fix/abc-21-reap");
    git(w.repo, "worktree", "add", "-q", wt("wt-by-notes"), "-b", "fix/public-slug");
    git(w.repo, "worktree", "add", "-q", wt("wt-boundary"), "-b", "fix/abc-200-other");
    git(w.repo, "worktree", "add", "-q", wt("wt-done-claim"), "-b", "fix/abc-23-done");

    for (const p of [wtByPath, wt("wt-by-branch"), wt("wt-by-notes"), wt("wt-boundary"), wt("wt-done-claim")]) {
      ageWorktree(p, now - FRESH_WORKTREE_GRACE_MS - 60_000);
    }
    const notesDir = join(gitdirOf(wt("wt-by-notes")), "eris", "ABC-22");
    mkdirSync(notesDir, { recursive: true });
    const oldTime = new Date(now - FRESH_WORKTREE_GRACE_MS - 60_000);
    utimesSync(notesDir, oldTime, oldTime);
    utimesSync(join(gitdirOf(wt("wt-by-notes")), "eris"), oldTime, oldTime);

    // Active claims: fresh unbound reservation (ABC-20), non-claude runtime (ABC-21, ABC-22), and a done claude loop (ABC-23).
    writeClaim(w.home, { issue: "ABC-20", claim_id: "active-res-0020", loop: "one-shot", runtime: "claude", session_id: null, claimed_at: "2026-11-17T11:55:00+00:00" });
    writeClaim(w.home, { issue: "ABC-21", claim_id: "active-oc-00021", loop: "one-shot", runtime: "opencode", session_id: "ses_21", claimed_at: "2026-11-17T09:00:00+00:00" });
    writeClaim(w.home, { issue: "ABC-22", claim_id: "active-oc-00022", loop: "one-shot", runtime: "opencode", session_id: "ses_22", claimed_at: "2026-11-17T09:00:00+00:00" });
    w.issues.set("ABC-23", { state: { name: "Todo", type: "unstarted" } });
    expect((await loop(w, ["launch", "one-shot", "ABC-23", "--cwd", w.repo, "--model", "sonnet"])).rc).toBe(0);
    w.setJob("job00001", { state: "done" });

    // Under --worktrees-only, even ABC-23's claim stays held, so all four claimed trees stay while wt-boundary (ABC-200) is removed.
    const wtOnly = await loop(w, ["reap", "--worktrees-only", "--dry-run", "--repo", w.repo]);
    expect(wtOnly.rc).toBe(0);
    expect(wtOnly.stdout).toContain(`dry-run: remove worktree ${wt("wt-boundary")}`);
    for (const kept of [wtByPath, wt("wt-by-branch"), wt("wt-by-notes"), wt("wt-done-claim")]) {
      expect(wtOnly.stdout).not.toContain(`remove worktree ${kept}`);
    }

    // Under full reap --dry-run, ABC-23's claim would be released, so wt-done-claim is previewed for removal while ABC-20..22 stay.
    const dry = await loop(w, ["reap", "--dry-run", "--repo", w.repo]);
    expect(dry.rc).toBe(0);
    expect(dry.stdout).toContain(`dry-run: remove worktree ${wt("wt-done-claim")}`);
    for (const kept of [wtByPath, wt("wt-by-branch"), wt("wt-by-notes")]) {
      expect(dry.stdout).not.toContain(`remove worktree ${kept}`);
    }

    // Real reap removes wt-boundary and wt-done-claim (after releasing ABC-23) and keeps ABC-20..22.
    const real = await loop(w, ["reap", "--repo", w.repo]);
    expect(real.rc).toBe(0);
    for (const kept of [wtByPath, wt("wt-by-branch"), wt("wt-by-notes")]) expect([kept, existsSync(kept)]).toEqual([kept, true]);
    for (const gone of [wt("wt-boundary"), wt("wt-done-claim")]) expect([gone, existsSync(gone)]).toEqual([gone, false]);
    expect(real.stdout.trimEnd().split("\n").at(-1)).toContain("kept_working_loop=3");
  });
});
