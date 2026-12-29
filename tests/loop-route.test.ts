/**
 * Tending a loop on another host from this machine (plugins/loop/route.ts, docs/LOOP.md#loops-on-another-host):
 * a ref follows the pointer its launch left, the host's own eris does the verb, and a host that does not
 * answer changes nothing.
 *
 * The seam is the loop handler over the loopback gateway and the fake `rex` of tests/helpers/loop-fixture.ts,
 * whose hosts run what they are sent for real: the CLI under test, under a second HOME.
 */

import { afterAll, afterEach, beforeEach, describe, expect, it, setDefaultTimeout } from "bun:test";
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readClaim } from "../plugins/loop/claims";
import { listPointers } from "../plugins/loop/pointers";
import { bootstrapRepo } from "./helpers/bootstrap-repo";
import { type FakeRex, LOGIN, loop, loopWorld, type LoopWorld, ORG, type OtherHost, slugOf, stopServer } from "./helpers/loop-fixture";

setDefaultTimeout(60_000);

let w: LoopWorld;
let rex: FakeRex;
let mini: OtherHost;
let there: string;
const ORIGIN = "git@github.com:acme/widgets.git";
const HERE_APP = "Studio’s Mac (3)";

interface Launch {
  readonly session: string;
  readonly claimId: string;
  readonly rex: { readonly server: string; readonly session_id: string; readonly window_id: string; readonly block_id: string };
}

const checkout = (dir: string): string => {
  mkdirSync(dir, { recursive: true });
  bootstrapRepo(dir);
  for (const args of [["init", "-q"], ["remote", "add", "origin", ORIGIN]]) expect(spawnSync("git", args, { cwd: dir }).status).toBe(0);
  return dir;
};

beforeEach(async () => {
  w = await loopWorld();
  for (const key of ["ABC-7", "ABC-8"]) w.issues.set(key, { state: { name: "Todo", type: "unstarted" } });
  rex = w.installRex({ apps: [HERE_APP] });
  mini = w.installHost(rex, "mini");
  there = checkout(join(mini.home, "src", "widgets"));
});
afterEach(() => w.close());
afterAll(() => stopServer());

/** Launch a loop on `mini` (a path only that machine has). */
async function launch(issue = "ABC-7", extra: string[] = []): Promise<Launch> {
  const r = await loop(w, ["launch", "one-shot", issue, "--cwd", there, "--model", "sonnet", "--host", "mini", ...extra], { format: "json" });
  expect([r.rc, r.stderr]).toEqual([0, ""]);
  return JSON.parse(r.stdout) as Launch;
}
/** How many commands this machine has started on a host. */
const sent = () => rex.calls().filter((c) => c.args.includes("session.create")).length;
const pointed = () => listPointers(w.home).map((p) => p.session_id);
const writes = () => w.seen.filter((s) => s.method !== "GET").length;

describe("a ref for a loop on another host", () => {
  // admits: integration: four verbs must reach the machine the loop runs on with no --host, and only the host may release the claim; two HOMEs, one gateway and the host's own Rex state show who did what.
  it("status, open, resume and stop all follow the pointer, and stop ends the claim, the issue's status and the pointer", async () => {
    /** When a verb stays here it answers "no such session" while the loop runs on: observed in the host's Rex blocks, the gateway's claim and issue, and the pointer directory. */
    const l = await launch();
    mini.rex.setBlock(l.rex.block_id, { program: "working" });

    const status = await loop(w, ["status", "abc-7"]);
    expect([status.rc, status.stderr]).toEqual([0, ""]);
    const lines = status.stdout.split("\n");
    expect(lines.slice(0, 3)).toEqual([`${l.session} · eris-loop-one-shot-abc-7 · working`, "host: mini", "cockpit: rex"]);
    expect(status.stdout).toContain(`claim: ${l.claimId.slice(0, 8)} · ABC-7 · session ${l.session}`);

    // Two apps are attached to the host, as when its own screen has one too: this machine's is named.
    mini.rex.setConfig({ apps: ["The mini", HERE_APP] });
    const opened = await loop(w, ["open", l.rex.block_id]);
    expect(opened).toEqual({ rc: 0, stdout: `opened ABC-7 → loop one-shot · ${l.session} · ${l.rex.block_id} · on mini\n`, stderr: "" });
    expect(mini.rex.state().selected).toEqual([{ session_id: l.rex.session_id, window_id: l.rex.window_id, app: HERE_APP }]);
    expect(rex.state().selected).toEqual([]);
    const other = await loop(w, ["attach", "ABC-7", "--app", "The mini"], { format: "json" });
    expect(JSON.parse(other.stdout)).toEqual({ session: l.session, name: "eris-loop-one-shot-abc-7", rex: l.rex, host: "mini" });
    expect(mini.rex.state().selected.at(-1)?.app).toBe("The mini");

    const resumed = await loop(w, ["resume", "eris-loop-one-shot-abc-7", `--prompt=-carry "on" with $HOME`]);
    expect(resumed).toEqual({ rc: 0, stdout: `resumed ABC-7 → loop one-shot · ${l.session} · on mini\n`, stderr: "" });
    expect(mini.rex.state().blocks[l.rex.block_id]!.sent[0]).toContain(`-carry "on" with $HOME`);
    expect(w.claims.get("ABC-7")?.claimId).toBe(l.claimId);
    expect(w.issues.get("ABC-7")!.state.type).toBe("started");

    const stopped = await loop(w, ["stop", "ABC-7"], { format: "json" });
    expect([stopped.rc, JSON.parse(stopped.stdout), stopped.stderr]).toEqual([0, { lines: [`stopped ABC-7 → loop one-shot · ${l.session} · on mini`] }, ""]);
    expect(mini.rex.state().blocks[l.rex.block_id]!.closed).toBe(true);
    expect([w.claims.has("ABC-7"), readClaim(mini.home, "ABC-7"), w.issues.get("ABC-7")!.state.type, pointed()]).toEqual([false, null, "unstarted", []]);
    expect(rex.state().sessions).toEqual([]);
  });

  // admits: fault-injection: an unreachable host must never read as a finished loop; a release or a dropped pointer here would free the issue under a live loop, which only the gateway log and the pointer file show.
  it("changes nothing when the host cannot be reached, whichever verb asked", async () => {
    /** When a down host is taken for a finished loop, the claim is released while the loop still works: observed as writes at the gateway, commands started, and the pointer. */
    const l = await launch();
    mini.set({ status: "down", detail: "connection refused" });
    const before = [writes(), sent()];
    for (const args of [["status", "ABC-7"], ["open", "ABC-7"], ["resume", "ABC-7"], ["stop", "ABC-7", "--force"]]) {
      const r = await loop(w, args);
      expect([args[0], r.rc, slugOf(r.stderr), r.stdout]).toEqual([args[0], 3, "loop-host-unusable", ""]);
      expect(r.stderr).toContain("mini, where the loop on ABC-7 runs, cannot be reached: down (connection refused). Nothing was changed, and whether anything still runs there is unknown");
      expect([writes(), sent()]).toEqual(before);
      expect([w.claims.get("ABC-7")?.claimId, w.issues.get("ABC-7")!.state.type, pointed()]).toEqual([l.claimId, "started", [l.session]]);
    }
  });

  // admits: fault-injection: the stop ran but its answer was lost; saying "stopped" or "failed" would both be guesses. The fake drops the terminal's output to stage it.
  it("keeps the pointer when a stop's result is lost, sends it once, and says how to look", async () => {
    /** When a lost result drops the pointer, a loop that is still running can no longer be found from here: observed as the pointer, the commands sent and the refusal. */
    const l = await launch();
    mini.set({ loseOutputOf: "stop" });
    const before = sent();
    const r = await loop(w, ["stop", "ABC-7"]);
    expect([r.rc, slugOf(r.stderr), sent() - before, pointed()]).toEqual([1, "loop-launch-failed", 1, [l.session]]);
    expect(r.stderr).toContain("the loop may have been stopped there");
    expect(r.stderr).toContain("rex -S mini capture -s ");
  });

  // admits: integration: an issue can have a finished session here and a live loop on a host; stopping the wrong one, or releasing the other's claim, crosses two machines' state.
  it("refuses a stop that names a session here too, and a stop by id touches only the machine that id is on", async () => {
    /** When a local stop is reached by a ref that also names a remote loop, one of them is stopped by guess: observed in the local job, the remote block, the claim and the pointer. */
    expect((await loop(w, ["launch", "one-shot", "ABC-7", "--cwd", w.repo, "--model", "sonnet", "--multiplexer", "legacy", "--unclaimed"])).rc).toBe(0);
    w.setJob("job00001", { state: "done" });
    const l = await launch();

    const both = await loop(w, ["stop", "ABC-7"]);
    expect([both.rc, slugOf(both.stderr)]).toEqual([2, "loop-session-ambiguous"]);
    expect(both.stderr).toContain(`(job00001, ${l.session} on mini)`);
    // A read goes to the host, and still names the finished one here.
    expect((await loop(w, ["status", "ABC-7"])).stdout).toContain("\nhost: mini\nalso here: job00001 done\n");
    w.setJob("job00001", { state: "working" });
    expect(slugOf((await loop(w, ["status", "ABC-7"])).stderr)).toBe("loop-session-ambiguous");

    const before = sent();
    expect((await loop(w, ["stop", "job00001"])).stdout).toBe("stopped ABC-7 → loop one-shot · job00001\n");
    expect([sent(), w.job("job00001").state]).toEqual([before, "stopped"]);
    expect([w.claims.get("ABC-7")?.claimId, mini.rex.state().blocks[l.rex.block_id]!.closed, pointed()]).toEqual([l.claimId, false, [l.session]]);
  });

  // admits: integration: a background runtime resumes under a new session id; a pointer left on the old one sends every later verb to a dead session.
  it("moves the pointer when the loop continues under a new session id", async () => {
    /** When the pointer keeps the finished id, the next stop addresses the wrong job: observed as the job the host's claude is told to stop. */
    const l = await launch("ABC-7", ["--multiplexer", "legacy"]);
    const state = join(mini.home, ".claude", "jobs", l.session, "state.json");
    writeFileSync(state, JSON.stringify({ ...(JSON.parse(readFileSync(state, "utf8")) as object), state: "failed" }));
    expect((await loop(w, ["resume", "ABC-7"])).stdout).toBe("resumed ABC-7 → loop one-shot · job00002 · on mini\n");
    expect(pointed()).toEqual(["job00002"]);
    expect((await loop(w, ["stop", "ABC-7"])).rc).toBe(0);
    expect(w.calls().filter((c) => c[0] === "stop").at(-1)).toEqual(["stop", "job00002"]);
  });

  // admits: boundary-io: the org a verb acts as comes from the directory it runs in on the host; a verb run from the home directory would send another org's bearer.
  it("runs in the loop's checkout, and refuses when the host no longer has it", async () => {
    /** When the directory is dropped, the release goes to the host's default org and the claim stays held: observed as the gateway's claim, with a default login that reaches nothing. */
    const elsewhere = ["sib", ORG.replace(/^01/, "02"), LOGIN.slice(-43)].join("_");
    const url = (JSON.parse(readFileSync(join(w.home, ".eris", "yaks.json"), "utf8")) as { url: string }).url;
    writeFileSync(join(mini.home, ".eris", "yaks.json"), JSON.stringify({ url: "http://127.0.0.1:1", token: elsewhere, orgs: { [ORG]: { url, token: LOGIN } } }), { mode: 0o600 });
    appendFileSync(join(there, "eris.yaml"), `repo:\n  org: ${ORG}\n`);
    await launch();
    expect((await loop(w, ["stop", "ABC-7"])).stderr).toBe("");
    expect(w.claims.has("ABC-7")).toBe(false);

    const l = await launch("ABC-8");
    rmSync(there, { recursive: true });
    const r = await loop(w, ["stop", "ABC-8"]);
    expect([r.rc, slugOf(r.stderr), pointed(), w.claims.has("ABC-8")]).toEqual([3, "loop-host-unusable", [l.session], true]);
    expect(r.stderr).toContain(`mini no longer has ${there}`);
  });

  // admits: regression-risk: the overview runs often and must not wait on other machines; one unreachable host would hang or fail it.
  it("lists loops on other hosts in the overview without asking them, and a relaunch replaces the ended one", async () => {
    /** When the overview contacts hosts, an offline machine breaks a plain `eris loop status`; when old pointers pile up, every later ref is ambiguous: observed as the commands sent and the listed ids. */
    const first = await launch();
    mini.rex.setBlock(first.rex.block_id, { last_exit: { exit_code: 0 } });
    expect((await loop({ ...w, home: mini.home, env: mini.env }, ["reap"])).rc).toBe(0);
    const second = await launch();
    mini.set({ status: "down" });
    const before = rex.calls().length;
    const r = await loop(w, ["status"]);
    expect(r).toEqual({ rc: 0, stdout: `${second.session} · eris-loop-one-shot-abc-7 · not asked · cockpit: rex · host: mini\n`, stderr: "" });
    expect(rex.calls()).toHaveLength(before);
  });
});

describe("reap --host", () => {
  // admits: integration: the host's reap must end the finished loop and leave the live one, and only the finished one's pointer may go; that is three stores on two machines.
  it("sweeps the host, forgets the loop that ended, and leaves the live one", async () => {
    /** When a live loop is reaped or forgotten, it loses its claim or can no longer be found: observed in the gateway's claims, the host's blocks and the pointers. */
    const done = await launch("ABC-7");
    const live = await launch("ABC-8");
    mini.rex.setBlock(done.rex.block_id, { last_exit: { exit_code: 0 } });
    mini.rex.setBlock(live.rex.block_id, { program: "working" });

    const dry = await loop(w, ["reap", "--host", "mini", "--dry-run"]);
    expect([dry.rc, dry.stderr]).toEqual([0, ""]);
    expect(dry.stdout).toContain(`mini: dry-run: stop Rex session ${done.session}`);
    expect([w.claims.size, pointed().length]).toEqual([2, 2]);

    const r = await loop(w, ["reap", "--host", "MINI"]);
    expect([r.rc, r.stderr]).toEqual([0, ""]);
    expect(r.stdout).toContain(`mini: forgot ABC-7 → loop one-shot · ${done.session}: it has ended\n`);
    expect(r.stdout.trimEnd().split("\n").at(-1)).toMatch(/^mini: reap: sessions stopped=1 /);
    expect([[...w.claims.keys()], pointed(), mini.rex.state().blocks[live.rex.block_id]!.closed]).toEqual([["ABC-8"], [live.session], false]);
  });

  // admits: fault-injection: one machine asleep must neither stop the sweep of the others nor pass for a clean one; the exit code is all a scheduled reap reads.
  it("with all, sweeps every machine it can, keeps what it could not ask about, and exits 3 naming it", async () => {
    /** When a down host is skipped quietly, a script reports a clean sweep over stale claims: observed as the exit code, the lines for each machine and the pointer kept. */
    const l = await launch();
    const attic = w.installHost(rex, "attic");
    writeFileSync(join(attic.home, ".eris", "yaks.json"), "{}", { mode: 0o600 });
    const bare = w.installHost(rex, "bare");
    rmSync(join(bare.env.PATH!.split(":")[0]!, "eris"));
    bare.set({ env: { ...bare.env, PATH: `${bare.env.PATH!.split(":")[0]!}:/usr/bin:/bin` } });
    mini.set({ status: "not reachable from here" });

    const r = await loop(w, ["reap", "--host", "all"]);
    expect([r.rc, slugOf(r.stderr)]).toEqual([3, "loop-host-unusable"]);
    expect(r.stderr).toContain("WARN eris loop: mini was not swept: mini cannot be reached");
    expect(r.stderr).toContain("1 host was not swept: mini");
    const lines = r.stdout.trimEnd().split("\n");
    expect(lines[0]).toMatch(/^reap: sessions/);
    expect(lines[1]).toMatch(/^attic: reap: sessions/);
    expect(lines[2]).toBe("bare: skipped, it has no eris");
    expect([w.claims.has("ABC-7"), pointed()]).toEqual([true, [l.session]]);

    const repo = await loop(w, ["reap", "--host", "all", "--repo", w.repo]);
    expect([repo.rc, slugOf(repo.stderr), repo.stdout]).toEqual([2, "loop-usage", ""]);
  });

  // admits: regression-risk: a plain reap runs unattended on machines with no Rex hosts; reaching for one would give it a new way to fail.
  it("stays on this machine without --host", async () => {
    /** When a bare reap follows pointers, an offline host breaks every scheduled sweep: observed as the commands started and the pointer. */
    const l = await launch();
    mini.set({ status: "down" });
    const before = sent();
    const r = await loop(w, ["reap"]);
    expect([r.rc, r.stderr, sent(), pointed()]).toEqual([0, "", before, [l.session]]);
    expect(existsSync(join(w.home, ".eris", "loop", "claims", "ABC-7.json"))).toBe(false);
  });
});
