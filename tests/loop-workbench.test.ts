/**
 * Linear Workbench sessions beside Rex loops (plugins/loop/workbench.ts, docs/LOOP.md#workbench-sessions):
 * `eris loop status` lists both cockpits, `open` attaches Rex at a Workbench checkout and `reap` keeps
 * its worktree.
 *
 * The seam is the loop handler over the sandbox HOME, stateful fake `rex` and a fake
 * `linear-local-coding-worker` on PATH (tests/helpers/loop-fixture.ts); the registry is the files
 * `eris acp` writes (`~/.eris/workbench/sessions/`), real git worktrees under the world's directory.
 */

import { afterAll, afterEach, beforeEach, describe, expect, it, setDefaultTimeout } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { openWorkbenchSession, sessionsDir } from "../src/runtime/workbench-sessions";
import { ageWorktree, loop, loopWorld, type LoopWorld, slugOf, stopServer } from "./helpers/loop-fixture";

setDefaultTimeout(60_000);

const NOW = Date.parse("2026-11-17T12:00:00Z");
let w: LoopWorld;
let checkout: string;
let workerEnv: Record<string, string | undefined>;

const git = (cwd: string, ...args: string[]) => {
  const r = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "init.defaultBranch=main", ...args], { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
};

beforeEach(async () => {
  w = await loopWorld();
  git(w.repo, "init", "-q");
  writeFileSync(join(w.repo, "a.txt"), "a\n");
  git(w.repo, "add", "a.txt");
  git(w.repo, "commit", "-qm", "init");
  checkout = join(realpathSync(w.dir), "wb-checkout");
  git(w.repo, "worktree", "add", "-q", checkout, "-b", "wb");
  // The worker's answer for the one session it knows, as `sessions checkout` prints it.
  const bin = join(w.dir, "worker-bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, "linear-local-coding-worker"), `#!/bin/sh\n[ "$3" = "wb-session-1" ] && echo '{"sessionId":"wb-session-1","found":true,"worktreeId":"w1","path":"${checkout}"}' || echo "{\\"sessionId\\":\\"$3\\",\\"found\\":false,\\"reason\\":\\"unknown\\"}"\n`);
  chmodSync(join(bin, "linear-local-coding-worker"), 0o755);
  workerEnv = { PATH: `${bin}:${w.env.PATH ?? ""}`, FAKE_LSOF_CWD: "" };
  // A session whose record names a stale directory: only the worker knows where it really works.
  openWorkbenchSession(w.home, { sessionId: "wb-session-1", role: "loop", cwd: join(w.dir, "moved-away"), runtime: "opencode", nowMs: NOW - 3600_000 });
  w.issues.set("ABC-7", { state: { name: "Todo", type: "unstarted" } });
});
afterEach(() => w.close());
afterAll(() => stopServer());

describe("eris loop with a Workbench session", () => {
  // admits: integration: a session eris acp registered must show in a bare `status` with its cockpit beside a Rex loop, and a ref must print the checkout the worker names; observed on stdout of both verbs.
  it("lists Workbench and Rex sessions with their cockpit, and resolves the checkout through the worker", async () => {
    /** When status ignores the registry or drops the cockpit, an operator cannot tell which cockpit holds a loop or where a Workbench loop works: observed on the listing lines and the checkout line. */
    w.installRex();
    expect((await loop(w, ["launch", "one-shot", "ABC-7", "--cwd", w.repo, "--model", "sonnet"])).rc).toBe(0);
    const listed = await loop(w, ["status"], { env: workerEnv });
    expect(listed.rc).toBe(0);
    const lines = listed.stdout.trimEnd().split("\n");
    expect(lines.filter((l) => l.endsWith("cockpit: rex"))).toHaveLength(1);
    expect(lines).toContain(`wb-session-1 · eris-loop-workbench · registered · cockpit: workbench · ${join(w.dir, "moved-away")}`);

    const one = await loop(w, ["status", "wb-session-1"], { env: workerEnv });
    expect(one.stdout).toContain("wb-session-1 · eris-loop-workbench · registered\ncockpit: workbench\n");
    expect(one.stdout).toContain(`checkout: ${checkout}\n`);
  });

  // admits: integration: open must start a Rex window whose cwd is the worker's checkout and focus it, and must refuse when the session has no checkout; observed on fake rex's block options, focus state and the failure slug.
  it("opens a Rex window at the Workbench checkout", async () => {
    /** When open falls back to the stale record or addresses the wrong directory, the operator lands outside the session's worktree and edits the wrong tree: observed on the new block's cwd and rex's focus. */
    const rex = w.installRex();
    const opened = await loop(w, ["open", "wb-session-1"], { env: workerEnv, format: "json" });
    expect(opened.rc).toBe(0);
    const out = JSON.parse(opened.stdout) as { session: string; name: string; rex: { session_id: string; block_id: string } };
    expect(out.session).toBe("wb-session-1");
    expect((rex.state().blocks[out.rex.block_id]!.options as { cwd: string }).cwd).toBe(checkout);
    expect(rex.state().focused).toEqual([{ session_id: out.rex.session_id, block_id: out.rex.block_id }]);

    // No worker answer and a record naming a missing directory: no checkout, so nothing opens.
    const lost = await loop(w, ["open", "wb-session-1"], { env: { PATH: w.env.PATH } });
    expect([lost.rc, slugOf(lost.stderr)]).toEqual([2, "loop-usage"]);
  });

  // admits: integration: reap must keep a merged, clean worktree that a registered Workbench session works in, and only that one; observed on `reap --dry-run` lines and the summary counts.
  it("keeps a registered Workbench session's worktree through reap", async () => {
    /** When reap ignores the registry, it deletes the worktree a live Workbench session is working in: observed on the dry-run's remove lines and kept_working_loop. */
    const bare = join(realpathSync(w.dir), "unregistered");
    git(w.repo, "worktree", "add", "-q", bare, "-b", "bare");
    ageWorktree(bare);
    const r = await loop(w, ["reap", "--dry-run", "--repo", w.repo], { env: workerEnv });
    expect(r.rc).toBe(0);
    expect(r.stdout).toContain(`dry-run: remove worktree ${bare} (bare, on-main)\n`);
    expect(r.stdout).not.toContain(`remove worktree ${checkout}`);
    expect(r.stdout).toContain("kept_working_loop=1");
    expect(existsSync(checkout)).toBe(true);
  });

  // admits: integration: a record idle past seven days must neither be listed nor survive a reap, while a fresh one stays; observed on the status listing and the registry directory.
  it("expires a session idle for seven days", async () => {
    /** When expiry is missing, an abandoned Workbench session protects its worktree and clutters status forever: observed on the listing and the file after a real reap. */
    openWorkbenchSession(w.home, { sessionId: "old-session", role: "loop", cwd: w.dir, runtime: "opencode", nowMs: NOW - 8 * 24 * 3600_000 });
    expect((await loop(w, ["status"], { env: workerEnv })).stdout).not.toContain("old-session");
    expect(existsSync(join(sessionsDir(w.home), "old-session.json"))).toBe(true);
    expect((await loop(w, ["reap", "--repo", w.repo], { env: workerEnv })).rc).toBe(0);
    expect(existsSync(join(sessionsDir(w.home), "old-session.json"))).toBe(false);
    expect(existsSync(join(sessionsDir(w.home), "wb-session-1.json"))).toBe(true);
  });
});
