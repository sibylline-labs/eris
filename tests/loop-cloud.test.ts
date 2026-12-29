/**
 * A loop on a Demeter cloud run (plugins/loop/cloud.ts, cloud-verbs.ts, docs/LOOP.md#cloud-runs): this
 * machine claims the issue and starts one run, the verbs follow its pointer, and an answer that never came
 * is never read as a run that failed, finished or was stopped.
 *
 * The seam is the loop handler over the loopback gateway of tests/helpers/loop-fixture.ts, which here also
 * answers `/v1/demeter/runs` as the service does: one run per idempotency key.
 */

import { afterAll, afterEach, beforeEach, describe, expect, it, setDefaultTimeout } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { attemptsDir } from "../plugins/loop/cloud";
import { readClaim, writeClaim } from "../plugins/loop/claims";
import { listPointers } from "../plugins/loop/pointers";
import { type FakeRex, loop, loopWorld, type LoopWorld, ORG, slugOf, stopServer } from "./helpers/loop-fixture";

setDefaultTimeout(60_000);

let w: LoopWorld;
let runs: Array<{ id: string; key: string; status: string; error: string | null }>;
const RUNS = "/v1/demeter/runs";
const refusal = (status: number, code: string) => () => Response.json({ type: "about:blank", status, code }, { status, headers: { "content-type": "application/problem+json" } });
const down = refusal(503, "service_unavailable");

const wire = (r: (typeof runs)[number]) => ({
  run_id: r.id,
  org_id: ORG,
  repo: "acme/widgets",
  status: r.status,
  member_id: null,
  budget_micro_usd: 5_000_000,
  spent_micro_usd: 120_000,
  inference_micro_usd: 120_000,
  compute_micro_usd: 0,
  error_code: r.error,
  summary: r.status === "queued" ? null : "Opened the pull request.",
  pr_url: r.status === "queued" ? null : "https://github.com/acme/widgets/pull/9",
  created_at: "2026-11-17T12:00:00.000Z",
  updated_at: "2026-11-17T12:00:00.000Z",
});

/** The start door: the run its key already has, else a new one, with its own read and cancel doors. */
function start(): Response {
  const { idempotency_key: key } = w.seen.at(-1)!.body as { idempotency_key: string };
  let r = runs.find((x) => x.key === key);
  if (r === undefined) {
    r = { id: `01ARZ3NDEKTSV4RRFFQ69G5FA${runs.length}`, key, status: "queued", error: null };
    runs.push(r);
    const made = r;
    w.refuse.set(`GET ${RUNS}/${made.id}`, () => Response.json(wire(made)));
    w.refuse.set(`POST ${RUNS}/${made.id}/cancel`, () => {
      if (!["succeeded", "failed"].includes(made.status)) Object.assign(made, { status: "cancelled", error: "cancelled" });
      return Response.json(wire(made));
    });
  }
  return Response.json(wire(r));
}

beforeEach(async () => {
  w = await loopWorld();
  runs = [];
  w.issues.set("ABC-7", { state: { name: "Todo", type: "unstarted" } });
  w.issues.set("ABC-9", { state: { name: "Todo", type: "unstarted" } });
  w.refuse.set(`POST ${RUNS}`, start);
  for (const args of [["init", "-q"], ["remote", "add", "origin", "git@github.com:Acme/widgets.git"]]) expect(spawnSync("git", args, { cwd: w.repo }).status).toBe(0);
});
afterEach(() => w.close());
afterAll(() => stopServer());

const launch = (extra: string[] = [], o: Parameters<typeof loop>[2] = {}) => loop(w, ["launch", "one-shot", "ABC-7", "--cwd", w.repo, "--host", "demeter", ...extra], o);
const starts = () => w.seen.filter((s) => s.method === "POST" && s.path === RUNS).map((s) => s.body as { prompt: string; idempotency_key: string } & Record<string, unknown>);
const claimsSent = () => w.seen.filter((s) => s.path.endsWith("/claim")).map((s) => (s.body as { claim_id: string }).claim_id);
const attempts = () => (existsSync(attemptsDir(w.home)) ? readdirSync(attemptsDir(w.home)) : []);
const state = () => w.issues.get("ABC-7")!.state.name;
const pointed = () => listPointers(w.home).map((p) => p.session_id);

async function launched(extra: string[] = []): Promise<{ session: string; claimId: string }> {
  const r = await launch(extra, { format: "json" });
  expect(r.rc).toBe(0);
  return JSON.parse(r.stdout) as { session: string; claimId: string };
}

describe("launch --host demeter", () => {
  // admits: integration: the claim, the start, the bind, the issue's move and the pointer are five writes to two services and a disk; only the whole launch shows that each names the same run.
  it("claims here, starts one run on the composed prompt, binds it and keeps a pointer", async () => {
    /** When the run is started unclaimed, unbound or without the loop's operands, another loop takes the issue or the hand-back reaches nobody: observed on the gateway's claim and issue, the start's body, the ledger and the pointer. */
    const r = await launch(["--report-to", "ABC-9", "--caller", "tpm", "--context", "mind the gap", "--model", "opencode/gemini-helium#high", "--budget-usd", "12.5"], { env: { ERIS_SESSION_ID: "caller-1" } });
    const id = runs[0]!.id;
    expect([r.rc, r.stdout]).toEqual([0, `delegated ABC-7 → loop one-shot · ${id} · model opencode/gemini-helium#high · on demeter\n`]);
    expect(r.stderr).toContain(`eris bus subscribe --from-now linear:issue:ABC-9 demeter:run:${id}`);

    const claim = w.claims.get("ABC-7")!;
    expect(claim).toMatchObject({ runtime: "opencode", session_id: id, loop: "one-shot" });
    expect(readClaim(w.home, "ABC-7")).toMatchObject({ claim_id: claim.claimId, session_id: id, host: "demeter" });
    expect(state()).toBe("In Progress");

    const [body] = starts();
    expect(body).toMatchObject({ repo: "acme/widgets", idempotency_key: `eris-loop:${claim.claimId}`, model: { providerID: "opencode", id: "gemini-helium", variant: "high" }, budget_micro_usd: 12_500_000, max_wall_seconds: 14_400 });
    for (const line of ["Loop one-shot · target issue ABC-7\n", "Report to: ABC-9", "Caller: tpm\n", "Host: demeter — ", "Context: mind the gap\n", `Claim: ${claim.claimId}`, `eris loop hand-back ABC-7 --claim ${claim.claimId} --report-to ABC-9 `]) expect(body!.prompt).toContain(line);

    expect(listPointers(w.home)).toEqual([
      { issue: "ABC-7", loop: "one-shot", name: "eris-loop-one-shot-abc-7", runtime: "opencode", model: "opencode/gemini-helium#high", session_id: id, host: "demeter", cwd: w.repo, org: ORG, created_at: "2026-11-17T12:00:00+00:00", claim_id: claim.claimId },
    ]);
    expect(attempts()).toEqual([]);
    expect(w.calls()).toEqual([]);
  });

  const refused: ReadonlyArray<[string, string[], RegExp]> = [
    ["the claude runtime", ["--runtime", "claude"], /runs loops on OpenCode, not on "claude"/],
    ["--multiplexer rex", ["--multiplexer", "rex"], /no effect on a cloud run/],
    ["a session id to wake", ["--caller-session", "sess-1"], /cannot wake a session by its id/],
    ["a claude model alias", ["--model", "sonnet"], /is not a cloud model/],
    ["a spend cap over the service's", ["--budget-usd", "101"], /at most 100/],
  ];
  // admits: data-table: each operand a run cannot honour must be refused before a claim or a paid start; the order of those calls shows only at the gateway.
  it.each(refused)("refuses %s before any request", async (_name, extra, what) => {
    /** When it is dropped or refused late, the operator pays for a run that is not the one they asked for, or the issue stays claimed: observed as any request at the gateway. */
    const r = await launch(extra);
    expect([r.rc, slugOf(r.stderr), r.stdout, w.seen]).toEqual([2, "loop-usage", "", []]);
    expect(r.stderr).toMatch(what);
  });

  // admits: boundary-io: the repository comes from git's own config, in the forms a remote takes.
  it("refuses a checkout that is not on github.com, and --budget-usd anywhere else", async () => {
    /** When another host's owner/name is sent, the run clones an unrelated GitHub repository of that name: observed as no request, and the slug. */
    spawnSync("git", ["remote", "set-url", "origin", "https://gitlab.com/acme/widgets.git"], { cwd: w.repo });
    const r = await launch();
    expect([r.rc, slugOf(r.stderr), w.seen]).toEqual([2, "loop-usage", []]);
    const local = await loop(w, ["launch", "one-shot", "ABC-7", "--cwd", w.repo, "--model", "sonnet", "--budget-usd", "5"]);
    expect([local.rc, slugOf(local.stderr), w.seen]).toEqual([2, "loop-usage", []]);
  });

  const lost: ReadonlyArray<[string, () => Response]> = [
    ["an answer lost on the way back", () => (start(), down())],
    ["an answer this build cannot read", () => (start(), Response.json({ ok: true }))],
    ["a start that never arrived", down],
  ];
  // admits: integration: a paid run may exist that nothing here names; that the second launch reaches it, under the same claim, shows only across two launches and the service's own key.
  it.each(lost)("after %s, holds no claim, and the same launch again makes one run", async (_name, answer) => {
    /** When the claim stays the issue is blocked with no loop, and when the relaunch sends a new key two runs are paid for: observed on the gateway's claims, both starts' keys and prompts, and the count of runs. */
    w.refuse.set(`POST ${RUNS}`, answer);
    const first = await launch();
    expect([first.rc, slugOf(first.stderr), first.stdout]).toEqual([1, "loop-launch-failed", ""]);
    expect(first.stderr).toContain("A cloud run may have started");
    expect([w.claims.size, readClaim(w.home, "ABC-7"), pointed(), state()]).toEqual([0, null, [], "Todo"]);
    expect(statSync(join(attemptsDir(w.home), attempts()[0]!)).mode & 0o777).toBe(0o600);

    w.refuse.set(`POST ${RUNS}`, start);
    const again = await launch();
    expect(again.rc).toBe(0);
    expect(again.stderr).toContain("repeating the cloud start");
    const sent = starts();
    expect(sent).toHaveLength(2);
    expect(sent[1]).toEqual(sent[0]!);
    expect(new Set(claimsSent()).size).toBe(1);
    expect([runs.length, pointed(), attempts()]).toEqual([1, [runs[0]!.id], []]);
    expect(w.claims.get("ABC-7")).toMatchObject({ session_id: runs[0]!.id });
  });

  // admits: integration: a lost start can run to its end unseen; the repeat is then answered with a finished run, which must not be reported as a loop at work.
  it("says so when the lost start already ran and ended, and then starts afresh", async () => {
    /** When a finished run is taken for the new loop, the issue is In Progress with nothing working on it: observed on the exit, the claims, and the third launch's new key. */
    w.refuse.set(`POST ${RUNS}`, () => (start(), down()));
    await launch();
    runs[0]!.status = "succeeded";
    w.refuse.set(`POST ${RUNS}`, start);
    const again = await launch();
    expect([again.rc, slugOf(again.stderr), w.claims.size, pointed()]).toEqual([1, "loop-launch-failed", 0, []]);
    expect(again.stderr).toContain(`cloud run ${runs[0]!.id} is already succeeded`);
    await launched();
    expect(runs).toHaveLength(2);
  });

  // admits: integration: a refusal of the repeat says nothing about the first send, so the key must outlive it.
  it("releases the claim when the service refuses, and forgets only a start it has an answer to", async () => {
    /** When a refused repeat drops the key, a third launch pays for a second run beside the first: observed on the claims, the kept attempt and the number of runs. */
    w.refuse.set(`POST ${RUNS}`, refusal(403, "repo_not_authorized"));
    const no = await launch();
    expect([no.rc, slugOf(no.stderr), w.claims.size, attempts()]).toEqual([3, "demeter-forbidden", 0, []]);
    w.refuse.set(`POST ${RUNS}`, () => (start(), down()));
    await launch();
    w.refuse.set(`POST ${RUNS}`, refusal(402, "entitlement_lapsed"));
    const repeat = await launch();
    expect([repeat.rc, slugOf(repeat.stderr), w.claims.size, attempts().length]).toEqual([3, "demeter-entitlement-lapsed", 0, 1]);
    w.refuse.set(`POST ${RUNS}`, start);
    await launched();
    expect(runs).toHaveLength(1);
  });

  // admits: boundary-io: the record of an unanswered start is a file, and a damaged one is not the same as none.
  it("refuses over an attempt record it cannot read, unless forced", async () => {
    /** When a damaged record reads as no record, the new key pays for a second run beside the first: observed on the count of starts. */
    w.refuse.set(`POST ${RUNS}`, () => (start(), down()));
    await launch();
    writeFileSync(join(attemptsDir(w.home), attempts()[0]!), "{");
    w.refuse.set(`POST ${RUNS}`, start);
    const r = await launch();
    expect([r.rc, slugOf(r.stderr), starts().length, w.claims.size]).toEqual([1, "loop-launch-failed", 1, 0]);
    const forced = await launch(["--force"]);
    expect([forced.rc, starts().length]).toEqual([0, 2]);
    expect(forced.stderr).toContain("may be running");
  });

  // admits: integration: an unclaimed launch has no 409 to stop it, so the only guard against a second paid run is what the service says of the first.
  it("refuses beside a cloud loop that is at work, or that it cannot ask about", async () => {
    /** When the first run is not asked about, or no answer reads as finished, two runs work one issue: observed on the count of starts. */
    const { session } = await launched(["--unclaimed"]);
    for (const [answer, rc, slug] of [[undefined, 2, "loop-usage"], [down, 3, "demeter-unreachable"]] as const) {
      if (answer !== undefined) w.refuse.set(`GET ${RUNS}/${session}`, answer);
      const r = await launch(["--unclaimed"]);
      expect([r.rc, slugOf(r.stderr), starts().length]).toEqual([rc, slug, 1]);
    }
    expect((await launch(["--unclaimed", "--force"])).rc).toBe(0);
    expect(runs).toHaveLength(2);
  });
});

describe("tending a cloud loop", () => {
  // admits: integration: the claim is held here and the run there, so a stop is two services' writes in one order.
  it("status reads the run, and stop cancels it, releases the claim and moves the issue", async () => {
    /** When the cancel is not sent the run spends on, and when the claim is not released the issue stays blocked: observed on the run, the gateway's claim and issue, the ledger and the pointer. */
    const { session, claimId } = await launched();
    runs[0]!.status = "running";
    const s = await loop(w, ["status", "abc-7"]);
    expect([s.rc, s.stderr]).toEqual([0, ""]);
    expect(s.stdout).toBe(
      `${session} · eris-loop-one-shot-abc-7 · running\nhost: demeter\ncockpit: headless\nclaim: ${claimId.slice(0, 8)} · ABC-7 · session ${session} · since 2026-11-17T12:00:00+00:00\nspent: $0.12/$5.00\npr: https://github.com/acme/widgets/pull/9\n\nlast message:\nOpened the pull request.\n`,
    );
    const all = await loop(w, ["status"]);
    expect(all.stdout).toBe(`${session} · eris-loop-one-shot-abc-7 · not asked · cockpit: headless · host: demeter\n`);

    const stopped = await loop(w, ["stop", "ABC-7"]);
    expect(stopped).toEqual({ rc: 0, stdout: `stopped ABC-7 → loop one-shot · ${session} · on demeter\n`, stderr: "" });
    expect([runs[0]!.status, w.claims.size, readClaim(w.home, "ABC-7"), pointed(), state()]).toEqual(["cancelled", 0, null, [], "Todo"]);
  });

  const unsure: ReadonlyArray<[string, () => Response, string]> = [
    ["does not answer", down, "demeter-unreachable"],
    ["answers something unreadable", () => new Response("<html>"), "demeter-contract-mismatch"],
    ["has no such route", refusal(404, "not_found"), "demeter-refused"],
  ];
  // admits: data-table: every way of not knowing must leave the claim, the pointer and the issue as they were; each arrives as a different reply and none is a type.
  it.each(unsure)("changes nothing when the service %s", async (_name, answer, slug) => {
    /** When no answer reads as finished, a working run loses its claim and a second loop starts on the issue: observed on the claim, the pointer and the issue after status, stop and reap. */
    const { session, claimId } = await launched();
    w.refuse.set(`GET ${RUNS}/${session}`, answer);
    w.refuse.set(`POST ${RUNS}/${session}/cancel`, answer);
    for (const verb of [["status", session], ["stop", session]]) {
      const r = await loop(w, verb);
      expect([r.rc, slugOf(r.stderr), r.stdout]).toEqual([3, slug, ""]);
    }
    const bare = await loop(w, ["reap"]);
    expect([bare.rc, bare.stdout.includes("claim")]).toEqual([0, true]);
    expect(bare.stderr).toContain("so it and its claim are kept");
    const asked = await loop(w, ["reap", "--host", "demeter"]);
    expect([asked.rc, slugOf(asked.stderr), asked.stdout]).toEqual([3, "loop-host-unusable", ""]);
    expect([w.claims.get("ABC-7")?.claimId, readClaim(w.home, "ABC-7")?.claim_id, pointed(), state()]).toEqual([claimId, claimId, [session], "In Progress"]);
  });

  // admits: boundary-io: a cancel the service accepted but did not act on answers 200, and only the run's own status tells it from one that worked.
  it("keeps the claim when a cancelled run is still at work", async () => {
    /** When any 2xx releases, the claim goes while the run works on: observed on the claim and the pointer. */
    const { session } = await launched();
    w.refuse.set(`POST ${RUNS}/${session}/cancel`, () => Response.json(wire({ ...runs[0]!, status: "running" })));
    const r = await loop(w, ["stop", session]);
    expect([r.rc, slugOf(r.stderr), w.claims.size, pointed()]).toEqual([1, "loop-launch-failed", 1, [session]]);
  });

  const reaps: ReadonlyArray<[string, () => void, string | null]> = [
    ["succeeded", () => void (runs[0]!.status = "succeeded"), "handed_back"],
    ["failed", () => void (runs[0]!.status = "failed"), "aborted"],
    ["been forgotten by the service", () => void w.refuse.set(`GET ${RUNS}/${runs[0]!.id}`, refusal(404, "run_not_found")), "aborted"],
    ["a status newer than this build", () => void (runs[0]!.status = "hibernating"), null],
    ["not finished settling", () => void (runs[0]!.status = "settling"), null],
  ];
  // admits: data-table: the sandbox cannot release a claim, so this sweep is what frees the issue; each status decides whether it may, and an unknown one must not.
  it.each(reaps)("reap, for a run that has %s", async (_name, arrange, outcome) => {
    /** When an ended run is skipped its issue stays claimed for hours, and when a working one is swept a second loop starts beside it: observed on the release's outcome, the claims and the pointer. */
    await launched();
    arrange();
    expect((await loop(w, ["reap", "--dry-run"])).rc).toBe(0);
    expect([w.claims.size, pointed().length]).toEqual([1, 1]);
    const r = await loop(w, ["reap"]);
    expect([r.rc, r.stderr]).toEqual([0, ""]);
    const released = w.seen.filter((s) => s.path.endsWith("/release")).map((s) => (s.body as { outcome: string }).outcome);
    expect(released).toEqual(outcome === null ? [] : [outcome]);
    expect([w.claims.size, pointed().length]).toEqual(outcome === null ? [1, 1] : [0, 0]);
  });

  // admits: boundary-io: a launch killed between its claim and its start leaves only a ledger file, which the claude-only claim sweep passes over.
  it("reap releases a cloud reservation no start ever bound, once it is old enough", async () => {
    /** When the sweep skips it the issue stays claimed until the gateway expires it, and when it takes a fresh one it breaks a launch under way: observed on the gateway's claim at both ages. */
    const claim = (at: string) => {
      w.claims.set("ABC-7", { claimId: "claim-orphan-1", loop: "one-shot", runtime: "opencode", session_id: null, agent_session_id: null });
      writeClaim(w.home, { issue: "ABC-7", claim_id: "claim-orphan-1", loop: "one-shot", runtime: "opencode", session_id: null, claimed_at: at, host: "demeter" });
    };
    claim("2026-11-17T11:50:00+00:00");
    await loop(w, ["reap"]);
    expect(w.claims.size).toBe(1);
    claim("2026-11-17T11:40:00+00:00");
    await loop(w, ["reap"]);
    expect([w.claims.size, readClaim(w.home, "ABC-7")]).toEqual([0, null]);
  });

  describe("open", () => {
    let rex: FakeRex;
    beforeEach(() => {
      rex = w.installRex();
    });

    // admits: integration: the window must run the attach verb for this run in the org it was started in, and a second open must find that window; the fake server's state shows both.
    it("shows the run in a Rex window, once, and only while it can be attached", async () => {
      /** When each open makes a window the app fills with duplicates, and when a starting run is opened the window dies at once: observed on the Rex server's blocks and selections. */
      const { session } = await launched();
      const early = await loop(w, ["open", "ABC-7"]);
      expect([early.rc, slugOf(early.stderr), rex.state().sessions]).toEqual([2, "loop-usage", []]);
      runs[0]!.status = "running";
      const first = await loop(w, ["attach", "ABC-7"], { format: "json" });
      expect(first.rc).toBe(0);
      const opened = JSON.parse(first.stdout) as { host: string; rex: { block_id: string } };
      expect(opened).toMatchObject({ session, name: "eris-loop-one-shot-abc-7", host: "demeter" });
      expect((rex.state().blocks[opened.rex.block_id]!.options.command as string[]).slice(-3)).toEqual(["demeter", "attach", session]);
      expect((await loop(w, ["open", session])).stdout).toBe(`opened ABC-7 → loop one-shot · ${session} · ${opened.rex.block_id} · on demeter\n`);
      expect([Object.keys(rex.state().blocks).length, rex.state().selected.length]).toEqual([1, 2]);

      const resumed = await loop(w, ["resume", session]);
      expect([resumed.rc, slugOf(resumed.stderr)]).toEqual([2, "loop-usage"]);
      expect((await loop(w, ["stop", session])).rc).toBe(0);
      expect(rex.state().blocks[opened.rex.block_id]!.closed).toBe(true);
    });
  });
});

describe("a hand-back from the sandbox", () => {
  // admits: boundary-io: the sandbox's egress admits comments and refuses the release with a 403, so the hand-back must still arrive on both issues.
  it("lands as comments when the gateway refuses the release", async () => {
    /** When a refused release ends the verb, the run's work is reported nowhere and no subscriber wakes: observed on the comments sent and the exit status. */
    const { claimId } = await launched();
    w.refuse.set("POST /v1/linear/issues/ABC-7/release", refusal(403, "api_not_allowed"));
    const r = await loop(w, ["hand-back", "ABC-7", "--claim", claimId, "--report-to", "ABC-9"], { stdin: "result: done\n" });
    expect(r.rc).toBe(0);
    expect(w.seen.filter((s) => s.path.endsWith("/comments")).map((s) => [s.path, s.body])).toEqual(["ABC-7", "ABC-9"].map((k) => [`/v1/linear/issues/${k}/comments`, { body: "result: done\n" }]));
  });
});
