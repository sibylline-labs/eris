/**
 * Split-org routing end-to-end across tracker/governance plugins (`gate`, `doctrine`, `socrates`,
 * `loop`, `ask`, `gates`, `mandate`) and `doctor` / `whoami`: when `eris.yaml` sets `repo.org` to
 * org B and `repo.tracker_org` to org A, tracker/governance verbs authenticate as org A while
 * `whoami` stays on org B and reports both, `doctor` validates both, and `ERIS_ORG` overrides both.
 *
 * The seam is the real verb handlers over a loopback `Bun.serve` recording the `Authorization`
 * bearer org prefix per route. Bearers are assembled at runtime so no literal trips a secret scanner.
 */

import { afterAll, beforeAll, beforeEach, describe, expect, it, setDefaultTimeout } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import * as Effect from "effect/Effect";
import { computeGatesBundleSha, GATES_POLICY_CONTRACT_VERSION, type GatesOrgBundle, type GatesSettings } from "eris/gates-contract";
import { ASK_DEFAULTS } from "../plugins";
import { runAsk } from "../plugins/ask/ask";
import { ALL_CHECKS } from "../plugins/doctor/checks";
import { pullOrg } from "../plugins/doctrine/pull";
import { gateHandler } from "../plugins/gate/gate";
import { runLinear } from "../plugins/gates/reads";
import { runOf } from "../plugins/loop/deps";
import { handBack } from "../plugins/loop/hand-back";
import { runMandate } from "../plugins/mandate/mandate";
import { runConsult } from "../plugins/socrates/consult";
import { runWhoami } from "../plugins/yak/whoami";
import { readYaksFileConfigSync } from "../src/runtime/credentials";
import { CliExit } from "../src/cli/ts-verb";

setDefaultTimeout(30_000);

const REPO = resolve(import.meta.dir, "..");
const B64 = "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_AbCdE";
const ORG_TRACKER = "01HZX3K5Q8W2N4R6T8V0Y2B4D6";
const ORG_REPO = "01J0AAAAAAAAAAAAAAAAAAAAAB";
const ORG_MISSING = "01J0CCCCCCCCCCCCCCCCCCCCCC";
const bearer = (org: string) => ["sib", org, B64].join("_");
const TOKEN_TRACKER = bearer(ORG_TRACKER);
const TOKEN_REPO = bearer(ORG_REPO);

let sandbox: string;
let root: string;
let home: string;
let repoDir: string;
let server: ReturnType<typeof Bun.serve>;
let seen: Array<{ method: string; path: string; org: string | null }>;

const POLICY_BUNDLE = {
  active: "rapid-prototype",
  postures: {
    "rapid-prototype": { name: "Rapid prototype", bullets: ["Move fast."], policy: { profile_default: "spine", gates: { "plan-review": "off" } } },
  },
  profiles: { spine: ["understand-scope", "final-gates"] },
  loops: { work: "# work\n" },
} as GatesOrgBundle;
const POLICY_SETTINGS: GatesSettings = { staleness: "soft", ci: { check_profile_in_ci: "on", untracked_prs: "warn", bot_allowlist: [] } };
let policySha = "";

function extractOrg(auth: string | null): string | null {
  const m = /^Bearer sib_([0-9A-HJKMNP-TV-Z]{26})_/.exec(auth ?? "");
  return m === null ? null : (m[1] as string);
}

beforeAll(async () => {
  policySha = await computeGatesBundleSha(POLICY_BUNDLE, POLICY_SETTINGS);
  mkdirSync(join(REPO, ".scratch"), { recursive: true });
  sandbox = realpathSync(mkdtempSync(join(REPO, ".scratch", "tracker-org-")));
  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch(req) {
      const url = new URL(req.url);
      const org = extractOrg(req.headers.get("authorization"));
      seen.push({ method: req.method, path: url.pathname, org });
      if (url.pathname === "/v1/org/me") {
        return Response.json({
          orgId: org,
          memberId: "mem_1",
          role: "admin",
          entitlements: { accounts: "active", gates: "active", socrates: "active" },
          features: {},
          tier: "internal",
          limits: {},
          linear: { status: "connected" },
          deletionScheduledAt: null,
          workspaceName: "Demo",
          trialEndsAt: null,
        });
      }
      if (url.pathname === "/v1/gates/receipts") {
        if (org !== ORG_TRACKER) {
          return Response.json(
            { type: "about:blank", status: 404, code: "issue_not_found", detail: "no such issue" },
            { status: 404, headers: { "content-type": "application/problem+json" } },
          );
        }
        return Response.json({ issue: url.searchParams.get("issue") ?? "ABC-1", receipts: [], invalid: 0, contract_version: "gates-contract/v1" });
      }
      if (url.pathname === "/v1/gates/policy") {
        return Response.json({ contract: GATES_POLICY_CONTRACT_VERSION, bundle_sha: policySha, bundle: POLICY_BUNDLE });
      }
      if (url.pathname === "/v1/gates/settings") {
        return Response.json({ contract: GATES_POLICY_CONTRACT_VERSION, bundle_sha: policySha, settings: POLICY_SETTINGS });
      }
      if (url.pathname === "/v1/linear/teams") {
        return Response.json({ teams: [] });
      }
      if (url.pathname === "/v1/socrates/consult") {
        return Response.json({
          doc: "canon",
          title: "Canon",
          url: "https://docs.example.com/canon",
          markdown: "# Canon\n",
          fetched_at: "2026-11-04T12:00:00.000Z",
          contract_version: "1.0.0",
        });
      }
      if (url.pathname === "/v1/linear/issues/ABC-1/comments" && req.method === "POST") {
        return Response.json({ comment: { id: "cmt-1" }, contract_version: "linear-contract/v1" }, { status: 201 });
      }
      if (url.pathname === "/v1/asks") {
        return Response.json({ asks: [], next: null });
      }
      if (url.pathname === "/v1/mandates") {
        return Response.json({ visibility: "org", nodes: [], uses: [] });
      }
      return Response.json({ status: 404, code: "not_found" }, { status: 404 });
    },
  });
});

afterAll(() => {
  server.stop(true);
  rmSync(sandbox, { recursive: true, force: true });
});

beforeEach(() => {
  seen = [];
  root = realpathSync(mkdtempSync(join(sandbox, "t-")));
  home = join(root, "home");
  repoDir = join(root, "split-repo");
  mkdirSync(join(home, ".eris"), { recursive: true, mode: 0o700 });
  const baseUrl = `http://127.0.0.1:${server.port}`;
  writeFileSync(
    join(home, ".eris", "yaks.json"),
    JSON.stringify({ url: baseUrl, token: TOKEN_TRACKER, orgs: { [ORG_REPO]: { url: baseUrl, token: TOKEN_REPO } } }),
    { mode: 0o600 },
  );
  mkdirSync(join(repoDir, ".git"), { recursive: true });
  writeFileSync(join(repoDir, ".git", "HEAD"), "ref: refs/heads/main\n");
  writeFileSync(join(repoDir, "eris.yaml"), `service: split-repo\nrepo:\n  org: ${ORG_REPO}\n  tracker_org: ${ORG_TRACKER}\n`);
});

function makeCtx(env: Record<string, string | undefined> = { PATH: process.env.PATH, HOME: home }) {
  let stdout = "";
  let stderr = "";
  const ctx = {
    erisDir: REPO,
    env,
    format: "text" as const,
    stdout: { write: (s: string) => ((stdout += s), true) },
    stderr: { write: (s: string) => ((stderr += s), true) },
  };
  return { ctx, read: () => ({ stdout, stderr }) };
}

describe("split-org repo.tracker_org routing across plugins", () => {
  // admits: any tracker/governance plugin accidentally omitting { surface: "tracker" } sends repo.org's bearer instead of repo.tracker_org's; observed on the Authorization headers received by a real loopback gateway.
  it("routes gate, doctrine, gates reads, socrates, loop, ask, and mandate to repo.tracker_org while whoami stays on repo.org", async () => {
    const { ctx, read } = makeCtx();

    // 1. whoami -> ORG_REPO + prints tracker org line
    const rcWho = await runWhoami([], ctx as never, { home, cwd: repoDir });
    expect(rcWho).toBe(0);
    expect(read().stdout).toContain(`org: ${ORG_REPO}\n`);
    expect(read().stdout).toContain(`tracker org: ${ORG_TRACKER} (default)`);

    // 2. doctrine pull -> ORG_TRACKER
    const pulled = await pullOrg(ctx as never, { home, cwd: repoDir });
    expect(pulled.ok && pulled.value.org).toBe(ORG_TRACKER);

    // 3. gate check -> ORG_TRACKER (0 receipts -> exit 3 gate-check-failed, NOT linear-issue-not-found)
    const gateCtx = makeCtx();
    let gateRc = 0;
    try {
      gateRc = await gateHandler({}, { home, cwd: repoDir })(["check", "--issue", "ABC-1", "--gates", "understand-scope"], gateCtx.ctx as never);
    } catch (e) {
      if (e instanceof CliExit) gateRc = e.code;
      else throw e;
    }
    expect(gateRc).toBe(3);
    expect(gateCtx.read().stderr).toContain("gate-check-failed");
    expect(gateCtx.read().stderr).not.toContain("linear-issue-not-found");

    // 4. gates linear-teams -> ORG_TRACKER
    const gatesCtx = makeCtx();
    const gatesRc = await runLinear("teams", [], gatesCtx.ctx as never, { home, cwd: repoDir });
    expect(gatesRc).toBe(0);

    // 5. socrates consult --canon -> ORG_TRACKER
    const socCtx = makeCtx();
    const socRc = await runConsult(["--canon"], socCtx.ctx as never, { home, cwd: repoDir });
    expect(socRc).toBe(0);

    // 6. loop hand-back -> ORG_TRACKER
    const loopCtx = makeCtx();
    const hb = await handBack(runOf(loopCtx.ctx as never, {}, { home, cwd: repoDir }), {
      issue: "ABC-1",
      claim: undefined,
      reportTo: undefined,
      outcome: "handed_back",
      body: "result: ok\nworktree: none\n",
    });
    expect(hb.failed).toEqual([]);

    // 7. ask list -> ORG_TRACKER
    const askCtx = makeCtx();
    const askRc = await runAsk(["list"], askCtx.ctx as never, ASK_DEFAULTS, { cwd: repoDir });
    expect(askRc).toBe(0);

    // 8. mandate list -> ORG_TRACKER
    const mandCtx = makeCtx();
    const mandRc = await runMandate(["list"], mandCtx.ctx as never, { cwd: repoDir });
    expect(mandRc).toBe(0);

    const byPath = new Map<string, string | null>();
    for (const req of seen) byPath.set(req.path, req.org);
    expect(byPath.get("/v1/org/me")).toBe(ORG_REPO);
    expect(byPath.get("/v1/gates/policy")).toBe(ORG_TRACKER);
    expect(byPath.get("/v1/gates/receipts")).toBe(ORG_TRACKER);
    expect(byPath.get("/v1/linear/teams")).toBe(ORG_TRACKER);
    expect(byPath.get("/v1/socrates/consult")).toBe(ORG_TRACKER);
    expect(byPath.get("/v1/linear/issues/ABC-1/comments")).toBe(ORG_TRACKER);
    expect(byPath.get("/v1/asks")).toBe(ORG_TRACKER);
    expect(byPath.get("/v1/mandates")).toBe(ORG_TRACKER);

    // 9. Explicit ERIS_ORG=ORG_REPO overrides repo.tracker_org -> hits ORG_REPO -> 404 naming ORG_REPO and repo.tracker_org
    const overCtx = makeCtx({ PATH: process.env.PATH, HOME: home, ERIS_ORG: ORG_REPO });
    let overRc = 0;
    try {
      overRc = await gateHandler({}, { home, cwd: repoDir })(["check", "--issue", "ABC-1", "--gates", "understand-scope"], overCtx.ctx as never);
    } catch (e) {
      if (e instanceof CliExit) overRc = e.code;
      else throw e;
    }
    expect(overRc).toBe(3);
    expect(overCtx.read().stderr).toContain("linear-issue-not-found");
    expect(overCtx.read().stderr).toContain(`org ${ORG_REPO}`);
    expect(overCtx.read().stderr).toContain("repo.tracker_org");
    expect(overCtx.read().stderr).not.toContain(B64);
  });

  // admits: doctor's identity.repo-org check missing an unsigned-in or invalid repo.tracker_org; observed on the check finding.
  it("doctor identity.repo-org validates both repo.org and repo.tracker_org", async () => {
    const check = ALL_CHECKS.find((c) => c.id === "identity.repo-org")!;
    const runCheck = async (cwd: string) =>
      Effect.runPromise(
        check.run({
          deps: {
            home,
            cwd,
            env: { PATH: process.env.PATH, HOME: home },
            yaks: () => readYaksFileConfigSync(home),
            now: () => new Date("2026-12-29T00:00:00Z"),
          },
        } as never),
      );

    const okFinding = await runCheck(repoDir);
    expect(okFinding.status).toBe("pass");
    expect(okFinding.summary).toContain(ORG_REPO);
    expect(okFinding.summary).toContain(ORG_TRACKER);

    // Unsigned-in tracker_org fails with login action.
    writeFileSync(join(repoDir, "eris.yaml"), `service: split-repo\nrepo:\n  org: ${ORG_REPO}\n  tracker_org: ${ORG_MISSING}\n`);
    const missingFinding = await runCheck(repoDir);
    expect(missingFinding.status).toBe("fail");
    expect(missingFinding.summary).toContain(ORG_MISSING);
    expect(missingFinding.summary).toContain("repo.tracker_org");

    // Malformed tracker_org fails closed with org-selector-invalid.
    writeFileSync(join(repoDir, "eris.yaml"), `service: split-repo\nrepo:\n  org: ${ORG_REPO}\n  tracker_org: bad-id\n`);
    const invalidFinding = await runCheck(repoDir);
    expect(invalidFinding.status).toBe("fail");
    expect(invalidFinding.summary).toContain("org-selector-invalid");
  });
});
