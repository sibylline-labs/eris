/**
 * Check-run telemetry (src/cli/check-run.ts) and `eris checks report|stats`.
 *
 * The handlers run in-process against a loopback `Bun.serve` standing in for the gateway, so every
 * request crosses real HTTP; the signed-out notice runs through the real entrypoint. Tokens are
 * assembled at runtime so no literal trips a secret scanner.
 */

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, setDefaultTimeout } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { runChecks } from "../plugins/checks/checks";
import { monotoneHandler } from "../plugins/gate/subcommands";
import { withCheckRun } from "../src/cli/gateway";
import { CliExit } from "../src/cli/ts-verb";
import { sandbox, type Sandbox } from "./helpers/blackbox";

setDefaultTimeout(60_000);

const REPO = resolve(import.meta.dir, "..");
const token = (org: string, fill: string): string => ["sib", org, fill.repeat(43)].join("_");
const LOGIN = token("01HZX3K5Q8W2N4R6T8V0Y2B4D6", "A");
const UPLOAD = token("01HZX3K5Q8W2N4R6T8V0Y2B4D6", "C");
const SIGNED_OUT = "WARN not logged in — this check run won't show in your metrics (run 'eris login', or set ERIS_QUIET_NOTICES=1 to silence)\n";

let server: ReturnType<typeof Bun.serve>;
let answer: () => Response | Promise<Response>;
const requests: { method: string; url: string; auth: string | null; body: unknown }[] = [];
const recorded = () => Response.json({ contract: "checks/v1", id: 1 }, { status: 201 });

let dir: string;
beforeAll(() => {
  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const url = new URL(req.url);
      const text = await req.text();
      requests.push({ method: req.method, url: url.pathname + url.search, auth: req.headers.get("authorization"), body: text === "" ? null : JSON.parse(text) });
      return answer();
    },
  });
});
afterAll(() => server.stop(true));
beforeEach(() => {
  requests.length = 0;
  answer = recorded;
  dir = realpathSync(mkdtempSync(join(tmpdir(), "eris-checks-")));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function git(...args: string[]): string {
  const r = Bun.spawnSync(["git", "-C", dir, "-c", "user.email=t@example.test", "-c", "user.name=t", "-c", "commit.gpgsign=false", ...args]);
  if (r.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr.toString()}`);
  return r.stdout.toString().trim();
}

/** A checkout of acme/web on branch feat/x with one commit; its sha. */
function checkout(): string {
  git("init", "-q", "-b", "main");
  git("remote", "add", "origin", "git@github.com:acme/web.git");
  git("commit", "-q", "--allow-empty", "-m", "base");
  git("checkout", "-qb", "feat/x");
  return git("rev-parse", "HEAD");
}

function context(env: Record<string, string>, format: "text" | "json" = "text") {
  const out = { stdout: "", stderr: "" };
  const ctx = {
    erisDir: REPO,
    env: { PATH: process.env.PATH, HOME: dir, ERIS_YAKS_URL: `http://127.0.0.1:${server.port}`, ...env },
    format,
    stdout: { write: (s: string) => ((out.stdout += s), true) },
    stderr: { write: (s: string) => ((out.stderr += s), true) },
  };
  return { ctx, out };
}

async function checks(args: string[], env: Record<string, string> = { ERIS_YAKS_TOKEN: LOGIN }, format: "text" | "json" = "text") {
  const { ctx, out } = context(env, format);
  let rc: number;
  try {
    rc = await runChecks(args, ctx, { cwd: dir });
  } catch (e) {
    if (!(e instanceof CliExit)) throw e;
    rc = e.code;
  }
  return { rc, ...out, slug: out.stderr.split("\n").find((l) => l.startsWith("slug: "))?.slice("slug: ".length) };
}

const REPORT = ["report", "--tool", "lint-boundaries", "--verdict", "fail", "--slug", "edge-key=2", "--slug", "vendor-edge", "--duration-ms", "1200"];

describe("a reported run", () => {
  it("is one POST of metadata on the login bearer, and prints nothing", async () => {
    /** When a field is renamed, dropped or added, the service refuses the whole body and no run is ever recorded: observed at the loopback endpoint. */
    const sha = checkout();
    expect(await checks(REPORT)).toMatchObject({ rc: 0, stdout: "", stderr: "" });
    expect(requests).toEqual([
      {
        method: "POST",
        url: "/v1/checks/runs",
        auth: `Bearer ${LOGIN}`,
        body: {
          tool: "lint-boundaries",
          verdict: "fail",
          source: "local-human",
          repo: "acme/web",
          ref: "feat/x",
          commit_sha: sha,
          duration_ms: 1200,
          finding_counts: { "edge-key": 2, "vendor-edge": 1 },
          total_findings: 3,
        },
      },
    ]);
  });

  it("goes out on ERIS_CHECKS_TOKEN before the login, and never to a host nobody named for it", async () => {
    /** When the CI token loses to the login, runs land under a person's credential; when it falls back to the built-in host, it is sent somewhere it was not issued for. */
    checkout();
    await checks(REPORT, { ERIS_CHECKS_TOKEN: UPLOAD, ERIS_YAKS_TOKEN: LOGIN });
    expect(requests.map((r) => r.auth)).toEqual([`Bearer ${UPLOAD}`]);
    const homeless = await checks(REPORT, { ERIS_CHECKS_TOKEN: UPLOAD, ERIS_YAKS_URL: "" });
    expect(homeless.rc).toBe(0);
    expect(homeless.stderr).toContain("ERIS_CHECKS_TOKEN is set but no Yaks URL is");
    expect(homeless.stderr).not.toContain(UPLOAD);
    expect(requests).toHaveLength(1);
  });

  it.each([
    ["ci", { CI: "true", CLAUDECODE: "1" }],
    ["local-agent", { CLAUDECODE: "1" }],
    ["local-agent", { OPENCODE_SESSION_ID: "ses_1" }],
    ["local-agent", { ERIS_LOOP_SESSION: "01J" }],
    ["local-human", { CI: "false" }],
  ])("is tagged %s from %p", async (source, env) => {
    /** When CI does not outrank an agent marker, or `CI=false` reads as CI, the local and CI split in stats is wrong. */
    checkout();
    await checks(REPORT, { ERIS_YAKS_TOKEN: LOGIN, ...env });
    expect(requests.map((r) => (r.body as { source: string }).source)).toEqual([source]);
  });

  it("names a detached checkout by GitHub's branch in Actions, and by its commit anywhere else", async () => {
    /** When every detached checkout shares one ref, one commit's failure is paired with another's pass and counted as a catch. */
    const sha = checkout();
    git("checkout", "-q", "--detach");
    await checks(REPORT, { ERIS_YAKS_TOKEN: LOGIN, GITHUB_HEAD_REF: "ignored" });
    await checks(REPORT, { ERIS_YAKS_TOKEN: LOGIN, GITHUB_ACTIONS: "true", GITHUB_HEAD_REF: "feat/pr", GITHUB_REF_NAME: "7/merge" });
    await checks(REPORT, { ERIS_YAKS_TOKEN: LOGIN, GITHUB_ACTIONS: "true", GITHUB_HEAD_REF: "", GITHUB_REF_NAME: "v1" });
    expect(requests.map((r) => (r.body as { ref: string }).ref)).toEqual([sha, "feat/pr", "v1"]);
  });

  it("outside a repository says why it was not recorded and exits 0", async () => {
    /** When a missing remote throws, a check run in a scratch directory fails for want of telemetry. */
    const r = await checks(REPORT);
    expect([r.rc, requests.length]).toEqual([0, 0]);
    expect(r.stderr).toStartWith("WARN this check run won't show in your metrics: this directory has no 'origin' remote");
  });

  it("keeps 64 slugs and still counts the rest", async () => {
    /** When a check raises more distinct slugs than the contract takes, the service refuses the body and the worst runs are the ones lost. */
    checkout();
    await checks(["report", "--tool", "t", "--verdict", "fail", ...Array.from({ length: 70 }, (_, i) => ["--slug", `s-${i}=${i + 1}`]).flat()]);
    const body = requests[0]!.body as { finding_counts: Record<string, number>; total_findings: number };
    expect([Object.keys(body.finding_counts).length, "s-5" in body.finding_counts, body.finding_counts["s-6"], body.total_findings]).toEqual([64, false, 7, (70 * 71) / 2]);
  });

  it("refuses a bad argument with exit 2 and sends nothing", async () => {
    /** When a typo in a CI script exits 0, the script looks wired up and records nothing. */
    checkout();
    for (const args of [["--tool", "T", "--verdict", "fail"], ["--verdict", "pass"], ["--tool", "t", "--verdict", "ok"], ["--tool", "t", "--verdict", "fail", "--slug", "src/a.ts=1"], ["--tool", "t", "--verdict", "fail", "--slug", "a=x"], ["--tool", "t", "--verdict", "pass", "--duration-ms", "1s"]]) {
      expect(await checks(["report", ...args])).toMatchObject({ rc: 2, stdout: "", slug: "checks-usage" });
    }
    expect(requests).toHaveLength(0);
  });
});

describe("a run that cannot be recorded", () => {
  it.each([
    ["a silent server", () => new Promise<Response>(() => {}), "the gateway gave no answer within 1.5s"],
    ["a 503", () => Response.json({ code: "unavailable" }, { status: 503 }), "the gateway answered HTTP 503, unavailable"],
    ["a rejected login", () => Response.json({ code: "unauthorized" }, { status: 401 }), "the gateway rejected this login; run 'eris login'"],
    ["a page that is not the service", () => new Response("<html>"), "the gateway answered HTTP 200"],
  ])("because of %s is one WARN within the deadline, silent under ERIS_QUIET_NOTICES=1", async (_name, reply, why) => {
    /** When an outage outlasts the deadline, changes the exit code or prints under quiet, telemetry breaks the check it watches. The bound leaves a loaded machine a second over the 1.5 s upload. */
    checkout();
    answer = reply;
    const started = performance.now();
    const loud = await checks(REPORT);
    expect(performance.now() - started).toBeLessThan(2500);
    expect(loud).toMatchObject({ rc: 0, stdout: "", stderr: `WARN this check run won't show in your metrics: ${why} (set ERIS_QUIET_NOTICES=1 to silence)\n` });
    expect(await checks(REPORT, { ERIS_YAKS_TOKEN: LOGIN, ERIS_QUIET_NOTICES: "1" })).toMatchObject({ rc: 0, stdout: "", stderr: "" });
    expect(requests).toHaveLength(2);
  });

  it("leaves the check's own status and failure as they were", async () => {
    /** When reporting swallows a failure or replaces a status, a red check goes green: observed on a server that refuses every run. */
    checkout();
    answer = () => new Response(null, { status: 500 });
    const { ctx } = context({ ERIS_YAKS_TOKEN: LOGIN });
    const failing = { tool: "t", verdict: "fail", findings: [] } as const;
    expect(await withCheckRun(ctx, async (note) => (note(failing), 3), { cwd: dir })).toBe(3);
    const boom = new CliExit(1);
    expect(withCheckRun(ctx, async (note) => { note(failing); throw boom; }, { cwd: dir })).rejects.toBe(boom);
  });

  it("sends one run per check a verb notes, and one notice when none is recorded", async () => {
    /** When a verb that runs two checks reports only the last, the other never shows in the stats; when each prints its own notice, a signed-out run repeats itself: observed at the requests and at stderr. */
    checkout();
    const { ctx, out } = context({ ERIS_YAKS_TOKEN: LOGIN });
    const both = async (note: (r: { tool: string; verdict: "pass" | "fail"; findings: { slug: string; count: number }[] }) => void) => {
      note({ tool: "lint", verdict: "fail", findings: [] });
      note({ tool: "lint", verdict: "pass", findings: [] });
      note({ tool: "lint.overrides", verdict: "fail", findings: [{ slug: "override-x", count: 2 }] });
      return 0;
    };
    expect(await withCheckRun(ctx, both, { cwd: dir })).toBe(0);
    const sent = requests.map((r) => r.body as { tool: string; verdict: string; finding_counts: unknown }).sort((a, b) => a.tool.localeCompare(b.tool));
    expect(sent).toMatchObject([{ tool: "lint", verdict: "pass" }, { tool: "lint.overrides", verdict: "fail", finding_counts: { "override-x": 2 } }]);
    expect(out.stderr).toBe("");
    answer = () => new Response(null, { status: 503 });
    await withCheckRun(ctx, both, { cwd: dir });
    expect(out.stderr.match(/^WARN /gm)).toHaveLength(1);
  });

  it("is not a run at all when the body reached no verdict", async () => {
    /** When help or a usage error is sent as a run, stats count checks that never ran. */
    checkout();
    const { ctx, out } = context({ ERIS_YAKS_TOKEN: LOGIN });
    expect(await withCheckRun(ctx, async () => 1, { cwd: dir })).toBe(1);
    expect([requests.length, out.stderr]).toEqual([0, ""]);
  });
});

describe("signed out, through the real entrypoint", () => {
  let sb: Sandbox;
  beforeEach(() => void (sb = sandbox("eris-checks-bb-")));
  afterEach(() => sb.cleanup());

  it("prints the one notice and exits 0; ERIS_QUIET_NOTICES=1 leaves stderr empty", async () => {
    /** When the notice changes, repeats or cannot be silenced, every signed-out user sees it on every check. */
    expect(await sb.run(["checks", ...REPORT])).toMatchObject({ status: 0, stdout: "", stderr: SIGNED_OUT });
    expect(await sb.run(["checks", ...REPORT], { env: { ERIS_QUIET_NOTICES: "1" } })).toMatchObject({ status: 0, stdout: "", stderr: "" });
  });

  it("`checks stats` exits 3 with nothing on stdout, quiet or not", async () => {
    /** When quiet also hides a real failure, a script reads an empty report as no runs. */
    for (const env of [{}, { ERIS_QUIET_NOTICES: "1" }]) {
      const r = await sb.run(["checks", "stats"], { env });
      expect([r.status, r.stdout]).toEqual([3, ""]);
      expect(r.stderr).toContain("slug: eris-login-required");
    }
  });
});

describe("eris gate monotone", () => {
  const SURFACES = "surfaces:\n  auth:\n    paths:\n      - src/auth/**\n    audit_ttl: 30d\n";

  it("reports a pass, then the widened scope of a failure, and nothing for a base it cannot read", async () => {
    /** When a widening is reported as a pass, or a mistyped base as a failure, the catch count is wrong both ways. */
    checkout();
    mkdirSync(join(dir, ".claude"));
    writeFileSync(join(dir, ".claude", "surfaces.yml"), SURFACES);
    git("add", ".claude/surfaces.yml");
    git("commit", "-qm", "surfaces");
    const monotone = async (base: string) => {
      const { ctx, out } = context({ ERIS_YAKS_TOKEN: LOGIN });
      const rc = await monotoneHandler({}, { cwd: dir, home: dir })(["--base", base], ctx).catch((e: { failure?: { exit: number } }) => e.failure?.exit);
      return { rc, ...out };
    };
    expect((await monotone("HEAD")).rc).toBe(0);
    writeFileSync(join(dir, ".claude", "surfaces.yml"), SURFACES.replace("30d", "90d"));
    expect((await monotone("HEAD")).rc).toBe(3);
    expect((await monotone("no-such-ref")).rc).toBe(3);
    expect(requests.map((r) => r.body)).toMatchObject([
      { tool: "eris-gate-monotone", verdict: "pass", finding_counts: {}, total_findings: 0 },
      { tool: "eris-gate-monotone", verdict: "fail", finding_counts: { "surface-wider": 1 }, total_findings: 1 },
    ]);
    expect(requests).toHaveLength(2);
  });
});

describe("eris checks stats", () => {
  const SUMMARY = {
    contract: "checks/v1",
    days: 30,
    totals: { runs: 4, passed: 3, failed: 1, pass_rate: 0.75 },
    by_tool: [{ tool: "eris-lint", runs: 4, passed: 3, failed: 1 }],
    by_source: [
      { source: "ci", runs: 3, passed: 2, failed: 1 },
      { source: "local-agent", runs: 1, passed: 1, failed: 0 },
    ],
    top_slugs: [{ slug: "key-undeclared", runs: 1, findings: 12 }],
    catches: { total: 1, by_slug: [{ slug: "key-undeclared", catches: 1 }] },
  };

  it("asks for exactly the window named and prints the split, the top findings and the catches", async () => {
    /** When a filter is dropped from the query, one repository's report shows the whole org's numbers. */
    answer = () => Response.json(SUMMARY);
    const r = await checks(["stats", "--repo", "acme/web", "--days", "30", "--source", "local"]);
    expect(requests).toEqual([{ method: "GET", url: "/v1/checks/summary?days=30&repo=acme%2Fweb&source=local", auth: `Bearer ${LOGIN}`, body: null }]);
    expect(r).toMatchObject({ rc: 0, stderr: "" });
    expect(r.stdout).toBe(
      [
        "4 check runs (last 30 days, acme/web): 3 passed, 1 failed (75% pass)",
        "1 catch: a failure fixed within a day",
        "",
        "Source",
        "               runs  passed  failed",
        "  ci              3       2       1",
        "  local-agent     1       1       0",
        "",
        "Check",
        "             runs  passed  failed",
        "  eris-lint     4       3       1",
        "",
        "Top findings",
        "                  findings  failed runs  catches",
        "  key-undeclared        12            1        1",
        "",
      ].join("\n"),
    );
  });

  it("--output json prints the summary as sent, and an empty window says so in text", async () => {
    /** When json gains or loses a field, a script reading it breaks. */
    answer = () => Response.json(SUMMARY);
    expect(JSON.parse((await checks(["stats"], undefined, "json")).stdout)).toEqual(SUMMARY);
    expect(requests[0]!.url).toBe("/v1/checks/summary");
    answer = () => Response.json({ ...SUMMARY, days: 1, totals: { runs: 0, passed: 0, failed: 0, pass_rate: null }, by_tool: [], by_source: [], top_slugs: [], catches: { total: 0, by_slug: [] } });
    expect((await checks(["stats"])).stdout).toBe("No check runs recorded (last 1 day).\n");
  });

  it.each([
    ["a rejected login", () => new Response(null, { status: 401 }), "eris-login-required"],
    ["an upload-only token", () => new Response(null, { status: 403 }), "checks-refused"],
    ["a gateway without the service", () => new Response(null, { status: 404 }), "checks-refused"],
    ["an outage", () => new Response(null, { status: 502 }), "checks-unreachable"],
    ["another service's answer", () => Response.json({ ok: true }), "checks-bad-response"],
  ])("%s is exit 3 with an empty stdout", async (_name, reply, slug) => {
    /** When a refusal prints zeros or exits 0, a dead service reads as a quiet week. */
    answer = reply;
    expect(await checks(["stats"])).toMatchObject({ rc: 3, stdout: "", slug });
  });

  it("never reads on ERIS_CHECKS_TOKEN", async () => {
    /** When stats borrow the upload token, a CI shell gets a 403 instead of the login's answer. */
    answer = () => Response.json(SUMMARY);
    expect((await checks(["stats"], { ERIS_CHECKS_TOKEN: UPLOAD, ERIS_YAKS_TOKEN: LOGIN })).rc).toBe(0);
    expect(requests.map((r) => r.auth)).toEqual([`Bearer ${LOGIN}`]);
  });
});
