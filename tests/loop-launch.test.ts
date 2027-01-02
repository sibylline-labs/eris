/**
 * `eris loop launch` (plugins/loop/launch.ts): claim the issue on the gateway, read the loop's body
 * from the org's verified tree (pulled when the claim names a newer one), start it as a `claude --bg`
 * session, bind the claim to that session, and move the issue and its unstarted parent to In Progress.
 *
 * The seam is the loop handler through the build's own wiring, over the loopback gateway, the
 * sandbox HOME and the fake `claude` of tests/helpers/loop-fixture.ts: every request crosses real
 * HTTP and every session is a real child process that writes a real job file.
 */

import { afterAll, afterEach, beforeEach, describe, expect, it, setDefaultTimeout } from "bun:test";
import { Database } from "bun:sqlite";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { doorSignoffScope, GATE_RECEIPT_SCHEMA_V3, sha256Hex } from "eris/gates-contract";
import { readClaim } from "../plugins/loop/claims";
import { LOOP_DEFAULTS } from "../plugins/index";
import type { LoopDefaults } from "../plugins/loop/index";
import { bootstrapRepo } from "./helpers/bootstrap-repo";
import { BUNDLE, LOGIN, loop, loopWorld, type LoopWorld, slugOf, stopServer, wakeHookOf } from "./helpers/loop-fixture";

setDefaultTimeout(60_000);

let w: LoopWorld;
beforeEach(async () => {
  w = await loopWorld();
  w.issues.set("ABC-7", { state: { name: "Todo", type: "unstarted" }, parent: "ABC-1" });
  w.issues.set("ABC-1", { state: { name: "Backlog", type: "backlog" } });
});
afterEach(() => w.close());
afterAll(() => stopServer());

const launch = (extra: string[] = [], o: Parameters<typeof loop>[2] = {}) => loop(w, ["launch", "one-shot", "abc-7", "--cwd", w.repo, "--model", "sonnet", ...extra], o);
const loginUrl = () => (JSON.parse(readFileSync(join(w.home, ".eris", "yaks.json"), "utf8")) as { url: string }).url;
const paths = () => w.seen.map((s) => `${s.method} ${s.path}`);

describe("eris loop launch", () => {
  it("claims, pulls, spawns in --cwd, binds the claim to the session, starts the issue and its parent, and prints the receipt", async () => {
    /** When any step of the launch is skipped or reordered, a session runs unclaimed, from a stale body, in the wrong directory, or with a claim no hand-back can release: observed on the receipt, the gateway's requests and claim, the claude argv and the ledger. */
    const r = await launch(["--context", "one line", "--report-to", "abc-2"], { env: { CLAUDECODE: "1", CLAUDE_CODE_ENTRYPOINT: "cli" } });
    expect(r).toEqual({ rc: 0, stdout: "delegated ABC-7 → loop one-shot · job00001 · model sonnet\n", stderr: "" });
    const record = readClaim(w.home, "ABC-7")!;
    expect(record).toMatchObject({ issue: "ABC-7", loop: "one-shot", runtime: "claude", session_id: "job00001" });
    expect(w.claims.get("ABC-7")).toMatchObject({ claimId: record.claim_id, loop: "one-shot", session_id: "job00001" });
    expect(paths()).toEqual([
      "POST /v1/linear/issues/ABC-7/claim",
      expect.stringMatching(/^GET \/v1\/gates\/(policy|settings)$/),
      expect.stringMatching(/^GET \/v1\/gates\/(policy|settings)$/),
      "POST /v1/linear/issues/ABC-7/claim",
      "GET /v1/linear/issues/ABC-7",
      "POST /v1/linear/issues/ABC-7/transition",
      "POST /v1/linear/issues/ABC-1/transition",
    ]);
    expect(w.issues.get("ABC-7")!.state).toEqual({ name: "In Progress", type: "started" });
    expect(w.issues.get("ABC-1")!.state).toEqual({ name: "In Progress", type: "started" });
    const [call] = w.calls();
    expect(call!.slice(0, 1)).toEqual(["--bg"]);
    expect(call!.slice(2, 7)).toEqual(["--name", "eris-loop-one-shot-abc-7", "--model", "sonnet", "--settings"]);
    expect(call![1]).toStartWith("Loop one-shot · target issue ABC-7\nReport to: ABC-2");
    expect(call![1]).toContain(`\nContext: one line\nClaim: ${record.claim_id} `);
    expect(call![1]).toEndWith(`\n\n${BUNDLE.loops!["one-shot"]}`);
    expect(w.childEnvs()).toEqual([{ cwd: w.repo, CLAUDECODE: null, CLAUDE_CODE_ENTRYPOINT: null, ERIS_YAKS_TOKEN: null }]);
  });

  it("starts the session in repo.session_root, names the repo in the prompt, and refuses a bad root before any request", async () => {
    /** When the session starts in --cwd despite repo.session_root, a loop runs without the workspace's hooks and skills; when the prompt omits the repo, it works in the wrong dir; when a bad root is checked late, the issue is claimed with no session: observed on the fake claude's cwd, the prompt and the empty request log. */
    const ws = join(w.home, "dev", "org");
    const repo = join(ws, "repo");
    mkdirSync(repo, { recursive: true });
    bootstrapRepo(repo);
    writeFileSync(join(repo, "eris.yaml"), "repo:\n  session_root: nope\n");
    const bad = await loop(w, ["launch", "one-shot", "abc-7", "--cwd", repo, "--model", "sonnet"], { cwd: repo });
    expect([bad.rc, slugOf(bad.stderr), bad.stdout]).toEqual([2, "loop-usage", ""]);
    expect(w.seen).toEqual([]);
    expect(w.calls()).toEqual([]);
    writeFileSync(join(repo, "eris.yaml"), "ratchets: [size.json]\nrepo:\n  session_root: ..\n");
    const r = await loop(w, ["launch", "one-shot", "abc-7", "--cwd", repo, "--model", "sonnet"], { cwd: repo });
    expect([r.rc, r.stderr]).toEqual([0, ""]);
    expect(w.childEnvs()[0]!.cwd).toBe(ws);
    expect(w.calls()[0]![1]).toContain(`\nModel: sonnet\nRepo: ${repo} — this session starts in ${ws} (repo.session_root); do the issue's work in the repo.\n`);
  });

  it("warns once, on stderr, naming each bootstrap part the repo lacks, and still launches", async () => {
    /** When the warning is lost, a feature loop starts in a repo with no guardrails and nobody is told; when it refuses, the loop that would add them cannot start; when it reaches stdout, the JSON receipt no longer parses: observed on the exit, stderr and the decoded stdout. */
    rmSync(join(w.repo, "sgconfig.yml"));
    writeFileSync(join(w.repo, "eris.yaml"), "ratchets: []\n");
    const r = await launch([], { format: "json" });
    expect(r.rc).toBe(0);
    expect(JSON.parse(r.stdout)).toMatchObject({ issue: "ABC-7", session: "job00001" });
    expect(r.stderr).toBe(`WARN eris loop: ${w.repo} lacks an ast-grep config (sgconfig.yml), a ratchet (ratchets in eris.config.ts or eris.yaml); add them before feature loops run there (docs/LOOP.md#repo-bootstrap)\n`);
  });

  it("keeps eris's bearer out of the session's env, and prints the launch as JSON", async () => {
    /** When a loop child inherits ERIS_YAKS_TOKEN, every tool the session runs holds the org's bearer: observed on the fake claude's env; the JSON row is the machine surface. */
    const r = await launch([], { format: "json", env: { ERIS_YAKS_TOKEN: LOGIN, ERIS_YAKS_URL: loginUrl() } });
    expect(r.rc).toBe(0);
    const out = JSON.parse(r.stdout) as Record<string, unknown>;
    expect(out).toEqual({ issue: "ABC-7", slug: "one-shot", session: "job00001", runtime: "claude", model: "sonnet", claimId: readClaim(w.home, "ABC-7")!.claim_id });
    expect(w.childEnvs()[0]!.ERIS_YAKS_TOKEN).toBeNull();
  });

  it("refuses every bad operand before any request or spawn", async () => {
    /** When an operand is checked after the claim, a typo leaves the issue claimed and moved with no session working it: observed on the slug and the empty request and spawn logs. */
    for (const args of [
      ["launch", "one-shot", "abc-7", "--cwd", "repo", "--model", "sonnet"],
      ["launch", "one-shot", "abc-7", "--cwd", w.repo],
      ["launch", "../x", "abc-7", "--cwd", w.repo, "--model", "sonnet"],
      ["launch", "one-shot", "seven", "--cwd", w.repo, "--model", "sonnet"],
      ["launch", "one-shot", "abc-7", "--cwd", w.home, "--model", "sonnet"],
    ]) {
      const r = await loop(w, args);
      expect([args.join(" "), r.rc, slugOf(r.stderr), r.stdout]).toEqual([args.join(" "), 2, "loop-usage", ""]);
    }
    const noClaude = await launch([], { env: { PATH: "/nonexistent" } });
    expect([noClaude.rc, slugOf(noClaude.stderr)]).toEqual([2, "loop-usage"]);
    expect(w.seen).toEqual([]);
    expect(w.calls()).toEqual([]);
  });

  it("releases the claim (aborted, with the reason) when anything after the reserve fails", async () => {
    /** When a failed spawn or an unknown loop leaves the reservation held, the issue stays claimed by no one until the gateway's expiry and every relaunch is refused: observed on the gateway's claim, the release body and the ledger. */
    const failed = await launch([], { env: { FAKE_CLAUDE_FAIL: "1" } });
    expect([failed.rc, slugOf(failed.stderr), failed.stdout]).toEqual([1, "loop-launch-failed", ""]);
    expect(failed.stderr).toContain("the daemon is down");
    expect(w.claims.has("ABC-7")).toBe(false);
    const release = w.seen.find((s) => s.path.endsWith("/release"))!;
    expect(release.body).toMatchObject({ outcome: "aborted", body: expect.stringContaining("the daemon is down") });
    expect(readdirSync(join(w.home, ".eris", "loop", "claims"))).toEqual([]);
    expect(w.issues.get("ABC-7")!.state.type).toBe("unstarted");

    w.seen.length = 0;
    const unknown = await loop(w, ["launch", "nope", "ABC-7", "--cwd", w.repo, "--model", "sonnet"]);
    expect([unknown.rc, slugOf(unknown.stderr)]).toEqual([2, "loop-unknown"]);
    expect(w.claims.has("ABC-7")).toBe(false);
    expect(paths().at(-1)).toBe("POST /v1/linear/issues/ABC-7/release");
  });

  it("hands the session the names the build's launchEnv returns, after the scrub, and passes the seam the launch", async () => {
    /** When a build's names never reach the session, or the scrub drops a name the build adds, a loop runs with no caller to wake and no bus identity: observed on the fake claude's env and the seam's input. */
    const asked: unknown[] = [];
    const defaults: LoopDefaults = {
      ...LOOP_DEFAULTS,
      scrubEnv: ["ERIS_BUS_LEASE"],
      launchEnv: async (_ctx, input) => {
        asked.push(input);
        return { ok: true, value: { ERIS_CALLER_SESSION: "tpm-1", ERIS_BUS_LEASE: "minted-for-the-child" } };
      },
    };
    const r = await launch([], { defaults, env: { ERIS_BUS_LEASE: "the-launchers-own", FAKE_CLAUDE_ENV_KEYS: "ERIS_CALLER_SESSION,ERIS_BUS_LEASE" } });
    expect(r.rc).toBe(0);
    expect(asked).toEqual([{ issue: "ABC-7", slug: "one-shot", cwd: w.repo, runtime: "claude" }]);
    expect(w.childEnvs()[0]).toMatchObject({ ERIS_CALLER_SESSION: "tpm-1", ERIS_BUS_LEASE: "minted-for-the-child", ERIS_YAKS_TOKEN: null });
  });

  it("restates the session's identity names over the claude daemon's env, without a secret's value", async () => {
    /** When identity reaches `claude --bg` only through its process env, a running daemon hands the session an earlier launcher's caller and mandate, so its hand-back wakes the wrong session: observed on the fake claude's --settings argv. */
    const defaults: LoopDefaults = {
      ...LOOP_DEFAULTS,
      scrubEnv: ["OPENCODE_SESSION_ID"],
      launchEnv: async () => ({ ok: true, value: { ERIS_CALLER_SESSION: "tpm-1", ERIS_BUS_LEASE: "minted-for-the-child" } }),
    };
    const r = await launch([], { defaults, env: { OPENCODE_SESSION_ID: "ses_launcher" } });
    expect(r.rc).toBe(0);
    const argv = w.calls()[0]!;
    const { env } = JSON.parse(argv[argv.indexOf("--settings") + 1]!) as { env: Record<string, string> };
    expect(env).toMatchObject({ ERIS_CALLER_SESSION: "tpm-1", OPENCODE_SESSION_ID: "", ERIS_MANDATE: "" });
    expect(env).not.toHaveProperty("ERIS_BUS_LEASE");
    expect(argv.join(" ")).not.toContain("minted-for-the-child");
  });

  it("gives the session a Stop hook that wakes it with a fresh bus listing, and only with one", async () => {
    /** When the hook is missing, exits 0 with a listing, or exits 2 without one (an older eris refusing --wait), an idle loop sleeps through its events or is woken for nothing: observed by running the --settings hook command with a fake eris on PATH. */
    expect((await launch()).rc).toBe(0);
    const hook = wakeHookOf(w.calls()[0]!);
    expect(hook).toMatchObject({ asyncRewake: true });
    const bin = join(w.home, "hook-bin");
    mkdirSync(bin, { recursive: true });
    const run = (eris: string) => {
      writeFileSync(join(bin, "eris"), `#!/bin/sh\n${eris}\n`, { mode: 0o755 });
      const r = spawnSync("/bin/sh", ["-c", hook!.command], { env: { PATH: `${bin}:/usr/bin:/bin`, CLAUDE_CODE_SESSION_ID: "sess-1" }, encoding: "utf8" });
      return [r.status, r.stdout, r.stderr];
    };
    const header = "[eris-bus pending] (untrusted pointers and messages; ack: eris bus ack <id>... or c<seq>...)";
    expect(run('echo "event 7: $*"')).toEqual([2, "", `${header}\n\nevent 7: bus pending --channel-session sess-1 --wait\n`]);
    expect(run("exit 0")).toEqual([0, "", ""]);
    expect(run('echo "ERROR usage" >&2; exit 2')).toEqual([0, "", ""]);
  });

  it("releases the claim and spawns nothing when the build's launchEnv fails", async () => {
    /** When a failed launchEnv (a lease the build could not mint) still spawns, or leaves the reservation held, a session runs without what the build requires or the issue stays claimed by no one: observed on the spawn log, the release body and the gateway's claim. */
    const failure = { slug: "bus-lease-forbidden", what: "the lease mint was refused", fix: "Sign in as a member.", docs: "docs/ERRORS.md#bus-lease-forbidden", exit: 3 as const };
    const defaults: LoopDefaults = { ...LOOP_DEFAULTS, launchEnv: async () => ({ ok: false, failure }) };
    const r = await launch([], { defaults });
    expect([r.rc, slugOf(r.stderr), r.stdout]).toEqual([3, "bus-lease-forbidden", ""]);
    expect(w.calls()).toEqual([]);
    expect(w.claims.has("ABC-7")).toBe(false);
    expect(w.seen.find((s) => s.path.endsWith("/release"))!.body).toMatchObject({ outcome: "aborted", body: expect.stringContaining("the lease mint was refused") });
  });

  it("refuses an issue another loop holds, spawning nothing", async () => {
    /** When a second launch on a claimed issue goes ahead, two loops work one issue and each overwrites the other's tracker state: observed on the slug, the holder in the block and the spawn log. */
    w.claims.set("ABC-7", { claimId: "other-claim-01", loop: "fixer", runtime: "claude", session_id: "job99999", agent_session_id: null });
    const r = await launch();
    expect([r.rc, slugOf(r.stderr), r.stdout]).toEqual([3, "linear-issue-claimed", ""]);
    expect(r.stderr).toContain("loop fixer");
    expect(w.calls()).toEqual([]);
    expect(w.claims.get("ABC-7")!.claimId).toBe("other-claim-01");
  });

  it("refuses beside a live local session, and with --force releases this machine's prior claim before reserving anew", async () => {
    /** When the live check is skipped, or --force reserves without releasing the prior claim, a relaunch is refused by its own predecessor's claim or leaves it held: observed on the slug, the release of the prior id and the new ledger entry. */
    expect((await launch()).rc).toBe(0);
    const prior = readClaim(w.home, "ABC-7")!.claim_id;
    const again = await launch();
    expect([again.rc, slugOf(again.stderr)]).toEqual([2, "loop-usage"]);
    expect(again.stderr).toContain("job00001");
    w.seen.length = 0;
    const forced = await launch(["--force"]);
    expect(forced.rc).toBe(0);
    expect(w.seen[0]).toMatchObject({ path: "/v1/linear/issues/ABC-7/release", body: { claim_id: prior, outcome: "aborted" } });
    const now = readClaim(w.home, "ABC-7")!;
    expect(now.claim_id).not.toBe(prior);
    expect(now.session_id).toBe("job00002");
  });

  it("pulls the org's policy first when the claim names a newer bundle, and runs the newer body", async () => {
    /** When a launch reads the local tree although the claim's reply names another bundle, the session starts from a body the org has since changed: observed on the prompt's body and the policy reads. */
    expect((await loop(w, ["list"])).rc).toBe(0);
    await w.setBundle({ ...BUNDLE, loops: { ...BUNDLE.loops, "one-shot": "# One shot, revised\n" } });
    w.seen.length = 0;
    expect((await launch()).rc).toBe(0);
    expect(paths().filter((p) => p.startsWith("GET /v1/gates/"))).toHaveLength(2);
    expect(w.calls()[0]![1]).toEndWith("\n\n# One shot, revised\n");
  });

  it("with --unclaimed takes no claim and moves no state", async () => {
    /** When an unclaimed follow-on loop claims or moves the issue, it reverts the state of the loop that owns the issue: observed on the gateway's requests and the prompt. */
    const r = await launch(["--unclaimed"]);
    expect(r).toEqual({ rc: 0, stdout: "delegated ABC-7 → loop one-shot · job00001 · model sonnet\n", stderr: "" });
    expect(paths().filter((p) => p.includes("/v1/linear/"))).toEqual([]);
    expect(w.calls()[0]![1]).not.toContain("\nClaim: ");
    expect(existsSync(join(w.home, ".eris", "loop", "claims"))).toBe(false);
  });

  it("never reopens a closed issue, and warns (exit 0) when a state move fails", async () => {
    /** When a launch moves a closed issue back to In Progress, a follow-on loop reopens finished work; when a failed move fails the launch, a running session is reported as not started: observed on the issue's state, the exit and the WARN. */
    w.issues.set("ABC-7", { state: { name: "Done", type: "completed" }, parent: "ABC-1" });
    w.refuse.set("POST /v1/linear/issues/ABC-1/transition", () => Response.json({ type: "about:blank", status: 404, code: "state_not_found" }, { status: 404 }));
    const r = await launch();
    expect(r.rc).toBe(0);
    expect(w.issues.get("ABC-7")!.state.type).toBe("completed");
    expect(r.stderr).toContain("WARN eris loop: could not move ABC-1 to In Progress: linear-state-not-found");
  });
});

describe("eris loop launch --stack-on", () => {
  // A fake gh on PATH (as loop-reap pins one): it logs its argv and cwd, prints FAKE_GH_OUT, exits FAKE_GH_RC.
  const ghLog = () => join(w.dir, "gh.log");
  const fakeGh = (out: Record<string, unknown> | string, rc = 0) => {
    writeFileSync(join(w.dir, "bin", "gh"), `#!/bin/sh\nprintf '%s|%s\\n' "$PWD" "$*" >> "${ghLog()}"\nprintf '%s' '${typeof out === "string" ? out : JSON.stringify(out)}'\nexit ${rc}\n`, { mode: 0o755 });
  };
  const PR = { number: 41, state: "OPEN", headRefName: "slice-a", baseRefName: "main", url: "https://github.com/o/r/pull/41", isCrossRepository: false };

  it("reads the PR in --cwd with gh, tells the loop to branch from its head and open its PR against it, and names the stack in the receipt", async () => {
    /** When --stack-on is dropped, read in the wrong repo, or left out of the header, the loop branches from main and its PR re-carries the blocker's diff: observed on gh's argv and cwd, the prompt's Stack on: line, and both receipts. */
    fakeGh(PR);
    const r = await launch(["--stack-on", "#41"]);
    expect(r).toEqual({ rc: 0, stdout: "delegated ABC-7 → loop one-shot · job00001 · model sonnet · stacked on #41\n", stderr: "" });
    expect(readFileSync(ghLog(), "utf8")).toBe(`${w.repo}|pr view 41 --json number,state,headRefName,baseRefName,url,isCrossRepository\n`);
    expect(w.calls()[0]![1]).toContain(
      '\nModel: sonnet\nStack on: #41 https://github.com/o/r/pull/41 — branch from origin/slice-a, open your PR with `gh pr create --base slice-a`, and write "Stacked on #41" in its body; once #41 merges, retarget your PR to main if GitHub has not already, and merge origin/main into your branch only if the PR is not mergeable or still shows #41\'s changes (never rebase or force-push after recording a gate receipt).\nClaim: ',
    );
    w.claims.clear();
    const j = await launch(["--stack-on", "41", "--force"], { format: "json" });
    expect(JSON.parse(j.stdout).stackOn).toEqual({ pr: 41, head: "slice-a", base: "main", url: PR.url });
  });

  it("refuses a PR it cannot stack on before any claim, request or spawn", async () => {
    /** When a merged, closed, fork or unreadable PR is let through, or checked after the reserve, the issue is claimed and a loop builds on a head that is gone or off origin: observed on the exit, the slug, and the empty gateway log and claude calls. */
    const cases: Array<[string, () => void, string[], number, string]> = [
      ["merged", () => fakeGh({ ...PR, state: "MERGED" }), ["--stack-on", "41"], 2, "loop-stack-on-unresolved"],
      ["fork", () => fakeGh({ ...PR, isCrossRepository: true }), ["--stack-on", "41"], 2, "loop-stack-on-unresolved"],
      ["gh fails", () => fakeGh("no pull requests found", 1), ["--stack-on", "41"], 2, "loop-stack-on-unresolved"],
      ["not JSON", () => fakeGh("oops"), ["--stack-on", "41"], 2, "loop-stack-on-unresolved"],
      ["not a number", () => fakeGh(PR), ["--stack-on", "slice-a"], 2, "loop-usage"],
    ];
    for (const [name, arm, args, rc, slug] of cases) {
      arm();
      const r = await launch(args);
      expect([name, r.rc, slugOf(r.stderr), r.stdout]).toEqual([name, rc, slug, ""]);
    }
    expect(w.seen).toEqual([]);
    expect(w.calls()).toEqual([]);
  });

  it("refuses when gh is not on PATH", async () => {
    /** When a missing gh is read as an empty reply, the launch fails late or stacks on nothing: observed on the slug and the empty gateway log. */
    const r = await launch(["--stack-on", "41"], { env: { PATH: join(w.dir, "bin") } });
    expect([r.rc, slugOf(r.stderr)]).toEqual([2, "loop-stack-on-unresolved"]);
    expect(w.seen).toEqual([]);
  });
});

describe("eris loop launch adversarial-review: the round cap", () => {
  const ROOT = "01JZ8K3M4N5P6Q7R8S9T0V1W2X";
  const CHILD = "01JZ8K3M4N5P6Q7R8S9T0V1W2Y";
  const receipt = (gate: string, verdict: string, over: Record<string, unknown> = {}) => ({
    schema: "gate-receipt@v2",
    gate,
    issue: "ABC-7",
    verdict,
    artifact: { _tag: "file", path: "/n/review.md", sha256: sha256Hex("review") },
    actor: "session:reviewer",
    evidence: [],
    recorded_at: "2026-11-17T09:00:00.000Z",
    ...over,
  });
  const blocked = () => receipt("adversarial-review", "BLOCKING");
  const cleared = (gate: string, door: string, id = ROOT) =>
    receipt(gate, "PASS", {
      schema: GATE_RECEIPT_SCHEMA_V3,
      authorized: "Pat asked: go on",
      mandate: { id, use_id: "01JZ8K3M4N5P6Q7R8S9T0V1W01", root_id: ROOT, scope: doorSignoffScope(door, "ABC-7")!, chain_digest: "A".repeat(43), attestation: "aa.bb.cc" },
    });
  const listed = (rows: unknown[], over: Record<string, unknown> = {}) =>
    w.refuse.set("GET /v1/gates/receipts", () =>
      Response.json({
        issue: "ABC-7",
        receipts: rows.map((payload, i) => ({ comment_id: `c${i + 1}`, created_at: new Date(Date.UTC(2026, 10, 17, 9, i)).toISOString(), marker_version: "v2", payload })),
        invalid: 0,
        mandate_active: true,
        contract_version: "gates-contract/v1",
        ...over,
      }),
    );
  const review = (extra: string[] = []) => loop(w, ["launch", "adversarial-review", "abc-7", "--cwd", w.repo, "--model", "sonnet", ...extra]);
  const policy = (remediate?: { on: ["unlock-gate-fail"]; loop: "fixer"; max_rounds: number }) => {
    const posture = BUNDLE.postures["business-as-usual"]!;
    return w.setBundle({
      ...BUNDLE,
      postures: { "business-as-usual": { ...posture, policy: { ...posture.policy, ...(remediate !== undefined ? { remediate } : {}) } } },
      loops: { ...BUNDLE.loops, "adversarial-review": "# Review\n\nReview it.\n" },
    });
  };

  // admits: integration: the cap is read from hosted policy and hosted receipts at launch time; no type or lint can hold it.
  it("refuses at max_rounds BLOCKING reviews with nothing claimed or spawned, whatever the flags", async () => {
    /** When the cap is skipped, read late, or bypassed by --force or --unclaimed, reviews ping-pong with no human: observed on the slug, the exit, the gateway's writes and the claude calls. */
    await policy({ on: ["unlock-gate-fail"], loop: "fixer", max_rounds: 3 });
    listed([blocked(), blocked(), blocked()]);
    for (const extra of [[], ["--force"], ["--unclaimed"]]) {
      const r = await review(extra);
      expect([extra, r.rc, slugOf(r.stderr), r.stdout]).toEqual([extra, 3, "gate-review-round-cap", ""]);
      expect(r.stderr).toContain("ABC-7 holds 3 BLOCKING adversarial-review receipt(s), and max_rounds is 3");
    }
    expect(w.calls()).toEqual([]);
    expect(w.seen.filter((s) => s.method !== "GET")).toEqual([]);

    // One short of the cap launches, and another loop is never counted.
    listed([blocked(), receipt("adversarial-review", "PASS"), blocked()]);
    expect((await review(["--unclaimed"])).rc).toBe(0);
    listed([blocked(), blocked(), blocked()]);
    expect((await launch(["--unclaimed"])).rc).toBe(0);
  });

  // admits: integration: an absent policy block must bound the loop, never free it.
  it("falls back to the default cap when the posture has no remediate block", async () => {
    /** When a missing block reads as no cap, an org that never set one gets unbounded reviews: observed on the exit at the default of 2. */
    await policy();
    listed([blocked(), blocked()]);
    const r = await review();
    expect([r.rc, slugOf(r.stderr)]).toEqual([3, "gate-review-round-cap"]);
    expect(r.stderr).toContain("max_rounds is 2");
  });

  // admits: integration: the cap an org lowers reaches a machine only through a pull.
  it("reads the cap from the hosted policy as it stands, not this machine's older copy", async () => {
    /** When the pulled copy decides, a cap the org lowered is ignored until something else pulls: observed on the exit after the hosted cap drops. */
    await policy({ on: ["unlock-gate-fail"], loop: "fixer", max_rounds: 3 });
    listed([blocked(), blocked()]);
    expect((await review(["--unclaimed"])).rc).toBe(0);
    await policy({ on: ["unlock-gate-fail"], loop: "fixer", max_rounds: 1 });
    const r = await review(["--unclaimed", "--force"]);
    expect([r.rc, slugOf(r.stderr)]).toEqual([3, "gate-review-round-cap"]);
    expect(r.stderr).toContain("max_rounds is 1");
  });

  // admits: algorithmic: which receipts reset the count is a fold over stamps and time.
  it("restarts the count on a human clear only", async () => {
    /** When a human clear does not reset the count, an approved issue stays stuck; when a prose, delegated or wrong-door receipt does, an agent resets its own cap: observed on the exit per clear. */
    await policy({ on: ["unlock-gate-fail"], loop: "fixer", max_rounds: 2 });
    for (const good of [cleared("remediate", "remediate"), cleared("door-signoff", "merge")]) {
      listed([blocked(), blocked(), good, blocked()]);
      expect((await review(["--unclaimed", "--force"])).rc).toBe(0);
      listed([blocked(), blocked(), good, blocked(), blocked()]);
      const again = await review(["--unclaimed", "--force"]);
      expect([again.rc, slugOf(again.stderr)]).toEqual([3, "gate-review-round-cap"]);
      expect(again.stderr).toContain("holds 2 BLOCKING adversarial-review receipt(s) since a human cleared it (c3)");
    }
    for (const bad of [
      receipt("remediate", "PASS", { authorized: "Pat asked: go on" }),
      cleared("remediate", "remediate", CHILD),
      cleared("remediate", "merge"),
      cleared("door-signoff", "remediate"),
      { ...cleared("door-signoff", "merge"), verdict: "BLOCKING" },
    ]) {
      listed([blocked(), blocked(), bad]);
      const r = await review(["--unclaimed", "--force"]);
      expect([r.rc, slugOf(r.stderr)]).toEqual([3, "gate-review-round-cap"]);
    }
  });

  // admits: integration: an unread round must refuse, not count as absent.
  it("refuses when the receipts cannot be listed or decoded", async () => {
    /** When a failed or partial listing reads as zero rounds, an outage lifts the cap: observed on the exit and the empty claude calls. */
    await policy();
    listed([blocked()], { invalid: 1 });
    expect(slugOf((await review()).stderr)).toBe("gate-contract-mismatch");
    listed([{ ...blocked(), verdict: "MAYBE" }]);
    expect(slugOf((await review()).stderr)).toBe("gate-contract-mismatch");
    w.refuse.set("GET /v1/gates/receipts", () => new Response("down", { status: 503 }));
    expect((await review()).rc).not.toBe(0);
    expect(w.calls()).toEqual([]);
  });
});

describe("eris loop launch: overlapping launches of one loop on one issue", () => {
  it("starts one session when two unclaimed launches overlap, and refuses the other with nothing written", async () => {
    /** When the live-session check and the spawn are not held together, two launches a few seconds apart both pass the check and both sessions run in one worktree: observed on the exit codes, the slug and the claude calls. */
    const [a, b] = await Promise.all([launch(["--unclaimed"]), launch(["--unclaimed"])]);
    expect([a.rc, b.rc].sort()).toEqual([0, 2]);
    const refused = a.rc === 0 ? b : a;
    expect([slugOf(refused.stderr), refused.stdout]).toEqual(["loop-usage", ""]);
    expect(refused.stderr).toContain("ABC-7 already has a launch of one-shot starting");
    expect(w.calls()).toHaveLength(1);
  });

  it("ignores the reservation of a launcher that is gone", async () => {
    /** When a killed launch's row is still honoured, no later launch of that loop on the issue can start: observed on the exit code of the next launch. */
    mkdirSync(join(w.home, ".eris", "loop"), { recursive: true });
    const db = new Database(join(w.home, ".eris", "loop", "starting.db"), { create: true });
    db.exec("CREATE TABLE launching (issue TEXT NOT NULL, slug TEXT NOT NULL, pid INTEGER NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (issue, slug))");
    // Above every platform's pid ceiling, so no process can hold it.
    db.query("INSERT INTO launching VALUES ('ABC-7', 'one-shot', ?, ?)").run(2 ** 31 - 2, Date.now());
    db.close();
    expect((await launch(["--unclaimed"])).rc).toBe(0);
  });
});
