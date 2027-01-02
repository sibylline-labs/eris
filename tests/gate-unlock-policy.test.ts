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
  doorSignoffScope,
  GATES_POLICY_MAX_BYTES,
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
import { liveGit } from "../plugins/gate/git";
import { unjudgedCrossing } from "../plugins/gate/landing";
import { resolveMandateRecord } from "../plugins/gate/mandate";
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

const freshReviewsNoSkills: GateReviews = {
  freshness: async ({ report }) => ({
    main: {
      skill: { sha256: report.reviewer.skill.sha256, mainSha: HARNESS_SHA },
      vocabulary: { sha256: report.reviewer.vocabulary.sha256 },
    },
    classes: [...report.classes_checked],
  }),
};

const freshReviews: GateReviews = {
  skills: ["code-quality-review"],
  freshness: freshReviewsNoSkills.freshness,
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

  // admits: integration: schema parity with gates-action — config, attestation_trust, receipts.*, and receipt_path validate cleanly; deprecated receipt req path key and mutually exclusive/invalid fields fail closed.
  it("accepts gates-action schema parity fields (config, attestation_trust, receipts.*, receipt_path) and rejects drift", async () => {
    /** When TOP_LEVEL_KEYS / RECEIPTS_CONFIG_KEYS / RECEIPT_REQ_KEYS omit config, attestation_trust, receipt_path, or receipts.*, real gates-policy@2 files fail with gate-policy-invalid on unrelated edits — observed on validateGatesPolicyYaml and checkUnlock. */
    const policy = `schema: gates-policy@2
packs:
  - launch-readiness@1
attestation_trust: .gates/trust.json
config:
  launch-readiness/zero-internal-leak:
    allow_paths:
      - .gitattributes
receipts:
  issue: ABC-77
  path: .gates/receipts
  token_env: GATES_TOKEN
  jwks_path: .gates/jwks.json
  expected_org_id: org_123
  expected_issuer: https://issuer.example
  allow_insecure_http: false
rules:
  - id: launch
    when:
      always: true
    require:
      - launch-readiness/zero-internal-leak
  - id: guarded
    when:
      paths: [src/auth/**]
    require:
      - receipt: audit-surfaces
        issue: ABC-77
        receipt_path: .gates/audit.json
        token_env: GATES_TOKEN
        jwks_path: .gates/jwks.json
        expected_org_id: org_123
        expected_issuer: https://issuer.example
        allow_skipped: false
        require_human_grant: false
        allow_insecure_http: false
`;
    const parsed = validateGatesPolicyYaml(policy);
    expect(parsed.ok, parsed.ok ? "" : gatesPolicyIssuesText(parsed.issues)).toBe(true);

    const f = makePolicyRepo("f1-config-readme", {
      basePolicy: `schema: gates-policy@2\npacks:\n  - launch-readiness@1\nconfig:\n  launch-readiness/zero-internal-leak:\n    allow_paths: [.gitattributes]\nrules:\n  - id: public-tree\n    when:\n      always: true\n    require:\n      - launch-readiness/zero-internal-leak\n`,
      editFile: "README.md",
      editContent: "# doc\n",
    });
    const res = await runGate(["check", "--issue", ISSUE, "--unlock", "merge", "--base", f.baseSha], {}, { cwd: f.repo });
    expect(res.code).toBe(0);
    expect(res.out).toBe("@unlock\tnot-needed\tmerge\n");

    for (const bad of [
      "schema: gates-policy@2\nreceipts:\n  path: .gates/r\n  store_url: https://example.com\nrules: []\n",
      "schema: gates-policy@2\nreceipts:\n  issue: not-a-key\nrules: []\n",
      "schema: gates-policy@2\nreceipts:\n  allow_insecure_http: \"no\"\nrules: []\n",
      "schema: gates-policy@2\nconfig:\n  BadKey:\n    a: 1\nrules: []\n",
      "schema: gates-policy@2\nattestation_trust: ../outside.json\nrules: []\n",
      "schema: gates-policy@2\nrules:\n  - id: a\n    require:\n      - receipt: audit-surfaces\n        path: .gates/a.json\n",
      "schema: gates-policy@2\nrules:\n  - id: a\n    require:\n      - receipt: audit-surfaces\n        receipt_path: .gates/a.json\n        store_url: https://example.com\n",
    ]) {
      expect(validateGatesPolicyYaml(bad).ok, bad).toBe(false);
    }
  });

  // admits: integration: ordered !negation re-inclusion, empty paths/branches refusal, and when.branches safe-glob + head-branch matching.
  it("evaluates ordered !negation re-inclusion, rejects empty paths/branches, and matches when.branches against head branch", async () => {
    /** When matchPathsGlobs splits all negations from positives or unlock.ts checks base targetBranch instead of head branch, re-included paths and release-branch rules return @unlock not-needed merge — observed on matchGatesPolicy and checkUnlock. */
    const reincl = validateGatesPolicyYaml(`schema: gates-policy@2
rules:
  - id: auth-reincl
    when:
      paths:
        - "src/**"
        - "!src/gen/**"
        - "src/gen/auth.ts"
    require:
      - receipt: audit-surfaces
        allow_skipped: false
`);
    expect(reincl.ok).toBe(true);
    if (!reincl.ok) return;
    expect(matchGatesPolicy(reincl.value, { changedFiles: ["src/gen/auth.ts", "src/gen/other.ts"] })[0]?.matched_files).toEqual(["src/gen/auth.ts"]);

    const fReincl = makePolicyRepo("f2-reincl", {
      basePolicy: `schema: gates-policy@2\nrules:\n  - id: auth-reincl\n    when:\n      paths:\n        - "src/**"\n        - "!src/gen/**"\n        - "src/gen/auth.ts"\n    require:\n      - receipt: audit-surfaces\n        allow_skipped: false\n`,
      editFile: "src/gen/auth.ts",
      editContent: "export const a = 1;\n",
    });
    const resReincl = await runGate(["check", "--issue", ISSUE, "--unlock", "merge", "--base", fReincl.baseSha], {}, { cwd: fReincl.repo });
    expect(resReincl.code).toBe(3);
    expect(resReincl.out).toContain("@policy-rule\tauth-reincl\tsrc/gen/auth.ts\n");

    // Empty when.paths / when.branches / when.labels / when.surface and unsafe branch globs fail validation.
    for (const bad of [
      "schema: gates-policy@2\nrules:\n  - id: a\n    when:\n      paths: []\n    require: [receipt:audit-surfaces]\n",
      "schema: gates-policy@2\nrules:\n  - id: a\n    when:\n      branches: []\n    require: [receipt:audit-surfaces]\n",
      "schema: gates-policy@2\nrules:\n  - id: a\n    when:\n      labels: []\n    require: [receipt:audit-surfaces]\n",
      "schema: gates-policy@2\nrules:\n  - id: a\n    when:\n      surface: []\n    require: [receipt:audit-surfaces]\n",
      "schema: gates-policy@2\nrules:\n  - id: a\n    when:\n      branches: [\"!/etc/**\"]\n    require: [receipt:audit-surfaces]\n",
      "schema: gates-policy@2\nrules:\n  - id: a\n    when:\n      branches: [\"../escape\"]\n    require: [receipt:audit-surfaces]\n",
    ]) {
      expect(validateGatesPolicyYaml(bad).ok, bad).toBe(false);
    }

    // Programmatic empty paths: [] matches nothing.
    expect(matchGatesPolicy({ schema: "gates-policy@2", surfaces: {}, rules: [{ id: "e", when: { paths: [] }, receipts: [{ gate: "audit-surfaces", allow_skipped: false, require_human_grant: false }] }] }, { changedFiles: ["README.md"] })).toEqual([]);

    // when.branches matches head branch with ordered negation, not base branch.
    const branchPolicy = `schema: gates-policy@2\nrules:\n  - id: rel\n    when:\n      branches:\n        - "release/**"\n        - "!release/test"\n      paths:\n        - "src/**"\n    require:\n      - receipt: audit-surfaces\n        allow_skipped: false\n`;
    const fb = makePolicyRepo("f2-branches", { basePolicy: branchPolicy, editFile: "src/config/flags.ts", editContent: "export const f = 9;\n" });
    const onFeat = await runGate(["check", "--issue", ISSUE, "--unlock", "merge", "--base", fb.baseSha], {}, { cwd: fb.repo });
    expect(onFeat.code).toBe(0);
    expect(onFeat.out).toBe("@unlock\tnot-needed\tmerge\n");

    git(fb.repo, ["checkout", "-B", "release/test"]);
    const onTest = await runGate(["check", "--issue", ISSUE, "--unlock", "merge", "--base", fb.baseSha], {}, { cwd: fb.repo });
    expect(onTest.code).toBe(0);
    expect(onTest.out).toBe("@unlock\tnot-needed\tmerge\n");

    git(fb.repo, ["checkout", "-B", "release/v1"]);
    const onRel = await runGate(["check", "--issue", ISSUE, "--unlock", "merge", "--base", fb.baseSha], {}, { cwd: fb.repo });
    expect(onRel.code).toBe(3);
    expect(onRel.out).toContain("@policy-rule\trel\tsrc/config/flags.ts\n");

    // Detached HEAD with no headBranch fails closed.
    git(fb.repo, ["checkout", "--detach", fb.headSha]);
    const onDetached = await runGate(["check", "--issue", ISSUE, "--unlock", "merge", "--base", fb.baseSha], {}, { cwd: fb.repo });
    expect(onDetached.code).toBe(3);
    expect(onDetached.out).toContain("@policy-rule\trel\tsrc/config/flags.ts\n");
  });

  // admits: integration: multi-surface when.surface rules must keep every crossed surface and reject reports for unrelated or partial surfaces.
  it("requires review-report@1 for every crossed surface on multi-surface when.surface rules", async () => {
    /** When matchGatesPolicy drops rule.surface for matchedSurfaces.length > 1, a code-quality or auth-only report unlocks a PR crossing both auth and secrets — observed via checkUnlock. */
    const f = makePolicyRepo("f3-multi-surface", {
      basePolicy: `schema: gates-policy@2
surfaces:
  auth:
    class_taxonomy: docs/dev/surfaces/auth.md
  secrets:
    class_taxonomy: docs/dev/surfaces/secrets.md
rules:
  - id: tier1-multi
    when:
      surface: [auth, secrets]
    require:
      - receipt: adversarial-review
        allow_skipped: false
`,
      surfacesYml: `surfaces:
  auth:
    paths: ["src/auth/**"]
    class_taxonomy: docs/dev/surfaces/auth.md
  secrets:
    paths: ["src/config/**"]
    class_taxonomy: docs/dev/surfaces/secrets.md
`,
      extraBaseFiles: { "docs/dev/surfaces/secrets.md": VOCAB_AUTH },
      editFile: "src/auth/login.ts",
      editContent: "export const v = 2;\n",
    });
    // Cross secrets as well.
    writeFileSync(join(f.repo, "src", "config", "flags.ts"), "export const f = 2;\n");
    git(f.repo, ["add", "-A"]);
    git(f.repo, ["commit", "--amend", "--no-edit"]);
    const headSha = git(f.repo, ["rev-parse", "HEAD"]);
    f.headSha = headSha;

    const makeReport = (surface: string, vocab: string) =>
      reviewed({ actor: "reviewer@example.com" }, { dir: f.repo, base: f.baseSha, head: headSha, surface, vocabulary: vocab }).evidence[0]!;

    // Unrelated code-quality report -> wrong-surface.
    seedReceipt(ISSUE, "adversarial-review", f.artifactFor("src/auth/login.ts", headSha), {
      actor: "reviewer@example.com",
      evidence: [makeReport("code-quality", "docs/dev/surfaces/code-quality.md")],
    });
    const wrong = await runGate(["check", "--issue", ISSUE, "--unlock", "merge", "--base", f.baseSha, "--doctrine", f.doctrineFile], { reviews: freshReviews }, { cwd: f.repo });
    expect(wrong.code).toBe(3);
    expect(wrong.out).toContain("adversarial-review\twrong-surface\tPASS\n");

    // Partial (auth only, missing secrets) -> wrong-surface.
    store = {};
    seedReceipt(ISSUE, "adversarial-review", f.artifactFor("src/auth/login.ts", headSha), {
      actor: "reviewer@example.com",
      evidence: [makeReport("auth", "docs/dev/surfaces/auth.md")],
    });
    const partial = await runGate(["check", "--issue", ISSUE, "--unlock", "merge", "--base", f.baseSha, "--doctrine", f.doctrineFile], { reviews: freshReviews }, { cwd: f.repo });
    expect(partial.code).toBe(3);
    expect(partial.out).toContain("adversarial-review\twrong-surface\tPASS\n");
    expect(partial.err).toContain("secrets");

    // Both auth and secrets covered -> adversarial-review passes and (with two-way define-future) unlocks!
    store = {};
    seedReceipt(ISSUE, "understand-scope", f.artifactFor("src/auth/login.ts", headSha), { user_impact: "U1" });
    seedReceipt(ISSUE, "define-future", f.artifactFor("src/auth/login.ts", headSha), {
      evidence: [{ kind: "text", content: "door: two-way (+0 -0 ~0)", sha256: sha256Hex("door: two-way (+0 -0 ~0)") }],
    });
    seedReceipt(ISSUE, "adversarial-review", f.artifactFor("src/auth/login.ts", headSha), {
      actor: "reviewer@example.com",
      evidence: [makeReport("auth", "docs/dev/surfaces/auth.md"), makeReport("secrets", "docs/dev/surfaces/secrets.md")],
    });
    const both = await runGate(["check", "--issue", ISSUE, "--unlock", "merge", "--base", f.baseSha, "--doctrine", f.doctrineFile], { reviews: freshReviews }, { cwd: f.repo });
    expect(both.code, both.err).toBe(0);
    expect(both.out).toContain("adversarial-review\tpass\tPASS\n");
  });

  // admits: integration: fail-closed parsing/matching — unrecognized require strings, when.labels fail-closed, effort + :clean preservation, non-receipt object validation, surfaces.<name> unknown keys, and POLICY_MAX_BYTES cap.
  it("fails closed on unrecognized require strings, when.labels, effort+:clean, non-receipt objects, surfaces keys, and oversized policies", async () => {
    /** When validateGatesPolicyYaml silently drops typos in require, skips when.labels unconditionally, drops effort beside :clean, or accepts >256 KiB policies, rules fail open — observed via validateGatesPolicyYaml, matchGatesPolicy, and checkUnlock. */
    for (const bad of [
      "schema: gates-policy@2\nrules:\n  - id: a\n    require: [\"reciept:adversarial-review\"]\n",
      "schema: gates-policy@2\nrules:\n  - id: a\n    require: [\"Receipt:adversarial-review\"]\n",
      "schema: gates-policy@2\nrules:\n  - id: a\n    require: [\" receipt:adversarial-review\"]\n",
      "schema: gates-policy@2\nrules:\n  - id: a\n    require: [\"mandate:\"]\n",
      "schema: gates-policy@2\nrules:\n  - id: a\n    require: [\"bogus\"]\n",
      "schema: gates-policy@2\nrules:\n  - id: a\n    require:\n      - receipt: adversarial-review:low\n        effort: max\n",
      "schema: gates-policy@2\nrules:\n  - id: a\n    require:\n      - pack: launch-readiness@1\n        token: secret\n",
      "schema: gates-policy@2\nrules:\n  - id: a\n    require:\n      - pack: launch-readiness@1\n        extra: true\n",
      "schema: gates-policy@2\nrules:\n  - id: a\n    when:\n      surface: [auth]\n    require:\n      - pack: launch-readiness@1\n        accept_attestation:\n          min_tier: tier-c\n",
      "schema: gates-policy@2\nrules:\n  - id: a\n    require:\n      - mandate: \"mandate:deploy\"\n        accept_attestation:\n          min_tier: tier-b\n",
      "schema: gates-policy@2\nsurfaces:\n  auth:\n    class_taxonomy: docs/dev/surfaces/auth.md\n    extra: 1\nrules: []\n",
      "schema: gates-policy@2\nsurfaces:\n  auth: {}\nrules: []\n",
      `schema: gates-policy@2\ndescription: "${"a".repeat(GATES_POLICY_MAX_BYTES)}"\nrules: []\n`,
    ]) {
      expect(validateGatesPolicyYaml(bad).ok, bad.slice(0, 80)).toBe(false);
    }

    // when.labels fails closed when labels are undefined, skips when labels=[] does not match, matches when label present.
    const labelPol = validateGatesPolicyYaml(`schema: gates-policy@2\nrules:\n  - id: hotfix\n    when:\n      labels: [hotfix]\n    require:\n      - receipt: audit-surfaces\n`);
    expect(labelPol.ok).toBe(true);
    if (!labelPol.ok) return;
    expect(matchGatesPolicy(labelPol.value, { changedFiles: ["a.ts"] })).toHaveLength(1);
    expect(matchGatesPolicy(labelPol.value, { changedFiles: ["a.ts"], labels: [] })).toHaveLength(0);
    expect(matchGatesPolicy(labelPol.value, { changedFiles: ["a.ts"], labels: ["hotfix"] })).toHaveLength(1);

    // effort + :clean enforces BOTH max effort AND strict PASS verdict.
    const effClean = makePolicyRepo("f4-effort-clean", {
      basePolicy: `schema: gates-policy@2\nsurfaces:\n  auth:\n    class_taxonomy: docs/dev/surfaces/auth.md\nrules:\n  - id: auth\n    when:\n      paths: [src/auth/**]\n    require:\n      - receipt: adversarial-review:clean\n        effort: max\n        allow_skipped: false\n`,
    });
    const lowRec = reviewed({ actor: "reviewer@example.com" }, { dir: effClean.repo, base: effClean.baseSha, head: effClean.headSha, surface: "auth", vocabulary: "docs/dev/surfaces/auth.md", effort: "low" });
    seedReceipt(ISSUE, "adversarial-review", effClean.artifactFor("src/auth/login.ts"), { actor: "reviewer@example.com", evidence: lowRec.evidence });
    const lowRes = await runGate(["check", "--issue", ISSUE, "--unlock", "merge", "--base", effClean.baseSha], { reviews: freshReviews }, { cwd: effClean.repo });
    expect(lowRes.code).toBe(3);

    store = {};
    const maxRec = reviewed({ actor: "reviewer@example.com" }, { dir: effClean.repo, base: effClean.baseSha, head: effClean.headSha, surface: "auth", vocabulary: "docs/dev/surfaces/auth.md", effort: "max" });
    seedReceipt(ISSUE, "adversarial-review", effClean.artifactFor("src/auth/login.ts"), { actor: "reviewer@example.com", verdict: "AMENDED", evidence: maxRec.evidence });
    const amendedRes = await runGate(["check", "--issue", ISSUE, "--unlock", "merge", "--base", effClean.baseSha], { reviews: freshReviews }, { cwd: effClean.repo });
    expect(amendedRes.code).toBe(3);
    expect(amendedRes.out).toContain("adversarial-review:clean\tnot-clean\tAMENDED\n");

    store = {};
    seedReceipt(ISSUE, "adversarial-review", effClean.artifactFor("src/auth/login.ts"), { actor: "reviewer@example.com", verdict: "PASS", evidence: maxRec.evidence });
    const maxPassRes = await runGate(["check", "--issue", ISSUE, "--unlock", "merge", "--base", effClean.baseSha], { reviews: freshReviews }, { cwd: effClean.repo });
    expect(maxPassRes.code).toBe(0);
    expect(maxPassRes.out).toContain("@unlock\tunlocked\tmerge\n");
  });

  // admits: integration: stale-head PASS, stale-head SKIPPED under allow_skipped: true, require_human_grant on SKIPPED, and SKIPPED-after-BLOCKING anti-verdict-shopping.
  it("refuses stale-head PASS and SKIPPED, enforces require_human_grant on SKIPPED, and blocks SKIPPED-after-BLOCKING re-dispatch", async () => {
    /** When judgePolicyGate drops bound-checks on PASS or SKIPPED, drops require_human_grant on SKIPPED, or ignores prior head-bound BLOCKING before SKIPPED, stale/unauthorized/verdict-shopped receipts pass or re-dispatch — observed via runGate. */
    // Non-review PASS recorded at baseSha while headSha edits src/config/flags.ts -> stale-head.
    const f = makePolicyRepo("f5-stale-pass", {
      basePolicy: AUDIT_ONLY_POLICY,
      editFile: "src/config/flags.ts",
      editContent: "export const f = 2;\n",
    });
    seedReceipt(ISSUE, "audit-surfaces", f.artifactFor("src/config/flags.ts", f.baseSha), { verdict: "PASS" });
    const m3 = await runGate(["check", "--issue", ISSUE, "--unlock", "merge", "--base", f.baseSha], {}, { cwd: f.repo });
    expect(m3.code).toBe(3);
    expect(m3.out).toContain("audit-surfaces\tstale-head\tPASS\n");
    expect(m3.out).not.toContain("@unlock\tunlocked\tmerge");

    // SKIPPED under allow_skipped: true recorded at baseSha -> stale-head.
    store = {};
    const skipRepo = makePolicyRepo("f5-skip-bound", {
      basePolicy: `schema: gates-policy@2\nrules:\n  - id: cfg\n    when:\n      paths: [src/config/**]\n    require:\n      - receipt: smoke-test\n        allow_skipped: true\n`,
      editFile: "src/config/flags.ts",
      editContent: "export const f = 3;\n",
    });
    seedReceipt(ISSUE, "smoke-test", skipRepo.artifactFor("src/config/flags.ts", skipRepo.baseSha), { verdict: "SKIPPED", authorized: "Ada asked: skip" });
    const staleSkip = await runGate(["check", "--issue", ISSUE, "--unlock", "merge", "--base", skipRepo.baseSha], {}, { cwd: skipRepo.repo });
    expect(staleSkip.code).toBe(3);
    expect(staleSkip.out).toContain("smoke-test\tstale-head\tSKIPPED\n");

    // allow_skipped: true + require_human_grant: true refuses ungranted / doctrine SKIPPED, accepts human-granted head-bound SKIPPED.
    store = {};
    const grantRepo = makePolicyRepo("skip-grant", {
      basePolicy: `schema: gates-policy@2\nrules:\n  - id: cfg\n    when:\n      paths: [src/config/**]\n    require:\n      - receipt: smoke-test\n        allow_skipped: true\n        require_human_grant: true\n`,
      editFile: "src/config/flags.ts",
      editContent: "export const f = 4;\n",
    });
    const grantDoctrine = join(sandbox, "skip-grant-doctrine.md");
    writeFileSync(grantDoctrine, `active: auto\n\n## auto\nAuto.\n\`\`\`yaml\npolicy:\n  gates:\n    smoke-test: off\n  signoff:\n    unlock: on\n\`\`\`\n`);
    seedReceipt(ISSUE, "smoke-test", grantRepo.artifactFor("src/config/flags.ts"), { verdict: "SKIPPED", authorized: "doctrine:auto" });
    const grantRefused = await runGate(["check", "--issue", ISSUE, "--unlock", "merge", "--base", grantRepo.baseSha, "--doctrine", grantDoctrine], {}, { cwd: grantRepo.repo });
    expect(grantRefused.code).toBe(3);
    expect(grantRefused.out).toContain("smoke-test\tskipped\tSKIPPED\n");
    expect(grantRefused.err).toContain("require_human_grant is true");

    store = {};
    seedReceipt(ISSUE, "smoke-test", grantRepo.artifactFor("src/config/flags.ts"), { verdict: "SKIPPED", authorized: "Ada asked: skip" });
    const grantOk = await runGate(["check", "--issue", ISSUE, "--unlock", "merge", "--base", grantRepo.baseSha], {}, { cwd: grantRepo.repo });
    expect(grantOk.code).toBe(0);
    expect(grantOk.out).toContain("@unlock\tunlocked\tmerge\n");

    // SKIPPED appended after head-bound BLOCKING must NOT re-emit @dispatch adversarial-review.
    store = {};
    const vs = makePolicyRepo("f5-skip-after-blocking");
    seedReceipt(ISSUE, "audit-surfaces", vs.artifactFor("src/auth/login.ts"), { verdict: "PASS" });
    seedReceipt(ISSUE, "adversarial-review", vs.artifactFor("src/auth/login.ts"), { verdict: "BLOCKING" });
    seedReceipt(ISSUE, "adversarial-review", vs.artifactFor("src/auth/login.ts"), { verdict: "SKIPPED", authorized: "Ada asked: skip" });
    const vsRes = await runGate(["check", "--issue", ISSUE, "--unlock", "merge", "--base", vs.baseSha], { reviews: freshReviews }, { cwd: vs.repo });
    expect(vsRes.code).toBe(3);
    expect(vsRes.out).not.toContain("@dispatch\tadversarial-review\t");
    expect(vsRes.err).toContain("prior BLOCKING receipt");
  });

  // admits: integration: tip (--base) gates.yaml added after fork, symlinked class_taxonomy, and unjudgedCrossing catching base updates to gates.yaml and its class_taxonomy.
  it("reads tip (--base) gates.yaml, rejects symlinked class_taxonomy, and catches base taxonomy edits in unjudgedCrossing", async () => {
    /** When unlock.ts omits tipPolicy or class_taxonomy symlink checks, or landing.ts crossings() omits gates.yaml or its class_taxonomy, base-side policy tightening and taxonomy edits slip through — observed via checkUnlock and unjudgedCrossing. */
    // 1. origin/main adds gates.yaml AFTER branch forked -> checkUnlock --base origin/main blocks.
    const tipAdded = makePolicyRepo("f6-tip-added", { basePolicy: null, editFile: "src/config/flags.ts", editContent: "export const f = 2;\n" });
    git(tipAdded.repo, ["checkout", "main"]);
    writeFileSync(join(tipAdded.repo, "gates.yaml"), AUDIT_ONLY_POLICY);
    git(tipAdded.repo, ["add", "gates.yaml"]);
    git(tipAdded.repo, ["commit", "-m", "main adds gates.yaml"]);
    git(tipAdded.repo, ["update-ref", "refs/remotes/origin/main", "HEAD"]);
    git(tipAdded.repo, ["checkout", "feat"]);
    const tipRes = await runGate(["check", "--issue", ISSUE, "--unlock", "merge", "--base", "origin/main"], {}, { cwd: tipAdded.repo });
    expect(tipRes.code).toBe(3);
    expect(tipRes.out).toContain("@policy-rule\tsensitive-config\tsrc/config/flags.ts\n");

    // 2. Symlinked gates.yaml class_taxonomy fails closed with gate-policy-invalid.
    const symTax = makePolicyRepo("f6-sym-tax", { editFile: "README.md", editContent: "# doc\n" });
    writeFileSync(join(symTax.repo, "real-auth.md"), VOCAB_AUTH);
    rmSync(join(symTax.repo, "docs", "dev", "surfaces", "auth.md"));
    symlinkSync("../../../real-auth.md", join(symTax.repo, "docs", "dev", "surfaces", "auth.md"));
    git(symTax.repo, ["add", "-A"]);
    git(symTax.repo, ["commit", "-m", "symlink taxonomy"]);
    const symTaxRes = await runGate(["check", "--issue", ISSUE, "--unlock", "merge", "--base", symTax.baseSha], {}, { cwd: symTax.repo });
    expect(symTaxRes.code).toBe(3);
    expect(symTaxRes.err).toContain("slug: gate-policy-invalid");
    expect(symTaxRes.err).toContain("symlink");

    // unjudgedCrossing catches base edit to gates.yaml AND base edit to gates.yaml class_taxonomy (gates.yaml untouched).
    const g = liveGit({});
    const m9 = makePolicyRepo("f6-m9-crossing");
    const prHead = m9.headSha;
    git(m9.repo, ["checkout", "main"]);
    writeFileSync(join(m9.repo, "docs", "dev", "surfaces", "auth.md"), `${VOCAB_AUTH}\n## AU2: Unchecked branch\n\nFail closed.\n`);
    git(m9.repo, ["add", "docs/dev/surfaces/auth.md"]);
    git(m9.repo, ["commit", "-m", "main adds AU2"]);
    const mainTip = git(m9.repo, ["rev-parse", "HEAD"]);
    git(m9.repo, ["checkout", "feat"]);
    git(m9.repo, ["merge", "--no-edit", "main"]);
    const gapTax = await unjudgedCrossing(g, m9.repo, prHead, { tip: mainTip, fork: mainTip, registry: ".claude/surfaces.yml", doors: [] });
    expect(gapTax).not.toBeNull();
    expect(gapTax!).toContain("gate policy surface auth");

    const m9Pol = makePolicyRepo("f6-m9-policy");
    const prHead2 = m9Pol.headSha;
    git(m9Pol.repo, ["checkout", "main"]);
    writeFileSync(join(m9Pol.repo, "gates.yaml"), `${AUTH_POLICY}\n# tightened\n`);
    git(m9Pol.repo, ["add", "gates.yaml"]);
    git(m9Pol.repo, ["commit", "-m", "main edits gates.yaml"]);
    const mainTip2 = git(m9Pol.repo, ["rev-parse", "HEAD"]);
    git(m9Pol.repo, ["checkout", "feat"]);
    git(m9Pol.repo, ["merge", "--no-edit", "main"]);
    const gapPol = await unjudgedCrossing(g, m9Pol.repo, prHead2, { tip: mainTip2, fork: mainTip2, registry: ".claude/surfaces.yml", doors: [] });
    expect(gapPol).not.toBeNull();
    expect(gapPol!).toContain("gate policy gates.yaml");
  });

  // admits: integration: unregistered non-review skills are refused when no review_skills/reviews.skills exist, and deleting gates.yaml alone never returns @unlock not-needed merge.
  it("rejects unregistered non-review skills and blocks deleting gates.yaml alone", async () => {
    /** When policyReviewSkills defaults to undefined or governancePaths omits gates.yaml, arbitrary non-review skills pass and deleting gates.yaml alone returns @unlock not-needed merge — observed via runGate. */
    const f = makePolicyRepo("f7-unregistered-skill");
    seedReceipt(ISSUE, "audit-surfaces", f.artifactFor("src/auth/login.ts"), { verdict: "PASS" });
    const badReport = reviewed({ actor: "reviewer@example.com" }, { dir: f.repo, base: f.baseSha, head: f.headSha, surface: "auth", vocabulary: "docs/dev/surfaces/auth.md" });
    const report = badReport.evidence[0]!.report;
    const tampered: GateReviewReport = {
      ...report,
      reviewer: { ...report.reviewer, skill: { ...report.reviewer.skill, name: "not-a-review-skill-bro" } },
    };
    seedReceipt(ISSUE, "adversarial-review", f.artifactFor("src/auth/login.ts"), {
      actor: "reviewer@example.com",
      evidence: [{ kind: "review-report", report: tampered, body: "", sha256: reviewReportDigest(tampered, "") }],
    });
    const noSkillsRes = await runGate(["check", "--issue", ISSUE, "--unlock", "merge", "--base", f.baseSha], { reviews: freshReviewsNoSkills }, { cwd: f.repo });
    expect(noSkillsRes.code).toBe(3);
    expect(noSkillsRes.out).toContain("adversarial-review\tblocking\tPASS\n");
    expect(noSkillsRes.err).toContain("not a registered review skill");

    // Deleting gates.yaml alone in a repo whose gates.yaml does not list gates.yaml in when.paths stays blocked.
    const delAlone = makePolicyRepo("f7-delete-only", {
      basePolicy: AUDIT_ONLY_POLICY,
      headPolicy: null,
      editFile: "README.md",
      editContent: "# doc\n",
    });
    const delAloneRes = await runGate(["check", "--issue", ISSUE, "--unlock", "merge", "--base", delAlone.baseSha], {}, { cwd: delAlone.repo });
    expect(delAloneRes.code).toBe(3);
    expect(delAloneRes.out).not.toContain("@unlock\tnot-needed");
    expect(delAloneRes.err).toContain("gates.yaml was deleted");
  });

  // admits: algorithmic: ReDoS defense — excessive wildcards rejected by isSafeGatesPolicyGlob and NFA matcher runs in linear time on pathological patterns.
  it("rejects excessive wildcards and matches pathological glob patterns in linear time (ReDoS-free)", () => {
    const evil = "a**".repeat(15) + "b";
    expect(isSafeGatesPolicyGlob(evil)).toBe(false);
    expect(isSafeGatesPolicyGlob("a**".repeat(12) + "b")).toBe(true);
    const t0 = performance.now();
    const m = matchGatesPolicy(
      { schema: "gates-policy@2", surfaces: {}, rules: [{ id: "r", when: { paths: [evil] }, receipts: [{ gate: "audit-surfaces", allow_skipped: false, require_human_grant: false }] }] },
      { changedFiles: ["a".repeat(5000) + "c"] },
    );
    expect(m).toEqual([]);
    expect(performance.now() - t0).toBeLessThan(200);
  });

  // admits: integration: custom non-report gates carrying 'door: <gate>' must NOT invent a client-only door:signoff act that Olympus acceptance-acts.ts refuses or maps to gate:lower_impact.
  it("refuses custom non-report gates carrying 'door: <gate>' under Mandate (parity with server acceptance-acts.ts)", () => {
    const handle = ["mnd", ORG, "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_AbCdE"].join("_");
    expect(() =>
      resolveMandateRecord({
        flags: { "--mandate": handle },
        env: {},
        gate: "release-approval",
        evidence: ["door: release-approval"],
        issue: ISSUE,
        actor: "session:ses_1234",
        verdict: "PASS",
        hasReports: false,
        readReports: () => [],
      }),
    ).toThrow("signs no door");

    const lowered = resolveMandateRecord({
      flags: { "--mandate": handle },
      env: {},
      gate: "release-approval",
      evidence: ["door: release-approval"],
      impact: "U1",
      issue: ISSUE,
      actor: "session:ses_1234",
      verdict: "PASS",
      hasReports: false,
      readReports: () => [],
    });
    expect(lowered?.mode).toBe("acceptance");
    if (lowered?.mode === "acceptance") {
      expect(lowered.verb).toBe("gate:lower_impact");
    }
  });

  // admits: integration: AU5 weakening gates.yaml or its class_taxonomy must stay human-signed even alongside a strictly-tighter .claude/surfaces.yml edit or an unrelated low-bar gates.yaml rule.
  it("never lets governanceOnlyTighter or an unrelated matching gates.yaml rule waive gates.yaml/taxonomy edits", async () => {
    /** When unlock.ts suppresses policyGoverned behind governanceOnlyTighter or policyMatches.length === 0, a PR weakens gates.yaml or wipes its class_taxonomy and exits 0 (@unlock unlocked merge) — observed via runGate. */
    const baseSurfaces = `surfaces:\n  notes:\n    paths: ["docs/notes/**"]\n    ledger: ${LEDGER}\n    one_way_unlock:\n      merge: [adversarial-review]\n`;
    const tighterSurfaces = `surfaces:\n  notes:\n    paths: ["docs/notes/**"]\n    ledger: ${LEDGER}\n    one_way_unlock:\n      merge: [audit-surfaces, adversarial-review]\n`;
    const weakenedPolicy = `schema: gates-policy@2\nrules:\n  - id: auth\n    when:\n      always: false\n    require:\n      - receipt: adversarial-review\n        allow_skipped: false\n`;
    const piggyback = makePolicyRepo("r2-1-tighter-surfaces", {
      surfacesYml: baseSurfaces,
      basePolicy: AUTH_POLICY,
      headPolicy: weakenedPolicy,
      editFile: ".claude/surfaces.yml",
      editContent: tighterSurfaces,
    });
    const pRes = await runGate(["check", "--issue", ISSUE, "--unlock", "merge", "--base", piggyback.baseSha, "--doctrine", piggyback.doctrineFile], {}, { cwd: piggyback.repo });
    expect(pRes.code).toBe(3);
    expect(pRes.out).not.toContain("@unlock\tunlocked");
    expect(pRes.out).not.toContain("@unlock\tnot-needed");
    expect(pRes.err).toContain("gates.yaml");

    const lowBarBase = `schema: gates-policy@2
surfaces:
  auth:
    class_taxonomy: docs/dev/surfaces/auth.md
rules:
  - id: auth
    when:
      paths: [src/auth/**]
    require:
      - receipt: adversarial-review
        allow_skipped: false
  - id: minor
    when:
      paths: [src/minor/**]
    require:
      - receipt: smoke-test
        allow_skipped: false
`;
    const lowBarHead = `schema: gates-policy@2
rules:
  - id: minor
    when:
      paths: [src/minor/**]
    require:
      - receipt: smoke-test
        allow_skipped: false
`;
    store = {};
    const piggybackRule = makePolicyRepo("r2-1-low-bar-rule", {
      basePolicy: lowBarBase,
      headPolicy: lowBarHead,
      editFile: "src/minor/a.ts",
      editContent: "export const a = 1;\n",
    });
    writeFileSync(join(piggybackRule.repo, "docs", "dev", "surfaces", "auth.md"), "# Auth\n");
    git(piggybackRule.repo, ["add", "docs/dev/surfaces/auth.md"]);
    git(piggybackRule.repo, ["commit", "-m", "wipe auth taxonomy"]);
    seedReceipt(ISSUE, "smoke-test", piggybackRule.artifactFor("src/minor/a.ts"), { verdict: "PASS" });
    const rRes = await runGate(["check", "--issue", ISSUE, "--unlock", "merge", "--base", piggybackRule.baseSha], {}, { cwd: piggybackRule.repo });
    expect(rRes.code).toBe(3);
    expect(rRes.out).not.toContain("@unlock\tunlocked");
    expect(rRes.err).toContain("gates.yaml");
    expect(rRes.err).toContain("docs/dev/surfaces/auth.md");
  });

  // admits: integration: AU5 tipPolicy must take precedence over stale basePolicy class_taxonomy when origin/main updates a surface's taxonomy after fork.
  it("prefers tipPolicy (--base) class_taxonomy over stale merge-base class_taxonomy", async () => {
    /** When sides puts basePolicy before tipPolicy, unionGatesPolicyMatches keeps basePolicy's stale docs/old.md over tipPolicy's docs/new.md, letting a review missing AU2 exit 0 — observed via runGate. */
    const oldPolicy = `schema: gates-policy@2\nsurfaces:\n  auth:\n    class_taxonomy: docs/old.md\nrules:\n  - id: auth\n    when:\n      paths: [src/auth/**]\n    require:\n      - receipt: adversarial-review\n        allow_skipped: false\n`;
    const newPolicy = `schema: gates-policy@2\nsurfaces:\n  auth:\n    class_taxonomy: docs/new.md\nrules:\n  - id: auth\n    when:\n      paths: [src/auth/**]\n    require:\n      - receipt: adversarial-review\n        allow_skipped: false\n`;
    store = {};
    const f = makePolicyRepo("r2-2-tip-precedence", { basePolicy: oldPolicy });
    writeFileSync(join(f.repo, "docs", "old.md"), "# Auth\n\n## AU1: Old\n\nOld.\n");
    git(f.repo, ["checkout", "main"]);
    writeFileSync(join(f.repo, "docs", "old.md"), "# Auth\n\n## AU1: Old\n\nOld.\n");
    writeFileSync(join(f.repo, "docs", "new.md"), "# Auth\n\n## AU1: Old\n\nOld.\n\n## AU2: New\n\nNew.\n");
    writeFileSync(join(f.repo, "gates.yaml"), newPolicy);
    git(f.repo, ["add", "docs/old.md", "docs/new.md", "gates.yaml"]);
    git(f.repo, ["commit", "-m", "main updates auth taxonomy to docs/new.md"]);
    git(f.repo, ["update-ref", "refs/remotes/origin/main", "HEAD"]);
    git(f.repo, ["checkout", "feat"]);
    writeFileSync(join(f.repo, "docs", "old.md"), "# Auth\n\n## AU1: Old\n\nOld.\n");
    git(f.repo, ["add", "docs/old.md"]);
    git(f.repo, ["commit", "-m", "add old taxonomy on feat"]);
    const featHead = git(f.repo, ["rev-parse", "HEAD"]);
    const staleRev = reviewed({ actor: "reviewer@example.com" }, { dir: f.repo, base: f.baseSha, head: featHead, surface: "auth", vocabulary: "docs/old.md" });
    seedReceipt(ISSUE, "adversarial-review", { ...f.artifactFor("src/auth/login.ts"), commit: featHead }, { actor: "reviewer@example.com", evidence: staleRev.evidence });
    const res = await runGate(["check", "--issue", ISSUE, "--unlock", "merge", "--base", "origin/main", "--doctrine", f.doctrineFile], { reviews: freshReviews }, { cwd: f.repo });
    expect(res.code).toBe(3);
    expect(res.out).not.toContain("@unlock\tunlocked");
    expect(res.err).toContain("docs/new.md");
  });

  // admits: algorithmic: trailing /** matches gates-action glob.ts (^dir/.*$) so negated dir/** does not exclude the bare dir name or branch.
  it("requires literal slash before trailing /** to match gates-action", () => {
    /** When compileGlobNfa makes the slash before trailing /** optional, !src/gen/** excludes src/gen and !release/test/** excludes branch release/test — observed on matchGatesPolicy. */
    const policy = validateGatesPolicyYaml(`schema: gates-policy@2
rules:
  - id: paths-rule
    when:
      paths:
        - "src/**"
        - "!src/gen/**"
    require:
      - receipt: audit-surfaces
  - id: branch-rule
    when:
      branches:
        - "release/**"
        - "!release/test/**"
    require:
      - receipt: audit-surfaces
`);
    expect(policy.ok).toBe(true);
    if (!policy.ok) return;
    const matchedPaths = matchGatesPolicy(policy.value, { changedFiles: ["src/gen", "src/gen/a.ts"] });
    const pRule = matchedPaths.find((r) => r.id === "paths-rule");
    expect(pRule?.matched_files).toEqual(["src/gen"]);
    const matchedBranch = matchGatesPolicy(policy.value, { changedFiles: ["README.md"], branch: "release/test" });
    expect(matchedBranch.some((r) => r.id === "branch-rule")).toBe(true);
    const excludedBranch = matchGatesPolicy(policy.value, { changedFiles: ["README.md"], branch: "release/test/a" });
    expect(excludedBranch.some((r) => r.id === "branch-rule")).toBe(false);
  });

  // admits: integration: AU4 anti-verdict-shopping — an older-commit non-SKIPPED receipt appended after a head-bound BLOCKING receipt must not re-emit @dispatch.
  it("does not re-emit @dispatch when an older-commit non-SKIPPED receipt follows a head-bound BLOCKING receipt", async () => {
    /** When hasHeadBoundBlocking only runs on latest.verdict === SKIPPED, appending a PASS/AMENDED naming baseSha after a head-bound BLOCKING moves latest to baseSha and re-emits @dispatch adversarial-review at unchanged head — observed via runGate. */
    store = {};
    const vs = makePolicyRepo("r2-4-older-after-blocking");
    seedReceipt(ISSUE, "audit-surfaces", vs.artifactFor("src/auth/login.ts"), { verdict: "PASS" });
    seedReceipt(ISSUE, "adversarial-review", vs.artifactFor("src/auth/login.ts"), { verdict: "BLOCKING" });
    const baseArt = vs.artifactFor("src/auth/login.ts");
    seedReceipt(ISSUE, "adversarial-review", { ...baseArt, commit: vs.baseSha }, { verdict: "PASS" });
    const res = await runGate(["check", "--issue", ISSUE, "--unlock", "merge", "--base", vs.baseSha, "--doctrine", vs.doctrineFile], { reviews: freshReviews }, { cwd: vs.repo });
    expect(res.code).toBe(3);
    expect(res.out).not.toContain("@dispatch\tadversarial-review\t");
    expect(res.err).toContain("prior BLOCKING receipt");
  });

  // admits: boundary-io: schema parity with gates-action — empty rules: [] and require: [] must be rejected.
  it("rejects empty rules: [] and empty require: []", () => {
    const emptyRules = validateGatesPolicyYaml("schema: gates-policy@2\nrules: []\n");
    expect(emptyRules.ok).toBe(false);
    if (!emptyRules.ok) expect(gatesPolicyIssuesText(emptyRules.issues)).toContain("rules");
    const emptyRequire = validateGatesPolicyYaml("schema: gates-policy@2\nrules:\n  - id: r\n    when:\n      paths: [src/**]\n    require: []\n");
    expect(emptyRequire.ok).toBe(false);
    if (!emptyRequire.ok) expect(gatesPolicyIssuesText(emptyRequire.issues)).toContain("require");
  });

  // admits: integration: AU1 an unrelated PR forked before origin/main added gates.yaml must not be misclassified as deleting gates.yaml.
  it("does not misclassify an unrelated PR forked before origin/main added gates.yaml as deleting gates.yaml", async () => {
    /** When policyDeleted checks (basePolicy !== null || tipPolicy !== null), an unrelated README-only PR forked before origin/main added gates.yaml exits 3 claiming gates.yaml was deleted — observed via runGate. */
    store = {};
    const f = makePolicyRepo("r2-8-prefork-unrelated", { basePolicy: null, editFile: "README.md", editContent: "# doc\n" });
    git(f.repo, ["checkout", "main"]);
    writeFileSync(join(f.repo, "gates.yaml"), AUDIT_ONLY_POLICY);
    git(f.repo, ["add", "gates.yaml"]);
    git(f.repo, ["commit", "-m", "main adds gates.yaml"]);
    git(f.repo, ["update-ref", "refs/remotes/origin/main", "HEAD"]);
    git(f.repo, ["checkout", "feat"]);
    const res = await runGate(["check", "--issue", ISSUE, "--unlock", "merge", "--base", "origin/main"], {}, { cwd: f.repo });
    expect(res.code).toBe(0);
    expect(res.out).toContain("@unlock\tnot-needed\tmerge\n");
    expect(res.err).not.toContain("gates.yaml was deleted");
  });
});
