/**
 * The policy every pulled-tree reader runs (plugins/doctrine/governed.ts): the org default offline when
 * nothing scoped may govern, else the gateway's resolution, else a refusal naming the scope.
 *
 * The seam is the build's own readers (`pulledTree`, `freshTree`, `doctrine settings`, `tpm audit`) over a
 * loopback `Bun.serve` standing in for `/v1/gates/policy`, `/settings` and `/policy/resolve`, with a
 * sandbox HOME under .scratch/ holding the login and the pulled tree, and a checkout whose `origin` is
 * `acme/shop`. Every request crosses real HTTP and is logged. The bearer is assembled at runtime.
 */

import { afterAll, beforeAll, beforeEach, describe, expect, it, setDefaultTimeout } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { computeGatesBundleSha, effectiveAsk, governingScopes, readDoctrine, type GatesOrgBundle, type GatesSettings } from "eris/gates-contract";
import { doctrineHandler } from "../plugins/doctrine/doctrine";
import { freshTree, pulledTree } from "../plugins/doctrine/pull";
import { type TpmDefaults, tpmPlugin } from "../plugins/tpm";
import { CliExit } from "../src/cli/ts-verb";

setDefaultTimeout(60_000);

const REPO = resolve(import.meta.dir, "..");
const ORG = "01HZX3K5Q8W2N4R6T8V0Y2B4D6";
const LOGIN = ["sib", ORG, "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_AbCdE"].join("_");
const PROJECT = "11111111-2222-4333-8444-555555555555";
const PROJECT_KEY = `linear:project:${PROJECT}`;

const posture = (name: string, policy: Record<string, unknown>) => ({ name, bullets: [], policy });
/** A floor, a Linear project override that replaces the org's postures and loops, and a layer on the checkout's repository. */
const SCOPED = {
  active: "fast",
  postures: { fast: posture("Fast", { profile_default: "spine", gates: { "plan-review": "off" } }) },
  profiles: { spine: ["premise-gate", "final-gates"] },
  loops: { "one-shot": "# Org loop\n" },
  mandated: { gates: { "plan-review": "on" }, required_gates: ["premise-gate"] },
  overrides: {
    [PROJECT_KEY]: { label: "Payments", mode: "complete", active: "careful", postures: { careful: posture("Careful", { profile_default: "spine" }) }, loops: { "one-shot": "# Project loop\n" } },
    "repo:acme/shop": { policy: { gates: { "sdk-check": "on" } } },
  },
} as unknown as GatesOrgBundle;
const PLAIN = { active: "fast", postures: SCOPED.postures, profiles: SCOPED.profiles, loops: SCOPED.loops } as GatesOrgBundle;
/** What the gateway resolves the project's issue to: the override's posture and loops, clamped, with no scopes left. */
const RESOLVED = { active: "careful", postures: { careful: posture("Careful", { profile_default: "spine" }) }, profiles: SCOPED.profiles, loops: { "one-shot": "# Project loop\n" } };
const SETTINGS: GatesSettings = { staleness: "soft", ci: { check_profile_in_ci: "on", untracked_prs: "block", bot_allowlist: [] } };

let sandbox: string;
let home: string;
let checkout: string;
let server: ReturnType<typeof Bun.serve>;
let live: GatesOrgBundle;
let sha: string;
/** What `/policy/resolve` answers; null: a gateway without the route. */
let resolver: ((q: URLSearchParams) => Response) | null;
let hits: string[];

const problem = (status: number, code: string) => Response.json({ type: "about:blank", status, code }, { status, headers: { "content-type": "application/problem+json" } });
const resolved = (matched: string, bundle: unknown = RESOLVED, clamped: string[] = ["gates.plan-review"]) => () =>
  Response.json({ contract: "gates-contract/v1.5", bundle, bundle_sha: sha, resolution: { matched_scope: matched, mode: "complete", active_posture: "careful", candidates_checked: [matched], clamped_fields: clamped } });

beforeAll(() => {
  mkdirSync(join(REPO, ".scratch"), { recursive: true });
  sandbox = realpathSync(mkdtempSync(join(REPO, ".scratch", "doctrine-governed-")));
  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch(req) {
      const url = new URL(req.url);
      hits.push(`${url.pathname}${url.search}`);
      if (url.pathname === "/v1/gates/policy") return Response.json({ contract: "gates-contract/v1.5", bundle: live, bundle_sha: sha });
      if (url.pathname === "/v1/gates/settings") return Response.json({ contract: "gates-contract/v1.5", settings: SETTINGS, bundle_sha: sha });
      if (url.pathname === "/v1/gates/policy/resolve" && resolver !== null) return resolver(url.searchParams);
      return problem(404, "not_found");
    },
  });
});

afterAll(() => {
  server.stop(true);
  rmSync(sandbox, { recursive: true, force: true });
});

const ctxOf = (env: Record<string, string> = {}, format: "text" | "json" = "text") => {
  const out = { stdout: "", stderr: "" };
  const ctx = {
    erisDir: REPO,
    env: { PATH: process.env.PATH, HOME: home, ...env },
    format,
    stdout: { write: (s: string) => ((out.stdout += s), true) },
    stderr: { write: (s: string) => ((out.stderr += s), true) },
  };
  return { ctx, out };
};

async function doctrine(args: string[], env: Record<string, string> = {}) {
  const { ctx, out } = ctxOf(env);
  let rc: number;
  try {
    rc = await doctrineHandler({}, () => "", { home, cwd: checkout })(args, ctx);
  } catch (e) {
    if (!(e instanceof CliExit)) throw e;
    rc = e.code;
  }
  return { rc, ...out };
}

const slugOf = (stderr: string) => /^slug: (\S+)$/m.exec(stderr)?.[1];

async function pullScoped(bundle: GatesOrgBundle = SCOPED): Promise<void> {
  live = bundle;
  sha = await computeGatesBundleSha(live, SETTINGS);
  expect((await doctrine(["pull"])).rc).toBe(0);
  hits = [];
}

beforeEach(() => {
  home = realpathSync(mkdtempSync(join(sandbox, "home-")));
  mkdirSync(join(home, ".eris"), { recursive: true, mode: 0o700 });
  writeFileSync(join(home, ".eris", "yaks.json"), JSON.stringify({ url: `http://127.0.0.1:${server.port}`, token: LOGIN }), { mode: 0o600 });
  checkout = join(home, "shop");
  mkdirSync(checkout);
  spawnSync("git", ["init", "-q", checkout]);
  spawnSync("git", ["-C", checkout, "remote", "add", "origin", "git@github.com:acme/shop.git"]);
  resolver = null;
  hits = [];
});

describe("a policy with a floor and Linear overrides", () => {
  // admits: boundary-io: the bundle must survive the gateway, the disk and the sha check whole; a key the client drops changes the sha and stops every verb for the org.
  it("pulls, verifies and shows settings for it", async () => {
    await pullScoped();
    const tree = join(home, ".eris", "doctrine", ORG);
    expect(readFileSync(join(tree, "mandated.yaml"), "utf8")).toContain("plan-review: on");
    expect(readFileSync(join(tree, "overrides.yaml"), "utf8")).toContain(PROJECT_KEY);
    const settings = await doctrine(["settings"]);
    expect([settings.rc, settings.stderr]).toEqual([0, ""]);
    expect(settings.stdout).toContain("staleness\tsoft\n");
  });

  // admits: integration: an issue in the overridden project read under the org default runs the posture and loops the org meant to replace; seen on the files read, the receipt's scope and the query the gateway was sent.
  it("reads the policy the gateway resolves for the issue, and the override's loop body", async () => {
    await pullScoped();
    resolver = resolved(PROJECT_KEY);
    const { ctx } = ctxOf();
    const got = await pulledTree(ctx, { home, cwd: checkout, issue: "ABC-7" });
    if (!got.ok || got.value === null) throw new Error(JSON.stringify(got));
    expect(readFileSync(got.value.doctrineFile, "utf8")).toContain("## careful");
    expect(got.value.resolution).toEqual({ scope: PROJECT_KEY, mode: "complete", clamped_count: 1 });
    expect(got.value.owns?.(join(home, ".eris", "doctrine", ORG, "doctrine.md"))).toBe(true);
    expect(hits).toEqual(["/v1/gates/policy/resolve?issue=ABC-7&repo=acme%2Fshop", "/v1/gates/settings"]);

    hits = [];
    const fresh = await freshTree(ctxOf({ ERIS_ISSUE: "ABC-7" }).ctx, sha, { home, cwd: checkout });
    if (!fresh.ok) throw new Error(fresh.failure.what);
    expect(fresh.value.loops).toEqual(["one-shot"]);
    expect(readFileSync(join(fresh.value.dir, "loops", "one-shot.md"), "utf8")).toBe("# Project loop\n");
    expect(hits[0]).toStartWith("/v1/gates/policy/resolve?issue=ABC-7&");
  });

  // admits: integration: an override that pauses asks must read as paused for the issue it governs; a client without policy.ask refuses the resolved bundle, seen on the effective ask of the resolved doctrine.
  it("reads a resolved policy.ask as the ask settings for the issue", async () => {
    await pullScoped();
    const careful = posture("Careful", { profile_default: "spine", ask: { mode: "paused", session_budget: 2 } });
    resolver = resolved(PROJECT_KEY, { ...RESOLVED, postures: { careful } });
    const got = await pulledTree(ctxOf().ctx, { home, cwd: checkout, issue: "ABC-7" });
    if (!got.ok || got.value === null) throw new Error(JSON.stringify(got));
    const policy = readDoctrine(readFileSync(got.value.doctrineFile, "utf8")).postures.find((p) => p.slug === "careful")!.policy;
    expect(effectiveAsk(policy)).toMatchObject({ mode: "paused", session_budget: 2 });
  });

  // admits: boundary-io: a policy nothing scoped can govern must cost no request, and one the floor governs must never read as the org default.
  it("stays offline only when nothing scoped may govern", async () => {
    await pullScoped({ ...PLAIN, overrides: { "repo:acme/other": { policy: {} } } } as GatesOrgBundle);
    const own = await pulledTree(ctxOf().ctx, { home, cwd: checkout });
    if (!own.ok || own.value === null) throw new Error(JSON.stringify(own));
    expect(own.value.doctrineFile).toBe(join(realpathSync(join(home, ".eris", "doctrine", ORG)), "doctrine.md"));
    expect(hits).toEqual([]);

    await pullScoped({ ...PLAIN, mandated: { gates: { "plan-review": "on" } } } as GatesOrgBundle);
    resolver = resolved("org", { ...RESOLVED, profiles: { spine: ["premise-gate", "plan-review", "final-gates"] } });
    const floored = await doctrine(["gates"]);
    expect(floored.rc).toBe(0);
    expect(floored.stdout).toStartWith("spine\tpremise-gate\ton\nspine\tplan-review\ton\n");
    expect(hits[0]).toBe("/v1/gates/policy/resolve?repo=acme%2Fshop");
  });

  const GRANDFATHERED = { started_at: "2026-11-02T09:00:00.000Z", version: 4, live_posture: "fast" };
  /** A resolution that keeps the issue on the `careful` policy the org ran before it moved to `fast`. */
  const kept = (matched: string) => () =>
    Response.json({ contract: "gates-contract/v1.5", bundle: RESOLVED, bundle_sha: sha, resolution: { matched_scope: matched, active_posture: "careful", candidates_checked: [], clamped_fields: [], grandfathered: GRANDFATHERED } });

  // admits: integration: an org with no scoped policy judging an issue in flight on the policy it was raised to, a verb that needs no gateway made to call one, or a gateway that cannot answer stopping the check.
  it("asks for an issue in flight only when the verb says so, and keeps the org's own tree on any other answer", async () => {
    await pullScoped(PLAIN);
    const own = join(realpathSync(join(home, ".eris", "doctrine", ORG)), "doctrine.md");
    const read = async (deps: { issue?: string; inFlight?: true }) => {
      const { ctx, out } = ctxOf();
      const got = await pulledTree(ctx, { home, cwd: checkout, ...deps });
      if (!got.ok || got.value === null) throw new Error(JSON.stringify(got));
      return { tree: got.value, stderr: out.stderr };
    };
    resolver = kept("org");
    expect((await read({ issue: "ABC-7" })).tree.doctrineFile).toBe(own);
    expect((await read({ inFlight: true })).tree.doctrineFile).toBe(own);
    expect(hits).toEqual([]);

    const flying = await read({ issue: "ABC-7", inFlight: true });
    expect(readFileSync(flying.tree.doctrineFile, "utf8")).toContain("active: careful");
    expect(flying.tree.grandfathered).toEqual({ started_at: GRANDFATHERED.started_at, posture: "careful", live_posture: "fast" });

    resolver = resolved("org");
    expect(await read({ issue: "ABC-8", inFlight: true })).toMatchObject({ tree: { doctrineFile: own }, stderr: "" });
    resolver = () => problem(502, "linear_unavailable");
    const failed = await read({ issue: "ABC-7", inFlight: true });
    expect(failed.tree.doctrineFile).toBe(own);
    expect(failed.stderr).toContain("gate-store-unreachable");
  });

  // admits: integration: two issues in one scope, one in flight and one new, sharing a directory, so a concurrent check reads the other's posture; seen on the first file after the second read.
  it("keeps an in-flight issue's files apart from a new issue's in the same scope", async () => {
    await pullScoped();
    resolver = kept(PROJECT_KEY);
    const flying = await pulledTree(ctxOf().ctx, { home, cwd: checkout, issue: "ABC-7" });
    resolver = resolved(PROJECT_KEY, { ...PLAIN });
    const fresh = await pulledTree(ctxOf().ctx, { home, cwd: checkout, issue: "ABC-8" });
    if (!flying.ok || flying.value === null || !fresh.ok || fresh.value === null) throw new Error("unresolved");
    expect(readFileSync(flying.value.doctrineFile, "utf8")).toContain("active: careful");
    expect(readFileSync(fresh.value.doctrineFile, "utf8")).toContain("active: fast");
  });

  const NO_ROUTE = (): typeof resolver => null;
  const FAILING = (): typeof resolver => () => problem(502, "linear_unavailable");
  // admits: boundary-io: each is a scoped policy nobody could resolve; reading the org default in its place runs a looser policy than the org set, silently.
  it.each([
    ["a gateway without the resolve route", NO_ROUTE, "mandated, linear:project:"],
    ["a resolution that failed", FAILING, "gate-store-unreachable"],
  ] as const)("refuses on %s, naming the scope", async (_name, route, named) => {
    await pullScoped();
    resolver = route();
    const got = await pulledTree(ctxOf().ctx, { home, cwd: checkout, issue: "ABC-7" });
    expect(got.ok).toBe(false);
    if (got.ok) return;
    expect(got.failure.slug).toBe("doctrine-scope-unresolved");
    expect(got.failure.what).toContain(named);
  });

  // admits: boundary-io: an org policy holding an srn:* override cannot be evaluated locally and must fail closed with doctrine-scope-unresolved on 404 fallback instead of silently falling back to the org default.
  it("fails closed with doctrine-scope-unresolved when overrides contain an srn:* scope and resolve returns 404", async () => {
    const srnBundle = {
      ...PLAIN,
      overrides: { "srn:service:payments": { policy: { gates: { "plan-review": "on" } } } },
    } as unknown as GatesOrgBundle;
    await pullScoped(srnBundle);
    resolver = null; // 404 not_found on /v1/gates/policy/resolve
    const got = await pulledTree(ctxOf().ctx, { home, cwd: checkout, issue: "ABC-7" });
    expect(got.ok).toBe(false);
    if (!got.ok) {
      expect(got.failure.slug).toBe("doctrine-scope-unresolved");
      expect(got.failure.what).toContain("srn:service:payments");
    }

    // linear:team:* overrides must also be flagged when a project is given without an issue key.
    const teamKey = "linear:team:22222222-3333-4444-8555-666666666666";
    const teamBundle = { ...PLAIN, overrides: { [teamKey]: { policy: { gates: { "plan-review": "on" } } } } } as unknown as GatesOrgBundle;
    expect(governingScopes(teamBundle, { project: PROJECT })).toEqual([teamKey]);
  });
});

describe("eris tpm audit on a scoped policy", () => {
  // admits: integration: an audit that drops a refused policy and reads ./doctrine.md audits under a policy the org never set; seen on the exit and the slug.
  it("stops on a policy it cannot resolve, and refuses a project's own override by name", async () => {
    await pullScoped();
    writeFileSync(join(checkout, "doctrine.md"), "active: x\n\n## x\nX\n");
    const audit = async (pulled: TpmDefaults["pulled"]): Promise<{ rc: number; stdout: string; stderr: string }> => {
      const { ctx, out } = ctxOf();
      const cwd = process.cwd();
      process.chdir(checkout);
      try {
        const handler = await tpmPlugin({ pulled }).handlers.tpm!();
        let rc: number;
        try {
          rc = await handler(["audit"], ctx);
        } catch (e) {
          if (!(e instanceof CliExit)) throw e;
          rc = e.code;
        }
        return { rc, ...out };
      } finally {
        process.chdir(cwd);
      }
    };
    const refused = await audit(async () => ({ ok: false, failure: { slug: "doctrine-local-modified", what: "edited", fix: "pull", docs: "d", exit: 3 } }));
    expect([refused.rc, slugOf(refused.stderr), refused.stdout]).toEqual([3, "doctrine-local-modified", ""]);

    const project = await pulledTree(ctxOf().ctx, { home, cwd: checkout, project: PROJECT });
    expect(project.ok ? null : [project.failure.slug, project.failure.what.includes(PROJECT_KEY)]).toEqual(["doctrine-scope-unresolved", true]);
    expect(hits).toEqual([]);
    expect(existsSync(join(home, ".eris", "doctrine", ".scoped"))).toBe(false);
  });
});
