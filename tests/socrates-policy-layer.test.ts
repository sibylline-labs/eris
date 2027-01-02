/**
 * `eris socrates classify` and `submit` under a rubric policy: the org policy
 * cached at `~/.eris/socrates-policy.json`, merged with the stricter-only layer
 * a repo's `eris.yaml` sets under `socrates.policy`.
 *
 * Drives the group handler in-process with a temp HOME and a temp repo (a
 * `.git` entry bounds the `eris.yaml` walk). `fetch` is the `SocratesDeps`
 * seam: it records every request and answers the policy GET and the submit
 * POST, so a test observes what left the machine, in what order.
 */

import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { CURRENT_RUBRIC, defaultPolicy, RUBRIC_V1 } from "../packages/socrates-core/src/index";
import { runSocrates } from "../plugins/socrates/submit";
import { CliExit } from "../src/cli/ts-verb";

const REPO = resolve(import.meta.dir, "..");
const TOKEN = ["sib", "01HZX3K5Q8W2N4R6T8V0Y2B4D6", "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_AbCdE"].join("_");
const ENDPOINT = "https://socrates.example";
const H1 = "1".repeat(64);
const H2 = "2".repeat(64);

const CANDIDATE = ["--title", "Errors use problem+json", "--statement", "Every 4xx/5xx is RFC 7807.", "--source", "https://example.com/pr/14"];

/** Every gate passes and the consequence scores 3, the rubric's threshold. */
const PASSING: Record<string, string> = {
  already_recorded: "new",
  end_condition: "none",
  owning_layer: "no-other-owner",
  practice: "what-the-system-is",
  reversibility: "more-than-a-setting",
  premise_basis: "observed",
  consequence: "a-service-contract",
};
const answers = (over: Record<string, string> = {}) => Object.entries({ ...PASSING, ...over }).flatMap(([q, v]) => ["--answer", `${q}=${v}`]);

const policyResult = (hash: string, policy: object, rubric_version: string = CURRENT_RUBRIC.version) => ({ rubric_version, policy_hash: hash, policy, contract_version: "1.0.0" });
const DEFAULT_V4_HASH = "26b86960199f3c260510ecb9fd8bfc67959b66bae2c98e916af83cc4314357c9";
const ORG_POLICY = { ...defaultPolicy(CURRENT_RUBRIC), threshold: 5 };

let home: string;
let cwd: string;
let calls: { method: string; path: string; body: unknown }[];
let serverPolicy: object;
let receipt: object;

beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), "eris-socrates-home-")));
  cwd = realpathSync(mkdtempSync(join(tmpdir(), "eris-socrates-repo-")));
  mkdirSync(join(cwd, ".git"));
  writeFileSync(join(cwd, ".git", "HEAD"), "ref: refs/heads/main\n");
  mkdirSync(join(home, ".eris"));
  calls = [];
  serverPolicy = policyResult(H1, ORG_POLICY);
  receipt = { candidate_id: "cand_1", deduped: false, contract_version: "1.0.0" };
});
afterEach(() => {
  rmSync(home, { recursive: true, force: true });
  rmSync(cwd, { recursive: true, force: true });
});

const cacheFile = () => join(home, ".eris", "socrates-policy.json");
/** Fetched just now: a stamp refetches a policy over an hour old, which these tests do not mean to exercise. */
const writeCache = (result: object) => writeFileSync(cacheFile(), JSON.stringify({ ...result, fetched_at: new Date().toISOString() }));
const erisYaml = (text: string) => writeFileSync(join(cwd, "eris.yaml"), text);

async function drive(args: string[], opts: { format?: "text" | "json" } = {}) {
  let stdout = "";
  let stderr = "";
  const ctx = {
    erisDir: REPO,
    env: { HOME: home, ERIS_YAKS_URL: ENDPOINT, ERIS_YAKS_TOKEN: TOKEN },
    format: opts.format ?? "text",
    stdout: { write: (s: string) => ((stdout += s), true) },
    stderr: { write: (s: string) => ((stderr += s), true) },
  };
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const path = new URL(String(input)).pathname;
    calls.push({ method: init?.method ?? "GET", path, body: init?.body === undefined ? undefined : JSON.parse(String(init.body)) });
    return Response.json(path === "/v1/socrates/policy" ? serverPolicy : receipt);
  }) as unknown as typeof globalThis.fetch;
  let rc: number;
  try {
    rc = await runSocrates(args, ctx, { fetch, home, cwd });
  } catch (e) {
    if (!(e instanceof CliExit)) throw e;
    rc = e.code;
  }
  const slug = stderr.split("\n").find((l) => l.startsWith("slug: "))?.slice("slug: ".length);
  return { rc, stdout, stderr, slug };
}

describe("eris socrates classify under the repo layer and the cached org policy", () => {
  // admits: a repo's raised threshold that classify ignores scores a candidate the repo meant to hold back as load-bearing; observed at the verdict, with no fetch. No type sees the file's value.
  it("scores under a raised repo threshold, and names the layer it applied", async () => {
    erisYaml("service: x\nsocrates:\n  policy:\n    threshold: 99\n");
    const r = await drive(["classify", ...CANDIDATE, ...answers()], { format: "json" });
    expect(r).toMatchObject({ rc: 0, stderr: "" });
    expect(JSON.parse(r.stdout)).toMatchObject({ verdict: "not-load-bearing", score: 3, threshold: 99, policy_hash: null, repo_policy: { threshold: 99 } });
    expect((await drive(["classify", ...CANDIDATE, ...answers()])).stdout).toBe(
      "not-load-bearing: score 3 of 99 (rubric@v4)\n  policy: rubric defaults + repo layer\n  next: not filed: submit it only if your user asked for it to be logged\n",
    );
    expect(calls).toEqual([]);
  });

  // admits: a loosening layer (a gate off, a key the layer cannot carry, YAML's `on`) that parses is applied or silently dropped; observed at the slug naming the file. The file is YAML, so only the parse holds it.
  it("refuses a layer that turns a gate off or carries any other key, naming the file", async () => {
    for (const body of ["gates:\n      end_condition:\n        enabled: false\n", "gates:\n      end_condition:\n        enabled: on\n", "verbosity: spine\n", "auto_resolve: true\n", "threshold: -1\n"]) {
      erisYaml(`socrates:\n  policy:\n    ${body}`);
      const r = await drive(["classify", ...CANDIDATE, ...answers()]);
      expect({ body, rc: r.rc, slug: r.slug, stdout: r.stdout }).toEqual({ body, rc: 1, slug: "socrates-repo-policy-invalid", stdout: "" });
      expect(r.stderr).toContain(join(cwd, "eris.yaml"));
    }
    erisYaml("socrates:\n  mode: strict\n");
    expect(await drive(["classify", ...CANDIDATE, ...answers()])).toMatchObject({ rc: 1, slug: "socrates-repo-policy-invalid" });
  });

  // admits: boundary-io: a repo that names its project in either manifest and can then no longer score a candidate; a bad surface kind or an unknown key beside it is still refused.
  it("scores in a repo that names its project and surfaces, and refuses a bad one", async () => {
    const manifest = join(cwd, "eris.config.ts");
    writeFileSync(manifest, 'export default { socrates: { project: "Platform", surfaces: ["docs", "mcp"], policy: { threshold: 99 } } };\n');
    expect(JSON.parse((await drive(["classify", ...CANDIDATE, ...answers()], { format: "json" })).stdout)).toMatchObject({ threshold: 99, repo_policy: { threshold: 99 } });
    for (const [block, says] of [
      ['{ project: "Platform", surfaces: ["Public Docs"] }', "socrates.surfaces.0: must be a surface kind"],
      ['{ project: "" }', "socrates.project: must be"],
      ['{ project: "Platform", repos: ["acme/api"] }', "must hold no key but project, surfaces, policy"],
    ]) {
      writeFileSync(manifest, `export default { socrates: ${block} };\n`);
      const r = await drive(["classify", ...CANDIDATE, ...answers()]);
      expect(r).toMatchObject({ rc: 1, slug: "socrates-repo-policy-invalid", stdout: "" });
      expect(r.stderr).toContain(says!);
    }
  });

  // admits: an eris.yaml that does not parse dropping its repo layer, so a repo's raised threshold is silently ignored; observed at the slug naming the file.
  it("refuses an eris.yaml that is not YAML instead of scoring without its layer", async () => {
    erisYaml("socrates:\n  policy:\n    threshold: 99\n  [unclosed\n");
    const r = await drive(["classify", ...CANDIDATE, ...answers()]);
    expect({ rc: r.rc, slug: r.slug, stdout: r.stdout }).toEqual({ rc: 1, slug: "socrates-repo-policy-invalid", stdout: "" });
    expect(r.stderr).toContain(join(cwd, "eris.yaml"));
    expect(calls).toEqual([]);
  });

  // admits: a threshold below the cached org's is clamped or applied, so a repo loosens the org policy; observed at the slug. Only the runtime org value can decide it.
  it("refuses a repo threshold below the cached org's", async () => {
    writeCache(policyResult(H1, ORG_POLICY));
    erisYaml("socrates:\n  policy:\n    threshold: 4\n");
    const r = await drive(["classify", ...CANDIDATE, ...answers()]);
    expect(r).toMatchObject({ rc: 1, stdout: "", slug: "socrates-repo-policy-looser" });
    expect(r.stderr).toContain("threshold 4 is below the org's 5");
  });

  // admits: an org policy cached for another rubric is applied to this one (or this one's is ignored), so the local verdict disagrees with the server's; observed at the verdict and the policy_hash it names.
  it("uses the cached org policy only when its rubric is the one scoring, and never overrides a gate it turns off", async () => {
    writeCache(policyResult(H1, { ...defaultPolicy(RUBRIC_V1), threshold: 50 }, "rubric@v1"));
    expect(JSON.parse((await drive(["classify", ...CANDIDATE, ...answers()], { format: "json" })).stdout)).toMatchObject({ verdict: "load-bearing", threshold: 3, policy_hash: null, repo_policy: null });

    const off = { ...ORG_POLICY, gates: { ...ORG_POLICY.gates, end_condition: { enabled: false, weight: 0 } } };
    writeCache(policyResult(H1, off));
    const r = await drive(["classify", ...CANDIDATE, ...answers({ end_condition: "has-end-condition" })], { format: "json" });
    expect(JSON.parse(r.stdout)).toMatchObject({ verdict: "not-load-bearing", score: 3, threshold: 5, policy_hash: H1, repo_policy: null });
    expect((await drive(["classify", ...CANDIDATE, ...answers({ end_condition: "has-end-condition" })])).stdout).toContain(`  policy: org ${H1.slice(0, 12)}\n`);
    expect(await drive(["classify", ...CANDIDATE, ...answers({ end_condition: "has-end-condition" }), "--override", "end_condition=x"])).toMatchObject({ rc: 1, slug: "socrates-override-invalid" });
    expect(calls).toEqual([]);
  });
});

describe("eris socrates submit --unfit under a cache for another rubric", () => {
  // admits: --unfit stamps a newer rubric's cached policy hash onto this rubric, persisting a mismatched pair server-side; observed at the unfit stamp in the body sent.
  it("stamps this rubric's default hash when the cached policy is for another rubric", async () => {
    writeCache(policyResult(H2, ORG_POLICY, "rubric@v6"));
    receipt = { candidate_id: "cand_1", deduped: false, contract_version: "1.0.0", unfit: { state: "needs_input" } };
    const r = await drive(["submit", ...CANDIDATE, "--unfit", "--hypothesis", "A retry-budget invariant."]);
    expect(r.rc).toBe(0);
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual(["POST /v1/socrates/submit"]);
    expect((calls[0]!.body as { unfit: unknown }).unfit).toMatchObject({ rubric_version: "rubric@v4", policy_hash: DEFAULT_V4_HASH });
  });
});

describe("eris socrates submit --answer", () => {
  // admits: a stamped submit sent without a cached policy carries no hash the server can compare, or a corrupt cache crashes the verb; observed at the requests in order and the body sent.
  it("fetches the org policy first when the cache is absent or corrupt, then sends the stamp", async () => {
    erisYaml("socrates:\n  policy:\n    threshold: 9\n");
    receipt = { candidate_id: "cand_1", deduped: false, contract_version: "1.0.0", classification: { verdict: "pass", rubric_version: "rubric@v4", policy_hash: H1, reclassified: false } };
    for (const cache of [undefined, "{not json", JSON.stringify({ rubric_version: "rubric@v4" })]) {
      calls = [];
      rmSync(cacheFile(), { force: true });
      if (cache !== undefined) writeFileSync(cacheFile(), cache);
      const r = await drive(["submit", ...CANDIDATE, ...answers()]);
      expect({ cache, ...r }).toMatchObject({ cache, rc: 0, stderr: "", stdout: `submitted: cand_1\n  verdict: pass (rubric@v4, policy ${H1.slice(0, 12)})\n` });
      expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual(["GET /v1/socrates/policy", "POST /v1/socrates/submit"]);
      expect(calls[0]!.body).toBeUndefined();
      expect((calls[1]!.body as { classification: unknown }).classification).toEqual({ rubric_version: "rubric@v4", policy_hash: H1, answers: PASSING, repo_policy: { threshold: 9 } });
      expect(JSON.parse(readFileSync(cacheFile(), "utf8"))).toMatchObject({ rubric_version: "rubric@v4", policy_hash: H1, policy: ORG_POLICY });
    }
    calls = [];
    expect((await drive(["submit", ...CANDIDATE, ...answers()])).rc).toBe(0);
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual(["POST /v1/socrates/submit"]);
  });

  // admits: a reclassified receipt reads as the verdict eris scored, or the stale cache is kept so every later submit is reclassified too; observed at the WARN and at the GET that follows the POST.
  it("warns on a reclassified receipt and refreshes the cache", async () => {
    writeCache(policyResult(H1, ORG_POLICY));
    serverPolicy = policyResult(H2, { ...ORG_POLICY, threshold: 7 });
    receipt = { candidate_id: "cand_1", deduped: false, contract_version: "1.0.0", classification: { verdict: "fail", rubric_version: "rubric@v4", policy_hash: H2, reclassified: true, stamped_policy_hash: H1 } };
    const r = await drive(["submit", ...CANDIDATE, ...answers()], { format: "json" });
    expect(r.rc).toBe(0);
    expect(r.stderr).toContain(`reclassified under ${H2.slice(0, 12)} (was ${H1.slice(0, 12)}): fail`);
    expect(r.stderr).toContain("socrates-reclassified");
    expect(JSON.parse(r.stdout)).toMatchObject({ candidate_id: "cand_1", classification: { verdict: "fail", reclassified: true, stamped_policy_hash: H1 } });
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual(["POST /v1/socrates/submit", "GET /v1/socrates/policy"]);
    expect((calls[0]!.body as { classification: { policy_hash: string } }).classification.policy_hash).toBe(H1);
    expect(JSON.parse(readFileSync(cacheFile(), "utf8"))).toMatchObject({ policy_hash: H2 });
  });

  // admits: a cache holding a newer rubric's policy has its hash stamped onto this rubric, so the server reclassifies and a refetch follows every submit; observed at the stamped hash and at the requests sent.
  it("stamps this rubric's default hash and skips the refresh when the cache is for another rubric", async () => {
    writeCache(policyResult(H2, ORG_POLICY, "rubric@v6"));
    receipt = { candidate_id: "cand_1", deduped: false, contract_version: "1.0.0", classification: { verdict: "pass", rubric_version: "rubric@v4", policy_hash: H1, reclassified: true, stamped_policy_hash: DEFAULT_V4_HASH } };
    const r = await drive(["submit", ...CANDIDATE, ...answers()]);
    expect(r.rc).toBe(0);
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual(["POST /v1/socrates/submit"]);
    expect((calls[0]!.body as { classification: { rubric_version: string; policy_hash: string } }).classification).toMatchObject({ rubric_version: "rubric@v4", policy_hash: DEFAULT_V4_HASH });
    expect(JSON.parse(readFileSync(cacheFile(), "utf8"))).toMatchObject({ rubric_version: "rubric@v6", policy_hash: H2 });
    expect(r.stderr).toContain(`reclassified under ${H1.slice(0, 12)} (was ${DEFAULT_V4_HASH.slice(0, 12)}): pass`);
    expect(r.stderr).toContain("the cached policy is for rubric@v6, which this build does not know, and was left as is");
    expect(r.stderr).not.toContain("is refreshed");
  });

  // admits: a cache for an older, known rubric (right after an update) suppresses the refresh and is stamped across rubrics, so the next hour of submits all reclassify; observed at the GET after the POST, the rewritten cache and the WARN's claim.
  it("refreshes a cache held for an older known rubric, stamping this rubric's default hash meanwhile", async () => {
    writeCache(policyResult(H2, ORG_POLICY, "rubric@v2"));
    serverPolicy = policyResult(H1, ORG_POLICY);
    receipt = { candidate_id: "cand_1", deduped: false, contract_version: "1.0.0", classification: { verdict: "pass", rubric_version: "rubric@v4", policy_hash: H1, reclassified: true, stamped_policy_hash: DEFAULT_V4_HASH } };
    const r = await drive(["submit", ...CANDIDATE, ...answers()]);
    expect(r.rc).toBe(0);
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual(["POST /v1/socrates/submit", "GET /v1/socrates/policy"]);
    expect((calls[0]!.body as { classification: { policy_hash: string } }).classification.policy_hash).toBe(DEFAULT_V4_HASH);
    expect(JSON.parse(readFileSync(cacheFile(), "utf8"))).toMatchObject({ rubric_version: "rubric@v4", policy_hash: H1 });
    expect(r.stderr).toContain("the cached policy is refreshed");
  });

  // admits: the reclassified path re-reads the cache from disk, so a fetched policy for a rubric this build does not know (the cache write failed) is refetched after the submit; observed at the requests with ~/.eris unwritable.
  it("reads the cache the stamp used, not the disk again, when deciding to refresh", async () => {
    chmodSync(join(home, ".eris"), 0o500);
    serverPolicy = policyResult(H2, ORG_POLICY, "rubric@v6");
    receipt = { candidate_id: "cand_1", deduped: false, contract_version: "1.0.0", classification: { verdict: "pass", rubric_version: "rubric@v4", policy_hash: H1, reclassified: true, stamped_policy_hash: DEFAULT_V4_HASH } };
    const r = await drive(["submit", ...CANDIDATE, ...answers()]);
    expect(r.rc).toBe(0);
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual(["GET /v1/socrates/policy", "POST /v1/socrates/submit"]);
    expect(r.stderr).toContain("was left as is");
    chmodSync(join(home, ".eris"), 0o700);
  });

  // admits: rubric answers on a candidate the server never scores reach the wire, or a looser repo layer is sent for the server to find; observed at the slug with no request made.
  it("sends nothing for answers on a prd or conflict, or under a looser repo layer", async () => {
    const prd = ["--kind", "prd", "--title", "PRD — Acme Billing", "--source", "https://docs.example.com/acme/document/billing", "--statement", "Decisions: `ACME-K1`–`ACME-K57`\nConfirmed by: dana"];
    expect(await drive(["submit", ...prd, ...answers()])).toMatchObject({ rc: 1, slug: "socrates-answers-invalid" });
    expect(await drive(["submit", ...prd, "--override", "end_condition=a"])).toMatchObject({ rc: 1, slug: "socrates-override-invalid" });
    expect(await drive(["submit", ...CANDIDATE, "--override", "end_condition=a"])).toMatchObject({ rc: 1, slug: "socrates-flag-required" });
    writeCache(policyResult(H1, ORG_POLICY));
    erisYaml("socrates:\n  policy:\n    threshold: 4\n");
    expect(await drive(["submit", ...CANDIDATE, ...answers()])).toMatchObject({ rc: 1, slug: "socrates-repo-policy-looser" });
    expect(calls).toEqual([]);
    expect(existsSync(cacheFile())).toBe(true);
  });
});
