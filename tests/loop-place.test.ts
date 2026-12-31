/**
 * `eris loop launch --host auto`, `--max-loops` and `eris loop capacity` (plugins/loop/place.ts,
 * capacity.ts, docs/LOOP.md#auto-placement): the least loaded machine with room takes the loop, a machine
 * never goes over its cap, and nothing is paid for that was not asked for.
 *
 * The seam is the loop handler over the loopback gateway and the fake Rex hosts of
 * tests/helpers/loop-fixture.ts, each of which runs the CLI under test in its own HOME.
 */

import { afterAll, afterEach, beforeEach, describe, expect, it, setDefaultTimeout } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { darwinPressure, linuxPressure } from "../plugins/loop/capacity";
import { rank } from "../plugins/loop/place";
import { listPointers } from "../plugins/loop/pointers";
import type { LoopRuntime } from "../plugins/loop/runtime";
import { LOOP_DEFAULTS } from "../plugins/index";
import { bootstrapRepo } from "./helpers/bootstrap-repo";
import { type FakeRex, loop, loopWorld, type LoopWorld, ORG, type OtherHost, slugOf, stopServer } from "./helpers/loop-fixture";

setDefaultTimeout(60_000);

let w: LoopWorld;
let rex: FakeRex;
let mini: OtherHost;
let here: string;
const RUNS = "/v1/demeter/runs";

const checkout = (home: string): string => {
  const dir = join(home, "src", "widgets");
  mkdirSync(dir, { recursive: true });
  bootstrapRepo(dir);
  for (const args of [["init", "-q"], ["remote", "add", "origin", "git@github.com:acme/widgets.git"]]) expect(spawnSync("git", args, { cwd: dir }).status).toBe(0);
  return dir;
};
const hostsJson = (home: string, body: unknown) => writeFileSync(join(home, ".eris", "hosts.json"), JSON.stringify(body));
/** A background Claude job in `home`, as `claude --bg` leaves it. */
const job = (home: string, id: string, name: string, state = "working") => {
  mkdirSync(join(home, ".claude", "jobs", id), { recursive: true });
  writeFileSync(join(home, ".claude", "jobs", id, "state.json"), JSON.stringify({ state, name }));
};

beforeEach(async () => {
  w = await loopWorld();
  for (const k of ["ABC-1", "ABC-2", "ABC-3", "ABC-4", "ABC-7"]) w.issues.set(k, { state: { name: "Todo", type: "unstarted" } });
  rex = w.installRex();
  mini = w.installHost(rex, "mini");
  here = checkout(w.home);
  checkout(mini.home);
  mini.set({ hides: [here] });
});
afterEach(() => w.close());
afterAll(() => stopServer());

const launch = (extra: string[] = [], o: Parameters<typeof loop>[2] = {}, issue = "ABC-7") => loop(w, ["launch", "one-shot", issue, "--cwd", here, "--host", "auto", ...extra], o);
const claude = ["--model", "sonnet", "--multiplexer", "legacy"];
const claimsSent = () => w.seen.filter((s) => s.path.endsWith("/claim")).length;
const starts = () => w.seen.filter((s) => s.path === RUNS && s.method === "POST").length;
const warnings = (stderr: string) => stderr.split("\n").filter((l) => l.startsWith("WARN eris loop: skipped "));

describe("launch --host auto", () => {
  // admits: integration: the choice rests on two machines' own counts, and a dead third must not cost the launch; only the CLI run under each HOME shows whose loops were counted and where the loop landed.
  it("launches on the least loaded machine, and passes over one that is down in one line", async () => {
    /** When the count is this machine's alone, or a dead host fails the launch, work piles up here or stops: observed as the host in the receipt and the pointer, and the WARN lines. */
    job(w.home, "busy0001", "eris-loop-one-shot-abc-1");
    w.installHost(rex, "attic").set({ status: "down", detail: "connection refused" });
    const r = await launch(claude, { format: "json" });
    expect(r.rc).toBe(0);
    expect(warnings(r.stderr)).toEqual(["WARN eris loop: skipped attic: cannot be reached: down (connection refused)"]);
    expect(JSON.parse(r.stdout)).toMatchObject({
      host: "mini",
      placement: { host: "mini", hosts: [{ host: "local", loops: 1, max_loops: 10 }, { host: "mini", loops: 0, max_loops: 10 }, { host: "attic", skipped: "cannot be reached: down (connection refused)" }] },
    });
    expect(listPointers(w.home).map((p) => p.host)).toEqual(["mini"]);
  });

  // admits: integration: a placed local launch must be the ordinary one, with this machine's claim and no pointer; that is state on disk after the whole verb.
  it("prefers this machine when the load is equal, and launches as --host local does", async () => {
    /** When a tie goes to a remote host, or a local pick leaves a pointer, later verbs look for the loop elsewhere: observed on the receipt, the job here and the pointer directory. */
    const r = await launch(claude);
    expect([r.rc, r.stdout]).toEqual([0, "delegated ABC-7 → loop one-shot · job00001 · model sonnet\n"]);
    expect(w.job("job00001").state).toBe("working");
    expect(listPointers(w.home)).toEqual([]);
  });

  // admits: integration: refusing after a claim blocks the issue for hours with no loop; the order shows only at the gateway.
  it("refuses with each machine's reason, and claims nothing, when none has room", async () => {
    /** When the refusal comes after the claim, or an opt-in in the file is spent on a Claude loop, an issue is held or money is: observed as claim and cloud start requests, and the slug. */
    hostsJson(w.home, { hosts: { local: { max_loops: 1 }, MINI: { repos: ["acme/other"] } }, cloud_overflow: true });
    job(w.home, "busy0001", "eris-loop-one-shot-abc-1");
    const r = await launch(claude);
    expect([r.rc, slugOf(r.stderr), r.stdout, claimsSent(), starts()]).toEqual([3, "loop-no-capacity", "", 0, 0]);
    expect(r.stderr).toContain("local: it runs 1 of 1 loops; mini: hosts.json keeps this repo off it");
  });

  // admits: fault-injection: a host can fill between being measured and the launch; the host's own refusal has to come back as "try the next", which crosses two processes and a terminal.
  it("moves to the next machine when the picked one fills up first", async () => {
    /** When the host's refusal ends the launch, or the cap is not checked there, the loop is lost or the host goes over: observed as where the loop runs and the number of claims. */
    job(w.home, "busy0001", "eris-loop-one-shot-abc-1");
    const eris = join(mini.env.PATH!.split(":")[0]!, "eris");
    writeFileSync(`${eris}-real`, await Bun.file(eris).text(), { mode: 0o755 });
    writeFileSync(eris, `#!/bin/sh\n'${eris}-real' "$@"; rc=$?\n[ "$2" != capacity ] || echo '{"hosts":{"local":{"max_loops":0}}}' > "$HOME/.eris/hosts.json"\nexit $rc\n`);
    const r = await launch(claude);
    expect(r.rc).toBe(0);
    expect(warnings(r.stderr)).toEqual(["WARN eris loop: skipped mini: it filled up before the loop could start"]);
    expect([w.job("job00001").state, listPointers(w.home), claimsSent()]).toEqual(["working", [], 2]);
  });

  // admits: boundary-io: hosts update eris at different times, and an older one has no capacity verb; its plain ERROR line must read as "update it".
  it("passes over a host whose eris is too old to be measured", async () => {
    /** When the old eris's refusal is not recognised, the operator is told of a failed launch that never was: observed as the WARN line. */
    writeFileSync(join(mini.env.PATH!.split(":")[0]!, "eris"), "#!/bin/sh\necho 'ERROR Unknown loop command: capacity' >&2\nexit 1\n");
    const r = await launch(claude);
    expect(r.rc).toBe(0);
    expect(warnings(r.stderr)).toEqual(["WARN eris loop: skipped mini: eris on mini is too old for a capacity check: it does not know 'eris loop capacity'"]);
  });
});

describe("the cap", () => {
  // admits: fault-injection: launches that start together each read the count before any of them has a session; only overlapping runs show whether the last slot is given out twice.
  it("is not exceeded by launches that start together", async () => {
    /** When the count is read without the launches in progress, every racer sees the same free slot: observed as the jobs on this machine and the claims left at the gateway. */
    mini.set({ status: "down" });
    hostsJson(w.home, { hosts: { local: { max_loops: 2 } } });
    const ran = await Promise.all(["ABC-1", "ABC-2", "ABC-3", "ABC-4"].map((k) => launch(claude, {}, k)));
    const placed = ran.filter((r) => r.rc === 0).length;
    expect(placed).toBeGreaterThanOrEqual(1);
    expect(placed).toBeLessThanOrEqual(2);
    expect(ran.filter((r) => r.rc !== 0).map((r) => slugOf(r.stderr))).toEqual(Array(4 - placed).fill("loop-no-capacity"));
    expect([w.claims.size, w.calls().length]).toEqual([placed, placed]);
    // No ticket outlives its launch: the next one is refused by the loops alone, or fills what is left.
    const after = await loop(w, ["capacity"], { format: "json" });
    expect(JSON.parse(after.stdout)).toMatchObject({ hosts: [{ host: "local", loops: placed, starting: 0, max_loops: 2 }] });
  });

  // admits: boundary-io: what counts as a loop is read from job files other programs write, and from Rex.
  it("counts loops at work, not finished ones or other sessions", async () => {
    /** When a finished loop or a person's own session holds a slot, a machine reads as full for good; when one Rex cannot answer for is dropped, a loaded machine reads as empty: observed in the capacity reply. */
    job(w.home, "a", "eris-loop-one-shot-abc-1");
    job(w.home, "b", "eris-loop-one-shot-abc-2", "done");
    job(w.home, "c", "my own session");
    const started = await loop(w, ["launch", "one-shot", "ABC-7", "--cwd", here, "--model", "sonnet", "--unclaimed"], { format: "json" });
    const { rex: at } = JSON.parse(started.stdout) as { rex: { block_id: string } };
    const loops = async () => (JSON.parse((await loop(w, ["capacity"], { format: "json" })).stdout) as { hosts: [{ loops: number }] }).hosts[0].loops;
    expect(await loops()).toBe(2);
    rex.setBlock(at.block_id, { program: "idle" });
    expect(await loops()).toBe(1);
    // A tpm loop sits idle between wakes with no claim, and is still at work.
    const index = join(w.home, ".eris", "loop", "rex", "sessions", readdirSync(join(w.home, ".eris", "loop", "rex", "sessions"))[0]!);
    const record = readFileSync(index, "utf8");
    writeFileSync(index, record.replace("eris-loop-one-shot-", "eris-loop-tpm-"));
    expect(await loops()).toBe(2);
    writeFileSync(index, record);
    rex.setConfig({ blockCallFail: true });
    expect(await loops()).toBe(2);
  });

  // admits: boundary-io: the caps come from a file a person writes; a typo that fell back to the default would lift the cap unseen.
  it("refuses a hosts.json it cannot read rather than guess", async () => {
    /** When a bad file reads as no file, a machine kept at 0 takes loops: observed as the slug, and no claim. */
    hostsJson(w.home, { hosts: { local: { max_loops: "2" } } });
    const r = await launch(claude);
    expect([r.rc, slugOf(r.stderr), claimsSent()]).toEqual([3, "loop-hosts-invalid", 0]);
  });
});

describe("cloud overflow", () => {
  /** A runtime the build supplies under the cloud's name, which starts nothing real. */
  const opencode = { prepare: async () => ({ model: "" }), live: async () => [], find: async () => [], overview: async () => [], spawn: async () => "ses_1", working: () => true } as unknown as LoopRuntime;
  const defaults = { ...LOOP_DEFAULTS, runtimes: { opencode } };
  const RUN = "01ARZ3NDEKTSV4RRFFQ69G5FAV";
  const full = { hosts: { local: { max_loops: 0 }, mini: { max_loops: 0 } } };
  const oc = ["--runtime", "opencode"];

  beforeEach(() => {
    const at = "2026-11-17T12:00:00.000Z";
    w.refuse.set(`POST ${RUNS}`, () =>
      Response.json({ run_id: RUN, org_id: ORG, repo: "acme/widgets", status: "queued", member_id: null, budget_micro_usd: 5_000_000, spent_micro_usd: 0, inference_micro_usd: 0, compute_micro_usd: 0, error_code: null, summary: null, pr_url: null, created_at: at, updated_at: at }),
    );
  });

  const cases: ReadonlyArray<[string, unknown, string[], string]> = [
    ["never starts one by itself", full, oc, "loop-no-capacity"],
    ["starts one with the flag once no machine has room", full, [...oc, "--allow-cloud-overflow"], "demeter"],
    ["starts one with the setting in hosts.json", { ...full, cloud_overflow: true }, oc, "demeter"],
    ["fills a machine of yours before it pays", { hosts: { mini: { max_loops: 0 } } }, [...oc, "--allow-cloud-overflow"], "local"],
    ["refuses the flag for a Claude loop", full, ["--model", "sonnet", "--allow-cloud-overflow"], "loop-usage"],
    ["refuses the flag for a loop that names claude", full, ["--runtime", "claude", "--model", "sonnet", "--allow-cloud-overflow"], "loop-usage"],
  ];
  // admits: data-table: a paid start is a request to a service; whether one was sent, for each way of asking, shows only at the gateway.
  it.each(cases)("%s", async (_name, hosts, extra, want) => {
    /** When a run is started without the opt-in, or before a free machine is used, the operator pays for it: observed as start requests, the placement and the slug. */
    hostsJson(w.home, hosts);
    const r = await launch(extra, { format: "json", defaults });
    const got = r.rc === 0 ? (JSON.parse(r.stdout) as { placement: { host: string } }).placement.host : slugOf(r.stderr);
    expect([got, starts()]).toEqual([want, want === "demeter" ? 1 : 0]);
    if (r.rc !== 0) expect(claimsSent()).toBe(0);
  });

  // admits: integration: this build has no OpenCode runtime of its own, so the cloud is the only place such a loop can go; the refusal for an unknown runtime must not come first.
  it("goes straight to the cloud in a build with no opencode runtime, once allowed", async () => {
    /** When the build's own runtime list is checked first, the flag can never do anything here: observed as the start and the pointer. */
    const refused = await launch(oc);
    expect([refused.rc, slugOf(refused.stderr), starts()]).toEqual([2, "loop-usage", 0]);
    const r = await launch([...oc, "--allow-cloud-overflow"]);
    expect([r.rc, starts(), listPointers(w.home).map((p) => p.host)]).toEqual([0, 1, ["demeter"]]);
  });
});

describe("ranking", () => {
  const load = (loops: number, max_loops: number, memory: "normal" | "warn" | null, starting = 0) => ({ loops, starting, max_loops, memory });
  // admits: algorithmic: the order of three keys, where swapping any two still picks a machine and looks right.
  it("puts memory before load, load before order, and counts launches in progress", () => {
    /** When a key is dropped or swapped, loops pile onto a strained or a small machine: observed as the order. */
    const [strained, small, big, starting] = [load(0, 10, "warn"), load(2, 4, "normal"), load(4, 10, null), load(3, 10, "normal", 2)];
    expect(rank([strained, small, big, starting])).toEqual([big, small, starting, strained]);
  });

  // admits: algorithmic: two kernels' own formats, only one of which any one test machine can produce.
  it("reads each kernel's memory pressure, and an unreadable one as unknown", () => {
    /** When a level is misread, a machine out of memory is given loops or a healthy one is never used: observed as the level. */
    expect(["1\n", "2\n", "4\n", "3\n", ""].map(darwinPressure)).toEqual(["normal", "warn", "critical", null, null]);
    const mem = (available: number) => linuxPressure(`MemTotal:       1000 kB\nMemFree:          10 kB\nMemAvailable:   ${available} kB\n`);
    expect([mem(100), mem(99), mem(50), mem(49), linuxPressure("MemTotal: 1000 kB\n")]).toEqual(["normal", "warn", "warn", "critical", null]);
  });
});
