/**
 * When a hosted-service verb lets a credential or a request body go somewhere it was not meant for: a
 * redirect followed to another origin, or a capability in the environment of a process that serves other
 * sessions. Observed at a second loopback origin, and in the environment a child program records.
 */

import { afterEach, beforeEach, describe, expect, it, setDefaultTimeout } from "bun:test";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { browserEnv, fromOutcome, loginBearer, mandateRequestGateway, nodeRunner, runGit, withoutBearers, withoutCapabilities } from "../src/cli/gateway";
import { reviewScope } from "../plugins/acp/pull-request";
import { publishReview } from "../plugins/acp/review";
import { gatherProvenance } from "../plugins/yak/yak-context";
import { runBounded } from "../plugins/yak/yak-identity";
import { gatewayAsks, AsksAdapter } from "../plugins/ask/adapter";
import { connectHub } from "../plugins/bus/hub";
import { pullFromHub } from "../plugins/bus/pull";
import { refusalFor } from "../plugins/bus/verb-pull";
import { createBusLog } from "../plugins/bus/log-events";
import { gatewayDemeter, DemeterAdapter } from "../plugins/demeter/adapter";
import { gatewayMandateShape } from "../plugins/mandate/gateway";
import { sendSocrates } from "../plugins/socrates/client";
import { readLinearProject, readSocrates } from "../plugins/tpm/olympus";
import { request as yakAdminRequest } from "../plugins/yak/yak-admin";
import { submitYak } from "../plugins/yak/yak-submit";
import * as Schema from "effect/Schema";
import { sandbox, type Sandbox } from "./helpers/blackbox";
import { type Registry, startRegistry } from "./helpers/loopback";
import { H1, ORG_POLICY, policyResult } from "./helpers/socrates-fake";

setDefaultTimeout(60_000);

const ORG = "01JZ8K3M4N5P6Q7R8S9T0V1W2Z";
let sb: Sandbox;
let other: Registry;
let gateway: Registry;

beforeEach(async () => {
  sb = sandbox("eris-gateway-env-");
  other = await startRegistry(() => ({ status: 200, body: "{}" }));
  gateway = await startRegistry(() => ({ status: 307, body: "", headers: { location: `${other.url}/elsewhere` } }));
});
afterEach(async () => {
  await gateway.close();
  await other.close();
  sb.cleanup();
});

describe("a redirected call", () => {
  it.each([
    [["ask", "list"]],
    [["ask", "Ship it?", "--issue", "ABC-1"]],
    [["bus", "send", "--to", "agent:a", "hello"]],
    [["bus", "lease", "--subscribe", "session:a"]],
    [["bus", "unsubscribe", "m1"]],
    [["bus", "machines"]],
    [["bus", "recent"]],
    [["demeter", "runs"]],
    [["gate", "check", "--issue", "ABC-1", "--gates", "plan-review"]],
    [["mandate", "inspect", "01JZ8K3M4N5P6Q7R8S9T0V1W2X"]],
    [["org", "members"]],
    [["yak", "status"]],
    [["socrates", "status"]],
    [["checks", "stats"]],
    [["socrates", "settings", "teams", "proj_1"]],
    [["socrates", "resolve", "ABC-1"]],
    [["login", "--url", "<gateway>"]],
  ])("eris %p reaches no other origin", async (argv) => {
    /** When a 307 is followed, the request body (a question, a message) is posted to whatever host the reply named. */
    const r = await sb.run(argv.map((a) => (a === "<gateway>" ? gateway.url : a)), { env: { ERIS_YAKS_TOKEN: ["sib", ORG, "A".repeat(43)].join("_"), ERIS_YAKS_URL: gateway.url } });
    expect([r.status === 0, r.stdout, gateway.requests.length, other.requests.length]).toEqual([false, "", 1, 0]);
    expect(r.stderr).toContain("slug: ");
  });
});

describe("a redirected yak", () => {
  it("is reported undelivered, and its text reaches no other origin", async () => {
    /** When a 307 is followed, the report's summary and body are posted to whatever host the reply named, and its 200 reads as a delivery. Observed at the second origin and the JSON record. */
    const r = await sb.run(["--output", "json", "yak", "issue", "--summary", "s", "--body", "b"], { env: { ERIS_YAKS_TOKEN: ["sib", ORG, "A".repeat(43)].join("_"), ERIS_YAKS_URL: gateway.url } });
    const record = JSON.parse(r.stdout) as { delivered: boolean; error?: { slug: string } };
    expect([record.delivered, record.error?.slug, gateway.requests.length, other.requests.length]).toEqual([false, "yak-unreachable", 1, 0]);
  });
});

describe("a redirected gate receipt", () => {
  it("never posts the mandate handle to another origin", async () => {
    /** When the gates client follows a 307 on the receipt write, the raw handle in its body goes to the host the reply names. */
    const handle = ["mnd", ORG, "B".repeat(43)].join("_");
    const listing = JSON.stringify({ issue: "ABC-1", receipts: [], invalid: 0, contract_version: "gates-contract/v1" });
    const store = await startRegistry((r) => (r.method === "GET" ? { status: 200, body: listing } : { status: 307, body: "", headers: { location: `${other.url}/elsewhere` } }));
    try {
      writeFileSync(join(sb.dir, "note.md"), "why\n");
      const r = await sb.run(["gate", "skip", "e2e", "--issue", "ABC-1", "--reason", "no browser surface here", "--artifact", "note.md"], {
        env: { ERIS_YAKS_TOKEN: ["sib", ORG, "A".repeat(43)].join("_"), ERIS_YAKS_URL: store.url, ERIS_MANDATE: handle, CLAUDE_CODE_SESSION_ID: "s1" },
      });
      // The positive control: the write that carries the handle did reach the store.
      expect(store.requests.filter((q) => q.method === "POST").map((q) => q.body.includes(handle))).toEqual([true]);
      expect([r.status, other.requests.length]).toEqual([3, 0]);
      expect(r.stderr).not.toContain(handle);
    } finally {
      await store.close();
    }
  });
});

describe("a child's environment", () => {
  const env = {
    PATH: "/bin",
    ERIS_ORG: ORG,
    ERIS_YAKS_TOKEN: "t",
    eris_yaks_token: "t2",
    ERIS_MANDATE: "m",
    eris_mandate: "m2",
    ERIS_GATES_APPROVAL: "g",
    ERIS_BUS_LEASE: "l",
    ERIS_ATTACH_PASSWORD: "p1",
    OLYMPUS_PASSWORD: "p2",
    OLYMPUS_BEARER: "b1",
    OPENCODE_PASSWORD: "p3",
    GH_TOKEN: "gh",
  };

  it("drops capabilities, and for a foreign program the login as well", () => {
    /** When a new capability variable is read by a verb and not named here, a daemon or git inherits it. */
    expect(withoutCapabilities(env)).toEqual({
      PATH: "/bin",
      ERIS_ORG: ORG,
      ERIS_YAKS_TOKEN: "t",
      eris_yaks_token: "t2",
      ERIS_ATTACH_PASSWORD: "p1",
      OLYMPUS_PASSWORD: "p2",
      OLYMPUS_BEARER: "b1",
      OPENCODE_PASSWORD: "p3",
      GH_TOKEN: "gh",
    });
    expect(withoutBearers(env)).toEqual({ PATH: "/bin", ERIS_ORG: ORG, GH_TOKEN: "gh" });
  });

  it.each([
    ["git", ["config user.email", "--git-common-dir"], ["gate", "remediate", "--issue", "ABC-1", "--on", "final-gates-fail"]],
    ["gh", ["pr view 7"], ["gate", "linear-review", "--issue", "ABC-1", "--pr", "7", "--repo", "o/r", "--no-wait", "--dry-run"]],
  ])("a %s child of a gate verb gets no eris credential, and keeps GH_TOKEN", async (bin, calls, argv) => {
    /** When a gate verb spawns git or gh on its own environment, a hook, alias or credential helper they run reads the login bearer and the mandate handle. Observed in the environment each child records. */
    const seen = join(sb.dir, "child-env.txt");
    const real = bin === "git" ? `exec ${JSON.stringify(Bun.which("git"))} "$@"` : "exit 1";
    sb.fake(bin, `env | cut -d= -f1 | grep -E '^(ERIS|OLYMPUS|GH)_' | sort | tr '\\n' ' ' >> ${JSON.stringify(seen)}; echo "| $*" >> ${JSON.stringify(seen)}\n${real}`);
    spawnSync("git", ["init", "-q", sb.dir]);
    const store = await startRegistry(() => ({ status: 200, body: JSON.stringify({ issue: "ABC-1", receipts: [], invalid: 0, contract_version: "gates-contract/v1" }) }));
    try {
      await sb.run(argv, {
        env: {
          ERIS_YAKS_TOKEN: ["sib", ORG, "A".repeat(43)].join("_"),
          ERIS_YAKS_URL: store.url,
          ERIS_MANDATE: ["mnd", ORG, "B".repeat(43)].join("_"),
          OLYMPUS_TOKEN: "olympus",
          GH_TOKEN: "gh",
        },
      });
    } finally {
      await store.close();
    }
    const children = existsSync(seen) ? readFileSync(seen, "utf8").trim().split("\n") : [];
    // The positive control: every spawn site the row names did run.
    expect(calls.filter((call) => !children.some((c) => c.includes(call)))).toEqual([]);
    expect(children.filter((c) => /ERIS_YAKS_TOKEN|ERIS_MANDATE|OLYMPUS_TOKEN/.test(c) || !c.includes("GH_TOKEN"))).toEqual([]);
  });

  // admits: boundary-io: doctrine set, socrates fragment/discover, and tpm audit each spawn external git subprocesses; raw env leaks ERIS_YAKS_TOKEN, capabilities, and BUN_CONFIG_VERBOSE_FETCH across the OS spawn boundary.
  it("strips bearers, capabilities, and BUN_CONFIG_VERBOSE_FETCH from git spawns in doctrine set, socrates fragment/discover, and tpm audit", async () => {
    /** When doctrine set, socrates fragment/discover, or tpm audit pass raw ctx.env to git, a git hook or credential helper inherits the login bearer, mandate handle, and verbose-fetch flag: observed in the environment dumped by a stand-in git executable on PATH. */
    const seen = join(sb.dir, "all-git-env.txt");
    const realGit = Bun.which("git")!;
    sb.fake(
      "git",
      `vars="$(env | cut -d= -f1 | grep -Ei '^(ERIS|OLYMPUS|OPENCODE|BUN_CONFIG_VERBOSE_FETCH|GH)_?' | sort | tr '\\n' ' ')"
printf '%s| %s\\n' "$vars" "$*" >> ${JSON.stringify(seen)}
exec ${JSON.stringify(realGit)} "$@"`,
    );
    const repo = join(sb.dir, "repo");
    const gitCfg = join(sb.dir, "gitconfig");
    writeFileSync(gitCfg, "[user]\n\tname = t\n\temail = t@example.com\n[init]\n\tdefaultBranch = main\n[commit]\n\tgpgsign = false\n");
    spawnSync(realGit, ["init", "-q", repo], { env: { PATH: process.env.PATH, HOME: sb.home, GIT_CONFIG_GLOBAL: gitCfg } });
    writeFileSync(join(repo, "note.ts"), "export const x = 1;\n");
    spawnSync(realGit, ["-C", repo, "add", "note.ts"], { env: { PATH: process.env.PATH, HOME: sb.home, GIT_CONFIG_GLOBAL: gitCfg } });
    spawnSync(realGit, ["-C", repo, "commit", "-q", "-m", "init"], { env: { PATH: process.env.PATH, HOME: sb.home, GIT_CONFIG_GLOBAL: gitCfg } });
    const doctrineFile = join(sb.dir, "doctrine.md");
    writeFileSync(
      doctrineFile,
      [
        "active: steady",
        "",
        "## steady",
        "Steady.",
        "",
        "```yaml",
        "policy:",
        "  profile_default: deep",
        "```",
        "",
        "## fast",
        "Fast.",
        "",
        "```yaml",
        "policy:",
        "  profile_default: spine",
        "```",
        "",
      ].join("\n"),
    );

    const token = ["sib", ORG, "A".repeat(43)].join("_");
    const mandate = ["mnd", ORG, "B".repeat(43)].join("_");
    const approval = ["mnd", ORG, "C".repeat(43)].join("_");
    const lease = ["ebl", ORG, "D".repeat(43)].join("_");
    const store = await startRegistry((req) => {
      const pathname = req.path.split("?")[0];
      if (pathname === "/v1/gates/doctrine-comments") return { status: 200, body: JSON.stringify({ issues: [], contract_version: "gates-contract/v1" }) };
      if (pathname === "/v1/socrates/policy") return { status: 200, body: JSON.stringify(policyResult(H1, ORG_POLICY)) };
      if (pathname === "/v1/socrates/submit") return { status: 200, body: JSON.stringify({ candidate_id: "c1", deduped: false, contract_version: "1.0.0", unfit: { state: "needs_input" } }) };
      return { status: 200, body: JSON.stringify({ contract_version: "1.0.0" }) };
    });

    const poisonedEnv = {
      GIT_CONFIG_GLOBAL: gitCfg,
      ERIS_YAKS_TOKEN: token,
      eris_yaks_token: token,
      ERIS_YAKS_URL: store.url,
      ERIS_MANDATE: mandate,
      ERIS_GATES_APPROVAL: approval,
      ERIS_BUS_LEASE: lease,
      OLYMPUS_TOKEN: "olympus-secret",
      OPENCODE_PASSWORD: "opencode-secret",
      BUN_CONFIG_VERBOSE_FETCH: "curl",
      GH_TOKEN: "gh-kept",
    };

    try {
      const docRes = await sb.run(["doctrine", "set", "fast", "--reason", "check env strip", "--file", doctrineFile], { cwd: repo, env: poisonedEnv });
      expect(docRes.status, docRes.stderr).toBe(0);

      const fragRes = await sb.run(
        [
          "socrates",
          "submit",
          "--kind",
          "decision",
          "--title",
          "Strip env",
          "--statement",
          "Child git processes never receive bearers.",
          "--source",
          "https://example.com/1",
          "--unfit",
          "--hypothesis",
          "Subprocess env check.",
          "--fragment",
          "note.ts#L1",
        ],
        { cwd: repo, env: poisonedEnv },
      );
      expect(fragRes.status, fragRes.stderr).toBe(0);

      const discRes = await sb.run(["socrates", "discover"], { cwd: repo, env: poisonedEnv });
      expect(discRes.status, discRes.stderr).toBe(0);

      const tpmRes = await sb.run(["tpm", "audit", "--output", "json"], { cwd: repo, env: poisonedEnv });
      expect([0, 1]).toContain(tpmRes.status);
    } finally {
      await store.close();
    }

    const lines = readFileSync(seen, "utf8").trim().split("\n");
    // Positive controls: every spawn site actually ran git.
    expect(lines.some((l) => l.includes("| config user.email"))).toBe(true);
    expect(lines.some((l) => l.includes("| ls-files"))).toBe(true);
    expect(lines.some((l) => l.includes("| log "))).toBe(true);
    expect(lines.some((l) => l.includes(`| -C ${repo} rev-parse --show-toplevel`))).toBe(true);

    const leaked = /ERIS_YAKS_TOKEN|ERIS_MANDATE|ERIS_GATES_APPROVAL|ERIS_BUS_LEASE|OLYMPUS_TOKEN|OPENCODE_PASSWORD|BUN_CONFIG_VERBOSE_FETCH/i;
    expect(lines.filter((l) => leaked.test(l) || !l.includes("GH_TOKEN"))).toEqual([]);
  });

  // admits: boundary-io: runGit, acp pull-request/review gh calls, and yak provenance git probes must strip bearers/capabilities/verbose-fetch at the real subprocess boundary while self-spawned eris gate record retains auth.
  it("strips bearers from runGit, acp pull-request/review gh spawns, and yak provenance git probes", async () => {
    /** When runGit, acp pull-request/review gh spawns, or yak-context git probes pass raw env, bearers and capabilities leak to git/gh subprocesses: observed in dumped child environments and injected runner calls. */
    const realGit = Bun.which("git")!;
    const seen = join(sb.dir, "helper-spawn-env.txt");
    const repo = join(sb.dir, "repo-helpers");
    const gitCfg = join(sb.dir, "gitconfig-helpers");
    writeFileSync(gitCfg, "[user]\n\tname = t\n\temail = t@example.com\n[init]\n\tdefaultBranch = main\n[commit]\n\tgpgsign = false\n");
    spawnSync(realGit, ["init", "-q", repo], { env: { PATH: process.env.PATH, HOME: sb.home, GIT_CONFIG_GLOBAL: gitCfg } });
    spawnSync(realGit, ["-C", repo, "remote", "add", "origin", "git@github.com:acme/shop.git"], { env: { PATH: process.env.PATH, HOME: sb.home, GIT_CONFIG_GLOBAL: gitCfg } });
    writeFileSync(join(repo, "f.txt"), "hi\n");
    spawnSync(realGit, ["-C", repo, "add", "f.txt"], { env: { PATH: process.env.PATH, HOME: sb.home, GIT_CONFIG_GLOBAL: gitCfg } });
    spawnSync(realGit, ["-C", repo, "commit", "-q", "-m", "init"], { env: { PATH: process.env.PATH, HOME: sb.home, GIT_CONFIG_GLOBAL: gitCfg } });

    const headSha = "a1b2".repeat(10);
    const prUrl = "https://github.com/acme/shop/pull/9";
    sb.fake(
      "git",
      `vars="$(env | cut -d= -f1 | grep -Ei '^(ERIS|OLYMPUS|OPENCODE|BUN_CONFIG_VERBOSE_FETCH|GH)_?' | sort | tr '\\n' ' ')"
printf '%s| git %s\\n' "$vars" "$*" >> ${JSON.stringify(seen)}
exec ${JSON.stringify(realGit)} "$@"`,
    );
    sb.fake(
      "gh",
      `vars="$(env | cut -d= -f1 | grep -Ei '^(ERIS|OLYMPUS|OPENCODE|BUN_CONFIG_VERBOSE_FETCH|GH)_?' | sort | tr '\\n' ' ')"
printf '%s| gh %s\\n' "$vars" "$*" >> ${JSON.stringify(seen)}
case "$*" in
  "pr view"*) echo '{"number":9,"url":"${prUrl}","headRefOid":"${headSha}","state":"OPEN","changedFiles":1}' ;;
  "api --paginate"*) echo '{"path":"f.txt","was":null}' ;;
  "api --method POST"*) echo '{"html_url":"${prUrl}#pullrequestreview-1"}' ;;
  *) exit 1 ;;
esac`,
    );

    const token = ["sib", ORG, "A".repeat(43)].join("_");
    const mandate = ["mnd", ORG, "B".repeat(43)].join("_");
    const poisonedEnv: Record<string, string | undefined> = {
      PATH: sb.env.PATH,
      HOME: sb.home,
      GIT_CONFIG_GLOBAL: gitCfg,
      ERIS_YAKS_TOKEN: token,
      eris_yaks_token: token,
      ERIS_MANDATE: mandate,
      ERIS_GATES_APPROVAL: mandate,
      ERIS_BUS_LEASE: ["ebl", ORG, "C".repeat(43)].join("_"),
      OLYMPUS_TOKEN: "oly-secret",
      OPENCODE_PASSWORD: "oc-secret",
      BUN_CONFIG_VERBOSE_FETCH: "curl",
      GH_TOKEN: "gh-kept",
    };

    const gitCtx = { runner: nodeRunner, env: poisonedEnv };
    const rGit = await runGit(gitCtx, repo, ["rev-parse", "HEAD"]);
    expect(rGit.kind).toBe("ok");

    const pullInput = { runner: nodeRunner, env: poisonedEnv, git: gitCtx, cwd: repo };
    const scope = await Effect.runPromise(reviewScope(pullInput, { repo: "acme/shop", number: 9 }, { surfaces: null, surfacesProblem: null, changed: [] } as never));
    expect(scope.pr?.number).toBe(9);

    const published = await Effect.runPromise(
      publishReview(pullInput, {
        scope,
        lines: [],
        agent: "opencode",
        model: "vendor/model",
        issue: undefined,
        before: `${rGit.kind === "ok" ? rGit.stdout.toString("utf8").trim() : "-"}\n`,
      }),
    );
    expect(published).toContain("Posted the review");

    const prov = await gatherProvenance({ cwd: repo, env: poisonedEnv });
    expect(prov.git?.branch).toBe("main");

    // runBounded without opts.env must also strip ambient process.env bearers/capabilities.
    const prevTok = process.env.ERIS_YAKS_TOKEN;
    const prevMnd = process.env.ERIS_MANDATE;
    process.env.ERIS_YAKS_TOKEN = token;
    process.env.ERIS_MANDATE = mandate;
    try {
      const bounded = await runBounded(["sh", "-c", 'printf "%s|%s" "${ERIS_YAKS_TOKEN:-NONE}" "${ERIS_MANDATE:-NONE}"'], repo, 2_000);
      expect(bounded).toEqual({ ok: true, stdout: "NONE|NONE" });
    } finally {
      if (prevTok === undefined) delete process.env.ERIS_YAKS_TOKEN;
      else process.env.ERIS_YAKS_TOKEN = prevTok;
      if (prevMnd === undefined) delete process.env.ERIS_MANDATE;
      else process.env.ERIS_MANDATE = prevMnd;
    }

    const lines = readFileSync(seen, "utf8").trim().split("\n");
    expect(lines.some((l) => l.includes("| git -C") && l.includes("rev-parse HEAD"))).toBe(true);
    expect(lines.some((l) => l.includes("| gh pr view"))).toBe(true);
    expect(lines.some((l) => l.includes("| gh api --paginate"))).toBe(true);
    expect(lines.some((l) => l.includes("| gh api --method POST"))).toBe(true);
    expect(lines.some((l) => l.includes("| git rev-parse --show-toplevel"))).toBe(true);

    const leaked = /ERIS_YAKS_TOKEN|ERIS_MANDATE|ERIS_GATES_APPROVAL|ERIS_BUS_LEASE|OLYMPUS_TOKEN|OPENCODE_PASSWORD|BUN_CONFIG_VERBOSE_FETCH/i;
    expect(lines.filter((l) => leaked.test(l) || !l.includes("GH_TOKEN"))).toEqual([]);
  });

  // admits: algorithmic: browserEnv must keep only the minimal desktop allowlist so browser openers never inherit unrelated cloud/CLI secrets.
  it("browserEnv keeps only desktop allowlist keys and strips unrelated secrets", () => {
    expect(
      browserEnv({
        HOME: "/home/u",
        USER: "u",
        PATH: "/usr/bin",
        LANG: "en_US.UTF-8",
        LC_CTYPE: "UTF-8",
        DISPLAY: ":0",
        WAYLAND_DISPLAY: "wayland-0",
        XDG_RUNTIME_DIR: "/run/user/1000",
        XDG_CONFIG_HOME: "/home/u/.config",
        XDG_API_KEY: "xdg_secret_1",
        DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/user/1/bus",
        BROWSER: "firefox",
        TMPDIR: "/tmp/u",
        GH_TOKEN: "ghp_1",
        AWS_SECRET_ACCESS_KEY: "aws_1",
        ANTHROPIC_API_KEY: "ant_1",
        ERIS_MANDATE: "mnd_1",
        ERIS_YAKS_TOKEN: "sib_1",
      }),
    ).toEqual({
      HOME: "/home/u",
      USER: "u",
      PATH: "/usr/bin",
      LANG: "en_US.UTF-8",
      LC_CTYPE: "UTF-8",
      DISPLAY: ":0",
      WAYLAND_DISPLAY: "wayland-0",
      XDG_RUNTIME_DIR: "/run/user/1000",
      XDG_CONFIG_HOME: "/home/u/.config",
      DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/user/1/bus",
      BROWSER: "firefox",
      TMPDIR: "/tmp/u",
    });
  });
});

describe("mandateRequestGateway origin guard", () => {
  // admits: boundary-io: a non-loopback plain http://, non-http(s), userinfo, query, fragment, or control-char URL must fail closed with login-url-refused before any bearer leaves the process.
  it.each([
    "http://api.evil.example",
    "http://10.0.0.1:8787",
    "ftp://api.example",
    "not-a-url",
    "https://user:secret@api.example",
    "https://@api.example",
    "https:@api.example",
    "https://api.example/?q=1",
    "https://api.example/#frag",
    "https://api.example/\n",
    " https://api.example",
    "https:api.example",
    "https:///api.example",
    "https://api.example\\v1",
  ])("refuses %s with login-url-refused without calling fetch", async (badUrl) => {
    let called = false;
    const res = await Effect.runPromise(
      Effect.result(
        mandateRequestGateway({
          baseUrl: badUrl,
          token: ["sib", ORG, "A".repeat(43)].join("_"),
          fetch: (async () => {
            called = true;
            return new Response(null, { status: 500 });
          }) as unknown as typeof globalThis.fetch,
        }),
      ),
    );
    expect(Result.isFailure(res)).toBe(true);
    if (Result.isFailure(res)) expect(String(res.failure.slug)).toBe("login-url-refused");
    expect(called).toBe(false);
  });
});

describe("fromOutcome exit code mapping", () => {
  // admits: algorithmic: ErisError factories share one return type so only runtime exitCode assertions pin exit 1 -> operational mapping alongside exits 2 and 3.
  it("preserves exit codes 1, 2, and 3 and succeeds on ok outcomes", async () => {
    const okRes = await Effect.runPromise(Effect.result(fromOutcome({ ok: true, value: "ready" })));
    expect(Result.isSuccess(okRes)).toBe(true);
    if (Result.isSuccess(okRes)) expect(okRes.success).toBe("ready");

    for (const exit of [1, 2, 3] as const) {
      const res = await Effect.runPromise(
        Effect.result(
          fromOutcome({
            ok: false,
            failure: { slug: `test-exit-${exit}`, what: `w${exit}`, fix: `f${exit}`, docs: `docs/ERRORS.md#test-exit-${exit}`, exit },
          }),
        ),
      );
      expect(Result.isFailure(res), `exit ${exit}`).toBe(true);
      if (Result.isFailure(res)) {
        expect(res.failure.exitCode, `exit ${exit}`).toBe(exit);
        expect(String(res.failure.slug)).toBe(`test-exit-${exit}`);
        expect(res.failure.what).toBe(`w${exit}`);
      }
    }
  });
});

describe("low-level plugin transport origin guards", () => {
  const REFUSED_URLS = [
    "http://api.evil.example",
    "http://10.0.0.1:8787",
    "ftp://api.example",
    "not-a-url",
    "https://user:secret@api.example",
    "https://@api.example",
    "https://api.example/?q=1",
    "https://api.example/#frag",
    "https://api.example/\n",
    " https://api.example",
    "https:///api.example",
    "https://api.example\\v1",
  ] as const;

  // admits: boundary-io: every low-level bearer-sending plugin transport must re-assert bearerOriginProblem at its boundary so direct library callers cannot transmit a bearer to a cleartext or malformed URL.
  it("refuses cleartext non-loopback and malformed URLs across mandate, ask, demeter, bus, tpm, yak, and socrates transports before any network call", async () => {
    /** When low-level plugin transports trust callers to have run resolveOrgBearer, direct callers with plain http:// or malformed URLs leak bearers over cleartext or malformed targets: observed on each transport's refusal slug and spy fetch call count. */
    const token = ["sib", ORG, "A".repeat(43)].join("_");
    let fetchCalls = 0;
    const spyFetch = (async () => {
      fetchCalls += 1;
      return new Response("{}", { status: 500 });
    }) as unknown as typeof globalThis.fetch;

    for (const badUrl of REFUSED_URLS) {
      // 1. plugins/mandate/gateway.ts (gatewayMandateShape)
      const mandateApi = gatewayMandateShape({ baseUrl: badUrl, auth: loginBearer(token), fetch: spyFetch });
      const mandateRes = await Effect.runPromise(Effect.result(mandateApi.callerPrincipal("s1")));
      expect(Result.isFailure(mandateRes), `mandate ${badUrl}`).toBe(true);
      if (Result.isFailure(mandateRes)) expect("slug" in mandateRes.failure ? String(mandateRes.failure.slug) : "").toBe("login-url-refused");

      // 2. plugins/ask/gateway.ts (gatewayAsks)
      const askRes = await Effect.runPromise(
        Effect.result(
          Effect.flatMap(AsksAdapter.current, (api) => api.list({})).pipe(
            Effect.provide(gatewayAsks({ baseUrl: badUrl, auth: loginBearer(token), fetch: spyFetch })),
          ),
        ),
      );
      expect(Result.isFailure(askRes), `ask ${badUrl}`).toBe(true);
      if (Result.isFailure(askRes)) expect("slug" in askRes.failure ? String(askRes.failure.slug) : "").toBe("login-url-refused");

      // 3. plugins/demeter/gateway.ts (gatewayDemeter)
      const demeterRes = await Effect.runPromise(
        Effect.result(
          Effect.flatMap(DemeterAdapter.current, (api) => api.github()).pipe(
            Effect.provide(gatewayDemeter({ baseUrl: badUrl, auth: loginBearer(token), fetch: spyFetch })),
          ),
        ),
      );
      expect(Result.isFailure(demeterRes), `demeter ${badUrl}`).toBe(true);
      if (Result.isFailure(demeterRes)) expect(String(demeterRes.failure.slug)).toBe("login-url-refused");

      // 4. plugins/bus/hub.ts (connectHub)
      let hubSlug = "";
      try {
        connectHub({ url: badUrl, token, machine: "mac-test", log: createBusLog(() => undefined) });
      } catch (err) {
        hubSlug = err !== null && typeof err === "object" && "slug" in err ? String((err as { slug: unknown }).slug) : "";
      }
      expect(hubSlug, `hub ${badUrl}`).toBe("login-url-refused");

      // 5. plugins/bus/pull.ts (pullFromHub) + plugins/bus/verb-pull.ts (refusalFor)
      const pullRes = await pullFromHub({ url: badUrl, token, machine: "pull-test", after: () => 0 });
      expect(Result.isFailure(pullRes), `pull ${badUrl}`).toBe(true);
      if (Result.isFailure(pullRes)) {
        expect(pullRes.failure.reason).toBe("invalid_url");
        expect(String(refusalFor(pullRes.failure).slug)).toBe("login-url-refused");
      }

      // 6. plugins/tpm/olympus.ts (readLinearProject, readSocrates)
      const tpmProj = await readLinearProject({ url: badUrl, token, fetch: spyFetch }, "11111111-1111-4111-8111-111111111111", { captureDays: 14, nowMs: Date.now() });
      expect(tpmProj.ok, `tpm project ${badUrl}`).toBe(false);
      if (!tpmProj.ok) expect(tpmProj.failure.kind).toBe("invalid-url");
      const tpmSoc = await readSocrates({ url: badUrl, token, fetch: spyFetch });
      expect(tpmSoc.ok, `tpm socrates ${badUrl}`).toBe(false);
      if (!tpmSoc.ok) expect(tpmSoc.failure.kind).toBe("invalid-url");

      // 7. plugins/yak/yak-submit.ts (submitYak)
      const yakRes = await submitYak({
        verb: "issue",
        summary: "s",
        body: "b",
        noRedact: false,
        deviceId: "d1",
        executionId: "e1",
        url: badUrl,
        token,
        fetchImpl: spyFetch,
      });
      expect(yakRes.status, `yak-submit ${badUrl}`).toBe("warn");
      if (yakRes.status === "warn") expect(yakRes.slug).toBe("login-url-refused");

      // 8. plugins/socrates/client.ts (sendSocrates)
      let socStderr = "";
      let socThrew = false;
      try {
        await sendSocrates(
          {
            erisDir: sb.dir,
            env: {},
            format: "text",
            stdout: { write: () => true } as unknown as NodeJS.WriteStream,
            stderr: { write: (s: string) => { socStderr += s; return true; } } as unknown as NodeJS.WriteStream,
          },
          { fetch: spyFetch },
          { base: badUrl, token },
          { method: "GET", path: "/v1/socrates/status", query: {}, decoder: Schema.Struct({ ok: Schema.Boolean }) as never, subject: "status" },
        );
      } catch {
        socThrew = true;
      }
      expect(socThrew, `socrates ${badUrl}`).toBe(true);
      expect(socStderr, `socrates ${badUrl}`).toContain("slug: login-url-refused");

      // 9. plugins/yak/yak-admin.ts (request)
      const adminRes = await yakAdminRequest({ url: badUrl, token }, "GET", "/v1/yaks/status", Schema.Struct({ ok: Schema.Boolean }), { fetchImpl: spyFetch });
      expect(adminRes.ok, `yak-admin ${badUrl}`).toBe(false);
      if (!adminRes.ok) expect(adminRes.failure.slug).toBe("login-url-refused");
    }

    expect(fetchCalls).toBe(0);
  });

  // admits: boundary-io: asks gateway problemCode must reject ANSI/control-char/bearer-prefixed error codes and handle JSON null bodies without throwing an unhandled TypeError defect, and direct transport URL joining must preserve path prefixes and avoid double slashes.
  it("sanitizes upstream error codes in gatewayAsks and normalizes trailing slashes and path prefixes across direct transports", async () => {
    /** When gatewayAsks reflects raw upstream error codes or accesses .code on JSON null, upstream bodies inject terminal escapes/bearers or crash with Die(TypeError); and unnormalized trailing slashes or root-relative URL joining break direct callers: observed on AsksError.what and requested URLs. */
    const token = ["sib", ORG, "A".repeat(43)].join("_");
    for (const [label, body, forbidden] of [
      ["ANSI escape code", JSON.stringify({ code: "evil\x1b[31m_probe" }), "\x1b"],
      ["bearer-prefixed code", JSON.stringify({ code: "sib_leaked_fragment" }), "sib_leaked_fragment"],
      ["JSON null error body", "null", "TypeError"],
    ] as const) {
      const askErr = await Effect.runPromise(
        Effect.result(
          Effect.flatMap(AsksAdapter.current, (api) => api.list({})).pipe(
            Effect.provide(
              gatewayAsks({
                baseUrl: "https://api.example",
                auth: loginBearer(token),
                fetch: (async () => new Response(body, { status: 401, headers: { "content-type": "application/problem+json" } })) as unknown as typeof globalThis.fetch,
              }),
            ),
          ),
        ),
      );
      expect(Result.isFailure(askErr), label).toBe(true);
      if (Result.isFailure(askErr) && "what" in askErr.failure) {
        expect(askErr.failure.what, label).toContain("http_401");
        expect(askErr.failure.what, label).not.toContain(forbidden);
      }
    }

    const seenUrls: string[] = [];
    const recordFetch = (async (input: string | URL | Request) => {
      seenUrls.push(String(input));
      return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } });
    }) as unknown as typeof globalThis.fetch;

    await readSocrates({ url: "https://gw.example/prefix/", token, fetch: recordFetch });
    await yakAdminRequest({ url: "https://gw.example/prefix/", token }, "GET", "/v1/yaks/status", Schema.Struct({ ok: Schema.Boolean }), { fetchImpl: recordFetch });
    await sendSocrates(
      {
        erisDir: sb.dir,
        env: {},
        format: "text",
        stdout: { write: () => true } as unknown as NodeJS.WriteStream,
        stderr: { write: () => true } as unknown as NodeJS.WriteStream,
      },
      { fetch: recordFetch },
      { base: "https://gw.example/prefix/", token },
      { method: "GET", path: "/v1/socrates/status", query: {}, decoder: Schema.Struct({ ok: Schema.Boolean }) as never, subject: "status" },
    );

    expect(seenUrls).toEqual([
      "https://gw.example/prefix/v1/socrates/settings",
      "https://gw.example/prefix/v1/yaks/status",
      "https://gw.example/prefix/v1/socrates/status",
    ]);
  });
});
