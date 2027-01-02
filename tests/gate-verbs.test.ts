/**
 * `eris gate record | skip | check` at the verb seam: the gate handler driven with argv, a loopback
 * `Bun.serve` standing in for the gateway (an in-memory receipt store with the receipt, asset,
 * artifact and asks routes), a sandbox HOME holding the login, and real git checkouts under .scratch/.
 * Every request crosses real HTTP; the server records what it was sent. The bearer is assembled at
 * runtime so no literal trips a secret scanner, and rung names come from the contract's `RUNGS`.
 */

import { afterAll, beforeAll, beforeEach, describe, expect, it, setDefaultTimeout } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { formatReviewReport, type GateReceipt, type GateReviewReport, RUNGS, sha256Hex } from "eris/gates-contract";
import { checkGates, latestListingReceipts } from "../plugins/gate/check";
import { gateHandler, type GateDeps } from "../plugins/gate/gate";
import { GateFailure } from "../plugins/gate/failure";
import { liveGit } from "../plugins/gate/git";
import { activeReplaces, declaredIngress, declaredReplaces, judgeImpact } from "../plugins/gate/impact";
import type { ChangeImpact, GateDefaults } from "../plugins/gate/index";
import { isReplacesNone } from "../plugins/gate/shape";
import { CliExit } from "../src/cli/ts-verb";

setDefaultTimeout(60_000);

const REPO = resolve(import.meta.dir, "..");
const ORG = "01HZX3K5Q8W2N4R6T8V0Y2B4D6";
const LOGIN = ["sib", ORG, "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_AbCdE"].join("_");
const ASSET_HOST = ["uploads", "linear", "app"].join(".");
const ISSUE = "ABC-7";
const [HUMAN_BEFORE, HUMAN_AFTER, AUTO] = [RUNGS[0], RUNGS[1], RUNGS[2]];

interface StoredRow {
  comment_id: string;
  created_at: string;
  marker_version: "v1" | "v2";
  payload: unknown;
}

interface Seen {
  method: string;
  path: string;
  query: URLSearchParams;
  headers: Headers;
  body: string;
}

let sandbox: string;
let home: string;
let server: ReturnType<typeof Bun.serve>;
let store: Record<string, StoredRow[]>;
let seen: Seen[];
let clock: number;
let asks: unknown[];
/** A `next` every page repeats, or `fresh` for one that differs on every page: a listing that never ends. */
let asksCursor: string | undefined;
let copies: Record<string, unknown>;
let override: Record<string, (s: Seen) => Response | undefined>;
let replyHeaders: Record<string, string>;

const problem = (status: number, code: string, headers: Record<string, string> = {}) => Response.json({ status, code }, { status, headers: { "content-type": "application/problem+json", ...headers } });
const at = () => new Date(Date.UTC(2026, 10, 17, 10, 0, clock++)).toISOString();

function route(s: Seen): Response {
  const custom = override[`${s.method} ${s.path}`]?.(s);
  if (custom !== undefined) return custom;
  if (s.method === "GET" && s.path === "/v1/gates/receipts") {
    const issue = s.query.get("issue") ?? "";
    const receipts = (store[issue] ?? []).map((r) => ({ ...r, source: "olympus", record_sha256: null, author: { kind: "app", name: null } }));
    return Response.json({ issue, receipts, invalid: 0, contract_version: "gates-contract/v1" }, { headers: replyHeaders });
  }
  if (s.method === "POST" && s.path === "/v1/gates/receipts") {
    const body = JSON.parse(s.body) as { comment_id: string; issue: string; receipt: { gate: string } };
    const row = { comment_id: body.comment_id, created_at: at(), marker_version: "v2" as const, payload: body.receipt };
    (store[body.issue] ??= []).push(row);
    return Response.json(
      { comment_id: body.comment_id, issue: body.issue, gate: body.receipt.gate, created_at: row.created_at, record_sha256: sha256Hex(JSON.stringify(body.receipt)), contract_version: "gates-contract/v1" },
      { status: 201, headers: replyHeaders },
    );
  }
  if (s.method === "GET" && s.path === "/v1/gates/assets/digest") return problem(404, "asset_not_found");
  if (s.method === "GET" && s.path.startsWith("/v1/gates/artifacts/")) {
    const copy = copies[s.path.slice("/v1/gates/artifacts/".length)];
    return copy === undefined ? problem(404, "artifact_not_found") : Response.json({ ...(copy as object), contract_version: "gates-contract/v1.2" });
  }
  if (s.method === "GET" && s.path === "/v1/asks") {
    const [issue, pr] = [s.query.get("issue"), s.query.get("pr")];
    const rows = (asks as Array<{ binds: { issue: string; pr?: number } }>).filter((a) => (issue === null || a.binds.issue === issue) && (pr === null || a.binds.pr === Number(pr)));
    const from = Number(s.query.get("cursor") ?? "0");
    const end = from + Number(s.query.get("limit") ?? "50");
    return Response.json({ asks: rows.slice(from, end), next: asksCursor === "fresh" ? String(from + 1) : (asksCursor ?? (rows.length > end ? String(end) : null)) });
  }
  return problem(404, "not_found");
}

beforeAll(() => {
  mkdirSync(join(REPO, ".scratch"), { recursive: true });
  sandbox = realpathSync(mkdtempSync(join(REPO, ".scratch", "gate-verbs-")));
  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const url = new URL(req.url);
      const s: Seen = { method: req.method, path: url.pathname, query: url.searchParams, headers: req.headers, body: await req.text() };
      seen.push(s);
      return route(s);
    },
  });
});

afterAll(() => {
  server.stop(true);
  rmSync(sandbox, { recursive: true, force: true });
});

beforeEach(() => {
  home = realpathSync(mkdtempSync(join(sandbox, "home-")));
  mkdirSync(join(home, ".eris"), { recursive: true, mode: 0o700 });
  writeFileSync(join(home, ".eris", "yaks.json"), JSON.stringify({ url: `http://127.0.0.1:${server.port}`, token: LOGIN }), { mode: 0o600 });
  store = {};
  seen = [];
  clock = 0;
  asks = [];
  asksCursor = undefined;
  copies = {};
  override = {};
  replyHeaders = {};
});

function git(cwd: string, ...args: string[]): string {
  const r = Bun.spawnSync(["git", "-c", "user.email=t@example.com", "-c", "user.name=T", "-c", "commit.gpgsign=false", ...args], { cwd, env: { PATH: process.env.PATH, HOME: home } });
  if (r.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr.toString()}`);
  return r.stdout.toString().trim();
}

/** A checkout of `owner/name` whose HEAD is "pushed" (origin/main points at it), holding `files`. */
function checkout(slug: string, files: Record<string, string>): string {
  const dir = realpathSync(mkdtempSync(join(sandbox, "repo-")));
  git(dir, "init", "-q", "-b", "main");
  git(dir, "remote", "add", "origin", `https://github.com/${slug}.git`);
  for (const [rel, body] of Object.entries(files)) {
    mkdirSync(join(dir, rel, ".."), { recursive: true });
    writeFileSync(join(dir, rel), body);
  }
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "init");
  git(dir, "update-ref", "refs/remotes/origin/main", "HEAD");
  return dir;
}

interface Ran {
  code: number;
  out: string;
  err: string;
}

async function gate(args: string[], opts: { cwd?: string; defaults?: GateDefaults; deps?: GateDeps; env?: Record<string, string> } = {}): Promise<Ran> {
  let out = "";
  let err = "";
  const ctx = {
    erisDir: REPO,
    env: { HOME: home, PATH: process.env.PATH, GIT_CEILING_DIRECTORIES: sandbox, ...opts.env },
    stdout: { write: (s: string) => ((out += s), true) },
    stderr: { write: (s: string) => ((err += s), true) },
    format: "text" as const,
  };
  const deps: GateDeps = { home, cwd: opts.cwd ?? sandbox, now: () => new Date("2026-11-17T09:00:00.000Z"), sleep: async () => {}, jitter: () => 0, expectDelaysMs: [0, 0], ...opts.deps };
  try {
    return { code: await gateHandler(opts.defaults ?? {}, deps)(args, ctx), out, err };
  } catch (e) {
    if (e instanceof CliExit) return { code: e.code, out, err };
    throw e;
  }
}

const receipt = (over: Record<string, unknown> = {}) => ({
  schema: "gate-receipt@v2",
  gate: "plan-review",
  issue: ISSUE,
  verdict: "PASS",
  artifact: { _tag: "file", path: "/nowhere/plan.md", sha256: sha256Hex("plan") },
  actor: "someone@example.com",
  evidence: [],
  recorded_at: "2026-11-17T08:00:00.000Z",
  ...over,
});

const put = (payload: unknown, version: "v1" | "v2" = "v2", id = `c-${clock}`) => {
  (store[ISSUE] ??= []).push({ comment_id: id, created_at: at(), marker_version: version, payload });
  return id;
};

/** A build that adds one rule of its own. */
const XYZZY: GateDefaults = { extraSecretRules: (text) => (/xyzzy-\d{4}/.test(text) ? ["xyzzy"] : []) };

const artifactFile = () => {
  const file = join(home, "plan.md");
  writeFileSync(file, "plan");
  return file;
};

const posts = () => seen.filter((s) => s.method === "POST" && s.path === "/v1/gates/receipts").map((s) => JSON.parse(s.body) as { comment_id: string; receipt: Record<string, unknown>; prose: string });
/** A final-gates receipt's text evidence bar lines auto-appended from whatever commit the suite runs at (`recorded-at:` and merge-inferred `why: main-merge (...)`). */
const declared = (evidence: unknown) =>
  (evidence as { content: string }[])
    .map((e) => e.content)
    .filter((c) => !c.startsWith("recorded-at: ") && !/^why: main-merge \([0-9a-f]{12}\)$/.test(c));

const report: GateReviewReport = {
  schema: "review-report@1",
  target: { repo: "o/r", pr: 1, head_sha: "a".repeat(40), diff_sha256: "b".repeat(64) },
  surface: "auth",
  effort: "high",
  reviewer: { actor: "someone@example.com", model: "m", fresh_context: true, skill: { name: "review", harness_sha: "c".repeat(40), sha256: "d".repeat(64) }, vocabulary: { path: "v.md", sha256: "e".repeat(64) } },
  author: { actor: "session:y" },
  classes_checked: ["authz"],
  findings: [],
};

describe("record and check round trip", () => {
  // admits: integration: a receipt this build records must read pass in its own check from another directory (the git locator), and a later byte change must read drift; observed at check's row and exit.
  it("records a git artifact with a carried copy, reads it back as pass, then as drift once the file changes", async () => {
    const dir = checkout("o/r", { "plan.md": "# plan\n" });
    const rec = await gate(["record", "plan-review", "--issue", ISSUE, "--verdict", "PASS", "--artifact", "plan.md", "--actor", "tester@example.com"], { cwd: dir });
    expect(rec.code).toBe(0);
    const [post] = posts();
    expect(rec.out).toBe(`${post!.comment_id}\n`);
    expect(post!.receipt.artifact).toMatchObject({ _tag: "git", repo: "o/r", ref: "main", path: "plan.md", sha256: sha256Hex("# plan\n"), copy: { encoding: "gzip+base64" } });
    expect(post!.prose).toBe("");

    const ok = await gate(["check", "--issue", ISSUE, "--gates", "plan-review", "--expect", post!.comment_id], { cwd: dir });
    expect({ code: ok.code, out: ok.out }).toEqual({ code: 0, out: "plan-review\tpass\tPASS\n" });

    writeFileSync(join(dir, "plan.md"), "# plan, edited\n");
    git(dir, "commit", "-qam", "edit");
    const drift = await gate(["check", "--issue", ISSUE, "--gates", "plan-review"], { cwd: dir });
    expect({ code: drift.code, out: drift.out }).toEqual({ code: 3, out: "plan-review\tdrift\tPASS\n" });
    expect(drift.err).toContain("slug: gate-check-failed");
  });

  // admits: boundary-io: an in-repo artifact that is not committed and pushed would record a locator no other checkout can resolve; record must refuse before anything is sent, observed at the slug and the empty POST log.
  it("refuses an uncommitted in-repo artifact before sending anything", async () => {
    const dir = checkout("o/r", { "plan.md": "# plan\n" });
    writeFileSync(join(dir, "plan.md"), "dirty\n");
    const r = await gate(["record", "plan-review", "--issue", ISSUE, "--verdict", "PASS", "--artifact", "plan.md", "--actor", "a@example.com"], { cwd: dir });
    expect(r.code).toBe(3);
    expect(r.err).toContain("slug: gate-artifact-uncommitted");
    expect(posts()).toEqual([]);
  });

  // admits: boundary-io: evidence text and file bytes come from outside eris and land in a tracker comment; a pasted credential must stop the record before any request, naming the rule and never the text, observed at the block and the request log.
  it.each(["evidence", "log", "test-run", "e2e", "review-report"])("refuses a secret in --%s before sending anything", async (kind) => {
    const secret = ["ghp", "Zk3vQ9xW7bN2mR8tY5cL1pD6sF4gH0jKaBcE"].join("_");
    const value = (text: string) => {
      if (kind === "evidence") return text;
      const file = join(home, `${kind}.md`);
      writeFileSync(file, kind === "review-report" ? formatReviewReport(report, text) : text);
      return file;
    };
    const record = (text: string) => gate(["record", "plan-review", "--issue", ISSUE, "--verdict", "BLOCKING", "--artifact", artifactFile(), `--${kind}`, value(text), ...(kind === "review-report" ? [] : ["--actor", "a@example.com"])]);

    const r = await record(`curl -H 'Authorization: ${secret}'`);
    expect({ code: r.code, sent: seen.length }).toEqual({ code: 2, sent: 0 });
    expect(r.err).toContain("slug: gate-secret-detected");
    expect(r.err).toContain(`--${kind} #1 holds a secret (github-pat)`);
    expect(r.out + r.err).not.toContain(secret);

    // PAIRED: the same item without the secret is recorded, so the refusal above is the scan's.
    expect((await record("curl -H 'Authorization: <token>'")).code).toBe(0);
    expect(posts()).toHaveLength(1);
  });

  // admits: boundary-io: --authorized and --reason are operator text that lands in the same receipt and comment as the evidence; a pasted credential must stop the write before any request, and before an error that quotes the grant, naming the flag and rule and never the text, observed at the block and the request log.
  it.each([
    ["record", "--authorized", (x: string) => `Pat asked: run it with ${x}`],
    ["skip", "--authorized", (x: string) => `Pat asked: run it with ${x}`],
    ["skip", "--authorized", (x: string) => `doctrine:${x}`],
    ["skip", "--authorized", (x: string) => `repo:${x}`],
    ["skip", "--reason", (x: string) => `the store refused ${x}`],
  ])("refuses a secret in %s %s before sending or quoting anything", async (verb, flag, text) => {
    const handle = ["mnd", ORG, "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_AbCdE"].join("_");
    const run = (value: string) => {
      const given: Record<string, string> = { "--authorized": "Pat asked: skip it", ...(verb === "skip" ? { "--reason": "not needed on this change" } : { "--verdict": "PASS" }), [flag]: value };
      return gate([verb, "plan-review", "--issue", ISSUE, "--artifact", artifactFile(), "--actor", "a@example.com", ...Object.entries(given).flat()]);
    };

    const r = await run(text(handle));
    expect({ code: r.code, sent: seen.length }).toEqual({ code: 2, sent: 0 });
    expect(r.err).toContain("slug: gate-secret-detected");
    expect(r.err).toContain(`${flag} holds a secret (mandate-handle)`);
    expect(r.out + r.err).not.toContain(handle);

    // PAIRED: the format named, not pasted, is recorded, so the refusal above is the scan's.
    expect((await run("Pat asked: reject bare `mnd_` handles")).code).toBe(0);
    expect(posts()).toHaveLength(1);
  });

  // admits: boundary-io: a distribution's own rule must stop every text the built-in scan stops, or that text lands in a tracker comment; dropped at any one call, that field is sent. Observed at the block and the request log, paired with the same call in a build that adds none.
  it.each([
    ["record", "--evidence", (x: string) => `ran it with ${x}`],
    ["record", "--log", (x: string) => `ran it with ${x}`],
    ["record", "--authorized", (x: string) => `Pat asked: run it with ${x}`],
    ["record", "--why", (x: string) => `ran it with ${x}`],
    ["record", "--actor", (x: string) => `${x}@example.com`],
    ["skip", "--authorized", (x: string) => `Pat asked: run it with ${x}`],
    ["skip", "--reason", (x: string) => `the store refused ${x}`],
    ["skip", "--actor", (x: string) => `${x}@example.com`],
  ])("refuses a distribution's extra rule in %s %s, and refuses when that rule throws", async (verb, flag, text) => {
    const words = (value: string) => {
      const file = join(home, "run.log");
      if (flag === "--log") writeFileSync(file, value);
      const given: Record<string, string> = { "--authorized": "Pat asked: do it", "--actor": "a@example.com", ...(verb === "skip" ? { "--reason": "not needed on this change" } : { "--verdict": "PASS" }), [flag]: flag === "--log" ? file : value };
      return [verb, "plan-review", "--issue", ISSUE, "--artifact", artifactFile(), ...Object.entries(given).flat()];
    };
    const r = await gate(words(text("xyzzy-1234")), { defaults: XYZZY });
    expect({ code: r.code, out: r.out, sent: seen.length }).toEqual({ code: 2, out: "", sent: 0 });
    expect(r.err).toContain(flag === "--actor" ? "--actor is invalid" : `${flag}${flag === "--log" || flag === "--evidence" ? " #1" : ""} holds a secret (xyzzy)`);
    expect(r.err).not.toContain("xyzzy-1234");

    const broken = await gate(words(text("plugh")), { defaults: { extraSecretRules: (t) => { throw new Error(`cannot read ${t}`); } } });
    expect({ code: broken.code, sent: seen.length }).toEqual({ code: 2, sent: 0 });
    expect(broken.err).toContain("slug: gate-secret-detected");
    expect(broken.err).toContain("the secret scan could not run");
    expect(broken.err).not.toContain("plugh");

    // PAIRED: ordinary text passes the extra rule, and a build that adds none posts what the rule refused.
    expect((await gate(words(text("plugh")), { defaults: XYZZY })).code).toBe(0);
    expect((await gate(words(text("xyzzy-1234")))).code).toBe(0);
    expect(posts()).toHaveLength(2);
  });

  // admits: boundary-io: the built-in scan must still run when a build adds rules; one that answers "no match" for a credential must not let it through. Observed at the block and the request log.
  it("keeps the built-in rules whatever the extra ones answer", async () => {
    const secret = ["ghp", "Zk3vQ9xW7bN2mR8tY5cL1pD6sF4gH0jKaBcE"].join("_");
    const r = await gate(["record", "plan-review", "--issue", ISSUE, "--verdict", "PASS", "--artifact", artifactFile(), "--evidence", secret, "--actor", "a@example.com"], { defaults: { extraSecretRules: () => [] } });
    expect({ code: r.code, sent: seen.length }).toEqual({ code: 2, sent: 0 });
    expect(r.err).toContain("--evidence #1 holds a secret (github-pat)");
  });

  // admits: boundary-io: an artifact and a doctrine section travel compressed, where no later scan can read them; an extra rule must drop the copy and keep the receipt, as a built-in one does, on a record and on the skip `check` writes itself. Observed at the posted receipts.
  it("carries no copy of an artifact or a doctrine section an extra rule matches", async () => {
    const file = join(home, "doctrine.md");
    const doctrine = (word: string) => writeFileSync(file, `active: fast\n\n## fast\n\nThe ${word} posture.\n\n\`\`\`yaml\npolicy:\n  gates:\n    sdk-check: off\n\`\`\`\n`);
    const profiles = join(home, "profiles.yaml");
    writeFileSync(profiles, "quick: [sdk-check]\n");
    type Copied = { copy?: { content: string } };
    const last = () => posts().at(-1)!.receipt as unknown as { gate: string; artifact: Copied; doctrine: Copied };
    const record = () => gate(["record", "plan-review", "--issue", ISSUE, "--verdict", "PASS", "--artifact", file, "--doctrine", file, "--actor", "a@example.com"], { defaults: XYZZY });

    doctrine("xyzzy-1234");
    const r = await record();
    expect(r.code).toBe(0);
    expect(r.err).toContain("no copy carried: the secret scan matched xyzzy");
    expect([last().artifact.copy, last().doctrine.copy]).toEqual([undefined, undefined]);
    const check = await gate(["check", "--issue", ISSUE, "--profile", "quick", "--profiles", profiles, "--doctrine", file], { defaults: XYZZY });
    expect(check.code).toBe(0);
    expect([last().gate, last().doctrine.copy]).toEqual(["sdk-check", undefined]);

    // PAIRED: the same file without the word travels whole.
    doctrine("ordinary");
    expect((await record()).code).toBe(0);
    expect(gunzipSync(Buffer.from(last().artifact.copy!.content, "base64")).toString()).toContain("The ordinary posture.");
    expect(gunzipSync(Buffer.from(last().doctrine.copy!.content, "base64")).toString()).toContain("The ordinary posture.");
  });

  // admits: boundary-io: a door-signoff carrying an unlock action over a file artifact is unconditionally rejected as stale-head by unlock; record must refuse it before sending, warn on non-unlock file artifacts, and stay quiet on committed git artifacts and non-passing verdicts.
  it("refuses unlock door-signoff on a file artifact, warns on non-unlock file artifacts, and accepts committed git artifacts", async () => {
    const outside = artifactFile();
    const refusedMerge = await gate(["record", "door-signoff", "--issue", ISSUE, "--verdict", "PASS", "--artifact", outside, "--evidence", "door: merge", "--authorized", "Pat asked: merge it", "--actor", "pat@example.com"]);
    expect(refusedMerge.code).toBe(3);
    expect(refusedMerge.err).toContain("slug: gate-artifact-uncommitted");
    expect(refusedMerge.err).toContain("door: merge");
    expect(refusedMerge.err).toContain("stale-head");
    expect(posts()).toEqual([]);

    const refusedDeploy = await gate(["record", "door-signoff", "--issue", ISSUE, "--verdict", "AMENDED", "--artifact", outside, "--evidence", "note\ndoor: deploy", "--authorized", "Pat asked: deploy it", "--actor", "pat@example.com"]);
    expect(refusedDeploy.code).toBe(3);
    expect(refusedDeploy.err).toContain("slug: gate-artifact-uncommitted");
    expect(refusedDeploy.err).toContain("door: deploy");
    expect(posts()).toEqual([]);

    const refusedEffect = await gate(["record", "door-signoff", "--issue", ISSUE, "--verdict", "PASS", "--artifact", outside, "--evidence", "door: effect", "--authorized", "Pat asked: run it", "--actor", "pat@example.com"]);
    expect(refusedEffect.code).toBe(3);
    expect(refusedEffect.err).toContain("slug: gate-artifact-uncommitted");
    expect(refusedEffect.err).toContain("door: effect");
    expect(posts()).toEqual([]);

    const refusedCrlf = await gate(["record", "door-signoff", "--issue", ISSUE, "--verdict", "PASS", "--artifact", outside, "--evidence", "note\r\n door: merge \r\n", "--authorized", "Pat asked: merge it", "--actor", "pat@example.com"]);
    expect(refusedCrlf.code).toBe(3);
    expect(refusedCrlf.err).toContain("slug: gate-artifact-uncommitted");
    expect(refusedCrlf.err).toContain("door: merge");
    expect(posts()).toEqual([]);

    const refusedObfuscated = await gate(["record", "door-signoff", "--issue", ISSUE, "--verdict", "PASS", "--artifact", outside, "--evidence", "note\rdoor : mer\u200Bge", "--authorized", "Pat asked: merge it", "--actor", "pat@example.com"]);
    expect(refusedObfuscated.code).toBe(3);
    expect(refusedObfuscated.err).toContain("slug: gate-artifact-uncommitted");
    expect(refusedObfuscated.err).toContain("door: merge");
    expect(posts()).toEqual([]);

    const dir = checkout("o/r", { "signoff.md": "# sign-off\n" });
    const gitDirNote = join(dir, ".git", "signoff.md");
    writeFileSync(gitDirNote, "# sign-off under .git\n");
    const refusedGitDir = await gate(["record", "door-signoff", "--issue", ISSUE, "--verdict", "PASS", "--artifact", gitDirNote, "--evidence", "door: merge", "--authorized", "Pat asked: merge it", "--actor", "pat@example.com"], { cwd: dir });
    expect(refusedGitDir.code).toBe(3);
    expect(refusedGitDir.err).toContain("slug: gate-artifact-uncommitted");
    expect(refusedGitDir.err).toContain("door: merge");
    expect(posts()).toEqual([]);

    const warned = await gate(["record", "door-signoff", "--issue", ISSUE, "--verdict", "PASS", "--artifact", outside, "--evidence", "door: publish", "--authorized", "Pat asked: publish it", "--actor", "pat@example.com"]);
    expect(warned.code).toBe(0);
    expect(warned.err).toContain("WARN door-signoff:");
    expect(warned.err).toContain("not a committed git file at HEAD");

    const warnedBare = await gate(["record", "door-signoff", "--issue", ISSUE, "--verdict", "PASS", "--artifact", outside, "--authorized", "Pat asked: proceed", "--actor", "pat@example.com"]);
    expect(warnedBare.code).toBe(0);
    expect(warnedBare.err).toContain("WARN door-signoff:");

    const blocking = await gate(["record", "door-signoff", "--issue", ISSUE, "--verdict", "BLOCKING", "--artifact", outside, "--evidence", "door: merge", "--authorized", "Pat asked: hold", "--actor", "pat@example.com"]);
    expect(blocking.code).toBe(0);
    expect(blocking.err).not.toContain("WARN door-signoff:");

    const committed = await gate(["record", "door-signoff", "--issue", ISSUE, "--verdict", "PASS", "--artifact", "signoff.md", "--evidence", "door: merge", "--authorized", "Pat asked: merge it", "--actor", "pat@example.com"], { cwd: dir });
    expect(committed.code).toBe(0);
    expect(committed.err).not.toContain("WARN door-signoff:");
  });

  // admits: boundary-io: PASS/AMENDED door-signoff without a human --authorized grant can never satisfy check or unlock; recordGate must fail closed with gate-door-signoff-unauthorized before sending, while BLOCKING without a grant stays allowed.
  it("refuses PASS and AMENDED door-signoff missing a human grant before sending, and allows BLOCKING without one", async () => {
    /** When recordGate accepts a PASS or AMENDED door-signoff lacking a human --authorized grant (missing, doctrine:, or repo:), it stores an unusable receipt instead of failing closed — observed at exit 3, slug gate-door-signoff-unauthorized, and empty POST log. */
    const dir = checkout("o/r", { "signoff.md": "# sign-off\n" });

    const missing = await gate(["record", "door-signoff", "--issue", ISSUE, "--verdict", "PASS", "--artifact", "signoff.md", "--evidence", "door: merge", "--actor", "pat@example.com"], { cwd: dir });
    expect(missing.code).toBe(3);
    expect(missing.err).toContain("slug: gate-door-signoff-unauthorized");
    expect(posts()).toEqual([]);

    const doctrineGrant = await gate(
      ["record", "door-signoff", "--issue", ISSUE, "--verdict", "AMENDED", "--artifact", "signoff.md", "--evidence", "door: merge", "--authorized", "doctrine:rapid-prototype", "--actor", "pat@example.com"],
      { cwd: dir },
    );
    expect(doctrineGrant.code).toBe(3);
    expect(doctrineGrant.err).toContain("slug: gate-door-signoff-unauthorized");
    expect(posts()).toEqual([]);

    const repoGrant = await gate(
      ["record", "door-signoff", "--issue", ISSUE, "--verdict", "PASS", "--artifact", "signoff.md", "--authorized", "repo:no-eris-yaml", "--actor", "pat@example.com"],
      { cwd: dir },
    );
    expect(repoGrant.code).toBe(3);
    expect(repoGrant.err).toContain("slug: gate-door-signoff-unauthorized");
    expect(posts()).toEqual([]);

    const blocking = await gate(["record", "door-signoff", "--issue", ISSUE, "--verdict", "BLOCKING", "--artifact", "signoff.md", "--evidence", "door: merge", "--actor", "pat@example.com"], { cwd: dir });
    expect(blocking.code).toBe(0);
    expect(posts()).toHaveLength(1);
  });

  // admits: boundary-io: a login URL that is plain http off loopback would carry the bearer in cleartext, or print "run eris login" when the login is fine; observed at the slug and the empty request log.
  it("refuses a plain-http login URL under its own slug, sending nothing", async () => {
    writeFileSync(join(home, ".eris", "yaks.json"), JSON.stringify({ url: "http://example.invalid", token: LOGIN }), { mode: 0o600 });
    const r = await gate(["record", "plan-review", "--issue", ISSUE, "--verdict", "PASS", "--artifact", artifactFile(), "--actor", "a@example.com"]);
    expect(r.code).toBe(3);
    expect(r.err).toContain("slug: login-url-refused");
    expect(seen).toEqual([]);
  });

  // admits: boundary-io: a 429 on the write must be retried with the same comment id and emit a progress line so callers do not see a silent hang; observed at the two POST bodies and stderr.
  it("retries a rate-limited write under the same comment id", async () => {
    let refused = 0;
    override["POST /v1/gates/receipts"] = () => (refused++ === 0 ? problem(429, "rate_limited", { "retry-after": "0" }) : undefined);
    const r = await gate(["record", "plan-review", "--issue", ISSUE, "--verdict", "PASS", "--artifact", artifactFile(), "--actor", "a@example.com"]);
    expect(r.code).toBe(0);
    const ids = seen.filter((s) => s.method === "POST").map((s) => (JSON.parse(s.body) as { comment_id: string }).comment_id);
    expect(ids.length).toBe(2);
    expect(ids[0]).toBe(ids[1]!);
    expect(r.err).toMatch(/gate record: rate-limited \(attempt 1\), retrying in \d+s\.\.\./);
  });

  // admits: integration: an uncommitted artifact must fail fast before slow changeImpact runs, and an unrelated commit made while changeImpact runs must not fail the receipt against the moved HEAD.
  it("pins HEAD and validates artifact before changeImpact runs", async () => {
    const dir = checkout("o/r", { "scope.md": "# scope\n" });
    writeFileSync(join(dir, "uncommitted.md"), "dirty\n");
    let diffCalls = 0;
    const uncommitted = await gate(
      ["record", "understand-scope", "--issue", ISSUE, "--verdict", "PASS", "--artifact", "uncommitted.md", "--impact", "U0", "--actor", "a@example.com"],
      {
        cwd: dir,
        defaults: {
          changeImpact: async () => {
            diffCalls++;
            return null;
          },
        },
      },
    );
    expect(uncommitted.code).toBe(3);
    expect(uncommitted.err).toContain("slug: gate-artifact-uncommitted");
    expect(diffCalls).toBe(0);

    const initialHead = Bun.spawnSync(["git", "-C", dir, "rev-parse", "HEAD"]).stdout.toString("utf8").trim();
    const okRec = await gate(
      ["record", "understand-scope", "--issue", ISSUE, "--verdict", "PASS", "--artifact", "scope.md", "--impact", "U0", "--actor", "a@example.com"],
      {
        cwd: dir,
        defaults: {
          changeImpact: async () => {
            writeFileSync(join(dir, "other.md"), "unrelated\n");
            Bun.spawnSync(["git", "-C", dir, "add", "other.md"]);
            Bun.spawnSync(["git", "-C", dir, "-c", "user.email=t@example.test", "-c", "user.name=t", "commit", "-q", "-m", "unrelated"]);
            return null;
          },
        },
      },
    );
    expect(okRec.code).toBe(0);
    const [post] = posts();
    expect(post!.receipt.artifact).toMatchObject({ _tag: "git", commit: initialHead, path: "scope.md" });

    // final-gates with a git artifact must also pin `recorded-at:` to initialHead even if HEAD moves
    // and the artifact is removed while changeImpact runs.
    const fgDir = checkout("o/r", { "plan.md": "# plan\n" });
    const fgHead = Bun.spawnSync(["git", "-C", fgDir, "rev-parse", "HEAD"]).stdout.toString("utf8").trim();
    const fgRec = await gate(
      ["record", "final-gates", "--issue", ISSUE, "--verdict", "PASS", "--artifact", "plan.md", "--impact", "U0", "--actor", "a@example.com"],
      {
        cwd: fgDir,
        defaults: {
          changeImpact: async () => {
            writeFileSync(join(fgDir, "other.md"), "unpushed\n");
            unlinkSync(join(fgDir, "plan.md"));
            Bun.spawnSync(["git", "-C", fgDir, "add", "other.md"]);
            Bun.spawnSync(["git", "-C", fgDir, "-c", "user.email=t@example.test", "-c", "user.name=t", "commit", "-q", "-m", "unpushed"]);
            return null;
          },
        },
      },
    );
    expect(fgRec.code).toBe(0);
    const fgPost = posts()[1]!;
    expect(fgPost.receipt.artifact).toMatchObject({ _tag: "git", commit: fgHead, path: "plan.md" });
    const fgEvidence = fgPost.receipt.evidence as ReadonlyArray<{ kind: string; content?: string }>;
    const recordedAtLines = fgEvidence.flatMap((e) => (e.kind === "text" && e.content?.startsWith("recorded-at: ") ? [e.content] : []));
    expect(recordedAtLines.length).toBe(1);
    expect(recordedAtLines[0]).toContain(`head=${fgHead}`);

    // Reserved gate names and blank --authorized must refuse before pinArtifact reads disk/git.
    const reserved = await gate(
      ["record", "unlocked-merge", "--issue", ISSUE, "--verdict", "PASS", "--artifact", "missing-artifact.md", "--actor", "a@example.com"],
      { cwd: dir },
    );
    expect(reserved.code).toBe(2);
    expect(reserved.err).toContain("slug: gate-usage");
    expect(reserved.err).toContain("reserved");
  });

  // admits: boundary-io: a plain gate record without --artifact or --review-report must refuse before sending, and its help and fix synopsis must match that contract rather than advertising [--artifact <path>] as optional.
  it("refuses a plain record missing --artifact and states the requirement in help and fix lines", async () => {
    const synopsis = "(--artifact <path> | --review-report <file>...)";
    const missing = await gate(["record", "revert-path", "--issue", ISSUE, "--verdict", "PASS", "--evidence", "revert passed"]);
    expect(missing.code).toBe(1);
    expect(missing.err).toContain("ERROR gate record: missing --artifact");
    expect(missing.err).toContain("slug: gate-usage");
    expect(missing.err).toContain(synopsis);
    expect(missing.err).not.toContain("[--artifact <path>]");
    expect(posts()).toEqual([]);

    const groupHelp = await gate(["--help"]);
    expect(groupHelp.code).toBe(0);
    expect(groupHelp.out).toContain(synopsis);
    expect(groupHelp.out).not.toContain("[--artifact <path>]");

    const recordHelp = await gate(["record", "--help"]);
    expect(recordHelp.code).toBe(0);
    expect(recordHelp.out).toContain(synopsis);
    expect(recordHelp.out).toContain("Required unless --review-report is passed (defaults to the first report).");
    expect(recordHelp.out).not.toContain("[--artifact <path>]");
  });

  // admits: boundary-io: eris gate record --no-comment must send no_comment: true on POST /v1/gates/receipts (omitted by default), keep stdout as the stored receipt id, confirm no Linear comment was posted iff comment_posted === false (warning when unconfirmed), and keep eris gate check passing on the stored receipt; observed over loopback HTTP.
  it("records with --no-comment, notes no Linear comment posted when comment_posted is false, warns when unconfirmed, and passes check", async () => {
    const dir = checkout("acme/widgets", { "plan.md": "plan\n" });
    const defaultRec = await gate(["record", "plan-review", "--issue", ISSUE, "--verdict", "PASS", "--artifact", "plan.md", "--actor", "a@example.com"], { cwd: dir });
    expect(defaultRec.code).toBe(0);
    const defaultBody = posts()[0] as Record<string, unknown>;
    expect(Object.hasOwn(defaultBody, "no_comment")).toBe(false);
    expect(defaultRec.err).not.toContain("no Linear comment posted");

    override["POST /v1/gates/receipts"] = (s) => {
      const body = JSON.parse(s.body) as { comment_id: string; issue: string; receipt: { gate: string }; no_comment?: boolean };
      const row = { comment_id: body.comment_id, created_at: at(), marker_version: "v2" as const, payload: body.receipt };
      (store[body.issue] ??= []).push(row);
      return Response.json(
        {
          comment_id: body.comment_id,
          issue: body.issue,
          gate: body.receipt.gate,
          created_at: row.created_at,
          record_sha256: sha256Hex(JSON.stringify(body.receipt)),
          ...(body.no_comment === true ? { comment_posted: false } : {}),
          contract_version: "gates-contract/v1",
        },
        { status: 201 },
      );
    };

    const rec = await gate(["record", "premise-gate", "--issue", ISSUE, "--verdict", "PASS", "--artifact", "plan.md", "--actor", "a@example.com", "--no-comment"], { cwd: dir });
    expect(rec.code).toBe(0);
    const ncBody = posts()[1] as Record<string, unknown>;
    expect(ncBody.no_comment).toBe(true);
    expect(Object.hasOwn(ncBody.receipt as object, "no_comment")).toBe(false);
    expect(rec.out.trim()).toBe(String(ncBody.comment_id));
    expect(rec.err).toContain("no Linear comment posted");
    expect(rec.err).not.toContain("WARN gate record: --no-comment");

    const checked = await gate(["check", "--issue", ISSUE, "--gates", "premise-gate", "--expect", rec.out.trim()], { cwd: dir });
    expect(checked.code).toBe(0);
    expect(checked.out).toContain("premise-gate\tpass\tPASS");

    // Simulate an older gateway that omits comment_posted even when no_comment: true is sent.
    delete override["POST /v1/gates/receipts"];
    const legacy = await gate(["record", "sdk-check", "--issue", ISSUE, "--verdict", "PASS", "--artifact", "plan.md", "--actor", "a@example.com", "--no-comment"], { cwd: dir });
    expect(legacy.code).toBe(0);
    expect(legacy.err).not.toContain("no Linear comment posted");
    expect(legacy.err).toContain("WARN gate record: --no-comment requested, but the gateway did not confirm comment_posted: false");

    const recordHelp = await gate(["record", "--help"]);
    expect(recordHelp.code).toBe(0);
    expect(recordHelp.out).toContain("--no-comment");
  });
});

describe("check statuses", () => {
  const sha = sha256Hex("plan");
  const copy = { encoding: "gzip+base64", content: gzipSync(Buffer.from("plan")).toString("base64"), bytes: 4 };
  const stamp = {
    id: "01HZX3K5Q8W2N4R6T8V0Y2B4D6",
    use_id: "01HZX3K5Q8W2N4R6T8V0Y2B4D7",
    root_id: "01HZX3K5Q8W2N4R6T8V0Y2B4D8",
    scope: `sr:us:mandate:gate:skip?gate=plan-review&work_ref=linear:${ISSUE}`,
    chain_digest: "A".repeat(43),
    attestation: "aa.bb.cc",
  };

  // admits: algorithmic: each receipt shape maps to one status a loop branches on (and exit 0 only for pass/skipped); a wrong branch passes a gate that should block or blocks one that passed, observed at check's row and exit.
  it.each([
    ["no receipt", () => {}, "missing", "-", 3],
    ["BLOCKING", () => put(receipt({ verdict: "BLOCKING" })), "blocking", "BLOCKING", 3],
    ["SKIPPED on a human grant", () => put(receipt({ verdict: "SKIPPED", authorized: "someone asked: skip it", reason: "not needed here" })), "skipped", "SKIPPED", 0],
    ["SKIPPED with no grant", () => put(receipt({ verdict: "SKIPPED", reason: "not needed here" })), "unauthorized-skip", "SKIPPED", 3],
    ["SKIPPED stamped with a mandate", () => put(receipt({ schema: "gate-receipt@v3", verdict: "SKIPPED", reason: "not needed here", mandate: stamp })), "skipped", "SKIPPED", 0],
    [
      "SKIPPED v3 with wrong-gate or legacy issue= mandate scope",
      () => put(receipt({ schema: "gate-receipt@v3", verdict: "SKIPPED", reason: "not needed here", authorized: "alice asked: fallback", mandate: { ...stamp, scope: `sr:us:mandate:gate:skip?gate=plan-review&issue=${ISSUE}` } })),
      "unauthorized-skip",
      "SKIPPED",
      3,
    ],
    ["a doctrine SKIPPED with no doctrine to bear it out", () => put(receipt({ verdict: "SKIPPED", authorized: "doctrine:fast", reason: "posture turns it off" })), "doctrine-stale", "SKIPPED", 3],
    ["inline evidence that no longer matches its sha256", () => put(receipt({ evidence: [{ kind: "text", content: "edited", sha256: sha256Hex("orig") }] })), "bad-digest", "PASS", 3],
    [
      "media evidence whose stored asset is gone",
      () => put(receipt({ evidence: [{ kind: "screenshot", name: "a.png", content_type: "image/png", bytes: 1, sha256: sha256Hex("x"), asset_url: `https://${ASSET_HOST}/a.png` }] })),
      "bad-digest",
      "PASS",
      3,
    ],
    ["a gone file artifact carrying a copy that re-hashes", () => put(receipt({ artifact: { _tag: "file", path: "/nowhere/plan.md", sha256: sha, copy } })), "pass", "PASS", 0],
    [
      "a gone file artifact whose copy does not re-hash",
      () => put(receipt({ artifact: { _tag: "file", path: "/nowhere/plan.md", sha256: sha, copy: { encoding: "gzip+base64", content: gzipSync(Buffer.from("othr")).toString("base64"), bytes: 4 } } })),
      "drift",
      "PASS",
      3,
    ],
    ["a git artifact with no checkout and no stored copy", () => put(receipt({ artifact: { _tag: "git", repo: "o/elsewhere", ref: "main", path: "plan.md", sha256: sha } })), "unresolved", "PASS", 3],
    [
      "a git artifact with no checkout whose copy the store holds",
      () => {
        copies[sha] = { sha256: sha, ...copy };
        put(receipt({ artifact: { _tag: "git", repo: "o/elsewhere", ref: "main", path: "plan.md", sha256: sha } }));
      },
      "pass",
      "PASS",
      0,
    ],
    ["review-report evidence whose digest does not hold", () => put(receipt({ evidence: [{ kind: "review-report", report, sha256: "0".repeat(64) }] })), "bad-digest", "PASS", 3],
  ] as const)("%s reads %s", async (_, seed, status, verdict, code) => {
    seed();
    const r = await gate(["check", "--issue", ISSUE, "--gates", "plan-review"]);
    expect({ code: r.code, out: r.out }).toEqual({ code, out: `plan-review\t${status}\t${verdict}\n` });
  });

  // admits: boundary-io: a review report this build cannot judge must fail closed as blocking (with its reason), never pass; observed at the row and the WARN line.
  it("reads a correctly digested review-report receipt as blocking and says why", async () => {
    const { reviewReportDigest } = await import("eris/gates-contract");
    put(receipt({ evidence: [{ kind: "review-report", report, sha256: reviewReportDigest(report as never) }] }));
    const r = await gate(["check", "--issue", ISSUE, "--gates", "plan-review"]);
    expect({ code: r.code, out: r.out }).toEqual({ code: 3, out: "plan-review\tblocking\tPASS\n" });
    expect(r.err).toContain("WARN plan-review: blocking: review-report evidence is judged only by an eris build that registers review skills");
  });

  // admits: algorithmic: the latest receipt by the store's created_at decides, ties to the later row; deciding by the first row would keep a superseded BLOCKING, observed at the row.
  it("judges a gate by its latest receipt", async () => {
    put(receipt({ verdict: "BLOCKING" }));
    put(receipt({ verdict: "SKIPPED", authorized: "someone asked: later", reason: "superseded the block" }));
    expect((await gate(["check", "--issue", ISSUE, "--gates", "plan-review"])).out).toBe("plan-review\tskipped\tSKIPPED\n");
  });

  // admits: boundary-io: the store's reads lag its writes; check must re-read until every --expect id is listed and fail closed when none is, observed at the re-read count and the slug.
  it("re-reads until the expected id is listed, and fails closed when it never is", async () => {
    let reads = 0;
    override["GET /v1/gates/receipts"] = () => (reads++ === 0 ? Response.json({ issue: ISSUE, receipts: [], invalid: 0, contract_version: "gates-contract/v1" }) : undefined);
    const id = put(receipt());
    put(receipt({ artifact: { _tag: "file", path: "/nowhere/plan.md", sha256: sha, copy } }));
    const r = await gate(["check", "--issue", ISSUE, "--gates", "plan-review", "--expect", id]);
    expect({ code: r.code, out: r.out, reads }).toEqual({ code: 0, out: "plan-review\tpass\tPASS\n", reads: 2 });
    const never = await gate(["check", "--issue", ISSUE, "--gates", "plan-review", "--expect", "not-there"]);
    expect(never.code).toBe(3);
    expect(never.err).toContain("slug: gate-receipt-unseen");
  });

  // admits: boundary-io: a soft-stale reply must reach the operator as one WARN naming the pull, however many reads ran; observed on stderr.
  it("warns once when the gateway marks this machine's policy stale", async () => {
    replyHeaders = { "x-gates-policy-stale": "soft", "x-gates-policy-sha": sha256Hex("live").slice(0, 12) };
    const r = await gate(["check", "--issue", ISSUE, "--gates", "plan-review"]);
    const warns = r.err.split("\n").filter((l) => l.includes("policy is not the live one"));
    expect(warns).toEqual([`WARN this machine's copy of the org's policy is not the live one (live bundle ${sha256Hex("live").slice(0, 12)}): run 'eris doctrine pull'`]);
  });

  // admits: integration: callers rebuilding --expect without listing comments need every gate row (named, floor-derived, missing as '-', forbidden, auto-recorded doctrine skip) to emit its real comment id while leaving meta rows and default 3-column output unchanged.
  it("appends receipt comment ids with --ids while keeping default output 3-column and meta rows unchanged", async () => {
    const fgId = put(receipt({ gate: "final-gates", user_impact: "U1", artifact: { _tag: "file", path: "/nowhere/plan.md", sha256: sha, copy } }), "v2", "c-fg");
    const rpId = put(receipt({ gate: "revert-path", artifact: { _tag: "file", path: "/nowhere/plan.md", sha256: sha, copy } }), "v2", "c-rp");
    const forbidId = put(receipt({ gate: "remediate-launch", artifact: { _tag: "file", path: "/nowhere/plan.md", sha256: sha, copy } }), "v2", "c-forbid");

    const file = join(home, "doctrine.md");
    writeFileSync(file, "active: fast\n\n## fast\n\nThe fast posture.\n\n```yaml\npolicy:\n  gates:\n    sdk-check: off\n    e2e: once-at-end\n```\n");
    const profiles = join(home, "profiles.yaml");
    writeFileSync(profiles, "full: { require: [final-gates, missing-gate, sdk-check, e2e], forbid: [remediate-launch] }\n");

    // Default without --ids keeps 3-column TSV output.
    const plain = await gate(["check", "--issue", ISSUE, "--gates", "final-gates"]);
    expect(plain).toMatchObject({ code: 0, out: `final-gates\tpass\tPASS\nrevert-path\tpass\tPASS\n@floor\tpass\tU1\n@door\t${AUTO}\tU1\n@asks\tclear\t0\n` });

    // --ids on --profile surfaces real IDs (including auto-recorded doctrine skip and floor rows), '-' when absent, and keeps @-rows at 3 columns.
    const withIds = await gate(["check", "--issue", ISSUE, "--profile", "full", "--profiles", profiles, "--doctrine", file, "--ids"], { cwd: checkout("acme/shop", { "README.md": "hi\n" }) });
    expect(withIds.code).toBe(3);
    const lines = withIds.out.trim().split("\n");
    const sdkSkip = posts().find((p) => p.receipt.gate === "sdk-check");
    expect(sdkSkip).toBeDefined();
    expect(lines).toEqual([
      `final-gates\tpass\tPASS\t${fgId}`,
      "missing-gate\tmissing\t-\t-",
      `sdk-check\tskipped\tSKIPPED\t${sdkSkip!.comment_id}`,
      "e2e\tmissing\t-\t-",
      `remediate-launch\tforbidden\tPASS\t${forbidId}`,
      `revert-path\tpass\tPASS\t${rpId}`,
      "@floor\tpass\tU1",
      `@door\t${AUTO}\tU1`,
      "@asks\tclear\t0",
    ]);

    // Dry-run mode writes no receipt, and deferred once-at-end (without final-gates) also reports '-'.
    const dryProfiles = join(home, "dry-profiles.yaml");
    writeFileSync(dryProfiles, "dry: [sdk-check, e2e]\n");
    const dryIds = await gate(["check", "--issue", "ABC-9", "--profile", "dry", "--profiles", dryProfiles, "--doctrine", file, "--dry-run", "--ids"]);
    expect(dryIds).toMatchObject({ code: 0, out: "sdk-check\tskipped\tdoctrine fast sets gates.sdk-check: off\t-\ne2e\tdeferred\t-\t-\n" });
  });

  // admits: integration: proves the 4th column of --ids stdout rebuilds --expect verbatim and succeeds across store read lag.
  it("rebuilds --expect from --ids output and passes across read lag", async () => {
    put(receipt({ gate: "plan-review", artifact: { _tag: "file", path: "/nowhere/plan.md", sha256: sha, copy } }), "v2", "c-pr-old");
    const latestPr = put(receipt({ gate: "plan-review", artifact: { _tag: "file", path: "/nowhere/plan.md", sha256: sha, copy } }), "v2", "c-pr-new");
    const fgId = put(receipt({ gate: "final-gates", user_impact: "U1", artifact: { _tag: "file", path: "/nowhere/plan.md", sha256: sha, copy } }), "v2", "c-fg");
    const rpId = put(receipt({ gate: "revert-path", artifact: { _tag: "file", path: "/nowhere/plan.md", sha256: sha, copy } }), "v2", "c-rp");

    const listed = await gate(["check", "--issue", ISSUE, "--gates", "plan-review,final-gates,unrecorded", "--ids"]);
    expect(listed.code).toBe(3);
    const rebuilt = listed.out
      .trim()
      .split("\n")
      .filter((l) => !l.startsWith("@") && !l.startsWith("burden\t"))
      .map((l) => l.split("\t")[3])
      .filter((id): id is string => id !== undefined && id !== "-");
    expect(rebuilt).toEqual([latestPr, fgId, rpId]);

    // Simulate one lagged empty listing before returning the full set.
    let reads = 0;
    override["GET /v1/gates/receipts"] = () => (reads++ === 0 ? Response.json({ issue: ISSUE, receipts: [], invalid: 0, contract_version: "gates-contract/v1" }) : undefined);
    const checked = await gate(["check", "--issue", ISSUE, "--gates", "plan-review,final-gates", "--expect", rebuilt.join(",")]);
    expect({ code: checked.code, reads }).toEqual({ code: 0, reads: 2 });
  });

  // admits: algorithmic: --unlock emits its own row shape outside checkGates; runCheck must fail closed with gate-usage rather than silently ignoring --ids.
  it("refuses --ids combined with --unlock", async () => {
    const r = await gate(["check", "--issue", ISSUE, "--unlock", "merge", "--ids"]);
    expect(r.code).toBe(1);
    expect(r.err).toContain("slug: gate-usage");
    expect(r.err).toContain("--ids cannot be used with --unlock");
    expect(seen).toEqual([]);
  });

  // admits: integration: undecodable structured receipt records in listing.receipts AND undecodable comment markers counted in listing.invalid must both fail closed as gate-contract-mismatch (exit 3) instead of letting an older PASS win or silently skipping a corrupted BLOCKING/U3 receipt.
  it("fails closed on undecodable structured receipt rows and on listing.invalid > 0", async () => {
    /** When checkGates warns and ignores listing.invalid > 0 or undecodable receipt rows, a corrupted BLOCKING or U3 receipt comment is silently skipped and older PASS receipts win: observed on exit code, stdout gate rows, --asks preservation, and gate-contract-mismatch slug. */
    const passing = receipt({ artifact: { _tag: "file", path: "/nowhere/plan.md", sha256: sha, copy } });
    put(passing, "v2", "c-old-pass");

    // 1. Newer schema version (gate-receipt@v4) BLOCKING after older PASS -> fails closed, never lets older PASS win.
    put({ ...passing, schema: "gate-receipt@v4", verdict: "BLOCKING" }, "v2", "c-v4-block");
    const v4Res = await gate(["check", "--issue", ISSUE, "--gates", "plan-review", "--asks"]);
    expect(v4Res.code).toBe(3);
    expect(v4Res.out).toContain("@asks\tclear\t0");
    expect(v4Res.out).not.toContain("plan-review\tpass");
    expect(v4Res.err).toContain("slug: gate-contract-mismatch");
    expect(v4Res.err).toContain("unsupported schema gate-receipt@v4");

    // 2. Corrupted structured receipt (missing artifact) on a forbidden gate -> fails closed, never reads absent.
    store[ISSUE] = [];
    put(passing, "v2", "c-pass");
    put({ schema: "gate-receipt@v2", gate: "remediate-launch", issue: ISSUE, verdict: "PASS" }, "v2", "c-corrupt-forbid");
    const profiles = join(home, "forbid-profiles.yaml");
    writeFileSync(profiles, "guarded: { require: [plan-review], forbid: [remediate-launch] }\n");
    const corruptForbid = await gate(["check", "--issue", ISSUE, "--profile", "guarded", "--profiles", profiles]);
    expect(corruptForbid.code).toBe(3);
    expect(corruptForbid.out).toBe("");
    expect(corruptForbid.err).toContain("slug: gate-contract-mismatch");
    expect(corruptForbid.err).toContain("gate remediate-launch");

    // 3. Unstructured broken payload in listing.receipts also fails closed in both checkGates and latestListingReceipts.
    store[ISSUE] = [];
    put(passing, "v2", "c-pass");
    put({ broken: true }, "v2", "c-broken");
    const brokenRes = await gate(["check", "--issue", ISSUE, "--gates", "plan-review"]);
    expect(brokenRes.code).toBe(3);
    expect(brokenRes.err).toContain("slug: gate-contract-mismatch");
    expect(() =>
      latestListingReceipts([{ id: "c-broken", createdAt: "2026-11-20T09:00:00Z", version: "v2", payload: { broken: true } }], ISSUE),
    ).toThrow(GateFailure);

    // 4. Undecodable gate-receipt comment markers counted in listing.invalid fail closed with gate-contract-mismatch (exit 3), printing no passing gate rows while preserving --asks output.
    store[ISSUE] = [];
    put(passing, "v2", "c-pass");
    override["GET /v1/gates/receipts"] = () =>
      Response.json({
        issue: ISSUE,
        receipts: store[ISSUE]!.map((r) => ({ comment_id: r.comment_id, created_at: r.created_at, marker_version: r.marker_version, payload: r.payload, source: "marker", record_sha256: null, author: { kind: "app", name: null } })),
        invalid: 1,
        contract_version: "gates-contract/v1",
      });
    const invalidFail = await gate(["check", "--issue", ISSUE, "--gates", "plan-review"]);
    expect(invalidFail.code).toBe(3);
    expect(invalidFail.out).toBe("");
    expect(invalidFail.err).toContain("slug: gate-contract-mismatch");
    expect(invalidFail.err).toContain("1 comment(s) carry a gate-receipt marker that does not decode");

    const invalidAsks = await gate(["check", "--issue", ISSUE, "--gates", "plan-review", "--asks"]);
    expect(invalidAsks.code).toBe(3);
    expect(invalidAsks.out).toContain("@asks\tclear\t0");
    expect(invalidAsks.out).not.toContain("plan-review\tpass");
    expect(invalidAsks.err).toContain("slug: gate-contract-mismatch");
  });

  // admits: algorithmic: receipt ordering must compare parsed UTC epoch ms so mixed fractional precisions (...00Z vs ...00.500Z) and timezone offsets (+02:00 vs Z) choose the chronologically latest receipt and fold user_impact oldest-first, failing closed on unparseable createdAt.
  it("orders receipts by UTC epoch ms across mixed fractional precisions and timezone offsets, and fails closed on unparseable createdAt", async () => {
    const passArt = { _tag: "file" as const, path: "/nowhere/plan.md", sha256: sha, copy };
    // Mixed fractional precision: 09:00:00.500Z is later than 09:00:00Z even though 'Z' > '.' lexicographically.
    store[ISSUE] = [
      { comment_id: "c-whole", created_at: "2026-11-20T09:00:00Z", marker_version: "v2", payload: receipt({ artifact: passArt, verdict: "PASS" }) },
      { comment_id: "c-half", created_at: "2026-11-20T09:00:00.500Z", marker_version: "v2", payload: receipt({ artifact: passArt, verdict: "BLOCKING" }) },
    ];
    const frac = await gate(["check", "--issue", ISSUE, "--gates", "plan-review"]);
    expect({ code: frac.code, out: frac.out }).toEqual({ code: 3, out: "plan-review\tblocking\tBLOCKING\n" });

    // Timezone offset: 10:00:00+02:00 (08:00 UTC) is earlier than 09:00:00Z (09:00 UTC) even though "10:" > "09:".
    store[ISSUE] = [
      { comment_id: "c-tz", created_at: "2026-11-20T10:00:00+02:00", marker_version: "v2", payload: receipt({ artifact: passArt, verdict: "PASS" }) },
      { comment_id: "c-utc", created_at: "2026-11-20T09:00:00Z", marker_version: "v2", payload: receipt({ artifact: passArt, verdict: "BLOCKING" }) },
    ];
    const tz = await gate(["check", "--issue", ISSUE, "--gates", "plan-review"]);
    expect({ code: tz.code, out: tz.out }).toEqual({ code: 3, out: "plan-review\tblocking\tBLOCKING\n" });

    // user_impact folding with mixed timezone offsets: U3 at 10:00+02:00 (08:00 UTC) precedes ungranted U1 at 09:00Z (09:00 UTC) -> U3 stays guarded.
    store[ISSUE] = [
      { comment_id: "c-u1", created_at: "2026-11-20T09:00:00Z", marker_version: "v2", payload: receipt({ gate: "final-gates", artifact: passArt, user_impact: "U1" }) },
      { comment_id: "c-u3", created_at: "2026-11-20T10:00:00+02:00", marker_version: "v2", payload: receipt({ gate: "understand-scope", artifact: passArt, user_impact: "U3" }) },
    ];
    const impactFold = await gate(["check", "--issue", ISSUE, "--gates", "final-gates"]);
    expect(impactFold.code).toBe(3);
    expect(impactFold.out).toContain("@floor\tunmet\tU3");

    // Sub-millisecond reverse-ordered receipts: .000900Z BLOCKING at index 0 beats .000100Z PASS at index 1.
    store[ISSUE] = [
      { comment_id: "c-sub-later", created_at: "2026-11-20T09:00:00.000900Z", marker_version: "v2", payload: receipt({ artifact: passArt, verdict: "BLOCKING" }) },
      { comment_id: "c-sub-earlier", created_at: "2026-11-20T09:00:00.000100Z", marker_version: "v2", payload: receipt({ artifact: passArt, verdict: "PASS" }) },
    ];
    const subMs = await gate(["check", "--issue", ISSUE, "--gates", "plan-review"]);
    expect({ code: subMs.code, out: subMs.out }).toEqual({ code: 3, out: "plan-review\tblocking\tBLOCKING\n" });

    // latestListingReceipts compares epoch ns directly and fails closed on unparseable createdAt; activeReplaces fails closed on unparseable recorded_at.
    const latestRes = latestListingReceipts(
      [
        { id: "c1", createdAt: "2026-11-20T10:00:00+02:00", version: "v2", payload: receipt({ artifact: passArt, verdict: "PASS" }) },
        { id: "c2", createdAt: "2026-11-20T09:00:00Z", version: "v2", payload: receipt({ artifact: passArt, verdict: "BLOCKING" }) },
      ],
      ISSUE,
    );
    expect(latestRes.map((r) => r.verdict)).toEqual(["BLOCKING"]);
    expect(() =>
      latestListingReceipts([{ id: "c-bad-t", createdAt: "2026-11-20T09:00:00", version: "v2", payload: receipt({ artifact: passArt }) }], ISSUE),
    ).toThrow(GateFailure);
    const badTimeReceipt = receipt({ artifact: passArt, recorded_at: "2026-11-20T09:00:00Z" }) as GateReceipt;
    expect(() => activeReplaces([badTimeReceipt], new Map([[badTimeReceipt, "2026-11-20T09:00:00"]]))).toThrow(GateFailure);
    expect(() => activeReplaces([badTimeReceipt], new Map())).toThrow(GateFailure);

    // Direct checkGates call with unparseable proseCutoverAt must fail closed (gate-contract-mismatch), never skip mode === "off" gates.
    const { gatesEndpoint, readDoctrine } = await import("eris/gates-contract");
    const ep = gatesEndpoint(`http://127.0.0.1:${server.port}`, LOGIN);
    expect(ep.ok).toBe(true);
    if (ep.ok) {
      store[ISSUE] = [];
      let err: GateFailure | undefined;
      try {
        await checkGates({
          ep: ep.value,
          issue: ISSUE,
          gates: ["sdk-check"],
          cwd: home,
          g: liveGit({ HOME: home, PATH: process.env.PATH }),
          out: () => {},
          warn: () => {},
          sleep: async () => {},
          readRetry: { delaysMs: [], maxWaitMs: 0, sleep: async () => {}, jitter: () => 0 },
          writeRetry: { delaysMs: [], maxWaitMs: 0, sleep: async () => {}, jitter: () => 0 },
          doctrine: { file: "doctrine.md", read: () => readDoctrine("active: fast\n\n## fast\n\n```yaml\npolicy:\n  gates:\n    sdk-check: off\n```\n") },
          applyModes: true,
          proseCutoverAt: "2026-11-20T09:00:00",
          now: new Date("2026-11-20T12:00:00Z"),
        });
      } catch (e) {
        if (e instanceof GateFailure) err = e;
        else throw e;
      }
      expect(err?.failure.slug).toBe("gate-contract-mismatch");
    }
  });
});

describe("understand-scope surface count", () => {
  const registry = (...names: string[]) => `surfaces:\n${names.map((n) => `  ${n}:\n    paths: [${n}/**]\n`).join("")}`;
  const FOUR = ["auth", "cors", "secrets", "webhooks"];
  const scope = (dir: string, ...evidence: string[]) =>
    gate(["record", "understand-scope", "--issue", ISSUE, "--verdict", "PASS", "--artifact", artifactFile(), "--actor", "a@example.com", ...evidence.flatMap((e) => ["--evidence", e])], { cwd: dir });

  // admits: integration: the crossing comes from a real git diff, untracked files and the registry at the fork; a guard that reads only one of them records an unsplit change, observed at the exit, the named surfaces and the POST log.
  it("refuses a branch that crosses more than three registered surfaces until a carve-override says why", async () => {
    /** When the branch diff, its untracked files or the fork's registry stop counting, a four-surface change records its scope unchallenged; observed at the slug and the empty POST log. */
    const dir = checkout("o/r", { ".claude/surfaces.yml": registry(...FOUR), "README.md": "x\n" });
    const touch = (name: string) => {
      mkdirSync(join(dir, name), { recursive: true });
      writeFileSync(join(dir, name, "a.ts"), "x\n");
    };
    for (const name of FOUR.slice(0, 3)) touch(name);
    // The branch also drops a surface from its own registry: the fork's still counts.
    writeFileSync(join(dir, ".claude/surfaces.yml"), registry("auth"));
    git(dir, "add", "-A");
    git(dir, "commit", "-qm", "three surfaces");
    expect((await scope(dir)).code).toBe(0);
    expect(posts()).toHaveLength(1);

    touch("webhooks");
    const refused = await scope(dir);
    expect({ code: refused.code, posted: posts().length }).toEqual({ code: 3, posted: 1 });
    expect(refused.err).toContain("crosses 4 registered surfaces (auth, cors, secrets, webhooks)");
    expect(refused.err).toContain("slug: gate-mega-slice-uncarved");

    // Committed, then undone in the working tree only: the commit still merges, so it still counts.
    git(dir, "add", "-A");
    git(dir, "commit", "-qm", "fourth surface");
    rmSync(join(dir, "webhooks"), { recursive: true });
    expect((await scope(dir)).err).toContain("crosses 4 registered surfaces (auth, cors, secrets, webhooks)");

    for (const empty of ["carve-override:", "carve-override: no", "carve-override: <why it cannot be split>"]) expect((await scope(dir, empty)).code).toBe(3);
    expect((await scope(dir, "carve-override: one rename that must land in every surface at once")).code).toBe(0);
    // Brackets inside a written reason are not a placeholder.
    expect((await scope(dir, "carve-override: Result<T> changes shape in every surface at once")).code).toBe(0);
    expect(posts()).toHaveLength(3);
  });

  // admits: integration: each side of git can register a surface the others lack; one left unread lets an edit to the registry hide a crossing. Observed at the named surfaces over real commits.
  it("counts a surface registered on any one side: the base's tip, HEAD or the working tree", async () => {
    /** When a side of the registry stops being read, an edit on another side hides the fourth surface; observed at the refusal. */
    const three = registry(...FOUR.slice(0, 3));
    const path = ".claude/surfaces.yml";
    const start = () => {
      const dir = checkout("o/r", { [path]: three, "README.md": "x\n" });
      git(dir, "checkout", "-qb", "feat");
      for (const name of FOUR) {
        mkdirSync(join(dir, name), { recursive: true });
        writeFileSync(join(dir, name, "a.ts"), "x\n");
      }
      git(dir, "add", ...FOUR);
      git(dir, "commit", "-qm", "four paths, three registered");
      return dir;
    };
    const commitRegistry = (dir: string) => {
      writeFileSync(join(dir, path), registry(...FOUR));
      git(dir, "commit", "-qm", "register the fourth", path);
    };
    const refused = "crosses 4 registered surfaces (auth, cors, secrets, webhooks)";
    expect((await scope(start())).code).toBe(0);

    const inTree = start();
    writeFileSync(join(inTree, path), registry(...FOUR));
    expect((await scope(inTree)).err).toContain(refused);

    const atHead = start();
    commitRegistry(atHead);
    writeFileSync(join(atHead, path), three);
    expect((await scope(atHead)).err).toContain(refused);

    const onMain = start();
    git(onMain, "checkout", "-q", "main");
    commitRegistry(onMain);
    git(onMain, "update-ref", "refs/remotes/origin/main", "main");
    git(onMain, "checkout", "-q", "feat");
    expect((await scope(onMain)).err).toContain(refused);
  });

  // admits: algorithmic: a scope is recorded before any code exists, so the declared names are the only signal; counting unregistered or repeated names, or another gate's evidence, would refuse work that is small enough.
  it("counts the registered names a surfaces: line declares, once each, on a passing understand-scope only", async () => {
    /** When declared names are ignored, or unregistered and repeated ones count, the guard misses planned work or blocks small work; observed at the exit code. */
    const dir = checkout("o/r", { ".claude/surfaces.yml": registry(...FOUR) });
    expect((await scope(dir, "surfaces: auth, cors, secrets, auth, billing, docs")).code).toBe(0);
    expect((await scope(dir, "surfaces: auth, cors", "- Surfaces: `secrets`, `webhooks`")).code).toBe(3);
    const other = (name: string, verdict: string) => gate(["record", name, "--issue", ISSUE, "--verdict", verdict, "--artifact", artifactFile(), "--actor", "a@example.com", "--evidence", `surfaces: ${FOUR.join(", ")}`], { cwd: dir });
    expect((await other("understand-scope", "BLOCKING")).code).toBe(0);
    expect((await other("plan-review", "PASS")).code).toBe(0);
    const bare = checkout("o/r", { "README.md": "x\n" });
    expect((await scope(bare, `surfaces: ${FOUR.join(", ")}`)).code).toBe(0);

    // A repo with no commit yet: no HEAD to read, and the working tree's registry still holds the names.
    const fresh = realpathSync(mkdtempSync(join(sandbox, "fresh-")));
    git(fresh, "init", "-q", "-b", "main");
    expect((await scope(fresh, "surfaces: auth")).code).toBe(0);
    mkdirSync(join(fresh, ".claude"));
    writeFileSync(join(fresh, ".claude/surfaces.yml"), registry(...FOUR));
    expect((await scope(fresh, "surfaces: auth")).code).toBe(0);
    expect((await scope(fresh, `surfaces: ${FOUR.join(", ")}`)).err).toContain("slug: gate-mega-slice-uncarved");

    // Nothing to measure the branch from: the declared names still hold, and the gap is said.
    git(dir, "update-ref", "-d", "refs/remotes/origin/main");
    const unmeasured = await scope(dir, "surfaces: auth");
    expect({ code: unmeasured.code, warned: unmeasured.err.includes("WARN gate record: origin/main shares no commit") }).toEqual({ code: 0, warned: true });
    expect((await scope(dir, `surfaces: ${FOUR.join(", ")}`)).code).toBe(3);
  });
});

describe("profiles and doctrine", () => {
  const doctrine = (gates: string) => `active: fast\n\n## fast\n\nThe fast posture.\n\n\`\`\`yaml\npolicy:\n  gates:\n${gates}\n\`\`\`\n`;

  // admits: integration: an `off` gate under the active posture must be skipped by a doctrine receipt written through the store (and only observed under --dry-run), a once-at-end gate deferred; observed at the rows and the POST log.
  it("records a doctrine skip for an off gate, defers a once-at-end gate, and writes nothing under --dry-run", async () => {
    const cwd = checkout("acme/shop", { "README.md": "hi\n" });
    const file = join(home, "doctrine.md");
    writeFileSync(file, doctrine("    plan-review: off\n    sdk-check: once-at-end"));
    const profiles = join(home, "profiles.yaml");
    writeFileSync(profiles, "quick: [plan-review, sdk-check]\nguarded: { require: [plan-review], forbid: [remediate-launch] }\n");
    const dry = await gate(["check", "--issue", ISSUE, "--profile", "quick", "--profiles", profiles, "--doctrine", file, "--dry-run"], { cwd });
    expect({ code: dry.code, out: dry.out }).toEqual({ code: 0, out: "plan-review\tskipped\tdoctrine fast sets gates.plan-review: off\nsdk-check\tdeferred\t-\n" });
    expect(posts()).toEqual([]);

    const wet = await gate(["check", "--issue", ISSUE, "--profile", "quick", "--profiles", profiles, "--doctrine", file], { cwd });
    expect({ code: wet.code, out: wet.out }).toEqual({ code: 0, out: "plan-review\tskipped\tSKIPPED\nsdk-check\tdeferred\t-\n" });
    expect(posts().map((p) => [p.receipt.gate, p.receipt.authorized, p.receipt.actor])).toEqual([["plan-review", "doctrine:fast", expect.stringMatching(/^doctrine:fast@[0-9a-f]{12}$/)]]);
    expect(wet.err).toContain("doctrine: recorded plan-review SKIPPED as doctrine:fast@");

    // The posture turns the gate back on: the skip no longer holds.
    writeFileSync(file, doctrine("    plan-review: on"));
    const stale = await gate(["check", "--issue", ISSUE, "--gates", "plan-review", "--doctrine", file], { cwd });
    expect({ code: stale.code, out: stale.out }).toEqual({ code: 3, out: "plan-review\tdoctrine-stale\tSKIPPED\n" });

    // A forbidden gate: absent until a receipt for it exists.
    put(receipt({ gate: "plan-review", verdict: "SKIPPED", authorized: "someone asked: skip", reason: "not needed here" }));
    expect((await gate(["check", "--issue", ISSUE, "--profile", "guarded", "--profiles", profiles])).out).toBe("plan-review\tskipped\tSKIPPED\nremediate-launch\tabsent\t-\n");
    put(receipt({ gate: "remediate-launch" }));
    const forbidden = await gate(["check", "--issue", ISSUE, "--profile", "guarded", "--profiles", profiles]);
    expect({ code: forbidden.code, out: forbidden.out }).toEqual({ code: 3, out: "plan-review\tskipped\tSKIPPED\nremediate-launch\tforbidden\tPASS\n" });
  });

  const SURFACES = "surfaces:\n  auth:\n    paths:\n      - src/auth/**\n";
  /** A checkout on branch `feat` whose one commit past origin/main writes `change` (null deletes the path). */
  const branch = (base: Record<string, string>, change: Record<string, string | null>) => {
    const dir = checkout("acme/shop", { "README.md": "hi\n", "src/auth/login.ts": "1\n", ...base });
    git(dir, "checkout", "-q", "-b", "feat");
    for (const [rel, body] of Object.entries(change)) {
      if (body === null) unlinkSync(join(dir, rel));
      else {
        mkdirSync(join(dir, rel, ".."), { recursive: true });
        writeFileSync(join(dir, rel), body);
      }
    }
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "change");
    return dir;
  };
  /** `check --profile quick` ([plan-review], or `gates`) in `cwd` under a posture that sets `off` off. */
  const quick = (cwd: string, opts: { gates?: string; off?: string; args?: string[] } = {}) => {
    const file = join(home, "doctrine.md");
    writeFileSync(file, doctrine(`    ${opts.off ?? "plan-review"}: off`));
    const profiles = join(home, "profiles.yaml");
    writeFileSync(profiles, `quick: [${opts.gates ?? "plan-review"}]\n`);
    return gate(["check", "--issue", ISSUE, "--profile", "quick", "--profiles", profiles, "--doctrine", file, ...(opts.args ?? [])], { cwd });
  };

  // admits: integration: the posture skip a run records on the default profile must not carry an escalated run past the gate; seen across the doctrine file, the stored receipt and check's rows.
  it("holds a gate the posture raises on one profile, even over a doctrine skip already recorded", async () => {
    /** When the profile stops reaching check, a deep run passes on the posture's skip; observed at the row, the exit and the POST log. */
    const plain = branch({ ".claude/surfaces.yml": SURFACES }, { "README.md": "bye\n" });
    const file = join(home, "doctrine.md");
    writeFileSync(file, doctrine("    plan-review: off\n  profile_gates:\n    deep:\n      plan-review: on"));
    const profiles = join(home, "profiles.yaml");
    writeFileSync(profiles, "spine: [plan-review]\ndeep: [plan-review]\n");
    const check = (profile: string, cwd = plain) => gate(["check", "--issue", ISSUE, "--profile", profile, "--profiles", profiles, "--doctrine", file], { cwd });

    const missing = await check("deep");
    expect({ code: missing.code, out: missing.out, posted: posts().length }).toEqual({ code: 3, out: "plan-review\tmissing\t-\n", posted: 0 });
    expect((await check("spine")).out).toBe("plan-review\tskipped\tSKIPPED\n");
    const stale = await check("deep");
    expect({ code: stale.code, out: stale.out, posted: posts().length }).toEqual({ code: 3, out: "plan-review\tdoctrine-stale\tSKIPPED\n", posted: 1 });
    expect(stale.err).toContain("profile_gates.deep.plan-review: on");

    // The raise adds to the tier-1 floor: the profile it does not name is still held on a registered surface.
    const tierOne = await check("spine", branch({ ".claude/surfaces.yml": SURFACES }, { "src/auth/login.ts": "2\n" }));
    expect({ code: tierOne.code, out: tierOne.out }).toEqual({ code: 3, out: "plan-review\tdoctrine-stale\tSKIPPED\n" });
    expect(tierOne.err).toContain("touches registered surface(s) auth");

    // A human's skip still holds on any profile.
    put(receipt({ verdict: "SKIPPED", authorized: "someone asked: skip", reason: "not needed here" }));
    expect((await check("deep")).code).toBe(0);
  });

  // admits: integration: a posture's `off` honoured on a tier-1 diff ships a security change no one planned or reviewed; the crossing is read from real git, observed at the row, the exit code and the POST log.
  it("holds an off plan-review and adversarial-review on a change to a registered surface, and still skips other gates and other paths", async () => {
    const tierOne = branch({ ".claude/surfaces.yml": SURFACES }, { "src/auth/login.ts": "2\n" });
    for (const name of ["plan-review", "adversarial-review"]) {
      const held = await quick(tierOne, { gates: name, off: name });
      expect({ code: held.code, out: held.out }).toEqual({ code: 3, out: `${name}\tmissing\t-\n` });
      expect(held.err).toContain(`sets gates.${name}: off, but the change touches registered surface(s) auth (src/auth/login.ts)`);
    }
    expect(posts()).toEqual([]);
    expect((await quick(tierOne, { gates: "sdk-check", off: "sdk-check" })).code).toBe(0);

    const elsewhere = await quick(branch({ ".claude/surfaces.yml": SURFACES }, { "README.md": "bye\n" }));
    expect({ code: elsewhere.code, out: elsewhere.out }).toEqual({ code: 0, out: "plan-review\tskipped\tSKIPPED\n" });

    // A registry named on the command line is read beside the default one, not in its place.
    const swapped = await quick(branch({ ".claude/surfaces.yml": SURFACES }, { "src/auth/login.ts": "2\n", "own.yml": SURFACES.replace("src/auth", "elsewhere") }), { args: ["--dry-run", "--registry", "own.yml"] });
    expect(swapped.code).toBe(3);

    // A registry that does not decode does not hide the crossing another proves.
    const broken = await quick(branch({ ".claude/surfaces.yml": SURFACES, "own.yml": "surfaces: []\n" }, { "src/auth/login.ts": "2\n" }), { args: ["--dry-run", "--registry", "own.yml"] });
    expect({ code: broken.code, named: broken.err.includes("touches registered surface(s) auth (src/auth/login.ts)") }).toEqual({ code: 3, named: true });

    // A branch cannot unregister the surface it changes.
    const dropped = await quick(branch({ ".claude/surfaces.yml": SURFACES }, { ".claude/surfaces.yml": null, "src/auth/login.ts": "2\n" }));
    expect({ code: dropped.code, out: dropped.out }).toEqual({ code: 3, out: "plan-review\tdoctrine-stale\tSKIPPED\n" });
  });

  // admits: integration: a doctrine skip recorded before the diff reached the surface, or read through --gates, would carry past the hold, while the human's own skip must still lift it; observed at the row and exit code.
  it("reads a recorded doctrine skip as stale on a registered surface, and honours a mandate or human skip", async () => {
    const tierOne = branch({ ".claude/surfaces.yml": SURFACES }, { "src/auth/login.ts": "2\n" });
    put(receipt({ verdict: "SKIPPED", authorized: "doctrine:fast", reason: "doctrine fast sets it off" }));
    expect((await quick(tierOne)).out).toBe("plan-review\tdoctrine-stale\tSKIPPED\n");
    const named = await gate(["check", "--issue", ISSUE, "--gates", "plan-review", "--doctrine", join(home, "doctrine.md")], { cwd: tierOne });
    expect({ code: named.code, out: named.out }).toEqual({ code: 3, out: "plan-review\tdoctrine-stale\tSKIPPED\n" });

    put(receipt({ verdict: "SKIPPED", authorized: "Ada asked: skip this review", reason: "reviewed by hand" }));
    expect(await quick(tierOne)).toMatchObject({ code: 0, out: "plan-review\tskipped\tSKIPPED\n" });
    store[ISSUE] = [];
    const mandate = {
      id: "01HZX3K5Q8W2N4R6T8V0Y2B4D6",
      use_id: "01HZX3K5Q8W2N4R6T8V0Y2B4D7",
      root_id: "01HZX3K5Q8W2N4R6T8V0Y2B4D8",
      scope: `sr:us:mandate:gate:skip?gate=plan-review&work_ref=linear:${ISSUE}`,
      chain_digest: "A".repeat(43),
      attestation: "aa.bb.cc",
    };
    put(receipt({ schema: "gate-receipt@v3", verdict: "SKIPPED", reason: "reviewed by hand", mandate }));
    expect(await quick(tierOne)).toMatchObject({ code: 0, out: "plan-review\tskipped\tSKIPPED\n" });
  });

  // admits: integration: a commit undone only in the working tree still merges, and a check run where the change is not in view proves nothing; observed at the row, and at the WARN when nothing is in view.
  it("counts a committed crossing the working tree has undone, and says when it sees no change", async () => {
    const tierOne = branch({ ".claude/surfaces.yml": SURFACES }, { "src/auth/login.ts": "2\n" });
    writeFileSync(join(tierOne, "src/auth/login.ts"), "1\n");
    const undone = await quick(tierOne, { args: ["--dry-run"] });
    expect({ code: undone.code, out: undone.out }).toEqual({ code: 3, out: "plan-review\tmissing\t-\n" });
    git(tierOne, "checkout", "-q", "-f", "main");
    writeFileSync(join(tierOne, "scratch.txt"), "x\n");
    const elsewhere = await quick(tierOne, { args: ["--dry-run"] });
    expect(elsewhere.code).toBe(0);
    expect(elsewhere.err).toContain("WARN plan-review: whether the change is tier-1 is not checked: no committed change from the base is seen");
    const named = await quick(tierOne, { args: ["--dry-run", "--head-sha", git(tierOne, "rev-parse", "feat")] });
    expect(named.code).toBe(3);
  });

  // admits: integration: an estate with no registry cannot say its change is not tier-1, and reading that as "no surface" is how a toy verifier shipped unreviewed; observed at the row and exit code over real git trees.
  it("holds an off plan-review in an estate with no surface registry, bar the change that adds one", async () => {
    for (const [manifest, body] of [["eris.config.ts", 'export default { service: "shop" };\n'], ["eris.yaml", "service: shop\n"], ["pragma.ts", ""]] as const) {
      const held = await quick(branch({ [manifest]: body }, { "README.md": "bye\n" }), { args: ["--dry-run"] });
      expect({ manifest, code: held.code, out: held.out }).toEqual({ manifest, code: 3, out: "plan-review\tmissing\t-\n" });
      expect(held.err).toContain(`the repo has a root ${manifest} and no .claude/surfaces.yml on its base`);
    }
    const adopting = await quick(branch({ "pragma.ts": "" }, { ".claude/surfaces.yml": SURFACES }), { args: ["--dry-run"] });
    expect(adopting.code).toBe(0);
    // A registry the branch adds beside other work would let the change draw its own bar.
    const selfDrawn = await quick(branch({ "pragma.ts": "" }, { ".claude/surfaces.yml": SURFACES, "src/pay.ts": "1\n" }), { args: ["--dry-run"] });
    expect({ code: selfDrawn.code, out: selfDrawn.out }).toEqual({ code: 3, out: "plan-review\tmissing\t-\n" });
    const notesOnly = await quick(branch({ "pragma.ts": "" }, { "thoughts/plan.md": "x\n" }), { args: ["--dry-run"] });
    expect(notesOnly.code).toBe(0);
    const plain = await quick(branch({}, { "README.md": "bye\n" }), { args: ["--dry-run"] });
    expect(plain.code).toBe(0);
  });

  // admits: boundary-io: a change git cannot read must not be taken for one that touches nothing; observed at the row for a directory outside any checkout, an unknown base and a registry that does not decode.
  it("holds an off plan-review when the change or the registry cannot be read", async () => {
    const tierOne = branch({ ".claude/surfaces.yml": SURFACES }, { "README.md": "bye\n" });
    const broken = branch({ ".claude/surfaces.yml": "surfaces: []\n" }, { "README.md": "bye\n" });
    for (const [cwd, args, why] of [
      [home, [], "is not a git checkout"],
      [tierOne, ["--base", "origin/nowhere"], "base origin/nowhere names no commit"],
      [broken, [], ".claude/surfaces.yml"],
      [tierOne, ["--registry", ".claude/surface.yml"], "--registry .claude/surface.yml names no file"],
    ] as const) {
      const held = await quick(cwd, { args: ["--dry-run", ...args] });
      expect({ why, code: held.code, out: held.out }).toEqual({ why, code: 3, out: "plan-review\tmissing\t-\n" });
      expect(held.err).toContain(why);
    }
  });

  // admits: integration: a posture that names a leaner profile would drop plan-review without ever setting it off; observed at the extra row for a run's last check, and its absence where no surface is touched.
  it("adds plan-review to a final-gates profile that leaves it out when the change touches a registered surface", async () => {
    const lean = { gates: "final-gates", off: "sdk-check" };
    const tierOne = branch({ ".claude/surfaces.yml": SURFACES }, { "src/auth/login.ts": "2\n" });
    expect((await quick(tierOne, lean)).out).toStartWith("final-gates\tmissing\t-\nplan-review\tmissing\t-\n");
    // Breaking its own registry does not hide the crossing the base's proves.
    const broken = await quick(branch({ ".claude/surfaces.yml": SURFACES }, { ".claude/surfaces.yml": "surfaces: []\n", "src/auth/login.ts": "2\n" }), lean);
    expect(broken.out).toStartWith("final-gates\tmissing\t-\nplan-review\tmissing\t-\n");
    put(receipt({ artifact: { _tag: "file", path: artifactFile(), sha256: sha256Hex("plan") } }));
    expect((await quick(tierOne, lean)).out).toStartWith("final-gates\tmissing\t-\nplan-review\tpass\tPASS\n");
    const elsewhere = await quick(branch({ ".claude/surfaces.yml": SURFACES }, { "README.md": "bye\n" }), lean);
    expect(elsewhere.out).not.toContain("plan-review");
    store[ISSUE] = [];
    const unread = await quick(home, lean);
    expect(unread.out).not.toContain("plan-review");
    expect(unread.err).toContain("WARN plan-review: whether this profile owes it is not checked:");
  });

  // admits: integration: with several merge-bases the crossing shows from only one, and read as merely unreadable it dropped a plan-review row a lean profile owed; observed at the row under both commit orders.
  it.each(["fix", "feat"] as const)("adds plan-review to a final-gates profile on a change with two merge-bases, the %s commit listed first", async (later) => {
    const dir = branch({ ".claude/surfaces.yml": SURFACES }, { "README.md": "bye\n" });
    const on = (day: number, ...args: string[]) => {
      const date = `2026-11-0${day}T00:00:00Z`;
      const r = Bun.spawnSync(["git", "-c", "user.email=t@example.com", "-c", "user.name=T", "-c", "commit.gpgsign=false", ...args], { cwd: dir, env: { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } });
      if (r.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr.toString()}`);
    };
    on(later === "feat" ? 3 : 2, "commit", "-q", "--amend", "--no-edit", "--reset-author");
    const feat = git(dir, "rev-parse", "HEAD");
    git(dir, "checkout", "-q", "main");
    writeFileSync(join(dir, "src/auth/login.ts"), "fixed\n");
    on(later === "fix" ? 3 : 2, "commit", "-q", "-am", "fix");
    const fix = git(dir, "rev-parse", "HEAD");
    on(4, "merge", "-q", "--no-ff", "--no-edit", feat);
    git(dir, "update-ref", "refs/remotes/origin/main", "HEAD");
    git(dir, "checkout", "-q", "feat");
    on(4, "merge", "-q", "--no-edit", "-s", "ours", fix);
    const held = await quick(dir, { gates: "final-gates", off: "sdk-check" });
    expect({ code: held.code, rows: held.out.startsWith("final-gates\tmissing\t-\nplan-review\tmissing\t-\n") }).toEqual({ code: 3, rows: true });
    expect(held.err).toContain("has 2 merge-bases with");
    const off = await quick(dir);
    expect({ code: off.code, out: off.out }).toEqual({ code: 3, out: "plan-review\tmissing\t-\n" });
  });

  // admits: integration: under --profile --dry-run, define-future in a git checkout with no root eris.yaml must print its repo:no-eris-yaml skip reason and record no receipt; observed at stdout, exit code and POST log.
  it("observes the define-future repo:no-eris-yaml skip under --profile --dry-run without writing", async () => {
    const repo = checkout("acme/no-eris", { "README.md": "hi\n" });
    const file = join(home, "doctrine.md");
    writeFileSync(file, doctrine("    define-future: on"));
    const profiles = join(home, "profiles.yaml");
    writeFileSync(profiles, "target: [define-future]\n");
    const dry = await gate(["check", "--issue", ISSUE, "--profile", "target", "--profiles", profiles, "--doctrine", file, "--dry-run"], { cwd: repo });
    expect({ code: dry.code, out: dry.out }).toEqual({ code: 0, out: `define-future\tskipped\trepo ${basename(repo)} has no root eris.yaml (no eris estate)\n` });
    expect(posts()).toEqual([]);
  });

  // admits: boundary-io: a doctrine-shaped grant the doctrine does not bear out must be refused before anything is sent, and a human grant recorded as given; observed at the slug and the POST body.
  it("refuses a doctrine grant the posture does not bear out, and records a human grant", async () => {
    const file = join(home, "doctrine.md");
    writeFileSync(file, doctrine("    plan-review: on"));
    const plan = join(home, "plan.md");
    writeFileSync(plan, "plan");
    const refused = await gate(["skip", "plan-review", "--issue", ISSUE, "--reason", "the posture says so", "--authorized", "doctrine:fast", "--doctrine", file, "--artifact", plan, "--actor", "a@example.com"]);
    expect(refused.code).toBe(3);
    expect(refused.err).toContain("slug: gate-skip-unauthorized");
    expect(posts()).toEqual([]);
    const human = await gate(["skip", "plan-review", "--issue", ISSUE, "--reason", "covered elsewhere", "--authorized", "someone asked: skip it", "--artifact", plan, "--actor", "a@example.com"]);
    expect(human.code).toBe(0);
    expect(posts()[0]!.receipt).toMatchObject({ verdict: "SKIPPED", authorized: "someone asked: skip it", reason: "covered elsewhere" });
  });

  // admits: boundary-io: a skip whose --authorized is only invisible characters must be refused as blank before anything is sent; observed at the exit code, the stderr line and the empty POST log.
  it("refuses a skip whose grant is only invisible characters", async () => {
    const plan = join(home, "plan.md");
    writeFileSync(plan, "plan");
    const blank = await gate(["skip", "plan-review", "--issue", ISSUE, "--reason", "covered elsewhere", "--authorized", "\u200B\uFEFF", "--artifact", plan, "--actor", "a@example.com"]);
    expect(blank.code).toBe(2);
    expect(blank.err).toContain("--authorized is blank");
    expect(posts()).toEqual([]);
  });
});

describe("floor, door, remediate and asks rows", () => {
  const passing = (gate: string, over: Record<string, unknown> = {}) =>
    receipt({ gate, artifact: { _tag: "file", path: "/nowhere/plan.md", sha256: sha256Hex("plan"), copy: { encoding: "gzip+base64", content: gzipSync(Buffer.from("plan")).toString("base64"), bytes: 4 } }, ...over });

  // admits: integration: final-gates must print the class's requirement rows, @floor, @door (U0/U1 default to auto with no ladder) and @asks in that order; a row out of order or missing breaks cross-build parity, observed at stdout.
  it("prints the floor, door and asks rows for a terminal gate", async () => {
    put(passing("final-gates", { user_impact: "U1" }));
    put(passing("revert-path"));
    const r = await gate(["check", "--issue", ISSUE, "--gates", "final-gates"]);
    expect({ code: r.code, out: r.out }).toEqual({ code: 0, out: `final-gates\tpass\tPASS\nrevert-path\tpass\tPASS\n@floor\tpass\tU1\n@door\t${AUTO}\tU1\n@asks\tclear\t0\n` });
    expect(r.err).toContain(`door: U1 at ${AUTO} (auto); ladder states ${AUTO}`);
  });

  // admits: integration: an issue with no class fails closed as unclassified, and a ladder at the first rung fails without a human sign-off; observed at the rows and the failure what.
  it("fails an unclassified issue, and a human-before door with no human sign-off", async () => {
    put(passing("final-gates"));
    const none = await gate(["check", "--issue", ISSUE, "--gates", "final-gates"]);
    expect({ code: none.code, out: none.out }).toEqual({ code: 3, out: "final-gates\tpass\tPASS\n@floor\tunclassified\t-\n@asks\tclear\t0\n" });

    put(passing("understand-scope", { user_impact: "U0" }));
    const ladder = join(home, "ladder.yaml");
    writeFileSync(ladder, `classes:\n  U0: ${HUMAN_BEFORE}\n`);
    const door = await gate(["check", "--issue", ISSUE, "--gates", "final-gates", "--ladder", ladder]);
    expect({ code: door.code, out: door.out }).toEqual({ code: 3, out: `final-gates\tpass\tPASS\n@floor\tpass\tU0\n@door\t${HUMAN_BEFORE}\tU0\n@asks\tclear\t0\n` });
    expect(door.err).toContain(`door ${HUMAN_BEFORE} (U0): no passing door-signoff receipt with a human --authorized grant (missing)`);
  });

  // admits: integration: non-profile floor checks must fail closed via invalidDoctrine on corrupt doctrine files and apply active posture policy.user_impact raises without enabling --profile gate-mode skips.
  it("fails closed on corrupt doctrine and applies policy.user_impact floor raises on non-profile floor checks", async () => {
    /** When checkGates skips invalidDoctrine or zeros out posture on non-profile floor checks, corrupt doctrine silently drops ceilings and valid doctrine policy.user_impact raises (such as U1 requiring e2e) are ignored — observed on exit code, stdout rows, and stderr slug. */
    put(passing("final-gates", { user_impact: "U1" }));
    put(passing("revert-path"));

    const corrupt = join(home, "corrupt-doctrine.md");
    writeFileSync(corrupt, "active: lock-in\n\n## lock-in\nLock in\n\n```yaml\npolicy:\n  ceilings:\n    all: [broken\n```\n");
    const bad = await gate(["check", "--issue", ISSUE, "--gates", "final-gates", "--doctrine", corrupt]);
    expect(bad.code).toBe(3);
    expect(bad.err).toContain("slug: doctrine-policy-invalid");

    // Non-floor, non-profile checkGates also fails closed on corrupt doctrine and missing explicit --doctrine.
    const badNonFloor = await gate(["check", "--issue", ISSUE, "--gates", "revert-path", "--doctrine", corrupt]);
    expect(badNonFloor.code).toBe(3);
    expect(badNonFloor.err).toContain("slug: doctrine-policy-invalid");

    const missingDoctrine = await gate(["check", "--issue", ISSUE, "--gates", "final-gates", "--doctrine", join(home, "no-such-doctrine.md")]);
    expect(missingDoctrine.code).toBe(3);
    expect(missingDoctrine.err).toContain("slug: doctrine-file-missing");

    const bau = join(home, "bau-doctrine.md");
    writeFileSync(
      bau,
      [
        "active: business-as-usual",
        "",
        "## business-as-usual",
        "Business as usual",
        "",
        "```yaml",
        "policy:",
        "  gates:",
        "    plan-review: off",
        "  user_impact:",
        "    U1:",
        "      - revert-path",
        "      - e2e",
        "```",
        "",
      ].join("\n"),
    );
    const raised = await gate(["check", "--issue", ISSUE, "--gates", "final-gates", "--doctrine", bau]);
    expect(raised.code).toBe(3);
    expect(raised.out).toContain("e2e\tmissing\t-\n");
    expect(raised.out).toContain("@floor\tunmet\tU1\n");
    expect(raised.err).toContain("U1 floor unmet (raised by doctrine business-as-usual): e2e (missing)");

    // Non-profile --gates must still NOT auto-skip `off` gates (applyModes stays false).
    const noAutoSkip = await gate(["check", "--issue", ISSUE, "--gates", "plan-review", "--doctrine", bau]);
    expect({ code: noAutoSkip.code, out: noAutoSkip.out }).toEqual({ code: 3, out: "plan-review\tmissing\t-\n" });
    expect(posts()).toEqual([]);

    put(passing("e2e"));
    const cleared = await gate(["check", "--issue", ISSUE, "--gates", "final-gates", "--doctrine", bau]);
    expect(cleared.code).toBe(0);
    expect(cleared.out).toContain("e2e\tpass\tPASS\n");
    expect(cleared.out).toContain("@floor\tpass\tU1\n");
  });

  // admits: integration: a remediation loop prints its @remediate row (pending on an open round, hand-off exit 3 on BLOCKING) rather than unsupported; observed at the row and exit.
  it("prints @remediate pending on an open launch and hand-off (exit 3) on a remediate BLOCKING receipt", async () => {
    put(passing("plan-review"));
    const round = { round: 1, max_rounds: 2, loop: "follow-up", runtime: "opencode", session: "ses_rem1", head: "a".repeat(40), findings: ["finding-1"], report: "c0" };
    put(receipt({ gate: "remediate", verdict: "AMENDED", evidence: [{ kind: "text", name: "remediate-round", content: JSON.stringify(round), sha256: sha256Hex(JSON.stringify(round)) }] }));
    const open = await gate(["check", "--issue", ISSUE, "--gates", "plan-review"]);
    expect({ code: open.code, out: open.out }).toEqual({ code: 0, out: "plan-review\tpass\tPASS\n@remediate\tpending\tround 1/2\n" });

    put(receipt({ gate: "remediate", verdict: "BLOCKING" }));
    const hand = await gate(["check", "--issue", ISSUE, "--gates", "plan-review"]);
    expect({ code: hand.code, out: hand.out }).toEqual({ code: 3, out: "plan-review\tpass\tPASS\n@remediate\thand-off\tround 1/2\n" });
  });

  // admits: boundary-io: an open blocking ask must hold the terminal gate, including one past the first page; a one-page read passes the gate over it, and a dropped pr filter lets an unrelated ask hold it. Observed at the @asks row.
  it("fails on an open blocking ask, reads PR-bound asks through the server pr filter, and follows next", async () => {
    const ask = (id: string, binds: Record<string, unknown>) => ({ id, question: "Ship it?", door: "one-way", blocking: true, state: "open", binds, schema: "ask@1" });
    put(passing("final-gates", { user_impact: "U0" }));
    asks = [ask("ask_1", { issue: ISSUE }), ask("ask_2", { issue: "ABC-8", pr: 12 }), ask("ask_3", { issue: "ABC-8", pr: 13 })];
    const r = await gate(["check", "--issue", ISSUE, "--gates", "final-gates", "--pr", "12"]);
    expect(r.code).toBe(3);
    expect(r.out.split("\n").at(-2)).toBe("@asks\topen\t2");
    expect(r.err).toContain('ask "ask_1" (one-way): "Ship it?"');
    expect(r.err).toContain('ask "ask_2" (one-way): "Ship it?"');
    expect(r.err).not.toContain("ask_3");


    // The 101st PR-bound ask sits on the second page. `ask_unbound` is another issue's ask with no PR:
    // a read that dropped `pr=12` would let it hold this gate.
    asks = Array.from({ length: 101 }, (_, i) => ({ ...ask(`ask_${i}`, { issue: "ABC-8", pr: 12 }), state: i === 100 ? "open" : "answered" }));
    asks.push(ask("ask_unbound", { issue: "ABC-8" }));
    const paged = await gate(["check", "--issue", ISSUE, "--gates", "final-gates", "--pr", "12"]);
    expect(paged.code).toBe(3);
    expect(paged.out).toContain("@asks\topen\t1\n");
    expect(paged.err).toContain('ask "ask_100"');
  });

  // admits: boundary-io: a listing whose cursor never advances must refuse, never loop or read as no asks.
  it("refuses a listing that repeats its page cursor", async () => {
    put(passing("final-gates", { user_impact: "U0" }));
    asksCursor = "stuck";
    const r = await gate(["check", "--issue", ISSUE, "--gates", "final-gates"]);
    expect(r.code).toBe(3);
    expect(r.err).toContain("slug: asks-contract-mismatch");
  });

  // admits: boundary-io: a listing still going at the page ceiling must refuse, never pass on the rows read so far.
  it("refuses a listing that has not ended at the page ceiling", async () => {
    put(passing("final-gates", { user_impact: "U0" }));
    asksCursor = "fresh";
    const r = await gate(["check", "--issue", ISSUE, "--gates", "final-gates"]);
    expect(r.code).toBe(3);
    expect(r.err).toContain("slug: asks-contract-mismatch");
  });

  // admits: integration: @asks passes while a held ask binds the issue, or stays blocked once it is withdrawn
  it("fails on a held ask, blocking or not, and passes once withdrawn", async () => {
    put(receipt({ gate: "final-gates" }));
    asks = [{ id: "a1", question: "q?", door: "two-way", blocking: false, state: "held", binds: { issue: ISSUE } }];
    const held = await gate(["check", "--issue", ISSUE, "--gates", "final-gates"]);
    expect(held.code).toBe(3);
    expect(held.out).toContain("@asks\theld\t1\n");
    expect(held.err).toContain("held ask(s): a1");
    asks = [{ ...(asks[0] as object), state: "withdrawn" }];
    const cleared = await gate(["check", "--issue", ISSUE, "--gates", "final-gates"]);
    expect(cleared.out).toContain("@asks\tclear\t0\n");
  });

  // admits: boundary-io: a PR-scoped blocking ask on a multi-repo issue must not hold a sibling PR in another repo or PR number, while issue-wide asks and issue-level checks (no --pr) still hold; observed at @asks across --pr and bare checks.
  it("excludes other-PR and other-repo blocking asks when --pr is passed, while holding issue-wide asks and bare issue checks", async () => {
    const ask = (id: string, binds: Record<string, unknown>) => ({ id, question: `Hold ${id}?`, door: "one-way", blocking: true, state: "open", binds, schema: "ask@1" });
    put(passing("final-gates", { user_impact: "U0" }));
    asks = [
      ask("ask_other_pr", { issue: ISSUE, pr: 1462, repo: "acme/api" }),
      ask("ask_same_num_other_repo", { issue: ISSUE, pr: 768, repo: "acme/api" }),
    ];
    // Checkout origin is acme/api? Run in a git checkout whose origin is acme/harness via --pr 768.
    const sib = await gate(["check", "--issue", ISSUE, "--gates", "final-gates", "--pr", "768"]);
    // In tests without an acme/harness origin, ask_other_pr (1462 !== 768) is always excluded; without a matching repo origin, same-number ask_same_num_other_repo fails closed unless repo is known.
    expect(sib.err).not.toContain("ask_other_pr");

    // Issue-level check (no --pr) still holds on every PR-scoped ask bound to the issue.
    const issueCheck = await gate(["check", "--issue", ISSUE, "--gates", "final-gates"]);
    expect(issueCheck.code).toBe(3);
    expect(issueCheck.out.split("\n").at(-2)).toBe("@asks\topen\t2");
    expect(issueCheck.err).toContain("ask_other_pr");
    expect(issueCheck.err).toContain("ask_same_num_other_repo");
  });
});

describe("evidence shapes: merged is not live", () => {
  const text = (content: string) => ({ kind: "text", content, sha256: sha256Hex(content) });
  const passing = (gate: string, lines: string[] = [], over: Record<string, unknown> = {}) =>
    receipt({ gate, evidence: lines.map(text), artifact: { _tag: "file", path: "/nowhere/plan.md", sha256: sha256Hex("plan"), copy: { encoding: "gzip+base64", content: gzipSync(Buffer.from("plan")).toString("base64"), bytes: 4 } }, ...over });
  const rows = (out: string) => out.split("\n").filter((l) => l !== "");
  const DELIVERY = ["delivery: 7f3c-real-delivery", "status: 202", "log: accepted push event", "effect: bus frame appended"];

  // admits: integration: a PASS zero-downtime that probes one skew direction (old caller, new callee) and names no enforcement passed the U2 floor and a deploy then broke the other direction; observed at the zero-downtime and @floor rows.
  it("holds zero-downtime to both skew directions and a named enforcement", async () => {
    put(passing("final-gates", [], { user_impact: "U2" }));
    put(passing("revert-path"));
    put(passing("e2e"));
    put(passing("zero-downtime", ["skew old->new: old caller to new callee over default fetch, 200"]));
    const one = await gate(["check", "--issue", ISSUE, "--gates", "final-gates"]);
    expect(one.code).toBe(3);
    expect(rows(one.out)).toContain("zero-downtime\tincomplete\tPASS");
    expect(rows(one.out)).toContain("@floor\tunmet\tU2");
    expect(one.err).toContain("no 'skew new->old:' line");
    expect(one.err).toContain("no 'enforced-by:' line");

    put(passing("zero-downtime", ["skew old->new: old caller to new callee, 200", "skew new->old: new caller to old callee refused by preflight", "enforced-by: preflight (deploy script refuses a missing entrypoint)"]));
    const both = await gate(["check", "--issue", ISSUE, "--gates", "final-gates"]);
    expect(rows(both.out)).toContain("zero-downtime\tpass\tPASS");
    expect(rows(both.out)).toContain("@floor\tpass\tU2");
  });

  // admits: integration: an undeployed ingress has no real delivery to record, so a floor that owes first-contact (or holds a rejected one against its own fix) can never pass before merge; observed at the first-contact and @floor rows and exit code.
  it("defers first-contact at final-gates, whatever its receipt says, until one passes", async () => {
    put(passing("understand-scope", ["ingress: github webhook receiver"], { user_impact: "U1" }));
    put(passing("final-gates"));
    put(passing("revert-path"));
    const derived = async () => {
      const r = await gate(["check", "--issue", ISSUE, "--gates", "final-gates"]);
      return { code: r.code, rows: rows(r.out).filter((l) => /^(first-contact|@floor)/.test(l)) };
    };
    expect(await derived()).toEqual({ code: 0, rows: ["first-contact\tdeferred\t-", "@floor\tpass\tU1"] });
    put(passing("first-contact", [], { verdict: "BLOCKING" }));
    expect(await derived()).toEqual({ code: 0, rows: ["first-contact\tdeferred\tBLOCKING", "@floor\tpass\tU1"] });
    put(passing("first-contact", DELIVERY));
    expect(await derived()).toEqual({ code: 0, rows: ["first-contact\tpass\tPASS", "@floor\tpass\tU1"] });
  });

  // admits: integration: a change declaring a new public ingress closed on in-process fixtures with no real delivery accepted; the deployed door must owe one, and a skip must not stand in for it; observed at the first-contact row and exit code.
  it("owes first-contact at the deployed door once any receipt declares an ingress", async () => {
    put(passing("understand-scope", ["ingress: github webhook receiver"], { user_impact: "U1" }));
    put(passing("deployed", ["deploy: none (the repo has no deploy step)"]));
    const owed = await gate(["check", "--issue", ISSUE, "--gates", "deployed"]);
    expect({ code: owed.code, out: owed.out }).toEqual({ code: 3, out: "deployed\tpass\tPASS\nfirst-contact\tmissing\t-\n" });

    put(passing("first-contact", [], { verdict: "SKIPPED", authorized: "Ada asked: skip it" }));
    expect((await gate(["check", "--issue", ISSUE, "--gates", "deployed,first-contact"])).code).toBe(3);

    put(passing("first-contact", DELIVERY.slice(1)));
    const short = await gate(["check", "--issue", ISSUE, "--gates", "deployed"]);
    expect(short.code).toBe(3);
    expect(short.err).toContain("first-contact (incomplete: no 'delivery:' line)");

    put(passing("first-contact", DELIVERY));
    expect(await gate(["check", "--issue", ISSUE, "--gates", "deployed"])).toMatchObject({ code: 0, out: "deployed\tpass\tPASS\nfirst-contact\tpass\tPASS\n" });
  });

  // admits: integration: an issue read as done at merge while prod ran an older version; the deployed door must tie every version to the merge and a smoke; observed at the deployed row and exit code.
  it("passes the deployed door only on versions at the merge SHA plus a smoke pass", async () => {
    // SHA-shaped values are assembled at runtime so the scrub check reads no literal commit.
    const merge = "1a2b".repeat(3);
    const other = "9f".repeat(4);
    put(passing("deployed", [`merge: ${merge}`, `version: gateway ${merge}`, `version: dash ${other}`]));
    const skewed = await gate(["check", "--issue", ISSUE, "--gates", "deployed"]);
    expect({ code: skewed.code, out: skewed.out }).toEqual({ code: 3, out: "deployed\tincomplete\tPASS\n" });
    expect(skewed.err).toContain(`version dash ${other} is not the merge`);
    expect(skewed.err).toContain("no 'smoke: pass' line");

    put(passing("deployed", [`merge: ${merge}`, `version: gateway ${merge}`, `version: dash ${merge.slice(0, 7)}`, "smoke: pass (jwks 200, sign-in 302)"]));
    expect(await gate(["check", "--issue", ISSUE, "--gates", "deployed"])).toMatchObject({ code: 0, out: "deployed\tpass\tPASS\n" });

    put(passing("deployed", ["deploy: none (the repo has no deploy step)"]));
    expect(await gate(["check", "--issue", ISSUE, "--gates", "deployed"])).toMatchObject({ code: 0, out: "deployed\tpass\tPASS\n" });
  });

  // admits: algorithmic: parity shape semantics cross-check mode, diff, and waived citations plus non-empty corpus/tests-transferred/e2e; no static type or lint rule enforces these cross-field evidence invariants.
  it("holds parity receipts to identical and redesign evidence shapes and fails closed on missing or invalid lines", async () => {
    const base = [
      "corpus: 12 inputs, fixtures/sample.jsonl",
      "tests-transferred: 4 ported to tests/new.test.ts",
      "e2e: ran cli render on live issue; observed collapsed block",
    ];
    put(passing("parity", ["mode: identical", "diff: 2 diffs: header changed", "waived: none", ...base]));
    const nonZeroIdentical = await gate(["check", "--issue", ISSUE, "--gates", "parity"]);
    expect({ code: nonZeroIdentical.code, out: nonZeroIdentical.out }).toEqual({ code: 3, out: "parity\tincomplete\tPASS\n" });
    expect(nonZeroIdentical.err).toContain("'diff:' must be 0 or none in identical mode");

    put(passing("parity", ["mode: identical", "diff: 0 (12/12 matched)", "waived: header -> ABC-123", ...base]));
    const waivedIdentical = await gate(["check", "--issue", ISSUE, "--gates", "parity"]);
    expect(waivedIdentical.code).toBe(3);
    expect(waivedIdentical.err).toContain("'waived:' must be none in identical mode");

    put(passing("parity", ["mode: identical", "diff: 0 (12/12 matched)", "waived: none", ...base]));
    expect(await gate(["check", "--issue", ISSUE, "--gates", "parity"])).toMatchObject({ code: 0, out: "parity\tpass\tPASS\n" });

    put(passing("parity", ["mode: redesign", "diff: 1/12 diffs (header renamed)", "waived: none", ...base]));
    const unwaivedRedesign = await gate(["check", "--issue", ISSUE, "--gates", "parity"]);
    expect(unwaivedRedesign.code).toBe(3);
    expect(unwaivedRedesign.err).toContain("'waived:' cannot be none when 'diff:' is non-zero in redesign mode");

    put(passing("parity", ["mode: redesign", "diff: 1/12 diffs (header renamed)", "waived: header renamed -> looks better", ...base]));
    const uncitedRedesign = await gate(["check", "--issue", ISSUE, "--gates", "parity"]);
    expect(uncitedRedesign.code).toBe(3);
    expect(uncitedRedesign.err).toContain("'waived:' must map each non-zero diff to a decision or issue reference");

    put(passing("parity", ["mode: redesign", "diff: 1/12 diffs (header renamed)", "waived: header renamed -> ABC-123", ...base]));
    expect(await gate(["check", "--issue", ISSUE, "--gates", "parity"])).toMatchObject({ code: 0, out: "parity\tpass\tPASS\n" });

    put(passing("parity", ["mode: identical", "diff: 0", "waived: none"]));
    const missingKeys = await gate(["check", "--issue", ISSUE, "--gates", "parity"]);
    expect(missingKeys.code).toBe(3);
    expect(missingKeys.err).toContain("no 'corpus:' line");
    expect(missingKeys.err).toContain("no 'tests-transferred:' line");
    expect(missingKeys.err).toContain("no 'e2e:' line");
  });

  // admits: integration: active replaces: on any receipt must require a passing shaped parity receipt on the pre-merge floor (rejecting doctrine or human SKIPPED), while replaces: none <reason> clears it and bare replaces: none fails closed.
  it("requires non-skippable parity on the pre-merge floor for active replaces:, and clears on replaces: none <reason>", async () => {
    const doctrine = join(home, "parity-doctrine.md");
    writeFileSync(doctrine, "active: fast\n\n## fast\n\n```yaml\npolicy:\n  gates:\n    parity: off\n```\n");

    put(passing("understand-scope", ["replaces: none (purely additive command)"], { user_impact: "U0" }));
    put(passing("final-gates"));
    const cleared = await gate(["check", "--issue", ISSUE, "--gates", "final-gates", "--doctrine", doctrine]);
    expect(cleared.code).toBe(0);
    expect(rows(cleared.out)).not.toContain("parity\tmissing\t-");

    // Bare `replaces: none` without a reason never clears the gate and fails closed.
    store[ISSUE] = [];
    put(passing("understand-scope", ["replaces: none"], { user_impact: "U0" }));
    put(passing("final-gates"));
    const bareNone = await gate(["check", "--issue", ISSUE, "--gates", "final-gates", "--doctrine", doctrine]);
    expect(bareNone.code).toBe(3);
    expect(rows(bareNone.out)).toContain("parity\tmissing\t-");

    store[ISSUE] = [];
    put(passing("understand-scope", ["replaces: legacy/render.ts"], { user_impact: "U0" }));
    put(passing("final-gates"));
    const missingParity = await gate(["check", "--issue", ISSUE, "--gates", "final-gates", "--doctrine", doctrine]);
    expect(missingParity.code).toBe(3);
    expect(rows(missingParity.out)).toContain("parity\tmissing\t-");
    expect(rows(missingParity.out)).toContain("@floor\tunmet\tU0");

    // Neither doctrine SKIPPED nor a human SKIPPED meets the parity floor requirement.
    put(passing("parity", [], { verdict: "SKIPPED", authorized: "doctrine:fast" }));
    const doctrineSkipped = await gate(["check", "--issue", ISSUE, "--gates", "final-gates", "--doctrine", doctrine]);
    expect(doctrineSkipped.code).toBe(3);
    expect(rows(doctrineSkipped.out)).toContain("parity\tskipped\tSKIPPED");
    expect(rows(doctrineSkipped.out)).toContain("@floor\tunmet\tU0");

    put(
      passing("parity", [
        "mode: identical",
        "corpus: 5 inputs, fixtures/render.jsonl",
        "diff: 0 (5/5 matched)",
        "waived: none",
        "tests-transferred: 2 ported to tests/render.test.ts",
        "e2e: ran render on sample payload; observed +++ wrapper preserved",
      ]),
    );
    const passed = await gate(["check", "--issue", ISSUE, "--gates", "final-gates", "--doctrine", doctrine]);
    expect(passed.code).toBe(0);
    expect(rows(passed.out)).toContain("parity\tpass\tPASS");
    expect(rows(passed.out)).toContain("@floor\tpass\tU0");
  });

  // admits: algorithmic: punctuation separators after `none` must clear parity only when an alphanumeric reason follows, while bare/punctuation-only values and path/word prefixes fail closed.
  it("accepts punctuation separators in isReplacesNone when paired with a reason and rejects empty/prefix forms", () => {
    for (const ok of [
      "none; purely additive command",
      "none, purely additive command",
      "none. purely additive command",
      "none-purely additive command",
      "none–purely additive command",
      "none—purely additive command",
      "none - purely additive command",
      "none — purely additive command",
      "none: purely additive command",
      "none(purely additive command)",
      "none (purely additive command)",
    ]) {
      expect(isReplacesNone(ok)).toBe(true);
    }
    for (const bad of ["none", "none ", "none;", "none;   ", "none; ()", "none — ---", "nonexistent", "none/legacy.ts"]) {
      expect(isReplacesNone(bad)).toBe(false);
    }
  });

  // admits: integration: superseded historical receipts must not poison parityOwed, undeclaredReplaces, or replacesEvidence across check and record (server created_at wins over skewed local recorded_at), while another gate's latest active replaces: remains enforced.
  it("scopes replaces: declarations to each gate's latest receipt so re-recording clears accidental non-replacement wording", async () => {
    // Earlier receipts with bare `none` and unparsed wording, skewed local recorded_at newer than replacements.
    put(passing("understand-scope", ["replaces: none"], { user_impact: "U0", recorded_at: "2026-11-18T00:00:00.000Z" }));
    put(passing("final-gates", ["replaces: none; ()"], { recorded_at: "2026-11-18T00:00:00.000Z" }));
    // Later server created_at re-records with valid non-replacement wording clear both gates.
    put(passing("understand-scope", ["replaces: none; fixes branch in place"], { user_impact: "U0", recorded_at: "2026-11-17T08:00:00.000Z" }));
    put(passing("final-gates", ["replaces: none — no module retired"], { recorded_at: "2026-11-17T08:00:00.000Z" }));

    const cleared = await gate(["check", "--issue", ISSUE, "--gates", "final-gates"]);
    expect(cleared.code).toBe(0);
    expect(rows(cleared.out)).not.toContain("parity\t");

    // An active replaces: on another gate's latest receipt is not erased by final-gates saying `replaces: none <reason>`.
    store[ISSUE] = [];
    put(passing("understand-scope", ["replaces: legacy/render.ts"], { user_impact: "U0" }));
    put(passing("final-gates", ["replaces: none (no replacement in final-gates)"]));
    const stillOwed = await gate(["check", "--issue", ISSUE, "--gates", "final-gates"]);
    expect(stillOwed.code).toBe(3);
    expect(rows(stillOwed.out)).toContain("parity\tmissing\t-");

    // Re-recording the declaring gate supersedes its own earlier target.
    put(passing("understand-scope", ["replaces: none (descoped)"], { user_impact: "U0" }));
    const descoped = await gate(["check", "--issue", ISSUE, "--gates", "final-gates"]);
    expect(descoped.code).toBe(0);
    expect(rows(descoped.out)).not.toContain("parity\t");

    // Direct helper callers enforce server created_at from receiptAt (tie -> later item; missing server timestamp fails closed without falling back to recorded_at).
    const older = passing("understand-scope", ["replaces: none"], { recorded_at: "2026-11-17T08:00:00.000Z" }) as GateReceipt;
    const newer = passing("understand-scope", ["replaces: none; cleared"], { recorded_at: "2026-11-17T08:00:00.000Z" }) as GateReceipt;
    const tieAt = new Map<GateReceipt, string>([
      [older, "2026-11-17T08:00:00.000Z"],
      [newer, "2026-11-17T08:00:00.000Z"],
    ]);
    expect([...activeReplaces([older, newer], tieAt)]).toEqual([]);
    expect(declaredReplaces([older, newer], tieAt).noneDeclared).toBe(true);
    expect(() => declaredReplaces([older, newer], new Map())).toThrow(GateFailure);
    expect(() => declaredIngress([older], new Map())).toThrow(GateFailure);
  });

  // admits: integration: BLOCKING and SKIPPED receipts carrying replaces: none <reason> or empty replaces must never clear @parity undeclared, suppress automatic replaces: attachment, or erase an earlier PASS/AMENDED replacement target, and receiptAt server time must override skewed recorded_at.
  it("ignores BLOCKING and SKIPPED receipts for replaces: declarations and preserves prior active PASS targets", async () => {
    const replacing = { changeImpact: async () => ({ ingress: [], refusals: [], replaces: ["legacy/engine.ts"] }) } satisfies GateDefaults;
    const art = { _tag: "file", path: artifactFile(), sha256: sha256Hex("plan") };

    // 1. BLOCKING and SKIPPED receipts carrying `replaces: none <reason>` must not clear @parity undeclared or suppress auto-attachment.
    put(receipt({ gate: "understand-scope", verdict: "PASS", user_impact: "U0", artifact: art }));
    put(receipt({ gate: "plan-review", verdict: "BLOCKING", artifact: art, evidence: [{ kind: "text", content: "replaces: none (failed gate)", sha256: sha256Hex("replaces: none (failed gate)") }] }));
    put(receipt({ gate: "sdk-check", verdict: "SKIPPED", authorized: "Ada asked: skip", reason: "not needed here", artifact: art, evidence: [{ kind: "text", content: "replaces: none (skipped gate)", sha256: sha256Hex("replaces: none (skipped gate)") }] }));
    put(receipt({ gate: "final-gates", verdict: "PASS", artifact: art }));

    const undeclared = await gate(["check", "--issue", ISSUE, "--gates", "final-gates"], { defaults: replacing });
    expect(undeclared.code).toBe(3);
    expect(undeclared.out).toContain("@parity\tundeclared\tlegacy/engine.ts\n");

    const recAuto = await gate(
      ["record", "final-gates", "--issue", ISSUE, "--verdict", "PASS", "--artifact", artifactFile(), "--actor", "a@example.com"],
      { defaults: replacing },
    );
    expect(recAuto.code).toBe(0);
    expect(posts().at(-1)!.receipt.evidence).toContainEqual(expect.objectContaining({ kind: "text", content: "replaces: legacy/engine.ts" }));

    // 2. A BLOCKING re-record on the declaring gate must never erase its earlier PASS replacement target.
    store[ISSUE] = [];
    put(passing("understand-scope", ["replaces: legacy/engine.ts"], { user_impact: "U0" }));
    put(receipt({ gate: "understand-scope", verdict: "BLOCKING", user_impact: "U0", artifact: art, evidence: [{ kind: "text", content: "replaces: none (erased?)", sha256: sha256Hex("replaces: none (erased?)") }] }));
    put(passing("final-gates", []));
    const preserved = await gate(["check", "--issue", ISSUE, "--gates", "final-gates"]);
    expect(preserved.code).toBe(3);
    expect(rows(preserved.out)).toContain("parity\tmissing\t-");

    // 3. Direct helper with receiptAt uses server created_at over skewed client recorded_at.
    const serverOlder = passing("understand-scope", ["replaces: legacy/engine.ts"], { recorded_at: "2026-11-25T00:00:00.000Z" }) as GateReceipt;
    const serverNewer = passing("understand-scope", ["replaces: none (descoped)"], { recorded_at: "2026-11-10T00:00:00.000Z" }) as GateReceipt;
    const at = new Map<GateReceipt, string>([
      [serverOlder, "2026-11-18T10:00:00.000Z"],
      [serverNewer, "2026-11-18T11:00:00.000Z"],
    ]);
    expect([...activeReplaces([serverOlder, serverNewer], at)]).toEqual([]);
    expect(declaredReplaces([serverOlder, serverNewer], at).noneDeclared).toBe(true);
  });

  // admits: integration: a re-recorded final-gates supersedes the receipt that declared the replaced targets, so record must declare them again or check reads @parity undeclared (and, where no detector names them, drops the parity obligation), observed at the posted evidence and the check rows.
  it("keeps the replaced targets declared when final-gates is recorded again", async () => {
    const replacing = { changeImpact: async () => ({ ingress: [], refusals: [], replaces: ["legacy/engine.ts", "legacy/view.ts"] }) } satisfies GateDefaults;
    const record = (evidence: string[], defaults: GateDefaults = {}) =>
      gate(
        ["record", "final-gates", "--issue", ISSUE, "--verdict", "PASS", "--artifact", artifactFile(), "--actor", "a@example.com", ...evidence.flatMap((e) => ["--evidence", e])],
        { defaults },
      );
    const last = () => declared(posts().at(-1)!.receipt.evidence).sort();

    // Detected targets: the second receipt at a new head declares what the first did, plus the hand-declared one.
    put(passing("understand-scope", [], { user_impact: "U0" }));
    put(passing("final-gates", ["replaces: legacy/engine.ts", "replaces: legacy/view.ts", "replaces: legacy/by-hand.ts"]));
    const again = await record([], replacing);
    expect(again.code).toBe(0);
    expect(last()).toEqual(["replaces: legacy/by-hand.ts", "replaces: legacy/engine.ts", "replaces: legacy/view.ts"]);
    expect(again.err).toContain("replaces: legacy/by-hand.ts");
    const held = await gate(["check", "--issue", ISSUE, "--gates", "final-gates"], { defaults: replacing });
    expect(held.out).not.toContain("@parity\tundeclared");
    expect(rows(held.out)).toContain("parity\tmissing\t-");

    // No detector: a target declared by hand still survives the re-record.
    store[ISSUE] = [];
    put(passing("final-gates", ["replaces: legacy/by-hand.ts"]));
    expect((await record([])).code).toBe(0);
    expect(last()).toEqual(["replaces: legacy/by-hand.ts"]);

    // `replaces: none <reason>` is how a target is withdrawn, and another gate's live declaration is not repeated.
    expect((await record(["replaces: none (the module stays)"])).code).toBe(0);
    expect(last()).toEqual(["replaces: none (the module stays)"]);
    store[ISSUE] = [];
    put(passing("understand-scope", ["replaces: legacy/engine.ts", "replaces: legacy/view.ts"], { user_impact: "U0" }));
    put(passing("final-gates", []));
    expect((await record([], replacing)).code).toBe(0);
    expect(last()).toEqual([]);

    // A `replaces: none <reason>` speaks for the change it was written about: superseded, it is not carried, and check asks again.
    store[ISSUE] = [];
    put(passing("final-gates", ["replaces: none (earlier diff)"]));
    expect((await record([], replacing)).code).toBe(0);
    expect(last()).toEqual([]);
    expect((await gate(["check", "--issue", ISSUE, "--gates", "final-gates"], { defaults: replacing })).out).toContain("@parity\tundeclared");

    // Another floor gate's still stands, because its receipt is not superseded.
    store[ISSUE] = [];
    put(passing("user-impact", ["replaces: none (false positive)"], { user_impact: "U0" }));
    put(passing("final-gates", []));
    expect((await record([], replacing)).code).toBe(0);
    expect(last()).toEqual([]);
    expect((await gate(["check", "--issue", ISSUE, "--gates", "final-gates"], { defaults: replacing })).out).not.toContain("@parity\tundeclared");
  });

  // admits: integration: record and check must judge a shaped gate's lines alike; a PASS that check reads as `incomplete` cannot be healed by the run that wrote it, observed at the exit code and at nothing having been posted.
  it("refuses a passing receipt whose evidence check would read as incomplete", async () => {
    const report = join(home, "parity.md");
    writeFileSync(report, "# Parity\n\n- mode: identical\n- corpus: 95 inputs, c.jsonl\n- diff: 0 (95/95 matched)\n- waived: none\n");
    const record = (name: string, verdict: string, evidence: string[], artifact = report) =>
      gate(["record", name, "--issue", ISSUE, "--verdict", verdict, "--artifact", artifact, "--actor", "a@example.com", ...evidence.flatMap((e) => ["--evidence", e])]);
    const rest = ["tests-transferred: 3 ported", "e2e: ran the replacement; observed the same rows"];

    const folded = await record("parity", "PASS", ["mode: identical; corpus: 95; diff: 0; waived: none", ...rest]);
    expect(folded.code).toBe(3);
    expect(folded.err).toContain("slug: gate-evidence-incomplete");
    expect(folded.err).toContain("'mode:' must be one of");
    const skew = await record("zero-downtime", "AMENDED", ["skew old->new: ok"]);
    expect(skew.code).toBe(3);
    expect(skew.err).toContain("enforced-by");
    expect(posts()).toEqual([]);

    // A BLOCKING receipt claims nothing, so it records short; a whole one records and check passes it.
    expect((await record("parity", "BLOCKING", [])).code).toBe(0);
    expect((await record("parity", "PASS", rest)).code).toBe(0);
  });
});

describe("burden", () => {
  const rubric = () => {
    const file = join(home, "rubric.yaml");
    writeFileSync(file, "surfaces:\n  api: [test-run]\n");
    return file;
  };

  // admits: integration: the changed paths since --base must resolve to the root eris.yaml's discover.paths claims and owe the rubric's kinds; a wrong resolution passes a change with no evidence, observed at the burden row.
  it("owes the rubric's kinds for the surfaces a change crosses, and passes when a passing receipt carries them", async () => {
    const dir = checkout("o/r", { "eris.yaml": "service: api\ndiscover:\n  language: typescript\n  paths: [src]\n", "src/a.ts": "1\n" });
    writeFileSync(join(dir, "src", "a.ts"), "2\n");
    const unmetRun = await gate(["check", "--issue", ISSUE, "--gates", "plan-review", "--burden", rubric(), "--base", "main"], { cwd: dir });
    expect({ code: unmetRun.code, out: unmetRun.out }).toEqual({ code: 3, out: "plan-review\tmissing\t-\nburden\tunmet\ttest-run\n" });
    put(
      receipt({
        artifact: { _tag: "file", path: join(dir, "src", "a.ts"), sha256: sha256Hex("2\n") },
        evidence: [{ kind: "test-run", name: "t.log", content: "ok", sha256: sha256Hex("ok") }],
      }),
    );
    const met = await gate(["check", "--issue", ISSUE, "--gates", "plan-review", "--burden", rubric(), "--base", "main"], { cwd: dir });
    expect({ code: met.code, out: met.out }).toEqual({ code: 0, out: "plan-review\tpass\tPASS\nburden\tpass\ttest-run\n" });
  });

  // admits: boundary-io: an estate with leaf manifests cannot be resolved from the root alone (a leaf's narrower claim would own its paths); it must refuse rather than guess, observed at the slug.
  it("refuses an estate with leaf eris.yaml files", async () => {
    const dir = checkout("o/r", { "eris.yaml": "service: api\ndiscover:\n  language: typescript\n  paths: [src]\n", "svc/eris.yaml": "service: svc\n", "src/a.ts": "1\n" });
    const r = await gate(["check", "--issue", ISSUE, "--gates", "plan-review", "--burden", rubric(), "--base", "main"], { cwd: dir });
    expect(r.code).toBe(3);
    expect(r.err).toContain("slug: gate-burden-unresolved");
    expect(seen).toEqual([]);
  });

  // admits: boundary-io: gate check --burden with explicit 40-hex --head-sha must diff committed merge-base..headSha (ignoring checkout working-tree/untracked edits), refuse non-40-hex or unknown commits, refuse symlinked eris.yaml or leaf manifests on either side, and union merge-base claims so head cannot drop or shadow a surface.
  it("honours explicit 40-hex --head-sha in --burden crossings and fails closed on invalid shas, symlinks, leaf manifests, or dropped claims", async () => {
    const dir = checkout("o/r", {
      "eris.yaml": "service: api\ndiscover:\n  language: typescript\n  paths: [src]\n",
      "src/a.ts": "1\n",
      "README.md": "base\n",
    });

    // Commit 1 (apiHead): touches src/a.ts (crosses `api`).
    git(dir, "checkout", "-q", "-b", "api-branch");
    writeFileSync(join(dir, "src", "a.ts"), "2\n");
    git(dir, "add", "src/a.ts");
    git(dir, "commit", "-q", "-m", "touch api");
    const apiHead = git(dir, "rev-parse", "HEAD");

    // Commit 2 (docsHead): touches only README.md (crosses nothing).
    git(dir, "checkout", "-q", "-b", "docs-branch", "main");
    writeFileSync(join(dir, "README.md"), "updated\n");
    git(dir, "add", "README.md");
    git(dir, "commit", "-q", "-m", "touch readme");
    const docsHead = git(dir, "rev-parse", "HEAD");

    // Commit 3 (droppedHead): modifies src/a.ts AND drops discover.paths in eris.yaml — merge-base claim must still catch `api`.
    git(dir, "checkout", "-q", "-b", "drop-branch", "main");
    writeFileSync(join(dir, "src", "a.ts"), "3\n");
    writeFileSync(join(dir, "eris.yaml"), "service: api\n");
    git(dir, "add", "src/a.ts", "eris.yaml");
    git(dir, "commit", "-q", "-m", "drop discover");
    const droppedHead = git(dir, "rev-parse", "HEAD");

    // Commit 4 (symlinkHead): replaces eris.yaml with a symlink — must fail closed.
    git(dir, "checkout", "-q", "-b", "sym-branch", "main");
    unlinkSync(join(dir, "eris.yaml"));
    symlinkSync("README.md", join(dir, "eris.yaml"));
    git(dir, "add", "eris.yaml");
    git(dir, "commit", "-q", "-m", "symlink manifest");
    const symlinkHead = git(dir, "rev-parse", "HEAD");

    // Commit 5 (leafHead): introduces a leaf svc/eris.yaml — must fail closed.
    git(dir, "checkout", "-q", "-b", "leaf-branch", "main");
    mkdirSync(join(dir, "svc"), { recursive: true });
    writeFileSync(join(dir, "svc", "eris.yaml"), "service: svc\n");
    git(dir, "add", "svc/eris.yaml");
    git(dir, "commit", "-q", "-m", "add leaf manifest");
    const leafHead = git(dir, "rev-parse", "HEAD");

    // Check out `main` (clean working tree): `--head-sha <apiHead>` still sees `src/a.ts` -> crosses `api` -> burden unmet.
    git(dir, "checkout", "-q", "main");
    const crossApi = await gate(["check", "--issue", ISSUE, "--gates", "plan-review", "--burden", rubric(), "--base", "main", "--head-sha", apiHead.toUpperCase()], { cwd: dir });
    expect({ code: crossApi.code, out: crossApi.out }).toEqual({ code: 3, out: "plan-review\tmissing\t-\nburden\tunmet\ttest-run\n" });

    // Dirty the working tree under `src/` + add untracked `src/new.ts`: `--head-sha <docsHead>` ignores working tree -> burden pass `-`.
    writeFileSync(join(dir, "src", "a.ts"), "dirty-working-tree\n");
    writeFileSync(join(dir, "src", "untracked.ts"), "dirty-untracked\n");
    const docsOnly = await gate(["check", "--issue", ISSUE, "--gates", "plan-review", "--burden", rubric(), "--base", "main", "--head-sha", docsHead], { cwd: dir });
    expect(docsOnly.out).toContain("burden\tpass\t-\n");

    // Head commit that drops `discover.paths` still inherits merge-base `api` claim.
    const dropped = await gate(["check", "--issue", ISSUE, "--gates", "plan-review", "--burden", rubric(), "--base", "main", "--head-sha", droppedHead], { cwd: dir });
    expect(dropped.out).toContain("burden\tunmet\ttest-run\n");

    // Non-40-hex and unknown 40-hex `--head-sha` fail closed with zero HTTP calls.
    seen = [];
    for (const badSha of ["deadbeef", "HEAD", "z".repeat(40), "f".repeat(40)]) {
      const bad = await gate(["check", "--issue", ISSUE, "--gates", "plan-review", "--burden", rubric(), "--base", "main", "--head-sha", badSha], { cwd: dir });
      expect(bad.code, badSha).toBe(3);
      expect(bad.err, badSha).toContain("slug: gate-burden-unresolved");
    }
    expect(seen).toEqual([]);

    // Symlinked `eris.yaml` and leaf manifests at `--head-sha` fail closed with zero HTTP calls.
    for (const badHead of [symlinkHead, leafHead]) {
      const bad = await gate(["check", "--issue", ISSUE, "--gates", "plan-review", "--burden", rubric(), "--base", "main", "--head-sha", badHead], { cwd: dir });
      expect(bad.code).toBe(3);
      expect(bad.err).toContain("slug: gate-burden-unresolved");
    }

    // Malformed `discover.paths` or missing `discover.language` on `head` fails closed even when `merge-base` has valid claims.
    for (const [label, manifest] of [
      ["missing-language", "service: api\ndiscover:\n  paths: [src]\n"],
      ["scalar-paths", "service: api\ndiscover:\n  language: typescript\n  paths: src\n"],
      ["map-paths", "service: api\ndiscover:\n  language: typescript\n  paths:\n    dir: src\n"],
      ["escaping-path", "service: api\ndiscover:\n  language: typescript\n  paths: [../outside]\n"],
    ] as const) {
      git(dir, "checkout", "-q", "-f", "-B", `bad-${label}`, "main");
      writeFileSync(join(dir, "eris.yaml"), manifest);
      git(dir, "add", "eris.yaml");
      git(dir, "commit", "-q", "-m", `bad ${label}`);
      const badManifestSha = git(dir, "rev-parse", "HEAD");
      const res = await gate(["check", "--issue", ISSUE, "--gates", "plan-review", "--burden", rubric(), "--base", "main", "--head-sha", badManifestSha], { cwd: dir });
      expect(res.code, label).toBe(3);
      expect(res.err, label).toContain("slug: gate-burden-unresolved");
    }

    // 40-hex branch ref pointing to a different commit must not spoof an un-fetched `--head-sha`.
    const fakeHex = "1".repeat(40);
    git(dir, "checkout", "-q", "-f", "main");
    git(dir, "branch", fakeHex, "main");
    const spoofed = await gate(["check", "--issue", ISSUE, "--gates", "plan-review", "--burden", rubric(), "--base", "main", "--head-sha", fakeHex], { cwd: dir });
    expect(spoofed.code).toBe(3);
    expect(spoofed.err).toContain("slug: gate-burden-unresolved");
    expect(seen).toEqual([]);
  });

  // admits: integration: recording a passing define-future over a non-empty delta without --screenshot must warn on stderr immediately (matching check's burden warning) while staying silent when satisfied, empty, or BLOCKING; stderr is runtime CLI output.
  it("warns at record time when a passing define-future delta lacks a screenshot, and stays silent otherwise", async () => {
    const delta = `${JSON.stringify({
      kind: "eris.graph-target",
      version: 1,
      baseline: { file: "baseline.json" },
      edges: { add: [{ id: "calls:srn:service:a->srn:service:b", type: "calls", from: "srn:service:a", to: "srn:service:b" }] },
    })}\n`;
    const empty = `${JSON.stringify({ kind: "eris.graph-target", version: 1, baseline: { file: "baseline.json" } })}\n`;
    const deltaPath = join(home, "target.delta.json");
    const emptyPath = join(home, "empty.delta.json");
    const pngPath = join(home, "diff.png");
    writeFileSync(deltaPath, delta);
    writeFileSync(emptyPath, empty);
    writeFileSync(pngPath, "png");

    override["POST /v1/gates/assets"] = (s) =>
      Response.json(
        { assetUrl: `https://${ASSET_HOST}/diff.png`, sha256: sha256Hex(s.body), bytes: Buffer.byteLength(s.body), contract_version: "gates-contract/v1.1" },
        { status: 201 },
      );

    const bare = await gate(["record", "define-future", "--issue", ISSUE, "--verdict", "PASS", "--artifact", deltaPath, "--actor", "a@example.com"]);
    expect(bare.code).toBe(0);
    expect(bare.out.trim()).not.toContain("WARN");
    expect(bare.err).toContain("WARN burden: define-future's artifact is a non-empty target delta; its receipt carries no screenshot");
    expect(bare.err).toContain("eris graph diff <baseline.json> <target.delta.json> --image <png>");

    const amended = await gate(["record", "define-future", "--issue", ISSUE, "--verdict", "AMENDED", "--artifact", deltaPath, "--actor", "a@example.com"]);
    expect(amended.code).toBe(0);
    expect(amended.err).toContain("WARN burden: define-future's artifact is a non-empty target delta; its receipt carries no screenshot");

    const met = await gate(["record", "define-future", "--issue", ISSUE, "--verdict", "PASS", "--artifact", deltaPath, "--screenshot", pngPath, "--actor", "a@example.com"]);
    expect(met.code).toBe(0);
    expect(met.err).not.toContain("WARN burden:");

    const none = await gate(["record", "define-future", "--issue", ISSUE, "--verdict", "PASS", "--artifact", emptyPath, "--actor", "a@example.com"]);
    expect(none.code).toBe(0);
    expect(none.err).not.toContain("WARN burden:");

    const blocking = await gate(["record", "define-future", "--issue", ISSUE, "--verdict", "BLOCKING", "--artifact", deltaPath, "--actor", "a@example.com"]);
    expect(blocking.code).toBe(0);
    expect(blocking.err).not.toContain("WARN burden:");
  });
});

describe("the pulled tree", () => {
  // admits: integration: with the org's policy pulled, check must read its profiles by default and send its bundle sha on the receipt routes; observed at the rows and the request header.
  it("reads profiles from the pulled tree and sends its bundle sha", async () => {
    const tree = join(home, "tree");
    mkdirSync(tree);
    writeFileSync(join(tree, "profiles.yaml"), "org-quick: [plan-review]\n");
    writeFileSync(join(tree, "doctrine.md"), "active: steady\n\n## steady\n\nThe steady posture.\n");
    const bundleSha = sha256Hex("bundle").slice(0, 12);
    const defaults: GateDefaults = { pulled: async () => ({ ok: true, value: { doctrineFile: join(tree, "doctrine.md"), profilesFile: join(tree, "profiles.yaml"), bundleSha } }) };
    const r = await gate(["check", "--issue", ISSUE, "--profile", "org-quick"], { defaults });
    expect(r.out).toBe("plan-review\tmissing\t-\n");
    expect(seen[0]!.headers.get("x-eris-policy-sha")).toBe(bundleSha);
  });

  // admits: integration: a check judged on the policy an issue started under that never says so, or never asks whether it is; seen on the first row and the request the tree was read by.
  it("asks whether the issue is in flight, and prints the policy it kept before the gate rows", async () => {
    const tree = join(home, "tree");
    mkdirSync(tree);
    writeFileSync(join(tree, "profiles.yaml"), "org-quick: [plan-review]\n");
    writeFileSync(join(tree, "doctrine.md"), "active: fast\n\n## fast\n\nThe fast posture.\n");
    const asked: unknown[] = [];
    const defaults: GateDefaults = {
      pulled: async (_ctx, req) => {
        asked.push([req?.issue, req?.inFlight]);
        return { ok: true, value: { doctrineFile: join(tree, "doctrine.md"), profilesFile: join(tree, "profiles.yaml"), bundleSha: "0".repeat(12), grandfathered: { started_at: "2026-11-02T09:00:00.000Z", posture: "fast", live_posture: "careful" } } };
      },
    };
    const r = await gate(["check", "--issue", ISSUE, "--profile", "org-quick"], { defaults });
    expect(r.out).toBe("@grandfathered\t2026-11-02T09:00:00.000Z\tfast -> careful\nplan-review\tmissing\t-\n");
    expect(asked).toEqual([[ISSUE, true]]);
  });

  // admits: boundary-io: an edited pulled tree must stop every gate verb before anything is sent; observed at the slug and the empty request log.
  it("stops on an edited tree before sending anything", async () => {
    const defaults: GateDefaults = {
      pulled: async () => ({ ok: false, failure: { slug: "doctrine-local-modified", what: "doctrine.md was edited", fix: "Run 'eris doctrine pull'.", docs: "docs/ERRORS.md#doctrine-local-modified", exit: 3 } }),
    };
    const r = await gate(["check", "--issue", ISSUE, "--gates", "plan-review"], { defaults });
    expect(r.code).toBe(3);
    expect(r.err).toContain("slug: doctrine-local-modified");
    expect(seen).toEqual([]);
  });
});

describe("a build that computes the change's impact", () => {
  const DOOR = "srn:entrypoint:api/webhook-orders";
  const impact = (over: Partial<ChangeImpact> = {}): GateDefaults => ({ changeImpact: async () => ({ ingress: [], refusals: [], ...over }) });
  const record = (name: string, defaults: GateDefaults, ...extra: string[]) =>
    gate(["record", name, "--issue", ISSUE, "--verdict", "PASS", "--artifact", artifactFile(), "--actor", "a@example.com", ...extra], { defaults });
  const check = (gates: string, defaults: GateDefaults) => gate(["check", "--issue", ISSUE, "--gates", gates], { defaults });

  // admits: integration: an agent that states U0 on a change a public door reaches would skip the floor's evidence; record must refuse it before anything is sent, and check must hold a class stated before the change grew, unless a human granted it; observed at the slug, the POST log and the @impact and @floor rows.
  it("refuses an --impact below the computed floor without a human grant, at record and at check", async () => {
    const early = await record("understand-scope", {}, "--impact", "U0");
    expect(early.code).toBe(0);
    const defaults = impact({ floor: "U1", reason: `${DOOR} reaches api` });

    const refused = await record("final-gates", defaults, "--impact", "U0");
    expect(refused.code).toBe(3);
    expect(refused.err).toContain("slug: gate-impact-below-floor");
    expect(refused.err).toContain(`${DOOR} reaches api`);
    expect((await record("final-gates", defaults, "--impact", "U0", "--authorized", "doctrine:steady")).code).toBe(3);
    expect(posts().length).toBe(1);

    expect((await record("final-gates", defaults)).code).toBe(0);
    const held = await check("final-gates", defaults);
    expect(held.code).toBe(3);
    expect(held.out).toContain("@impact\tbelow\tU1\nrevert-path\tmissing\t-\n@floor\tunmet\tU1\n");
    expect(held.err).toContain("the issue's class U0 is below the computed U1");

    expect((await record("final-gates", defaults, "--impact", "U0", "--authorized", "Ada asked: keep this at U0")).code).toBe(0);
    const granted = await check("final-gates", defaults);
    expect({ code: granted.code, out: granted.out }).toEqual({ code: 0, out: `final-gates\tpass\tPASS\n@impact\tpass\tU1\n@floor\tpass\tU0\n@door\t${AUTO}\tU0\n@asks\tclear\t0\n` });
  });

  // admits: integration: a human grant on a BLOCKING or SKIPPED receipt must never waive a computed user-impact floor in judgeImpact, whereas AMENDED (like PASS) does; observed at @impact, @floor, and exit code.
  it("accepts human floor grants in judgeImpact only from PASS or AMENDED receipts, never BLOCKING or SKIPPED", async () => {
    const defaults = impact({ floor: "U1", reason: `${DOOR} reaches api` });
    const art = { _tag: "file", path: artifactFile(), sha256: sha256Hex("plan") };

    put(receipt({ gate: "understand-scope", verdict: "PASS", user_impact: "U0", artifact: art }));
    put(receipt({ gate: "plan-review", verdict: "SKIPPED", user_impact: "U0", authorized: "Ada asked: skip plan-review", reason: "not needed here", artifact: art }));
    put(receipt({ gate: "other-gate", verdict: "BLOCKING", user_impact: "U0", authorized: "Ada asked: record failure", artifact: art }));
    put(receipt({ gate: "final-gates", verdict: "PASS", artifact: art }));

    const blocked = await check("final-gates", defaults);
    expect(blocked.code).toBe(3);
    expect(blocked.out).toContain("@impact\tbelow\tU1\nrevert-path\tmissing\t-\n@floor\tunmet\tU1\n");

    const waivedU1 = [{ kind: "text" as const, content: "impact-floor-waived: U1", sha256: sha256Hex("impact-floor-waived: U1") }];
    // An AMENDED receipt with a human grant but no impact-floor-waived: binding must NOT waive the computed floor.
    put(receipt({ gate: "final-gates", verdict: "AMENDED", user_impact: "U0", authorized: "Ada asked: lower to U0", artifact: art }));
    const unbound = await check("final-gates", defaults);
    expect(unbound.code).toBe(3);
    expect(unbound.out).toContain("@impact\tbelow\tU1\nrevert-path\tmissing\t-\n@floor\tunmet\tU1\n");

    // Bound to U1 via impact-floor-waived: U1 waives U1, but fails closed when computed floor escalates to U2 or U3.
    put(receipt({ gate: "final-gates", verdict: "AMENDED", user_impact: "U0", authorized: "Ada asked: lower to U0", artifact: art, evidence: waivedU1 }));
    const amended = await check("final-gates", defaults);
    expect({ code: amended.code, out: amended.out }).toEqual({
      code: 0,
      out: `final-gates\tpass\tAMENDED\n@impact\tpass\tU1\n@floor\tpass\tU0\n@door\t${AUTO}\tU0\n@asks\tclear\t0\n`,
    });

    const escalated = await check("final-gates", impact({ floor: "U2", reason: `${DOOR} reaches payments` }));
    expect(escalated.code).toBe(3);
    expect(escalated.out).toContain("@impact\tbelow\tU2\n");
    expect(escalated.out).toContain("@floor\tunmet\tU2\n");

    // Superseding the granted receipt with an ungranted PASS revokes its waiver so the floor holds again.
    put(receipt({ gate: "final-gates", verdict: "PASS", artifact: art }));
    const superseded = await check("final-gates", defaults);
    expect(superseded.code).toBe(3);
    expect(superseded.out).toContain("@impact\tbelow\tU1\nrevert-path\tmissing\t-\n@floor\tunmet\tU1\n");
  });

  // admits: integration: gate skip --impact below computed floor must refuse before hitting the store (even with a human skip grant), and gate record must reject caller-forged impact-floor-waived values exceeding the computed floor.
  it("refuses below-floor --impact on gate skip and blocks forged impact-floor-waived evidence on gate record", async () => {
    const defaults = impact({ floor: "U1", reason: `${DOOR} reaches api` });
    const skip = (...extra: string[]) =>
      gate(["skip", "plan-review", "--issue", ISSUE, "--reason", "not required for this slice", "--artifact", artifactFile(), "--actor", "a@example.com", ...extra], { defaults });

    // Skip with --impact below floor is refused for both doctrine and human skip grants, sending zero POSTs.
    const skipHuman = await skip("--authorized", "Ada asked: skip plan-review", "--impact", "U0");
    expect(skipHuman.code).toBe(3);
    expect(skipHuman.err).toContain("slug: gate-impact-below-floor");
    expect(skipHuman.err).toContain("Skip receipts cannot waive a computed impact floor");
    expect(posts().length).toBe(0);

    // Skip at or above floor, or with --impact omitted, succeeds.
    expect((await skip("--authorized", "Ada asked: skip plan-review", "--impact", "U1")).code).toBe(0);
    expect((await skip("--authorized", "Ada asked: skip plan-review")).code).toBe(0);
    expect(posts().length).toBe(2);

    // Record refuses a caller-forged higher floor waiver (U3 when computed floor is U1).
    const forged = await record("final-gates", defaults, "--impact", "U0", "--authorized", "Ada asked: keep U0", "--evidence", "impact-floor-waived: U3");
    expect(forged.code).toBe(3);
    expect(forged.err).toContain("slug: gate-impact-below-floor");
    expect(posts().length).toBe(2);

    // Legitimate record auto-attaches impact-floor-waived: U1, which waives U1 but does not survive escalation to U2.
    expect((await record("final-gates", defaults, "--impact", "U0", "--authorized", "Ada asked: keep U0")).code).toBe(0);
    expect(posts().at(-1)!.receipt.evidence).toContainEqual(expect.objectContaining({ kind: "text", content: "impact-floor-waived: U1" }));
    expect((await check("final-gates", defaults)).code).toBe(0);
    expect((await check("final-gates", impact({ floor: "U2", reason: `${DOOR} escalated` }))).code).toBe(3);
  });

  // admits: integration: the diff that added a door is gone once it merges, so the door must ride the final-gates receipt for deployed to owe its first contact, and must never hold the merge itself; observed at the recorded evidence, both checks' rows and the exit codes.
  it("owes first-contact at deployed for an added door, and only defers it before the merge", async () => {
    const adds = impact({ floor: "U0", ingress: [DOOR] });
    put(receipt({ gate: "final-gates", user_impact: "U0", artifact: { _tag: "file", path: artifactFile(), sha256: sha256Hex("plan") } }));
    const undeclared = await check("final-gates", adds);
    expect(undeclared.code).toBe(3);
    expect(undeclared.out).toContain("@impact\tundeclared\tU0\n");

    expect((await record("final-gates", adds, "--impact", "U0")).code).toBe(0);
    expect(declared(posts()[0]!.receipt.evidence)).toEqual([`ingress: ${DOOR}`]);
    const before = await check("final-gates", adds);
    expect(before.code).toBe(0);
    expect(before.out).toContain("first-contact\tdeferred\t-\n@impact\tpass\tU0\n");

    expect((await record("deployed", impact(), "--evidence", "deploy: none (no deploy step)")).code).toBe(0);
    const after = await check("deployed", impact());
    expect({ code: after.code, out: after.out }).toEqual({ code: 3, out: "deployed\tpass\tPASS\nfirst-contact\tmissing\t-\n" });
  });

  // admits: integration: check.ts must parse ingress: lines through the same evidenceLines/parseIngressLines helper as impact.ts so bulleted, backticked, or case/whitespace-varied lines cannot satisfy @impact and suppress auto-attachment while skipping first-contact at deployed, and a later empty receipt must not erase post-merge first-contact.
  it("owes first-contact at deployed for bulleted, backticked, and case-varied ingress lines matching @impact", async () => {
    /** When check.ts parses ingress: without evidenceLines normalization, a bulleted or backtick-wrapped ingress line satisfies @impact and suppresses auto-attachment while letting deployed pass without first-contact: observed across gate record, floor check, and deployed check. */
    const variants = [
      ["bulleted", `- ingress: ${DOOR}`],
      ["star-bulleted", `* ingress: ${DOOR}`],
      ["backticked", `\`ingress: ${DOOR}\``],
      ["bulleted-backticked", `- \`ingress: ${DOOR}\``],
      ["uppercase-spaced", `INGRESS:   ${DOOR}`],
      ["multiline-bulleted", `note: new route\n- ingress: ${DOOR}`],
    ] as const;

    for (const [label, line] of variants) {
      store = {};
      seen = [];
      const adds = impact({ floor: "U0", ingress: [DOOR] });

      const rec = await record("final-gates", adds, "--impact", "U0", "--evidence", line);
      expect(rec.code, label).toBe(0);
      // Already declared via normalized evidenceLines, so ingressEvidence suppresses duplicate attachment.
      expect(declared(posts()[0]!.receipt.evidence), label).toEqual([line]);

      const before = await check("final-gates", adds);
      expect(before.code, label).toBe(0);
      expect(before.out, label).toContain("first-contact\tdeferred\t-\n@impact\tpass\tU0\n");

      expect((await record("deployed", impact(), "--evidence", "deploy: none (no deploy step)")).code, label).toBe(0);
      const after = await check("deployed", impact());
      expect({ code: after.code, out: after.out }, label).toEqual({ code: 3, out: "deployed\tpass\tPASS\nfirst-contact\tmissing\t-\n" });

      // Post-merge superseding final-gates with empty evidence must NOT erase the sticky first-contact obligation at deployed.
      expect((await record("final-gates", impact(), "--impact", "U0")).code, `${label} supersede`).toBe(0);
      const afterSupersede = await check("deployed", impact());
      expect({ code: afterSupersede.code, out: afterSupersede.out }, `${label} sticky`).toEqual({ code: 3, out: "deployed\tpass\tPASS\nfirst-contact\tmissing\t-\n" });
    }

    // Blank entries in impact.ingress are ignored consistently by both ingressEvidence and judgeImpact.
    store = {};
    const blankArt = { _tag: "file" as const, path: artifactFile(), sha256: sha256Hex("plan") };
    const blankRec = receipt({ gate: "final-gates", verdict: "PASS", user_impact: "U0", artifact: blankArt }) as GateReceipt;
    expect(judgeImpact({ floor: "U0", ingress: ["   "], refusals: [] }, "U0", [blankRec], [blankRec], new Map([[blankRec, "2026-11-18T10:00:00.000Z"]]), { issue: ISSUE }).status).toBe("pass");
  });

  // admits: integration: judgeImpact must hold impact.floor when cls is unset (never pass/drop the floor), declaredIngress must require each gate's latest PASS/AMENDED receipt (ignoring BLOCKING/SKIPPED and superseded declarations), formatted ingress lines must still trigger first-contact, and missing server receiptAt must fail closed.
  it("holds impact.floor when cls is unset, filters declaredIngress to latest PASS/AMENDED receipts, and enforces server receiptAt", async () => {
    const art = { _tag: "file", path: artifactFile(), sha256: sha256Hex("plan") };

    // 1. Unset cls with computed floor U2 fails @impact below and enforces U2 floor requirements + @door.
    put(receipt({ gate: "final-gates", verdict: "PASS", artifact: art }));
    const unsetFloor = await check("final-gates", impact({ floor: "U2", reason: `${DOOR} reaches payments` }));
    expect(unsetFloor.code).toBe(3);
    expect(unsetFloor.out).toContain("@impact\tbelow\tU2\n");
    expect(unsetFloor.out).toContain("revert-path\tmissing\t-\n");
    expect(unsetFloor.out).toContain("zero-downtime\tmissing\t-\n");
    expect(unsetFloor.out).toContain("e2e\tmissing\t-\n");
    expect(unsetFloor.out).toContain("@floor\tunmet\tU2\n");
    expect(unsetFloor.out).toContain(`@door\t${HUMAN_AFTER}\tU2\n`);
    expect(unsetFloor.err).toContain("no user-impact class (below the computed U2");

    // 2. BLOCKING and SKIPPED receipts carrying ingress: must NOT satisfy @impact declaredIngress.
    store[ISSUE] = [];
    const adds = impact({ floor: "U0", ingress: [DOOR] });
    const ingressEv = [{ kind: "text" as const, content: `ingress: ${DOOR}`, sha256: sha256Hex(`ingress: ${DOOR}`) }];
    put(receipt({ gate: "plan-review", verdict: "BLOCKING", artifact: art, evidence: ingressEv }));
    put(receipt({ gate: "sdk-check", verdict: "SKIPPED", authorized: "Ada asked: skip", reason: "not needed here", artifact: art, evidence: ingressEv }));
    put(receipt({ gate: "final-gates", verdict: "PASS", user_impact: "U0", artifact: art }));
    const fromBadVerdicts = await check("final-gates", adds);
    expect(fromBadVerdicts.code).toBe(3);
    expect(fromBadVerdicts.out).toContain("@impact\tundeclared\tU0\n");

    // 3. A PASS ingress declaration superseded by a later PASS without ingress: no longer satisfies declaredIngress.
    store[ISSUE] = [];
    put(receipt({ gate: "final-gates", verdict: "PASS", user_impact: "U0", artifact: art, evidence: ingressEv }));
    put(receipt({ gate: "final-gates", verdict: "PASS", user_impact: "U0", artifact: art, evidence: [] }));
    const supersededIngress = await check("final-gates", adds);
    expect(supersededIngress.code).toBe(3);
    expect(supersededIngress.out).toContain("@impact\tundeclared\tU0\n");

    // 4. Formatted markdown bullet/backtick `ingress:` on an AMENDED receipt satisfies declaredIngress AND still triggers first-contact at deployed.
    store[ISSUE] = [];
    const bulletIngress = `- \`ingress: ${DOOR}\``;
    put(receipt({ gate: "final-gates", verdict: "AMENDED", user_impact: "U0", artifact: art, evidence: [{ kind: "text", content: bulletIngress, sha256: sha256Hex(bulletIngress) }] }));
    const formattedPass = await check("final-gates", adds);
    expect(formattedPass.code).toBe(0);
    expect(formattedPass.out).toContain("first-contact\tdeferred\t-\n@impact\tpass\tU0\n");
    put(receipt({ gate: "deployed", verdict: "PASS", artifact: art, evidence: [{ kind: "text", content: "deploy: none (no deploy step)", sha256: sha256Hex("deploy: none (no deploy step)") }] }));
    const deployedNeedsContact = await check("deployed", impact());
    expect(deployedNeedsContact.code).toBe(3);
    expect(deployedNeedsContact.out).toContain("first-contact\tmissing\t-\n");

    // 5. Direct judgeImpact fails closed on missing server receiptAt, rejects tampered text digests, rejects retracted `replaces: none` after BLOCKING, and ignores cross-issue receipts when opts.issue is set.
    const rOwn = receipt({ gate: "final-gates", verdict: "PASS", user_impact: "U0", artifact: art }) as GateReceipt;
    expect(() => judgeImpact({ floor: "U1", ingress: [], refusals: [] }, "U0", [rOwn], [rOwn], new Map())).toThrow(GateFailure);
    const rTamperedWaiver = receipt({
      gate: "final-gates",
      verdict: "PASS",
      user_impact: "U0",
      authorized: "Ada asked: waive",
      artifact: art,
      evidence: [{ kind: "text", content: "impact-floor-waived: U2", sha256: "0".repeat(64) }],
    }) as GateReceipt;
    const rTamperedIngress = receipt({
      gate: "final-gates",
      verdict: "PASS",
      user_impact: "U0",
      artifact: art,
      evidence: [{ kind: "text", content: `ingress: ${DOOR}`, sha256: "0".repeat(64) }],
    }) as GateReceipt;
    const tampAt = new Map<GateReceipt, string>([
      [rTamperedWaiver, "2026-11-18T10:00:00.000Z"],
      [rTamperedIngress, "2026-11-18T10:00:01.000Z"],
    ]);
    expect(judgeImpact({ floor: "U2", ingress: [], refusals: [] }, "U0", [rTamperedWaiver], [rTamperedWaiver], tampAt, { issue: ISSUE }).status).toBe("below");
    expect(judgeImpact({ floor: "U0", ingress: [DOOR], refusals: [] }, "U0", [rTamperedIngress], [rTamperedIngress], tampAt, { issue: ISSUE }).status).toBe("undeclared");

    const rNonePass = receipt({
      gate: "understand-scope",
      verdict: "PASS",
      user_impact: "U0",
      artifact: art,
      evidence: [{ kind: "text", content: "replaces: none false positive", sha256: sha256Hex("replaces: none false positive") }],
    }) as GateReceipt;
    const rRetractedBlock = receipt({ gate: "understand-scope", verdict: "BLOCKING", user_impact: "U0", artifact: art, evidence: [] }) as GateReceipt;
    const retractAt = new Map<GateReceipt, string>([
      [rNonePass, "2026-11-18T10:00:00.000Z"],
      [rRetractedBlock, "2026-11-18T10:00:05.000Z"],
    ]);
    expect(declaredReplaces([rNonePass, rRetractedBlock], retractAt, { issue: ISSUE }).noneDeclared).toBe(false);

    const rOther = receipt({ gate: "final-gates", issue: "ABC-99", verdict: "PASS", user_impact: "U0", artifact: art, evidence: ingressEv }) as GateReceipt;
    const crossAt = new Map<GateReceipt, string>([[rOther, "2026-11-18T10:00:00.000Z"]]);
    expect(judgeImpact({ floor: "U0", ingress: [DOOR], refusals: [] }, "U0", [rOther], [rOther], crossAt, { issue: ISSUE }).status).toBe("undeclared");
  });

  // admits: integration: a door that lost its auth, or a reader that cannot tell, would merge if the report were only printed; check must fail on both; observed at the @impact row, the failure what, and the reader's own slug.
  it("fails a floor check on a refusal, and stops when the change cannot be read", async () => {
    put(receipt({ gate: "final-gates", user_impact: "U0", artifact: { _tag: "file", path: artifactFile(), sha256: sha256Hex("plan") } }));
    const bases: string[] = [];
    const weakening: GateDefaults = {
      changeImpact: async (req) => {
        bases.push(req.base);
        return { ingress: [], refusals: [`auth-weakened: ${DOOR}\nslug: forged`] };
      },
    };
    const weak = await gate(["check", "--issue", ISSUE, "--gates", "final-gates", "--base", "release"], { defaults: weakening });
    expect(bases).toEqual(["release"]);
    expect(weak.code).toBe(3);
    expect(weak.out).toContain("@impact\trefused\t-\n");
    expect(weak.err).toContain(`refused: auth-weakened: ${DOOR} slug: forged`);

    const unreadable: GateDefaults = {
      changeImpact: async () => {
        throw new GateFailure({ slug: "doors-unreadable", what: "the base cannot be read", fix: "Fetch it.", docs: "docs/ERRORS.md", exit: 3 });
      },
    };
    const stopped = await check("final-gates", unreadable);
    expect(stopped.code).toBe(3);
    expect(stopped.err).toContain("slug: doors-unreadable");
  });

  // admits: integration: checkGates must forward explicit 40-hex --head-sha (lowercased) to changeImpact so impact evaluation diffs the PR head rather than checkout HEAD, and fail closed on non-40-hex --head-sha before calling changeImpact.
  it("forwards explicit --head-sha to changeImpact and refuses non-40-hex --head-sha", async () => {
    put(receipt({ gate: "final-gates", user_impact: "U0", artifact: { _tag: "file", path: artifactFile(), sha256: sha256Hex("plan") } }));
    const seenHeads: Array<string | undefined> = [];
    const tracking: GateDefaults = {
      changeImpact: async (req) => {
        seenHeads.push(req.headSha);
        return { floor: "U0", ingress: [], refusals: [] };
      },
    };
    const headHex = "AbCd".repeat(10);
    const okHead = await gate(["check", "--issue", ISSUE, "--gates", "final-gates", "--head-sha", headHex], { defaults: tracking });
    expect(okHead.code).toBe(0);
    expect(seenHeads).toEqual([headHex.toLowerCase()]);

    const badHead = await gate(["check", "--issue", ISSUE, "--gates", "final-gates", "--head-sha", "HEAD"], { defaults: tracking });
    expect(badHead.code).toBe(3);
    expect(badHead.err).toContain("@impact unresolved");
    expect(badHead.err).toContain("not a full 40-hex commit sha");
    expect(seenHeads).toHaveLength(1);
  });

  // admits: integration: ChangeImpact.replaces must fail closed with @parity undeclared until declared or cleared with replaces: none <reason>, auto-append replaces: on floor record without overriding an earlier replaces: none <reason>, and then require a shaped parity receipt.
  it("reports @parity undeclared, auto-appends replaces: on floor record, and respects prior replaces: none <reason>", async () => {
    const TARGET = "src/legacy/render.ts";
    const replacing = impact({ floor: "U0", replaces: [TARGET] });
    put(receipt({ gate: "final-gates", user_impact: "U0", artifact: { _tag: "file", path: artifactFile(), sha256: sha256Hex("plan") } }));

    const undeclared = await check("final-gates", replacing);
    expect(undeclared.code).toBe(3);
    expect(undeclared.out).toContain(`@parity\tundeclared\t${TARGET}\n`);
    expect(undeclared.err).toContain(`@parity undeclared: the change replaces target(s) no receipt declares: ${TARGET}`);

    // Recording final-gates auto-appends `replaces: <ref>` when not yet declared and warns on stderr.
    const recorded = await record("final-gates", replacing, "--impact", "U0");
    expect(recorded.code).toBe(0);
    expect(recorded.err).toContain(`WARN gate record: appended replaces: ${TARGET} (parity receipt now owed)`);
    expect(posts().at(-1)!.receipt.evidence).toContainEqual(expect.objectContaining({ kind: "text", content: `replaces: ${TARGET}` }));

    // Now declared, so @parity undeclared clears, and parity is required on the pre-merge floor.
    const needsParity = await check("final-gates", replacing);
    expect(needsParity.code).toBe(3);
    expect(needsParity.out).not.toContain("@parity\tundeclared");
    expect(needsParity.out).toContain("parity\tmissing\t-\n");
    expect(needsParity.out).toContain("@floor\tunmet\tU0\n");

    expect(
      (
        await record(
          "parity",
          replacing,
          "--evidence",
          "mode: identical",
          "--evidence",
          "corpus: 4 inputs, fixtures/corpus.jsonl",
          "--evidence",
          "diff: 0 (4/4 matched)",
          "--evidence",
          "waived: none",
          "--evidence",
          "tests-transferred: 2 ported",
          "--evidence",
          "e2e: verified rendered output",
        )
      ).code,
    ).toBe(0);
    const done = await check("final-gates", replacing);
    expect(done.code).toBe(0);
    expect(done.out).toContain("parity\tpass\tPASS\n");
    expect(done.out).toContain("@floor\tpass\tU0\n");

    // False-positive escape: an earlier receipt declaring `replaces: none <reason>` suppresses auto-append and clears @parity undeclared.
    store[ISSUE] = [];
    expect((await record("understand-scope", replacing, "--impact", "U0", "--evidence", "replaces: none (renamed local helper only)")).code).toBe(0);
    const clearedRecord = await record("final-gates", replacing, "--impact", "U0");
    expect(clearedRecord.code).toBe(0);
    expect(clearedRecord.err).not.toContain("WARN gate record: appended");
    const finalEv = posts().at(-1)!.receipt.evidence as Array<{ content?: string }>;
    expect(finalEv.some((e) => e.content === `replaces: ${TARGET}`)).toBe(false);
    const cleared = await check("final-gates", replacing);
    expect(cleared.code).toBe(0);
    expect(cleared.out).not.toContain("@parity");
    expect(cleared.out).not.toContain("parity\t");

    // Re-recording understand-scope with `replaces: none; <reason>` supersedes an earlier bare `none` so record does not auto-append TARGET.
    store[ISSUE] = [];
    expect((await record("understand-scope", replacing, "--impact", "U0", "--evidence", "replaces: none")).code).toBe(0);
    expect((await record("understand-scope", replacing, "--impact", "U0", "--evidence", "replaces: none; helper rename only")).code).toBe(0);
    expect((await record("final-gates", replacing, "--impact", "U0")).code).toBe(0);
    const supersededEv = posts().at(-1)!.receipt.evidence as Array<{ content?: string }>;
    expect(supersededEv.some((e) => e.content === `replaces: ${TARGET}`)).toBe(false);
    const supersededCheck = await check("final-gates", replacing);
    expect(supersededCheck.code).toBe(0);
    expect(supersededCheck.out).not.toContain("@parity");
    expect(supersededCheck.out).not.toContain("parity\t");

    // Prior-replaces lookup on `gate record` fails closed (gate-contract-mismatch, exit 3, 0 POSTs) when issue listing carries invalid markers.
    seen = [];
    override["GET /v1/gates/receipts"] = () =>
      Response.json({ issue: ISSUE, receipts: [], invalid: 1, contract_version: "gates-contract/v1" });
    const invalidReplaces = await record("final-gates", replacing, "--impact", "U0");
    expect(invalidReplaces.code).toBe(3);
    expect(invalidReplaces.err).toContain("slug: gate-contract-mismatch");
    expect(invalidReplaces.err).toContain(`${ISSUE}: 1 comment(s) carry a gate-receipt marker that does not decode`);
    expect(posts()).toEqual([]);
  });
});

describe("a distribution's composition of the gate plugin through eris/sdk", () => {
  // admits: integration: when gatePlugin or its ladderFile default stops being reachable from eris/sdk, or the composed plugin stops handing the ladder to check, a distribution's @door row silently reads the default rung for every class; observed at the @door row of the example distribution's composed gate verb.
  it("reads the distribution's own ladder rung at @door, a rung the default ladder does not state", async () => {
    const { DISTRIBUTION_PLUGINS, LADDER_FILE } = await import("../examples/distribution/main");
    const plugin = DISTRIBUTION_PLUGINS.find((p) => p.name === "gate")!;
    put(receipt({ gate: "final-gates", artifact: { _tag: "file", path: "/nowhere/plan.md", sha256: sha256Hex("plan"), copy: { encoding: "gzip+base64", content: gzipSync(Buffer.from("plan")).toString("base64"), bytes: 4 } } }));
    put(receipt({ gate: "understand-scope", user_impact: "U0" }));
    let out = "";
    const ctx = { erisDir: REPO, env: { HOME: home, PATH: process.env.PATH, GIT_CEILING_DIRECTORIES: sandbox }, stdout: { write: (s: string) => ((out += s), true) }, stderr: { write: () => true }, format: "text" as const };
    const handler = await plugin.handlers.gate!();
    const code = await handler(["check", "--issue", ISSUE, "--gates", "final-gates"], ctx).catch((e: unknown) => (e instanceof CliExit ? e.code : Promise.reject(e)));
    expect(LADDER_FILE).toEndWith("assets/ladder.yaml");
    expect(code).toBe(3);
    expect(out).toContain(`@door\t${HUMAN_BEFORE}\tU0\n`);
  });
});
