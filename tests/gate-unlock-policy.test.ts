/**
 * `eris gate check --unlock merge` honoring repo-root `gates.yaml` (`gates-policy@2`):
 * matching receipt rules (object and `receipt:<gate>` shorthand, `allow_skipped`,
 * `require_human_grant`, negation globs, newline-safe globs, `surfaces:` taxonomy),
 * `@policy-rule` and `@dispatch` output, refusal naming rule and matched file,
 * fail-closed invalid/unreadable/symlinked `gates.yaml`, base-policy immutability,
 * two-way `.claude/surfaces.yml` interaction, and compiled binary-oracle parity.
 */

import { afterAll, beforeAll, beforeEach, describe, expect, it, setDefaultTimeout } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  gatesPolicyIssuesText,
  type GateReviewReport,
  isSafeGatesPolicyGlob,
  matchGatesPolicy,
  reviewReportDigest,
  sha256Hex,
  unionGatesPolicyMatches,
  validateGatesPolicyYaml,
} from "eris/gates-contract";
import { CliExit, type GateDefaults, type GateDeps, type GateReviews, gateHandler } from "eris/sdk";
import { ERIS, oracleEnv } from "./helpers/blackbox";
import { type FakeGh, fakeGh } from "./helpers/fake-gh";
import { reviewed } from "./helpers/reviewed";

setDefaultTimeout(60_000);

const REPO = resolve(import.meta.dir, "..");
const ORG = "01HZX3K5Q8W2N4R6T8V0Y2B4D6";
const LOGIN = ["sib", ORG, "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_AbCdE"].join("_");
const ISSUE = "ABC-77";
const LEDGER = "ABC-98";
const DOCTRINE_UNLOCK_ON = `active: auto

## auto
Auto unlock.
\`\`\`yaml
policy:
  signoff:
    unlock: on
\`\`\`
`;

const AUTH_POLICY = `schema: gates-policy@2

surfaces:
  auth:
    class_taxonomy: docs/dev/surfaces/auth.md

rules:
  - id: auth
    when:
      paths:
        - src/auth/**
        - "!src/auth/ignored/**"
    require:
      - receipt: audit-surfaces
        allow_skipped: false
      - receipt: adversarial-review
        allow_skipped: false

  - id: auth-tag
    when:
      surface:
        - auth
    require:
      - receipt: audit-surfaces
        allow_skipped: false
      - receipt: adversarial-review
        allow_skipped: false
`;

const AUDIT_ONLY_POLICY = `schema: gates-policy@2

rules:
  - id: sensitive-config
    when:
      paths:
        - src/config/**
    require:
      - receipt: audit-surfaces
        allow_skipped: false
`;

const VOCAB_AUTH = "# Auth\n\n## AU1: Fail open\n\nFail closed.\n";
const SKILL_SHA = "b".repeat(64);
const HARNESS_SHA = "c".repeat(40);

interface StoredRow {
  comment_id: string;
  created_at: string;
  marker_version: "v2";
  payload: Record<string, unknown>;
}

let sandbox: string;
let home: string;
let gh: FakeGh;
let server: ReturnType<typeof Bun.serve>;
let store: Record<string, StoredRow[]>;
let clock: number;

const at = () => new Date(Date.UTC(2026, 11, 1, 10, 0, clock++)).toISOString();

function git(dir: string, args: string[]): string {
  const r = spawnSync("git", args, {
    cwd: dir,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_AUTHOR_NAME: "Ada",
      GIT_AUTHOR_EMAIL: "ada@example.com",
      GIT_COMMITTER_NAME: "Ada",
      GIT_COMMITTER_EMAIL: "ada@example.com",
    },
  });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")} failed in ${dir}: ${r.stderr}`);
  return r.stdout.trim();
}

function seedReceipt(issue: string, gate: string, artifact: Record<string, unknown>, extra: Record<string, unknown> = {}) {
  const payload = {
    schema: "gate-receipt@v2",
    gate,
    issue,
    verdict: "PASS",
    artifact,
    actor: "ada@example.com",
    evidence: [],
    recorded_at: at(),
    ...extra,
  };
  (store[issue] ??= []).push({ comment_id: `seed-${clock}`, created_at: at(), marker_version: "v2", payload });
}

const freshReviews: GateReviews = {
  freshness: async ({ report }) => ({
    main: {
      skill: { sha256: report.reviewer.skill.sha256, mainSha: HARNESS_SHA },
      vocabulary: { sha256: report.reviewer.vocabulary.sha256 },
    },
    classes: [...report.classes_checked],
  }),
};

async function runGate(args: string[], defaults: GateDefaults = {}, deps: GateDeps = {}, extraEnv: Record<string, string | undefined> = {}) {
  if (deps.cwd !== undefined) {
    const head = git(deps.cwd, ["rev-parse", "HEAD"]);
    gh.list([[1, head, [head]]]);
  }
  let out = "";
  let err = "";
  const ctx = {
    erisDir: REPO,
    env: { PATH: gh.path, HOME: home, GIT_CEILING_DIRECTORIES: sandbox, ...extraEnv },
    stdout: { write: (s: string) => ((out += s), true) },
    stderr: { write: (s: string) => ((err += s), true) },
    isTty: false,
    format: "text" as const,
  };
  try {
    const code = await gateHandler(defaults, { home, now: () => new Date("2026-12-01T12:00:00.000Z"), sleep: async () => {}, jitter: () => 0, ...deps })(args, ctx);
    return { code, out, err };
  } catch (e) {
    if (e instanceof CliExit) return { code: e.code, out, err };
    throw e;
  }
}

async function runErisCli(args: string[], cwd: string) {
  const head = git(cwd, ["rev-parse", "HEAD"]);
  gh.list([[1, head, [head]]]);
  const proc = Bun.spawn([ERIS, ...args], {
    cwd,
    env: {
      PATH: gh.path,
      HOME: home,
      GIT_CEILING_DIRECTORIES: sandbox,
      NO_COLOR: "1",
      ...oracleEnv(),
    },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  return { code, out, err };
}

interface RepoFixture {
  repo: string;
  baseSha: string;
  headSha: string;
  doctrineFile: string;
  artifactFor: (relPath: string, commit?: string) => Record<string, unknown>;
}

function makePolicyRepo(
  name: string,
  opts: {
    basePolicy?: string | null;
    headPolicy?: string | null;
    surfacesYml?: string | null;
    editFile?: string;
    editContent?: string;
    extraBaseFiles?: Record<string, string>;
  } = {},
): RepoFixture {
  const repo = realpathSync(mkdtempSync(join(sandbox, `${name}-`)));
  git(repo, ["init", "-b", "main"]);
  git(repo, ["remote", "add", "origin", "https://github.com/acme/shop.git"]);
  mkdirSync(join(repo, "src", "auth", "ignored"), { recursive: true });
  mkdirSync(join(repo, "src", "config"), { recursive: true });
  mkdirSync(join(repo, "docs", "dev", "surfaces"), { recursive: true });
  writeFileSync(join(repo, "README.md"), "# widgets\n");
  writeFileSync(join(repo, "src", "auth", "login.ts"), "export const v = 1;\n");
  writeFileSync(join(repo, "src", "auth", "ignored", "notes.ts"), "export const n = 1;\n");
  writeFileSync(join(repo, "src", "config", "flags.ts"), "export const f = 1;\n");
  writeFileSync(join(repo, "docs", "dev", "surfaces", "auth.md"), VOCAB_AUTH);
  if (opts.basePolicy !== null) {
    writeFileSync(join(repo, "gates.yaml"), opts.basePolicy ?? AUTH_POLICY);
  }
  if (opts.surfacesYml !== undefined && opts.surfacesYml !== null) {
    mkdirSync(join(repo, ".claude"), { recursive: true });
    writeFileSync(join(repo, ".claude", "surfaces.yml"), opts.surfacesYml);
  }
  for (const [rel, body] of Object.entries(opts.extraBaseFiles ?? {})) {
    const abs = join(repo, rel);
    mkdirSync(resolve(abs, ".."), { recursive: true });
    writeFileSync(abs, body);
  }
  git(repo, ["add", "-A"]);
  git(repo, ["commit", "-m", "base"]);
  git(repo, ["update-ref", "refs/remotes/origin/main", "HEAD"]);
  const baseSha = git(repo, ["rev-parse", "HEAD"]);

  git(repo, ["checkout", "-b", "feat"]);
  const editFile = opts.editFile ?? "src/auth/login.ts";
  const editAbs = join(repo, editFile);
  mkdirSync(resolve(editAbs, ".."), { recursive: true });
  writeFileSync(editAbs, opts.editContent ?? "export const v = 2;\n");
  if (opts.headPolicy !== undefined) {
    if (opts.headPolicy === null) rmSync(join(repo, "gates.yaml"), { force: true });
    else writeFileSync(join(repo, "gates.yaml"), opts.headPolicy);
  }
  git(repo, ["add", "-A"]);
  git(repo, ["commit", "-m", "feature edit"]);
  git(repo, ["update-ref", "refs/remotes/origin/feat", "HEAD"]);
  const headSha = git(repo, ["rev-parse", "HEAD"]);

  const doctrineFile = join(sandbox, `${name}-doctrine.md`);
  writeFileSync(doctrineFile, DOCTRINE_UNLOCK_ON);

  const artifactFor = (relPath: string, commit = headSha) => ({
    _tag: "git",
    repo: "acme/shop",
    ref: "feat",
    commit,
    path: relPath,
    sha256: sha256Hex(readFileSync(join(repo, relPath))),
  });

  return { repo, baseSha, headSha, doctrineFile, artifactFor };
}

beforeAll(() => {
  mkdirSync(join(REPO, ".scratch"), { recursive: true });
  sandbox = realpathSync(mkdtempSync(join(REPO, ".scratch", "gate-unlock-policy-")));
  gh = fakeGh(sandbox);
  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const url = new URL(req.url);
      if (req.method === "GET" && url.pathname === "/v1/gates/receipts") {
        const issue = url.searchParams.get("issue") ?? "";
        const receipts = (store[issue] ?? []).map((r) => ({
          comment_id: r.comment_id,
          created_at: r.created_at,
          marker_version: r.marker_version,
          payload: r.payload,
          source: "marker",
          record_sha256: null,
          author: { kind: "app", name: null },
        }));
        return Response.json({ issue, receipts, invalid: 0, contract_version: "gates-contract/v1" });
      }
      if (req.method === "GET" && url.pathname.startsWith("/v1/gates/artifacts/")) {
        return Response.json({ status: 404, code: "artifact_not_found" }, { status: 404, headers: { "content-type": "application/problem+json" } });
      }
      return Response.json({ status: 404, code: "not_found" }, { status: 404, headers: { "content-type": "application/problem+json" } });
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
  clock = 0;
});

describe("gate check --unlock merge with gates.yaml (gates-policy@2)", () => {
  // admits: integration: a repo with gates.yaml (and no .claude/surfaces.yml) whose rule matches changed files and requires receipt gates must never return @unlock not-needed merge while receipts are missing, must emit @policy-rule and @dispatch, and must name the rule and matched file in output and refusal.
  it("blocks missing required gates.yaml receipts, emits @dispatch, and names the triggering rule and matched file (unit + compiled binary)", async () => {
    /** When unlock.ts ignores gates.yaml, editing src/auth/login.ts in a gates.yaml-only repo exits 0 with @unlock not-needed merge instead of failing closed with @policy-rule, @dispatch, and rule/file details — observed via runGate and the compiled ERIS / ERIS_BIN binary. */
    const f = makePolicyRepo("matching-missing");

    for (const [label, res] of [
      ["in-process", await runGate(["check", "--issue", ISSUE, "--unlock", "merge", "--base", f.baseSha, "--doctrine", f.doctrineFile], { reviews: freshReviews }, { cwd: f.repo })],
      ["binary-oracle", await runErisCli(["gate", "check", "--issue", ISSUE, "--unlock", "merge", "--base", f.baseSha, "--doctrine", f.doctrineFile], f.repo)],
    ] as const) {
      expect(res.code, label).toBe(3);
      expect(res.out, label).not.toContain("@unlock\tnot-needed\tmerge");
      expect(res.out, label).toContain("@policy-rule\tauth\tsrc/auth/login.ts\n");
      expect(res.out, label).toContain("audit-surfaces\tmissing\t-\n");
      expect(res.out, label).toContain("adversarial-review\tmissing\t-\n");
      expect(res.out, label).toContain(`@dispatch\tadversarial-review\teris loop launch adversarial-review ${ISSUE} --cwd ${f.repo} --runtime opencode --pool neon --unclaimed\n`);
      expect(res.out, label).toContain("@unlock\thuman\tmerge\n");
      expect(res.err, label).toContain("slug: gate-unlock-human");
      expect(res.err, label).toContain("gates.yaml");
      expect(res.err, label).toContain("auth");
      expect(res.err, label).toContain("src/auth/login.ts");
    }
  });

  // admits: integration: non-matching diffs (unrelated files or !negated paths in gates.yaml) must remain @unlock not-needed merge with exit 0 and no spurious @policy-rule or @dispatch.
  it("returns @unlock not-needed merge when changed files do not match any gates.yaml rule or are excluded by negation (unit + compiled binary)", async () => {
    /** When gates.yaml rule matching fires unconditionally or ignores !negation globs or surface-only rules (auth-tag), unrelated README.md or negated paths fail closed erroneously — observed via runGate and ERIS / ERIS_BIN. */
    const unrelated = makePolicyRepo("non-matching-readme", { editFile: "README.md", editContent: "# updated\n" });
    for (const [label, res] of [
      ["readme in-process", await runGate(["check", "--issue", ISSUE, "--unlock", "merge", "--base", unrelated.baseSha, "--doctrine", unrelated.doctrineFile], { reviews: freshReviews }, { cwd: unrelated.repo })],
      ["readme binary-oracle", await runErisCli(["gate", "check", "--issue", ISSUE, "--unlock", "merge", "--base", unrelated.baseSha, "--doctrine", unrelated.doctrineFile], unrelated.repo)],
    ] as const) {
      expect(res.code, label).toBe(0);
      expect(res.out, label).toBe("@unlock\tnot-needed\tmerge\n");
      expect(res.out, label).not.toContain("@policy-rule");
      expect(res.out, label).not.toContain("@dispatch");
    }

    const negated = makePolicyRepo("non-matching-negated", { editFile: "src/auth/ignored/notes.ts", editContent: "export const n = 2;\n" });
    const negRes = await runGate(["check", "--issue", ISSUE, "--unlock", "merge", "--base", negated.baseSha, "--doctrine", negated.doctrineFile], { reviews: freshReviews }, { cwd: negated.repo });
    expect(negRes.code).toBe(0);
    expect(negRes.out).toBe("@unlock\tnot-needed\tmerge\n");
  });

  // admits: integration: passing head-bound receipts (review-report@1 for review gates with reviews seam, plain PASS for non-review gates in both unit and compiled binary, and human door-signoff fallback) must unlock cleanly while stale/bare/wrong-surface/blocking/disallowed-skipped receipts stay refused.
  it("passes once required gates.yaml receipts pass at HEAD and refuses blocking, disallowed skipped, bare review, wrong-surface, and stale-head receipts", async () => {
    /** When unlock.ts fails to verify head-binding, review-report@1, surface taxonomy, allow_skipped: false, or fails to accept passing receipts, either weak receipts slip through or valid receipts stay blocked — observed via runGate and ERIS / ERIS_BIN. */
    const f = makePolicyRepo("passing-and-failing");

    // 1. SKIPPED with allow_skipped: false fails closed and emits @dispatch for adversarial-review.
    seedReceipt(ISSUE, "audit-surfaces", f.artifactFor("src/auth/login.ts"), { verdict: "PASS" });
    seedReceipt(ISSUE, "adversarial-review", f.artifactFor("src/auth/login.ts"), { verdict: "SKIPPED", authorized: "Ada asked: skip review" });
    const skipped = await runGate(["check", "--issue", ISSUE, "--unlock", "merge", "--base", f.baseSha, "--doctrine", f.doctrineFile], { reviews: freshReviews }, { cwd: f.repo });
    expect(skipped.code).toBe(3);
    expect(skipped.out).toContain("adversarial-review\tskipped\tSKIPPED\n");
    expect(skipped.out).toContain("@dispatch\tadversarial-review\t");
    expect(skipped.err).toContain("allow_skipped: false");

    // 2. BLOCKING at HEAD refuses WITHOUT re-dispatching (anti verdict-shopping); BLOCKING at older commit emits @dispatch.
    store = {};
    seedReceipt(ISSUE, "audit-surfaces", f.artifactFor("src/auth/login.ts"), { verdict: "PASS" });
    seedReceipt(ISSUE, "adversarial-review", f.artifactFor("src/auth/login.ts"), { verdict: "BLOCKING" });
    const blockingHead = await runGate(["check", "--issue", ISSUE, "--unlock", "merge", "--base", f.baseSha, "--doctrine", f.doctrineFile], { reviews: freshReviews }, { cwd: f.repo });
    expect(blockingHead.code).toBe(3);
    expect(blockingHead.out).toContain("adversarial-review\tblocking\tBLOCKING\n");
    expect(blockingHead.out).not.toContain("@dispatch\tadversarial-review\t");

    store = {};
    seedReceipt(ISSUE, "audit-surfaces", f.artifactFor("src/auth/login.ts"), { verdict: "PASS" });
    seedReceipt(ISSUE, "adversarial-review", f.artifactFor("src/auth/login.ts", f.baseSha), { verdict: "BLOCKING" });
    const blockingOld = await runGate(["check", "--issue", ISSUE, "--unlock", "merge", "--base", f.baseSha, "--doctrine", f.doctrineFile], { reviews: freshReviews }, { cwd: f.repo });
    expect(blockingOld.code).toBe(3);
    expect(blockingOld.out).toContain("@dispatch\tadversarial-review\t");

    // 3. Bare PASS adversarial-review without review-report@1 fails closed as no-report.
    store = {};
    seedReceipt(ISSUE, "audit-surfaces", f.artifactFor("src/auth/login.ts"), { verdict: "PASS" });
    seedReceipt(ISSUE, "adversarial-review", f.artifactFor("src/auth/login.ts"), { verdict: "PASS" });
    const noReport = await runGate(["check", "--issue", ISSUE, "--unlock", "merge", "--base", f.baseSha, "--doctrine", f.doctrineFile], { reviews: freshReviews }, { cwd: f.repo });
    expect(noReport.code).toBe(3);
    expect(noReport.out).toContain("adversarial-review\tno-report\tPASS\n");

    // 4. Review report for the wrong surface fails as wrong-surface; report for `auth` with docs/dev/surfaces/auth.md passes!
    store = {};
    seedReceipt(ISSUE, "audit-surfaces", f.artifactFor("src/auth/login.ts"), { verdict: "PASS" });
    const wrongSurfaceReceipt = reviewed(
      { actor: "reviewer@example.com" },
      { dir: f.repo, base: f.baseSha, head: f.headSha, surface: "secrets", vocabulary: "docs/dev/surfaces/secrets.md" },
    );
    seedReceipt(ISSUE, "adversarial-review", f.artifactFor("src/auth/login.ts"), {
      actor: "reviewer@example.com",
      evidence: wrongSurfaceReceipt.evidence,
    });
    const wrongSurf = await runGate(["check", "--issue", ISSUE, "--unlock", "merge", "--base", f.baseSha, "--doctrine", f.doctrineFile], { reviews: freshReviews }, { cwd: f.repo });
    expect(wrongSurf.code).toBe(3);
    expect(wrongSurf.out).toContain("adversarial-review\twrong-surface\tPASS\n");

    const goodReview = reviewed(
      { actor: "reviewer@example.com" },
      { dir: f.repo, base: f.baseSha, head: f.headSha, surface: "auth", vocabulary: "docs/dev/surfaces/auth.md" },
    );
    seedReceipt(ISSUE, "adversarial-review", f.artifactFor("src/auth/login.ts"), {
      actor: "reviewer@example.com",
      evidence: goodReview.evidence,
    });
    const passed = await runGate(["check", "--issue", ISSUE, "--unlock", "merge", "--base", f.baseSha, "--doctrine", f.doctrineFile], { reviews: freshReviews }, { cwd: f.repo });
    expect(passed.code).toBe(0);
    expect(passed.out).toContain("@policy-rule\tauth\tsrc/auth/login.ts\n");
    expect(passed.out).toContain("audit-surfaces\tpass\tPASS\n");
    expect(passed.out).toContain("adversarial-review\tpass\tPASS\n");
    expect(passed.out).toContain("@unlock\tunlocked\tmerge\n");

    // 5. Compiled binary oracle: non-review receipt rule passes directly when head-bound PASS receipt exists (even without --doctrine).
    store = {};
    const cfg = makePolicyRepo("binary-passing-audit", {
      basePolicy: AUDIT_ONLY_POLICY,
      editFile: "src/config/flags.ts",
      editContent: "export const f = 2;\n",
    });
    const cfgMissing = await runErisCli(["gate", "check", "--issue", ISSUE, "--unlock", "merge", "--base", cfg.baseSha], cfg.repo);
    expect(cfgMissing.code).toBe(3);
    expect(cfgMissing.out).toContain("@policy-rule\tsensitive-config\tsrc/config/flags.ts\n");
    expect(cfgMissing.out).toContain("audit-surfaces\tmissing\t-\n");
    expect(cfgMissing.err).toContain("gates.yaml rule sensitive-config (src/config/flags.ts)");

    seedReceipt(ISSUE, "audit-surfaces", cfg.artifactFor("src/config/flags.ts"), { verdict: "PASS" });
    const cfgPassed = await runErisCli(["gate", "check", "--issue", ISSUE, "--unlock", "merge", "--base", cfg.baseSha], cfg.repo);
    expect(cfgPassed.code).toBe(0);
    expect(cfgPassed.out).toContain("@policy-rule\tsensitive-config\tsrc/config/flags.ts\n");
    expect(cfgPassed.out).toContain("audit-surfaces\tpass\tPASS\n");
    expect(cfgPassed.out).toContain("@unlock\tunlocked\tmerge\n");
  });

  // admits: boundary-io: unreadable, malformed, wrong-schema, duplicate-id, raw-token, or symlinked gates.yaml must fail closed with gate-policy-invalid (exit 3) even on unrelated diffs, across unit and compiled binary.
  it("fails closed with gate-policy-invalid on unreadable, invalid, or symlinked gates.yaml (unit + compiled binary)", async () => {
    /** When unlock.ts swallows parse/read errors or ignores invalid gates.yaml on unrelated diffs, broken policies degrade into @unlock not-needed merge — observed via runGate and ERIS / ERIS_BIN. */
    const badPolicies: ReadonlyArray<readonly [string, string]> = [
      ["syntax-error", "schema: gates-policy@2\nrules: [\n"],
      ["wrong-schema", "schema: gates-policy@1\nrules: []\n"],
      ["missing-rules", "schema: gates-policy@2\n"],
      ["duplicate-rule-id", "schema: gates-policy@2\nrules:\n  - id: auth\n    when:\n      paths: [src/auth/**]\n    require:\n      - receipt:adversarial-review\n  - id: auth\n    when:\n      paths: [src/other/**]\n    require:\n      - receipt:audit-surfaces\n"],
      ["unknown-when-key", "schema: gates-policy@2\nrules:\n  - id: auth\n    when:\n      path: [src/auth/**]\n    require:\n      - receipt:adversarial-review\n"],
      ["raw-token", "schema: gates-policy@2\nreceipts:\n  token: secret\nrules: []\n"],
      ["bad-receipt-shorthand", "schema: gates-policy@2\nrules:\n  - id: auth\n    when:\n      paths: [src/auth/**]\n    require:\n      - \"receipt:\"\n"],
    ];

    for (const [label, body] of badPolicies) {
      const f = makePolicyRepo(`bad-${label}`, { basePolicy: body, editFile: "README.md", editContent: "# doc\n" });
      const r = await runGate(["check", "--issue", ISSUE, "--unlock", "merge", "--base", f.baseSha, "--doctrine", f.doctrineFile], {}, { cwd: f.repo });
      expect(r.code, label).toBe(3);
      expect(r.out, label).not.toContain("@unlock\tnot-needed");
      expect(r.err, label).toContain("slug: gate-policy-invalid");
      expect(r.err, label).toContain("gates.yaml");
    }

    // Compiled binary oracle on invalid gates.yaml at base AND unreadable directory/symlink in working tree.
    const binBad = makePolicyRepo("bin-bad", { basePolicy: "schema: wrong\nrules: []\n", editFile: "README.md", editContent: "# doc\n" });
    const binBadRes = await runErisCli(["gate", "check", "--issue", ISSUE, "--unlock", "merge", "--base", binBad.baseSha], binBad.repo);
    expect(binBadRes.code).toBe(3);
    expect(binBadRes.out).not.toContain("@unlock\tnot-needed");
    expect(binBadRes.err).toContain("slug: gate-policy-invalid");

    // Symlinked gates.yaml in repo fails closed.
    const sym = makePolicyRepo("sym-policy", { basePolicy: null, editFile: "README.md", editContent: "# doc\n" });
    writeFileSync(join(sym.repo, "other.yaml"), AUTH_POLICY);
    symlinkSync("other.yaml", join(sym.repo, "gates.yaml"));
    git(sym.repo, ["add", "-A"]);
    git(sym.repo, ["commit", "-m", "symlink gates.yaml"]);
    const symRes = await runErisCli(["gate", "check", "--issue", ISSUE, "--unlock", "merge", "--base", sym.baseSha], sym.repo);
    expect(symRes.code).toBe(3);
    expect(symRes.err).toContain("slug: gate-policy-invalid");
    expect(symRes.err).toContain("symlink");

    // Unreadable gates.yaml (directory in working tree) fails closed.
    const dirPolicy = makePolicyRepo("dir-policy", { basePolicy: null, editFile: "README.md", editContent: "# doc\n" });
    mkdirSync(join(dirPolicy.repo, "gates.yaml"), { recursive: true });
    const dirRes = await runGate(["check", "--issue", ISSUE, "--unlock", "merge", "--base", dirPolicy.baseSha], {}, { cwd: dirPolicy.repo });
    expect(dirRes.code).toBe(3);
    expect(dirRes.err).toContain("slug: gate-policy-invalid");
  });

  // admits: integration: AU5 base-policy immutability and two-way .claude/surfaces.yml interaction — a PR cannot drop gates.yaml at HEAD to escape base rules, nor bypass gates.yaml via a two-way surface door; string receipt:<gate> shorthand and allow_skipped: true / require_human_grant: true work as specified.
  it("enforces merge-base gates.yaml when PR deletes or weakens it, holds even on two-way .claude/surfaces.yml merges, and honors receipt:<gate> shorthand, allow_skipped: true, and require_human_grant: true", async () => {
    /** When unlock.ts reads only HEAD gates.yaml or short-circuits on two-way .claude/surfaces.yml doors, a PR escapes its own bar — observed via runGate. */
    // 1. PR deletes gates.yaml at HEAD -> merge-base gates.yaml still blocks src/auth/login.ts!
    const deleted = makePolicyRepo("deleted-at-head", { basePolicy: AUTH_POLICY, headPolicy: null });
    const delRes = await runGate(["check", "--issue", ISSUE, "--unlock", "merge", "--base", deleted.baseSha, "--doctrine", deleted.doctrineFile], { reviews: freshReviews }, { cwd: deleted.repo });
    expect(delRes.code).toBe(3);
    expect(delRes.out).toContain("@policy-rule\tauth\tsrc/auth/login.ts\n");
    expect(delRes.out).toContain("@dispatch\tadversarial-review\t");

    // 2. Two-way .claude/surfaces.yml crossing + matching gates.yaml rule still blocks until gates.yaml receipt passes.
    const twoWayRepo = makePolicyRepo("two-way-plus-policy", {
      basePolicy: `schema: gates-policy@2\nrules:\n  - id: auth-shorthand\n    when:\n      paths:\n        - src/auth/**\n    require:\n      - receipt:adversarial-review\n`,
      surfacesYml: `surfaces:\n  auth:\n    paths: ["src/auth/**"]\n    ledger: ${LEDGER}\n    one_way_unlock:\n      merge: [posture-check]\n`,
    });
    seedReceipt(ISSUE, "understand-scope", twoWayRepo.artifactFor("src/auth/login.ts"), { user_impact: "U1" });
    seedReceipt(ISSUE, "define-future", twoWayRepo.artifactFor("src/auth/login.ts"), {
      evidence: [{ kind: "text", content: "door: two-way (+0 -0 ~0)", sha256: sha256Hex("door: two-way (+0 -0 ~0)") }],
    });
    const twRes = await runGate(["check", "--issue", ISSUE, "--unlock", "merge", "--base", twoWayRepo.baseSha, "--doctrine", twoWayRepo.doctrineFile], { reviews: freshReviews }, { cwd: twoWayRepo.repo });
    expect(twRes.code).toBe(3);
    expect(twRes.out).not.toContain("@unlock\tnot-needed\tmerge");
    expect(twRes.out, twRes.err).toContain("@door\ttwo-way\t");
    expect(twRes.out).toContain("@policy-rule\tauth-shorthand\tsrc/auth/login.ts\n");
    expect(twRes.out).toContain("@dispatch\tadversarial-review\t");

    // 3. allow_skipped: true allows authorized SKIPPED; require_human_grant: true rejects non-human PASS and accepts human-granted PASS.
    store = {};
    const flagsRepo = makePolicyRepo("policy-flags", {
      basePolicy: `schema: gates-policy@2
rules:
  - id: release-check
    when:
      paths:
        - src/config/**
    require:
      - receipt: smoke-test
        allow_skipped: true
      - receipt: release-approval
        allow_skipped: false
        require_human_grant: true
`,
      editFile: "src/config/flags.ts",
      editContent: "export const f = 3;\n",
    });
    seedReceipt(ISSUE, "smoke-test", flagsRepo.artifactFor("src/config/flags.ts"), { verdict: "SKIPPED", authorized: "Ada asked: not needed" });
    seedReceipt(ISSUE, "release-approval", flagsRepo.artifactFor("src/config/flags.ts"), { verdict: "PASS" });
    const noGrant = await runGate(["check", "--issue", ISSUE, "--unlock", "merge", "--base", flagsRepo.baseSha], {}, { cwd: flagsRepo.repo });
    expect(noGrant.code).toBe(3);
    expect(noGrant.out).toContain("smoke-test\tskipped\tSKIPPED\n");
    expect(noGrant.err).toContain("no human grant");

    seedReceipt(ISSUE, "release-approval", flagsRepo.artifactFor("src/config/flags.ts"), { verdict: "PASS", authorized: "Ada asked: approved" });
    const withGrant = await runGate(["check", "--issue", ISSUE, "--unlock", "merge", "--base", flagsRepo.baseSha], {}, { cwd: flagsRepo.repo });
    expect(withGrant.code).toBe(0);
    expect(withGrant.out).toContain("release-approval\tpass\tPASS\n");
    expect(withGrant.out).toContain("@unlock\tunlocked\tmerge\n");
  });

  // admits: algorithmic: pure gates-policy@2 validation and matching must accept valid policies (including !negation, newline-in-filename **, effort, branches, and monotonic union across sides) and reject anchors, aliases, merge keys, multi-doc, unsafe globs, unknown keys, and raw tokens.
  it("validates and matches gates-policy@2 deterministically and fails closed on malformed constructs", () => {
    /** When validateGatesPolicyYaml or matchGatesPolicy accepts malformed YAML constructs or misses newline filenames / negations / monotonic unions, gates.yaml rules either silently drop or fail open — observed directly on the pure contract functions. */
    const valid = validateGatesPolicyYaml(`schema: gates-policy@2
packs:
  - launch-readiness@1
receipts:
  path: .gates/receipts
  jwks_path: .gates/jwks.json
surfaces:
  auth:
    class_taxonomy: docs/dev/surfaces/auth.md
rules:
  - id: auth
    when:
      paths:
        - "plugins/mandate/**/*"
        - "!plugins/mandate/README.md"
    require:
      - launch-readiness@1
      - receipt: adversarial-review
        allow_skipped: false
        effort: high
      - receipt:audit-surfaces
`);
    expect(valid.ok).toBe(true);
    if (!valid.ok) return;
    expect(valid.value.rules[0]!.receipts).toEqual([
      { gate: "adversarial-review:high", allow_skipped: false, require_human_grant: false },
      { gate: "audit-surfaces", allow_skipped: false, require_human_grant: false },
    ]);

    // Matches newline-containing filenames under **/* while honoring !negation.
    const matched = matchGatesPolicy(valid.value, {
      changedFiles: ["plugins/mandate/a\nb.ts", "plugins/mandate/README.md", "docs/GATE.md"],
    });
    expect(matched).toHaveLength(1);
    expect(matched[0]!.id).toBe("auth");
    expect(matched[0]!.matched_files).toEqual(["plugins/mandate/a\nb.ts"]);
    expect(matched[0]!.surface).toEqual({ name: "auth", class_taxonomy: "docs/dev/surfaces/auth.md" });

    // Monotonic union keeps stricter allow_skipped: false and require_human_grant: true across base and head.
    const looser = validateGatesPolicyYaml(`schema: gates-policy@2
rules:
  - id: auth
    when:
      paths: [src/a.ts]
    require:
      - receipt: audit-surfaces
        allow_skipped: true
        require_human_grant: false
`);
    const stricter = validateGatesPolicyYaml(`schema: gates-policy@2
rules:
  - id: auth
    when:
      paths: [src/b.ts]
    require:
      - receipt: audit-surfaces
        allow_skipped: false
        require_human_grant: true
`);
    expect(looser.ok && stricter.ok).toBe(true);
    if (looser.ok && stricter.ok) {
      const merged = unionGatesPolicyMatches([
        matchGatesPolicy(looser.value, { changedFiles: ["src/a.ts", "src/b.ts"] }),
        matchGatesPolicy(stricter.value, { changedFiles: ["src/a.ts", "src/b.ts"] }),
      ]);
      expect(merged).toHaveLength(1);
      expect(merged[0]!.matched_files).toEqual(["src/a.ts", "src/b.ts"]);
      expect(merged[0]!.receipts).toEqual([{ gate: "audit-surfaces", allow_skipped: false, require_human_grant: true }]);
    }

    // Unsafe globs and forbidden YAML constructs fail closed.
    expect(isSafeGatesPolicyGlob("!src/auth/**")).toBe(true);
    expect(isSafeGatesPolicyGlob("!/etc/passwd")).toBe(false);
    expect(isSafeGatesPolicyGlob("src/../escape/**")).toBe(false);
    for (const bad of [
      "schema: gates-policy@2\nrules: []\n---\nschema: gates-policy@2\nrules: []\n",
      "schema: gates-policy@2\nrules: &r []\n",
      "schema: gates-policy@2\nunknown_top: 1\nrules: []\n",
      "schema: gates-policy@2\nrules:\n  - id: auth\n    require:\n      - receipt: audit-surfaces\n        token: raw-secret\n",
      "schema: gates-policy@2\nrules:\n  - id: auth\n    require:\n      - reciept: audit-surfaces\n",
      "schema: gates-policy@2\nrules:\n  - id: auth\n    require:\n      - receipt: audit-surfaces\n        allow_skip: false\n",
    ]) {
      const res = validateGatesPolicyYaml(bad);
      expect(res.ok, bad).toBe(false);
      if (!res.ok) expect(gatesPolicyIssuesText(res.issues).length).toBeGreaterThan(0);
    }
  });
});
