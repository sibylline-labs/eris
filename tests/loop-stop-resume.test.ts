/**
 * `eris loop stop` and `eris loop resume` (plugins/loop/stop.ts, resume.ts): a session found by id,
 * exact name or issue key; its claim released or held again; its issue moved back to Todo only while
 * In Progress.
 *
 * The seam is the loop handler over the loopback gateway, sandbox HOME and fake `claude` of
 * tests/helpers/loop-fixture.ts; each session is launched through the real `launch` first. A fake `gh` on
 * PATH answers `pr list` per repo and logs each call.
 */

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it, setDefaultTimeout } from "bun:test";
import { readClaim } from "../plugins/loop/claims";
import { LOOP_DEFAULTS } from "../plugins/index";
import type { LoopDefaults } from "../plugins/loop/index";
import { NO_BACKGROUND_LINE } from "../plugins/loop/prompt";
import { BUNDLE, loop, loopWorld, type LoopWorld, slugOf, stopServer } from "./helpers/loop-fixture";

setDefaultTimeout(60_000);

let w: LoopWorld;
beforeEach(async () => {
  w = await loopWorld();
  w.issues.set("ABC-7", { state: { name: "Todo", type: "unstarted" } });
  w.issues.set("ABC-8", { state: { name: "Todo", type: "unstarted" } });
});
afterEach(() => w.close());
afterAll(() => stopServer());

const launch = async (issue = "ABC-7", extra: string[] = []) => {
  const r = await loop(w, ["launch", "one-shot", issue, "--cwd", w.repo, "--model", "sonnet", ...extra]);
  expect(r.rc).toBe(0);
};

describe("eris loop stop", () => {
  it("stops the session, releases its claim (aborted) and moves an In Progress issue back to Todo", async () => {
    /** When stop leaves the claim held or the issue In Progress, the issue reads as worked by a loop that is gone, and no relaunch can claim it: observed on the receipt, the job's state, the gateway's claim and the issue's state. */
    await launch();
    expect(w.issues.get("ABC-7")!.state.name).toBe("In Progress");
    const r = await loop(w, ["stop", "abc-7"]);
    expect(r).toEqual({ rc: 0, stdout: "stopped ABC-7 → loop one-shot · job00001\n", stderr: "" });
    expect(w.job("job00001").state).toBe("stopped");
    expect(w.claims.has("ABC-7")).toBe(false);
    expect(w.seen.find((s) => s.path.endsWith("/release"))!.body).toMatchObject({ outcome: "aborted" });
    expect(readClaim(w.home, "ABC-7")).toBeNull();
    expect(w.issues.get("ABC-7")!.state).toEqual({ name: "Todo", type: "unstarted" });
  });

  it("leaves an issue in review standing, and touches no claim another session holds", async () => {
    /** When stop moves an In Review issue back to Todo, or releases a claim bound to another session, it undoes a builder's hand-off: observed on the issue's state and the gateway's claim. */
    await launch();
    w.issues.get("ABC-7")!.state = { name: "In Review", type: "started" };
    expect((await loop(w, ["stop", "job00001"])).rc).toBe(0);
    expect(w.issues.get("ABC-7")!.state.name).toBe("In Review");

    await launch("ABC-8");
    await loop(w, ["launch", "fixer", "ABC-8", "--cwd", w.repo, "--model", "sonnet", "--unclaimed"]);
    const held = w.claims.get("ABC-8")!.claimId;
    expect((await loop(w, ["stop", "eris-loop-fixer-abc-8"])).stdout).toBe("stopped ABC-8 → loop fixer · job00003\n");
    expect(w.claims.get("ABC-8")!.claimId).toBe(held);
  });

  it("refuses a ref that names no session, and one that names several", async () => {
    /** When an unknown or ambiguous ref stops a session anyway, the operator stops the wrong loop: observed on the slugs. */
    const none = await loop(w, ["stop", "ABC-9"]);
    expect([none.rc, slugOf(none.stderr)]).toEqual([2, "loop-session-not-found"]);
    await launch();
    await loop(w, ["launch", "fixer", "ABC-7", "--cwd", w.repo, "--model", "sonnet", "--unclaimed"]);
    const two = await loop(w, ["stop", "ABC-7"]);
    expect([two.rc, slugOf(two.stderr)]).toEqual([2, "loop-session-ambiguous"]);
    expect(w.job("job00001").state).toBe("working");
  });
});

describe("eris loop stop on a tpm loop", () => {
  const pr = (repo: string, n: number) => `https://github.com/acme/${repo}/pull/${n}`;
  const row = (number: number, o: { isDraft?: boolean; labels?: string[] } = {}) => ({ number, isDraft: o.isDraft ?? false, labels: (o.labels ?? []).map((name) => ({ name })) });

  /** A `gh` that lists `repos[<owner/name>]`, and fails for any other repo. */
  const installGh = (repos: Record<string, unknown[]>) => {
    writeFileSync(join(w.dir, "gh.json"), JSON.stringify(repos));
    const script = `#!/usr/bin/env -S bun --no-env-file --config=/dev/null
const { appendFileSync, readFileSync } = require("node:fs");
const args = process.argv.slice(2);
appendFileSync(${JSON.stringify(join(w.dir, "gh.log"))}, args.join(" ") + "\\n");
const rows = JSON.parse(readFileSync(${JSON.stringify(join(w.dir, "gh.json"))}, "utf8"))[args[args.indexOf("--repo") + 1]];
if (args[0] !== "pr" || args[1] !== "list" || rows === undefined) { process.stderr.write("HTTP 502\\n"); process.exit(1); }
process.stdout.write(JSON.stringify(rows));
`;
    writeFileSync(join(w.dir, "bin", "gh"), script, { mode: 0o755 });
  };
  const ghCalls = () => (existsSync(join(w.dir, "gh.log")) ? readFileSync(join(w.dir, "gh.log"), "utf8").trim().split("\n") : []);
  const issueReads = () => w.seen.filter((s) => s.path === "/v1/linear/issues").length;

  /** A tpm loop on ABC-7, whose project holds ABC-7, ABC-8 and the closed ABC-9. */
  const launchTpm = async () => {
    await w.setBundle({ ...BUNDLE, loops: { ...BUNDLE.loops, tpm: "# TPM\n\nRun the project.\n" } });
    Object.assign(w.issues.get("ABC-7")!, { project: "p1", links: [pr("api", 1), "https://example.com/acme/api/pull/2"] });
    Object.assign(w.issues.get("ABC-8")!, { project: "p1", links: [pr("api", 3), pr("api", 4), pr("api", 5), pr("api", 6), pr("web", 7)] });
    w.issues.set("ABC-9", { state: { name: "Done", type: "completed" }, project: "p1", links: [pr("api", 9)] });
    const r = await loop(w, ["launch", "tpm", "ABC-7", "--cwd", w.repo, "--model", "sonnet"]);
    expect(r.rc).toBe(0);
    w.seen.length = 0;
  };
  /** #1 and #7 are left behind: #3 is a draft, #4 is on the train, #5 and #6 are not open, #8 is linked to nothing and #9 only to a closed issue. */
  const LISTED = { "acme/api": [row(1), row(3, { isDraft: true }), row(4, { labels: ["bug", "train-ready"] }), row(8), row(9)], "acme/web": [row(7, { labels: ["bug"] })] };

  // admits: integration: the refusal must come before the runtime stop and the claim release, over every page of the project's issues and every repo they link; no type or lint orders these effects.
  it("refuses while the project has open PRs not labelled train-ready, stops nothing, and --force stops it with no check", async () => {
    /** When a tpm loop stops over open PRs, or the refusal lands after the session is gone, the PRs sit with nobody to merge them: observed on the exit, the PRs the block lists, the job's state, the claim, and the reads a forced stop makes. */
    await launchTpm();
    installGh(LISTED);
    const refused = await loop(w, ["stop", "ABC-7"]);
    expect([refused.rc, refused.stdout, slugOf(refused.stderr)]).toEqual([3, "", "loop-tpm-open-prs"]);
    expect(refused.stderr.match(/https:\/\/github\.com\S+?\/pull\/\d+/g)).toEqual([pr("api", 1), pr("web", 7)]);
    expect(refused.stderr).toContain("--force");
    expect(refused.stderr).not.toContain("WARN");
    expect(w.job("job00001").state).toBe("working");
    expect(w.claims.has("ABC-7")).toBe(true);

    const [reads, calls] = [issueReads(), ghCalls().length];
    const forced = await loop(w, ["stop", "ABC-7", "--force"]);
    expect(forced).toEqual({ rc: 0, stdout: "stopped ABC-7 → loop tpm · job00001\n", stderr: "" });
    expect([issueReads(), ghCalls().length]).toEqual([reads, calls]);
  });

  // admits: integration: a TPM whose PRs are all handed on, and one with no project (its sub-issues instead), must reach the stop; no cheaper rung sees the query the gateway gets.
  it("stops once each PR is a draft, labelled or merged, and reads the sub-issues when the issue has no project", async () => {
    /** When a handed-on PR still refuses, every TPM stop needs --force and the guard is ignored; when an issue with no project reads nothing, its PRs are missed: observed on the receipt and the block. */
    await launchTpm();
    installGh({ "acme/api": [row(3, { isDraft: true }), row(4, { labels: ["train-ready"] })], "acme/web": [] });
    delete w.issues.get("ABC-7")!.project;
    w.issues.get("ABC-8")!.parent = "ABC-7";
    expect(await loop(w, ["stop", "ABC-7"])).toEqual({ rc: 0, stdout: "stopped ABC-7 → loop tpm · job00001\n", stderr: "" });
    expect(ghCalls()).toHaveLength(2);
  });

  // admits: boundary-io: a gateway or GitHub that does not answer must warn and let the stop through, while a PR already found still refuses; only a run against failing servers shows which.
  it("warns and stops when the gateway or gh cannot be read, and still refuses on a PR it did find", async () => {
    /** When an unreadable tracker or GitHub blocks the stop, an operator offline cannot stop a broken TPM; when it is silent, an unchecked stop reads as a clean one: observed on the exit, the WARN line and the job's state. */
    await launchTpm();
    installGh({ "acme/api": LISTED["acme/api"] });
    const partial = await loop(w, ["stop", "ABC-7"]);
    expect([partial.rc, slugOf(partial.stderr)]).toEqual([3, "loop-tpm-open-prs"]);
    expect(partial.stderr).toMatch(/^WARN .*gh pr list on acme\/web exited 1: HTTP 502$/m);

    installGh({});
    const noGh = await loop(w, ["stop", "ABC-7"]);
    expect([noGh.rc, noGh.stdout]).toEqual([0, "stopped ABC-7 → loop tpm · job00001\n"]);
    expect(noGh.stderr).toMatch(/^WARN .*stopping it without that check: .*acme\/api exited 1.*acme\/web exited 1/);

    w.setJob("job00001", { state: "working" });
    w.refuse.set("GET /v1/linear/issues/ABC-7", () => new Response("", { status: 503 }));
    const noGateway = await loop(w, ["stop", "ABC-7"]);
    expect(noGateway.rc).toBe(0);
    expect(noGateway.stderr).toMatch(/^WARN .*stopping it without that check: gate-store-unreachable/);
    expect(w.job("job00001").state).toBe("stopped");
  });

  // admits: integration: any other loop must stop with no extra request or child; the request log is the only place that shows.
  it("reads no PR for a loop that is not a tpm", async () => {
    /** When every stop pays for the check, stopping a loop slows down and starts to depend on GitHub: observed on the gateway's requests and the gh log. */
    installGh(LISTED);
    Object.assign(w.issues.get("ABC-7")!, { project: "p1", links: [pr("api", 1)] });
    await launch();
    w.seen.length = 0;
    expect((await loop(w, ["stop", "ABC-7"])).rc).toBe(0);
    expect(w.seen.map((s) => `${s.method} ${s.path}`)).toEqual(["POST /v1/linear/issues/ABC-7/release", "GET /v1/linear/issues/ABC-7", "POST /v1/linear/issues/ABC-7/transition"]);
    expect(ghCalls()).toEqual([]);
  });
});

describe("eris loop resume", () => {
  it("hands the resumed session the names the build's launchEnv returns", async () => {
    /** When a resume rebuilds the session's env without the build's names, a resumed loop loses its caller and its bus identity: observed on the fake claude's env for the --resume spawn and the seam's input. */
    await launch();
    w.setJob("job00001", { state: "done" });
    const asked: unknown[] = [];
    const defaults: LoopDefaults = { ...LOOP_DEFAULTS, launchEnv: async (_ctx, input) => (asked.push(input), { ok: true, value: { ERIS_CALLER_SESSION: "tpm-2" } }) };
    const r = await loop(w, ["resume", "ABC-7"], { defaults, env: { FAKE_CLAUDE_ENV_KEYS: "ERIS_CALLER_SESSION" } });
    expect(r.rc).toBe(0);
    expect(w.calls().at(-1)!.slice(0, 2)).toEqual(["--bg", "--resume"]);
    expect(asked).toEqual([{ issue: "ABC-7", slug: "one-shot", cwd: w.repo, runtime: "claude" }]);
    expect(w.childEnvs().at(-1)).toMatchObject({ ERIS_CALLER_SESSION: "tpm-2" });
  });

  it("replaces an earlier launch's identity settings on resume, and keeps a session's own --settings alone", async () => {
    /** When the job's respawn flags carry the last launch's identity settings, a resume wakes the last caller; when ours is added beside a session's own --settings, one replaces the other: observed on the --resume argv. */
    await launch();
    const settingsOf = (): string[] => {
      const argv = w.calls().at(-1)!;
      return argv.flatMap((a, i) => (a === "--settings" ? [argv[i + 1]!] : []));
    };
    w.setJob("job00001", { state: "done", respawnFlags: ["--settings", '{"env":{"ERIS_CALLER_SESSION":"stale"}}', "--model", "sonnet"] });
    const defaults: LoopDefaults = { ...LOOP_DEFAULTS, launchEnv: async () => ({ ok: true, value: { ERIS_CALLER_SESSION: "tpm-2" } }) };
    expect((await loop(w, ["resume", "ABC-7"], { defaults })).rc).toBe(0);
    expect(settingsOf()).toHaveLength(1);
    expect(JSON.parse(settingsOf()[0]!)).toMatchObject({ env: { ERIS_CALLER_SESSION: "tpm-2" } });
    w.setJob("job00002", { state: "done", respawnFlags: ["--settings", "own.json"] });
    expect((await loop(w, ["resume", "job00002"], { defaults })).rc).toBe(0);
    expect(settingsOf()).toEqual(["own.json"]);
  });

  it("re-binds the claim this session holds to the resumed session, and tells it the claim again", async () => {
    /** When a resume reserves anew although its own claim is held (or does not re-bind it), the claim is held by a dead session or refused by itself: observed on the claim requests, the ledger and the continuation prompt. */
    await launch();
    w.setJob("job00001", { state: "done" });
    const claimId = readClaim(w.home, "ABC-7")!.claim_id;
    w.seen.length = 0;
    const r = await loop(w, ["resume", "ABC-7", "--prompt", "Carry on."]);
    expect(r).toEqual({ rc: 0, stdout: "resumed ABC-7 → loop one-shot · job00002\n", stderr: "" });
    expect(w.seen.map((s) => [s.path, (s.body as { claim_id?: string; session_id?: string }).session_id])).toEqual([["/v1/linear/issues/ABC-7/claim", "job00002"]]);
    expect(readClaim(w.home, "ABC-7")).toMatchObject({ claim_id: claimId, session_id: "job00002" });
    const resumed = w.calls().at(-1)!;
    expect(resumed.slice(0, 3)).toEqual(["--bg", "--resume", "sess-job00001"]);
    expect(resumed[3]).toStartWith(`Carry on.\n${NO_BACKGROUND_LINE}\nClaim: ${claimId} `);
  });

  it("reserves a fresh claim when this machine holds none, and refuses while another loop holds the issue", async () => {
    /** When a resume runs with no claim, or over another loop's, two loops work one issue: observed on the slug, the spawn log and the reserved claim. */
    await launch();
    w.setJob("job00001", { state: "failed" });
    const other = { claimId: "other-claim-01", loop: "fixer", runtime: "claude", session_id: null, agent_session_id: null };
    w.claims.set("ABC-7", other);
    const { rmSync } = await import("node:fs");
    const { claimPath } = await import("../plugins/loop/claims");
    rmSync(claimPath(w.home, "ABC-7"));
    const refused = await loop(w, ["resume", "job00001"]);
    expect([refused.rc, slugOf(refused.stderr)]).toEqual([3, "linear-issue-claimed"]);
    expect(w.calls()).toHaveLength(1);
    w.claims.delete("ABC-7");
    const ok = await loop(w, ["resume", "job00001"]);
    expect(ok.rc).toBe(0);
    expect(readClaim(w.home, "ABC-7")).toMatchObject({ session_id: "job00002" });
    expect(w.claims.get("ABC-7")!.session_id).toBe("job00002");
  });

  it("refuses a working session, and with --all resumes each failed loop session on an open issue", async () => {
    /** When a working session is resumed, two runtimes drive one session; when --all resumes a loop whose issue closed, it reopens finished work: observed on the slug, the receipts and the spawn log. */
    await launch();
    const working = await loop(w, ["resume", "ABC-7"]);
    expect([working.rc, slugOf(working.stderr)]).toEqual([2, "loop-usage"]);
    await launch("ABC-8");
    w.setJob("job00001", { state: "failed" });
    w.setJob("job00002", { state: "failed" });
    w.issues.get("ABC-8")!.state = { name: "Done", type: "completed" };
    const all = await loop(w, ["resume", "--all"], { format: "json" });
    expect([all.rc, JSON.parse(all.stdout)]).toEqual([0, { lines: ["resumed ABC-7 → loop one-shot · job00003"] }]);
  });
});
