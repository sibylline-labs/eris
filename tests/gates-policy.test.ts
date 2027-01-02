/**
 * Structural contract for `gates.yaml` (`gates-policy@2`), the public `auth`
 * surface class taxonomy (`docs/dev/surfaces/auth.md`), and the Composable
 * Gates v2 job in `.github/workflows/ci.yml`.
 */

import { describe, expect, it, setDefaultTimeout } from "bun:test";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { gzipSync } from "node:zlib";
import { classIds, globToRegex } from "eris/gates-contract";
import { parseDocument } from "yaml";
import { scan } from "../scripts/scrub-check";
import { checkoutOnly, REPO } from "./helpers/blackbox";

setDefaultTimeout(60_000);

interface PolicyReceiptReq {
  receipt?: string;
  allow_skipped?: boolean;
  token?: unknown;
}

interface PolicyRule {
  id: string;
  when?: {
    paths?: string[];
    surface?: string[];
    labels?: string[];
    branches?: string[];
    always?: boolean;
  };
  require: Array<string | PolicyReceiptReq>;
}

interface GatesPolicyDoc {
  schema: string;
  surfaces?: Record<string, { class_taxonomy?: string }>;
  receipts?: {
    path?: string;
    jwks_path?: string;
    token?: unknown;
    store_url?: unknown;
  };
  rules: PolicyRule[];
}

interface JwkKey {
  kty?: string;
  crv?: string;
  x?: string;
  y?: string;
  d?: unknown;
  kid?: string;
  alg?: string;
  use?: string;
}

interface JwksDoc {
  keys?: JwkKey[];
}

interface GateAttestationBundle {
  schema: string;
  verdict: string;
  policy_sha?: string;
  bundle_sha: string;
  attestations: Array<{
    schema: string;
    check_id: string;
    pack: string;
    verdict: string;
    legacy_receipt?: { issue?: string };
    evidence?: {
      diagnostics?: Array<{ code?: string; severity?: string; message?: string }>;
    };
  }>;
}

interface CiWorkflow {
  env?: Record<string, string>;
  jobs: Record<
    string,
    {
      if?: string;
      steps: Array<{
        uses?: string;
        id?: string;
        with?: Record<string, string>;
        run?: string;
      }>;
    }
  >;
}

const RULE_ID_RE = /^[a-z0-9]+(?:[-_.][a-z0-9]+)*$/;
const POLICY_PATH = join(REPO, "gates.yaml");
const JWKS_PATH = join(REPO, ".gates/jwks.json");
const RECEIPTS_DIR = join(REPO, ".gates/receipts");
const RECEIPTS_README_PATH = join(RECEIPTS_DIR, "README.md");
const TAXONOMY_PATH = join(REPO, "docs/dev/surfaces/auth.md");
const CI_PATH = join(REPO, ".github/workflows/ci.yml");

function resolveGatesBin(): string | null {
  const fromEnv = process.env.GATES_BIN?.trim();
  if (fromEnv && existsSync(fromEnv)) return fromEnv;
  const onPath = Bun.which("gates");
  if (onPath) return onPath;
  const candidates = [join(REPO, "..", "gates-action", "dist", "gates.mjs")];
  const commonDir = spawnSync("git", ["rev-parse", "--git-common-dir"], { cwd: REPO, encoding: "utf8" });
  if (commonDir.status === 0 && commonDir.stdout.trim().length > 0) {
    const repoRoot = dirname(resolve(REPO, commonDir.stdout.trim()));
    candidates.push(join(repoRoot, "..", "gates-action", "dist", "gates.mjs"));
  }
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

const GATES_BIN = resolveGatesBin();
const HAVE_GATES = GATES_BIN !== null;

function parsePolicy(): GatesPolicyDoc {
  const source = readFileSync(POLICY_PATH, "utf8");
  const doc = parseDocument(source, { strict: true, uniqueKeys: true });
  expect(doc.errors).toEqual([]);
  return doc.toJS({ maxAliasCount: 25 }) as GatesPolicyDoc;
}

function trackedFiles(): string[] {
  const res = spawnSync("git", ["ls-files"], { cwd: REPO, encoding: "utf8" });
  if (res.status !== 0) throw new Error(`git ls-files failed: ${res.stderr}`);
  return res.stdout.split("\n").filter(Boolean);
}

function sha256Hex(data: string | Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}

function buildLocalReceipt(gate: string, issue: string, artifactText: string, extra: Record<string, unknown> = {}) {
  const artifactBytes = Buffer.from(artifactText, "utf8");
  const compressed = gzipSync(artifactBytes);
  const evidenceText = `verified ${gate} for ${issue}`;
  return {
    schema: "gate-receipt@v2",
    gate,
    issue,
    verdict: "PASS",
    actor: "ci-test",
    recorded_at: "2026-12-21T00:00:00.000Z",
    artifact: {
      _tag: "file",
      path: `${gate}.md`,
      sha256: sha256Hex(artifactBytes),
      copy: {
        encoding: "gzip+base64",
        content: compressed.toString("base64"),
        bytes: artifactBytes.byteLength,
      },
    },
    evidence: [{ kind: "text", content: evidenceText, sha256: sha256Hex(evidenceText) }],
    ...extra,
  };
}

function runGates(args: string[]): { status: number | null; stdout: string; stderr: string } {
  const bin = GATES_BIN!;
  const [cmd, cmdArgs] = bin.endsWith(".mjs") ? [process.execPath, ["--no-env-file", "--config=/dev/null", bin, ...args]] : [bin, args];
  const res = spawnSync(cmd, cmdArgs, {
    cwd: REPO,
    encoding: "utf8",
    env: {
      ...process.env,
      GITHUB_EVENT_PATH: "",
      GATES_RECEIPT_TOKEN: "",
      GATES_RECEIPT_STORE_URL: "",
      ERIS_YAKS_TOKEN: "",
    },
  });
  return { status: res.status, stdout: res.stdout, stderr: res.stderr };
}

describe.skipIf(checkoutOnly("reads gates.yaml, .gates/, docs/dev/surfaces/auth.md and ci.yml from the checkout"))("gates.yaml (gates-policy@2) auth risk surface", () => {
  // admits: boundary-io: gates.yaml is declarative YAML not type-checked by tsc; duplicate keys, raw tokens, wrong receipt paths, or droppable allow_skipped bars would fail closed in CI only after merge.
  it("parses strictly as gates-policy@2 with zero-SaaS local receipts, unique rule IDs, no raw token, and non-skippable auth receipt bars", () => {
    /** When gates.yaml drops its schema version, misconfigures receipts.path/jwks_path, introduces duplicate keys or a raw token, or relaxes audit-surfaces/adversarial-review to skippable, the auth surface bar breaks or silently weakens — observed on the parsed YAML document. */
    expect(existsSync(POLICY_PATH)).toBe(true);
    const policy = parsePolicy();
    expect(policy.schema).toBe("gates-policy@2");
    expect(policy.receipts).toEqual({
      path: ".gates/receipts",
      jwks_path: ".gates/jwks.json",
    });
    expect(policy.receipts?.token).toBeUndefined();
    expect(policy.receipts?.store_url).toBeUndefined();
    expect(Array.isArray(policy.rules)).toBe(true);
    expect(policy.rules.length).toBeGreaterThanOrEqual(1);

    const ids = policy.rules.map((r) => r.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) expect(id).toMatch(RULE_ID_RE);

    const auth = policy.rules.find((r) => r.id === "auth");
    expect(auth).toBeDefined();
    expect(auth?.when?.paths?.length).toBeGreaterThan(0);

    const authTag = policy.rules.find((r) => r.id === "auth-tag");
    expect(authTag?.when?.surface).toEqual(["auth"]);

    for (const rule of [auth!, authTag!]) {
      const receipts = rule.require.filter((req): req is PolicyReceiptReq => typeof req === "object" && req !== null && typeof req.receipt === "string");
      for (const req of receipts) expect(req.token).toBeUndefined();
      expect(receipts.map((r) => ({ receipt: r.receipt, allow_skipped: r.allow_skipped }))).toEqual([
        { receipt: "audit-surfaces", allow_skipped: false },
        { receipt: "adversarial-review", allow_skipped: false },
      ]);
    }
  });

  // admits: boundary-io: .gates/jwks.json and .gates/receipts/ are static repo artifacts unchecked by tsc; invalid ES256 JWK fields, private key material, or missing directories break offline receipt verification only on auth PRs.
  it("ships valid public ES256 JWKS at .gates/jwks.json and tracked .gates/receipts/ with zero scrub-check leaks", async () => {
    /** When .gates/jwks.json carries malformed or private JWK material, .gates/receipts/ is absent from disk, or either file trips scrub-check, zero-SaaS receipt verification fails closed on auth PRs — observed via WebCrypto P-256 import and scrub-check scan. */
    expect(existsSync(JWKS_PATH)).toBe(true);
    expect(existsSync(RECEIPTS_DIR) && statSync(RECEIPTS_DIR).isDirectory()).toBe(true);
    expect(existsSync(RECEIPTS_README_PATH)).toBe(true);

    const jwksText = readFileSync(JWKS_PATH, "utf8");
    const readmeText = readFileSync(RECEIPTS_README_PATH, "utf8");
    expect(scan(".gates/jwks.json", jwksText)).toEqual([]);
    expect(scan(".gates/receipts/README.md", readmeText)).toEqual([]);

    const jwks = JSON.parse(jwksText) as JwksDoc;
    expect(Array.isArray(jwks.keys)).toBe(true);
    expect(jwks.keys!.length).toBeGreaterThanOrEqual(1);
    for (const key of jwks.keys!) {
      expect(key.kty).toBe("EC");
      expect(key.crv).toBe("P-256");
      expect(key.alg).toBe("ES256");
      expect(key.use).toBe("sig");
      expect(typeof key.kid).toBe("string");
      expect(key.kid!.length).toBeGreaterThan(0);
      expect(typeof key.x).toBe("string");
      expect(typeof key.y).toBe("string");
      expect(key.d).toBeUndefined();
      const imported = await crypto.subtle.importKey("jwk", key as JsonWebKey, { name: "ECDSA", namedCurve: "P-256" }, true, ["verify"]);
      expect(imported.type).toBe("public");
    }
  });

  // admits: boundary-io: YAML path patterns drift silently when modules move or get deleted; resolving every pattern against real tracked files catches stale paths before CI misses an auth edit.
  it("resolves every auth path pattern to real files, covers the authorization modules, and excludes unrelated files", () => {
    /** When a module is renamed or deleted without updating gates.yaml, or an overly broad glob swallows unrelated files, auth gating either misses a real edit or blocks unrelated changes — observed against the checkout's file tree. */
    const policy = parsePolicy();
    const auth = policy.rules.find((r) => r.id === "auth")!;
    const patterns = auth.when?.paths ?? [];
    const files = trackedFiles();

    const unresolved: string[] = [];
    for (const pat of patterns) {
      const re = new RegExp(globToRegex(pat));
      const hits = files.filter((f) => re.test(f));
      const direct = existsSync(join(REPO, pat));
      if (hits.length === 0 && !direct) unresolved.push(pat);
    }
    expect(unresolved).toEqual([]);

    const matchesAuth = (file: string) => patterns.some((pat) => new RegExp(globToRegex(pat)).test(file));
    const requiredModules = [
      "plugins/gate/unlock.ts",
      "plugins/gate/ci.ts",
      "plugins/gate/ledger.ts",
      "plugins/gate/surface-lock.ts",
      "plugins/gate/monotone.ts",
      "plugins/gate/remediate.ts",
      "plugins/gate/remediate-run.ts",
      "plugins/gate/surfaces.ts",
      "plugins/gate/registry.ts",
      "packages/gates-contract/src/review-report.ts",
      "packages/gates-contract/src/remediate.ts",
      "packages/gates-contract/src/signoff.ts",
      "packages/gates-contract/src/grants.ts",
      "packages/gates-contract/src/active.ts",
      "packages/gates-contract/src/surfaces-eval.ts",
      "packages/gates-contract/src/surfaces.ts",
      "packages/gates-contract/src/gates-policy.ts",
      "packages/gates-contract/src/monotone.ts",
      "packages/gates-contract/src/routing.ts",
      "packages/gates-contract/src/ratchet.ts",
      "packages/gates-contract/src/receipt.ts",
      "plugins/gate/floor.ts",
      "plugins/gate/impact.ts",
      "plugins/gate/record.ts",
      "plugins/gate/surface-verb.ts",
      "plugins/gate/actor.ts",
      "plugins/gate/ladder.ts",
      "packages/gates-contract/src/ladder.ts",
      "packages/gates-contract/src/linear-review.ts",
      "plugins/gate/linear-review.ts",
      "packages/gates-contract/src/doctrine.ts",
      "packages/gates-contract/src/policy.ts",
      "packages/gates-contract/src/mandated.ts",
      "packages/gates-contract/src/profile.ts",
      "packages/gates-contract/src/routing-schema.ts",
      "packages/gates-contract/src/decode.ts",
      "packages/gates-contract/src/bundle.ts",
      "packages/gates-contract/src/file.ts",
      "plugins/gate/burden.ts",
      "plugins/gate/frontend.ts",
      "plugins/gate/shape.ts",
      "plugins/gate/slice.ts",
      "plugins/gate/subcommands.ts",
      "plugins/gate/git.ts",
      "plugins/gate/artifact.ts",
      "plugins/gate/mandate.ts",
      "plugins/gate/check.ts",
      "plugins/gate/gate.ts",
      "plugins/gate/ci-verb.ts",
      "plugins/mandate/service.ts",
      "plugins/doctrine/approval.ts",
      "packages/gates-contract/src/client.ts",
      "gates.yaml",
      ".claude/surfaces.yml",
      "docs/dev/surfaces/auth.md",
      "docs/dev/surfaces/secrets.md",
    ];
    expect(requiredModules.filter((mod) => !existsSync(join(REPO, mod)))).toEqual([]);
    for (const mod of requiredModules) expect({ mod, matched: matchesAuth(mod) }).toEqual({ mod, matched: true });

    // The class list the rule's reviews are graded against is declared, so an edit to it is compared with the base's.
    expect(policy.surfaces).toEqual({ auth: { class_taxonomy: "docs/dev/surfaces/auth.md" } });

    // Paired negative control: unrelated docs, plugins and manifests match no path of the rule.
    for (const unrelated of ["README.md", "docs/GATE.md", "docs/dev/TESTING.md", "plugins/doctrine/pull.ts", "plugins/gates/init.ts", "package.json"]) {
      expect({ unrelated, matched: matchesAuth(unrelated) }).toEqual({ unrelated, matched: false });
    }
  });

  // admits: integration: checks that docs/dev/surfaces/auth.md headings decode through eris/gates-contract classIds and pass scripts/scrub-check.ts alongside gates.yaml.
  it("ships docs/dev/surfaces/auth.md with AU1-AU8 class headings and zero scrub-check leaks", () => {
    /** When the auth taxonomy drops a class heading, uses a heading syntax classIds cannot parse, or introduces a private tracker/org reference, reviews lose class coverage or public scrub-check fails — observed via classIds and scrub-check scan. */
    expect(existsSync(TAXONOMY_PATH)).toBe(true);
    const taxonomy = readFileSync(TAXONOMY_PATH, "utf8");
    const policyText = readFileSync(POLICY_PATH, "utf8");

    expect(classIds(taxonomy)).toEqual(["AU1", "AU2", "AU3", "AU4", "AU5", "AU6", "AU7", "AU8"]);
    expect(scan("docs/dev/surfaces/auth.md", taxonomy)).toEqual([]);
    expect(scan("gates.yaml", policyText)).toEqual([]);
  });

  // admits: boundary-io: verifies .github/workflows/ci.yml wires a SHA-pinned sibylline-labs/gates-action@v2 step with policy, base-ref, PR-keyed issue, local receipts, zero secrets, and matching CLI pin.
  it("wires sibylline-labs/gates-action@v2 with PR-keyed issue, local receipts, and zero secrets in ci.yml", () => {
    /** When ci.yml drops issue or receipts inputs (causing receipt_issue_missing on public auth PRs), introduces a CI secret, or drifts between gates-action SHA and the installed CLI pin, PR gating regresses — observed in parsed ci.yml. */
    const ci = Bun.YAML.parse(readFileSync(CI_PATH, "utf8")) as CiWorkflow;
    const job = ci.jobs.gates;
    expect(job).toBeDefined();
    expect(job?.if).toBe("github.event_name == 'pull_request'");
    const actionStep = job?.steps.find((s) => s.uses?.startsWith("sibylline-labs/gates-action@"));
    expect(actionStep?.uses).toMatch(/^sibylline-labs\/gates-action@[0-9a-f]{40}$/);
    expect(actionStep?.with?.policy).toBe("gates.yaml");
    expect(actionStep?.with?.["base-ref"]).toBe("${{ github.event.pull_request.base.sha }}");
    expect(actionStep?.with?.issue).toBe("PR-${{ github.event.pull_request.number }}");
    expect(actionStep?.with?.receipts).toBe(".gates/receipts");
    expect(actionStep?.with?.token).toBeUndefined();
    expect(JSON.stringify(job)).not.toContain("secrets.");

    const ciSha = actionStep!.uses!.split("@")[1]!;
    expect(ci.env?.GATES_ACTION_SHA).toBe(ciSha);
    expect(ci.env?.GATES_ACTION_SHA256).toMatch(/^[0-9a-f]{64}$/);
  });

  describe.skipIf(!HAVE_GATES)("gates eval end-to-end", () => {
    // admits: integration: invokes the real pinned gates-action CLI against gates.yaml and .gates/ to prove missing receipts fail closed with receipt_missing (never receipt_issue_missing), valid PR-999 receipts pass attestation verification, and untrusted v3 MandateStamp signatures fail closed against .gates/jwks.json.
    it("evaluates gates.yaml end-to-end with gates eval: receipt_missing when absent, pass when valid, and mandate_verification_failed on untrusted ES256 stamp", async () => {
      /** When gates.yaml or .gates/ fails to wire local receipt lookup or JWKS verification, auth PRs fail with receipt_issue_missing, accept missing receipts, or skip ES256 stamp validation — observed via the real pinned gates CLI. */
      expect(existsSync(GATES_BIN!)).toBe(true);

      // 1. Missing receipts: fails closed with receipt_missing (never receipt_issue_missing), both with explicit --receipts and via policy receipts.path.
      for (const extraArgs of [["--receipts", ".gates/receipts"], []]) {
        const missing = runGates(["eval", "--policy", "gates.yaml", "--issue", "PR-999", ...extraArgs, "--file", "plugins/gate/unlock.ts", "--format", "json"]);
        expect(missing.status).toBe(1);
        const bundle = JSON.parse(missing.stdout) as GateAttestationBundle;
        expect(bundle.schema).toBe("gate-attestation-bundle@2");
        expect(bundle.verdict).toBe("fail");
        expect(bundle.attestations.map((a) => a.check_id)).toEqual(["receipt/adversarial-review", "receipt/audit-surfaces"]);
        for (const att of bundle.attestations) {
          expect(att.verdict).toBe("fail");
          const code = att.evidence?.diagnostics?.[0]?.code;
          expect(code).toBe("receipt_missing");
          expect(code).not.toBe("receipt_issue_missing");
        }
      }

      // Each directory the rule covers, through the pinned CLI's own matcher: a newline in a file name escapes its `**`.
      for (const file of ["plugins/mandate/service.ts", "plugins/mandate/a\nb.ts", "plugins/mandate/deep/er/a\nb.ts", "docs/dev/surfaces/a\nb.md"]) {
        const held = runGates(["eval", "--policy", "gates.yaml", "--issue", "PR-999", "--file", file, "--format", "json"]);
        expect({ file, status: held.status }).toEqual({ file, status: 1 });
      }
      const unrelated = runGates(["eval", "--policy", "gates.yaml", "--issue", "PR-999", "--file", "docs/GATE.md", "--format", "json"]);
      expect(unrelated.status).toBe(0);

      mkdirSync(join(REPO, ".scratch"), { recursive: true });
      const dir = mkdtempSync(join(REPO, ".scratch", "gates-eval-"));
      try {
        // 2. Valid PR-999 receipts: passes with verified gate-attestation@2 bundle.
        const receiptsDir = join(dir, "valid");
        mkdirSync(receiptsDir, { recursive: true });
        const bundleOut = join(dir, "bundle.json");
        const validReceipts = [
          buildLocalReceipt("audit-surfaces", "PR-999", "# Audit surfaces clean"),
          buildLocalReceipt("adversarial-review", "PR-999", "# Adversarial review clean"),
        ];
        writeFileSync(join(receiptsDir, "PR-999.json"), JSON.stringify(validReceipts, null, 2));

        const passed = runGates([
          "eval",
          "--policy",
          "gates.yaml",
          "--issue",
          "PR-999",
          "--receipts",
          receiptsDir,
          "--file",
          "plugins/gate/unlock.ts",
          "--out",
          bundleOut,
          "--format",
          "json",
        ]);
        expect({ status: passed.status, stderr: passed.stderr }).toEqual({ status: 0, stderr: "" });
        const passBundle = JSON.parse(passed.stdout) as GateAttestationBundle;
        expect(passBundle.schema).toBe("gate-attestation-bundle@2");
        expect(passBundle.verdict).toBe("pass");
        expect(passBundle.attestations.map((a) => ({ id: a.check_id, verdict: a.verdict, issue: a.legacy_receipt?.issue }))).toEqual([
          { id: "receipt/adversarial-review", verdict: "pass", issue: "PR-999" },
          { id: "receipt/audit-surfaces", verdict: "pass", issue: "PR-999" },
        ]);

        const verified = runGates(["verify-attestation", bundleOut, "--json"]);
        expect(verified.status).toBe(0);
        expect((JSON.parse(verified.stdout) as { ok: boolean }).ok).toBe(true);

        // 3. Untrusted ES256 MandateStamp on gate-receipt@v3: fails closed against committed .gates/jwks.json.
        const untrustedDir = join(dir, "untrusted");
        mkdirSync(untrustedDir, { recursive: true });
        const pair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
        const header = Buffer.from(JSON.stringify({ alg: "ES256", typ: "JWT", kid: "v1" })).toString("base64url");
        const claims = {
          iss: "https://api.sibylline.group",
          mandate_id: "mnd_test",
          use_id: "use_test",
          root_id: "root_test",
          scope: "mandate:gate:record",
          chain_digest: "chain_test",
        };
        const payload = Buffer.from(JSON.stringify(claims)).toString("base64url");
        const sig = Buffer.from(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, pair.privateKey, Buffer.from(`${header}.${payload}`))).toString("base64url");
        const forgedStamp = {
          id: claims.mandate_id,
          use_id: claims.use_id,
          root_id: claims.root_id,
          scope: claims.scope,
          chain_digest: claims.chain_digest,
          attestation: `${header}.${payload}.${sig}`,
        };
        const v3Receipts = [
          buildLocalReceipt("audit-surfaces", "PR-999", "# Audit surfaces", { schema: "gate-receipt@v3", mandate: forgedStamp }),
          buildLocalReceipt("adversarial-review", "PR-999", "# Adversarial review"),
        ];
        writeFileSync(join(untrustedDir, "PR-999.json"), JSON.stringify(v3Receipts, null, 2));

        const rejected = runGates([
          "eval",
          "--policy",
          "gates.yaml",
          "--issue",
          "PR-999",
          "--receipts",
          untrustedDir,
          "--file",
          "plugins/gate/unlock.ts",
          "--format",
          "json",
        ]);
        expect(rejected.status).toBe(1);
        const rejectBundle = JSON.parse(rejected.stdout) as GateAttestationBundle;
        expect(rejectBundle.verdict).toBe("fail");
        const auditAtt = rejectBundle.attestations.find((a) => a.check_id === "receipt/audit-surfaces");
        expect(auditAtt?.evidence?.diagnostics?.[0]?.code).toBe("mandate_verification_failed");
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  });
});
