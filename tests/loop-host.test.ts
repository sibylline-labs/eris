/**
 * `eris loop launch --host <rex-host>` (plugins/loop/host.ts, delegate.ts, pointers.ts,
 * docs/LOOP.md#hosts): the launch runs on another machine, which owns the claim, and this machine keeps
 * a pointer.
 *
 * The seam is the loop handler over the loopback gateway and the stateful fake `rex` of
 * tests/helpers/loop-fixture.ts. A fake host runs what it is sent for real: the CLI under test, under a
 * second HOME with its own login, its own fake Rex server and its own claim ledger.
 */

import { afterAll, afterEach, beforeEach, describe, expect, it, setDefaultTimeout } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { claimPath, readClaim } from "../plugins/loop/claims";
import { listPointers, pointersDir } from "../plugins/loop/pointers";
import { bootstrapRepo } from "./helpers/bootstrap-repo";
import { type FakeRex, type FakeRexHost, loop, loopWorld, type LoopWorld, type OtherHost, slugOf, stopServer } from "./helpers/loop-fixture";

setDefaultTimeout(60_000);

let w: LoopWorld;
let rex: FakeRex;
let mini: OtherHost;
/** The repo here, under this HOME; the host does not have this path. */
let here: string;
const ORIGIN = "git@github.com:acme/widgets.git";

const checkout = (dir: string, origin: string): string => {
  mkdirSync(dir, { recursive: true });
  bootstrapRepo(dir);
  for (const args of [["init", "-q"], ["remote", "add", "origin", origin]]) expect(spawnSync("git", args, { cwd: dir }).status).toBe(0);
  return dir;
};

beforeEach(async () => {
  w = await loopWorld();
  w.issues.set("ABC-7", { state: { name: "Todo", type: "unstarted" } });
  rex = w.installRex();
  mini = w.installHost(rex, "mini");
  here = checkout(join(w.home, "src", "widgets"), ORIGIN);
  mini.set({ hides: [here] });
});
afterEach(() => w.close());
afterAll(() => stopServer());

const launch = (extra: string[] = [], o: Parameters<typeof loop>[2] = {}) => loop(w, ["launch", "one-shot", "ABC-7", "--cwd", here, "--model", "sonnet", ...extra], o);
const claimRequests = () => w.seen.filter((s) => s.path.endsWith("/claim"));
/** The commands run on the host whose argv is an eris launch. */
const launchesSent = () => rex.calls().filter((c) => c.args.includes("session.create") && c.stdin.includes('"eris","loop","launch"'));

describe("launch --host <rex-host>", () => {
  // admits: integration: two machines writing one claim, a ledger entry here that reap would release under a live loop, a pointer naming the host's own socket, or a hand-back that cannot name its caller; only the real CLI under a second HOME shows who wrote what.
  it("runs the launch on the host, which alone holds the claim, and keeps a pointer here", async () => {
    /** When the launch claims here, records the host's socket as the server, or drops an operand on the way, later verbs address the wrong machine: observed on the gateway's claim, both ledgers, the pointer file and the host's loop window. */
    const there = checkout(join(mini.home, "code", "widgets"), `https://${["user", "hunter2"].join(":")}@github.com/Acme/widgets`);
    writeFileSync(join(mini.home, ".eris", "clones.json"), JSON.stringify({ clones: { other: "/nowhere", widgets: there } }));
    const context = `-it's "quoted" $HOME \`x\` é`;
    const r = await launch(["--host", "Mini", "--report-to", "ABC-9", "--caller", "tpm one", `--context=${context}`], { format: "json", env: { CLAUDE_CODE_SESSION_ID: "caller-session-1" } });
    expect([r.rc, r.stderr]).toEqual([0, ""]);
    const out = JSON.parse(r.stdout) as { session: string; claimId: string; host: string; rex: { server: string; session_id: string; window_id: string; block_id: string } };
    expect(out).toMatchObject({ issue: "ABC-7", slug: "one-shot", runtime: "claude", model: "sonnet", host: "mini", rex: { server: "mini" } });

    // One claim, held by the host's ledger and by nothing here.
    expect(w.claims.get("ABC-7")).toMatchObject({ claimId: out.claimId, session_id: out.session });
    expect(readClaim(mini.home, "ABC-7")).toMatchObject({ claim_id: out.claimId, session_id: out.session, rex: { server: mini.rex.endpoint } });
    expect(existsSync(claimPath(w.home, "ABC-7"))).toBe(false);
    expect(w.issues.get("ABC-7")!.state.type).toBe("started");

    // The pointer, owner-only, with the coordinates as this machine reaches them.
    expect(listPointers(w.home)).toEqual([
      { issue: "ABC-7", loop: "one-shot", name: "eris-loop-one-shot-abc-7", runtime: "claude", model: "sonnet", session_id: out.session, host: "mini", cwd: there, created_at: "2026-11-17T12:00:00+00:00", claim_id: out.claimId, rex: out.rex },
    ]);
    expect(statSync(join(pointersDir(w.home), `${out.session}.json`)).mode & 0o777).toBe(0o600);

    // The loop's window is on the host's own server, and its prompt carries every operand unchanged.
    const block = mini.rex.state().blocks[out.rex.block_id]!;
    expect(block.options.cwd).toBe(there);
    const prompt = (block.options.command as string[]).at(-1)!;
    for (const line of ["Report to: ABC-9", "Caller: tpm one\n", `Context: ${context}\n`, `Claim: ${out.claimId}`]) expect(prompt).toContain(line);

    // Nothing the launch opened to run on the host is left, and the origin's password went nowhere.
    expect(rex.state().sessions).toEqual([]);
    expect(JSON.stringify([rex.calls(), rex.state()])).not.toContain("hunter2");

    // A sweep on this machine leaves the host's loop alone.
    expect((await loop(w, ["reap"])).rc).toBe(0);
    expect(w.claims.get("ABC-7")?.claimId).toBe(out.claimId);
    expect(listPointers(w.home)).toHaveLength(1);
  });

  // admits: boundary-io: the hand-back wake addresses a session id the host's terminal cannot know; the loop process's own env, written by the CLI on the host, is the only place it shows.
  it("tells the loop on the host which session to wake, and says where it runs", async () => {
    /** When the launcher's bus session is not carried over, the hand-back on the host wakes nobody: observed in the env of the fake claude the host started. */
    const there = checkout(join(mini.home, "src", "widgets"), ORIGIN);
    const r = await launch(["--host", "mini", "--multiplexer", "legacy"], { env: { ERIS_SESSION_ID: "caller-session-2", CLAUDE_CODE_SESSION_ID: "not-this-one" } });
    expect(r.stderr).toBe("");
    expect(r.stdout).toMatch(/^delegated ABC-7 → loop one-shot · job00001 · model sonnet · on mini\n$/);
    const settings = JSON.parse(w.calls()[0]!.at(-1)!) as { env: Record<string, string> };
    expect(settings.env.ERIS_CALLER_SESSION).toBe("caller-session-2");
    expect(settings.env.ERIS_SESSION_ID).toBe("");
    // The same path under the host's own home, found with no clone map.
    expect(listPointers(w.home)[0]).toMatchObject({ host: "mini", cwd: there });
    expect(listPointers(w.home)[0]).not.toHaveProperty("rex");
  });

  const refusals: ReadonlyArray<[string, string, Partial<FakeRexHost>, number, string, RegExp]> = [
    ["an unlisted label", "nosuch", {}, 2, "loop-host-unknown", /is not one of your Rex hosts \(mini\)/],
    ["demeter", "demeter", {}, 2, "loop-usage", /cannot run a loop on Demeter/],
    ["a host that is down", "mini", { status: "down", detail: "connection refused" }, 3, "loop-host-unusable", /down \(connection refused\)/],
    ["an address that is now another machine", "mini", { detail: "a different machine answers" }, 3, "loop-host-unusable", /may not be the machine you added/],
    ["a Rex server that is too old", "mini", { version: "0.9.4" }, 3, "loop-host-unusable", /runs Rex 0\.9\.4/],
    ["a host with only another repo of that name", "mini", {}, 2, "loop-usage", /no checkout of github\.com\/acme\/widgets/],
  ];
  // admits: data-table: each refusal must come before the claim with its own exit code; an orphan claim blocks the issue for hours and no type or lint can see the order of two network calls.
  it.each(refusals)("refuses %s before anything is claimed", async (_name, label, patch, rc, slug, what) => {
    /** When a refusal comes after the launch was sent, the issue is left claimed with no loop: observed as a claim request at the gateway or a launch command on the host. */
    checkout(join(mini.home, "code", "widgets"), "git@github.com:someone-else/widgets.git");
    writeFileSync(join(mini.home, ".eris", "clones.json"), JSON.stringify({ clones: { widgets: join(mini.home, "code", "widgets") } }));
    mini.set(patch);
    const r = await launch(["--host", label]);
    expect([r.rc, slugOf(r.stderr), r.stdout]).toEqual([rc, slug, ""]);
    expect(r.stderr).toMatch(what);
    expect([claimRequests(), launchesSent(), listPointers(w.home)]).toEqual([[], [], []]);
    expect(rex.calls().some((c) => c.args.includes("nosuch"))).toBe(false);
  });

  // admits: integration: a refusal made by the host's own CLI must surface here with its slug and exit, or a script reads a held issue as a failed launch; the block crosses two processes and a terminal.
  it("reports the host's own refusal with its slug and exit code", async () => {
    /** When the host's failure block is flattened to a generic error, the caller cannot tell a held issue from a broken host: observed on stderr and the exit status. */
    const there = checkout(join(mini.home, "w"), ORIGIN);
    w.claims.set("ABC-7", { claimId: "11111111-2222-3333-4444-555555555555", loop: "review", runtime: "claude", session_id: "other", agent_session_id: null });
    writeFileSync(join(mini.home, ".eris", "clones.json"), JSON.stringify({ clones: { widgets: there } }));
    const held = await launch(["--host", "mini"]);
    expect([held.rc, slugOf(held.stderr)]).toEqual([3, "linear-issue-claimed"]);
    expect(held.stderr).toContain("ERROR on mini: ");
    expect(listPointers(w.home)).toEqual([]);
    expect(rex.state().sessions).toEqual([]);
  });

  // admits: boundary-io: two machines update eris at different times; an older one refuses a flag it does not know with a plain ERROR line, which must read as "update it", not as a failed launch.
  it("names an eris on the host that is too old for the launch", async () => {
    /** When the host's parser error is passed on as a launch failure, the operator debugs the loop instead of updating eris: observed as the slug and fix on stderr. */
    checkout(join(mini.home, "src", "widgets"), ORIGIN);
    writeFileSync(join(mini.env.PATH!.split(":")[0]!, "eris"), "#!/bin/sh\necho \"ERROR Unknown flag '--caller-session' (usage: eris loop launch)\" >&2\nexit 1\n");
    const r = await launch(["--host", "mini"]);
    expect([r.rc, slugOf(r.stderr), claimRequests()]).toEqual([3, "loop-host-unusable", []]);
    expect(r.stderr).toContain("eris update");
  });

  // admits: fault-injection: a dropped connection after the launch was sent leaves a live loop; a retry starts a second one and a plain failure hides the first. The fake loses the terminal's output to stage it.
  it("never resends a launch whose result was lost, and says how to look", async () => {
    /** When a lost reply is retried or reported as nothing launched, a loop runs unseen with the claim: observed as the number of launch commands sent, the kept session and the refusal's text. */
    const there = checkout(join(mini.home, "w"), ORIGIN);
    writeFileSync(join(mini.home, ".eris", "clones.json"), JSON.stringify({ clones: { widgets: there } }));
    mini.set({ loseOutputOf: "--output=json" });
    const r = await launch(["--host", "mini"]);
    expect([r.rc, slugOf(r.stderr)]).toEqual([1, "loop-launch-failed"]);
    expect(r.stderr).toContain("a loop may have started there and hold its claim");
    expect(launchesSent()).toHaveLength(1);
    expect(rex.state().sessions).toHaveLength(1);
    expect(r.stderr).toContain(`rex -S mini capture -s ${rex.state().sessions[0]!.session_id}`);
  });

  // admits: boundary-io: `--cwd` may name a directory that exists only on the host; a check against this disk would refuse a valid launch.
  it("takes a --cwd that exists only on the host as it is typed", async () => {
    /** When --cwd is checked on this machine, a host with another layout can never be named: observed as the loop's directory on the host, and as a refusal when neither machine has it. */
    const there = checkout(join(mini.home, "only-there"), ORIGIN);
    const args = (cwd: string) => ["launch", "one-shot", "ABC-7", "--cwd", cwd, "--model", "sonnet", "--host", "mini"];
    const missing = await loop(w, args(join(mini.home, "nowhere")));
    expect([missing.rc, slugOf(missing.stderr), claimRequests()]).toEqual([2, "loop-usage", []]);
    expect((await loop(w, args(there))).rc).toBe(0);
    expect(listPointers(w.home)[0]!.cwd).toBe(there);
  });

  // admits: regression-risk: the flag must not change a launch that stays here; a host lookup on every launch would fail for everyone without Rex hosts.
  it("leaves --host local the launch it was", async () => {
    /** When the default path consults the host list, or records a pointer, an ordinary launch gains a new way to fail: observed in the rex calls and the pointer directory. */
    const r = await launch(["--host", "local"], { format: "json" });
    expect(r.rc).toBe(0);
    const out = JSON.parse(r.stdout) as Record<string, unknown>;
    expect(out).not.toHaveProperty("host");
    expect(out.rex).toMatchObject({ server: rex.endpoint });
    expect(readClaim(w.home, "ABC-7")).toMatchObject({ claim_id: out.claimId as string });
    expect(rex.calls().some((c) => c.args.includes("hosts"))).toBe(false);
    expect(existsSync(pointersDir(w.home))).toBe(false);
  });
});
