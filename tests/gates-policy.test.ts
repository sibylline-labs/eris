/**
 * Structural contract for `gates.yaml` (`gates-policy@2`), the public `auth`
 * surface class taxonomy (`docs/dev/surfaces/auth.md`), and the Composable
 * Gates v2 job in `.github/workflows/ci.yml`.
 */

import { describe, expect, it, setDefaultTimeout } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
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
  receipts?: Record<string, unknown>;
  rules: PolicyRule[];
}

interface CiWorkflow {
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
const TAXONOMY_PATH = join(REPO, "docs/dev/surfaces/auth.md");
const CI_PATH = join(REPO, ".github/workflows/ci.yml");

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

describe.skipIf(checkoutOnly("reads gates.yaml, docs/dev/surfaces/auth.md and ci.yml from the checkout"))("gates.yaml (gates-policy@2) auth risk surface", () => {
  // admits: boundary-io: gates.yaml is declarative YAML not type-checked by tsc; duplicate keys, raw tokens, or droppable allow_skipped bars would fail closed in CI only after merge.
  it("parses strictly as gates-policy@2 with unique rule IDs, no raw token, and non-skippable auth receipt bars", () => {
    /** When gates.yaml drops its schema version, introduces duplicate keys or a raw token, or relaxes audit-surfaces/adversarial-review to skippable, the auth surface bar silently weakens — observed on the parsed YAML document. */
    expect(existsSync(POLICY_PATH)).toBe(true);
    const policy = parsePolicy();
    expect(policy.schema).toBe("gates-policy@2");
    expect(policy.receipts?.token).toBeUndefined();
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
      "packages/gates-contract/src/monotone.ts",
      "packages/gates-contract/src/routing.ts",
      "packages/gates-contract/src/ratchet.ts",
    ];
    for (const mod of requiredModules) expect({ mod, matched: matchesAuth(mod) }).toEqual({ mod, matched: true });

    // Paired negative control: unrelated docs and policy files do not match the auth source rule.
    for (const unrelated of ["README.md", "docs/dev/surfaces/auth.md", "gates.yaml", "package.json"]) {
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

  // admits: boundary-io: verifies .github/workflows/ci.yml wires a SHA-pinned sibylline-labs/gates-action@v2 step with policy: gates.yaml and PR base-ref.
  it("wires sibylline-labs/gates-action@v2 against gates.yaml on pull requests in ci.yml", () => {
    /** When ci.yml drops the gates job, removes base-ref (causing gates eval to scan every tracked file on every PR), or unpins the action SHA, PR gating stops working as declared — observed in parsed ci.yml. */
    const ci = Bun.YAML.parse(readFileSync(CI_PATH, "utf8")) as CiWorkflow;
    const job = ci.jobs.gates;
    expect(job).toBeDefined();
    expect(job?.if).toBe("github.event_name == 'pull_request'");
    const actionStep = job?.steps.find((s) => s.uses?.startsWith("sibylline-labs/gates-action@"));
    expect(actionStep?.uses).toMatch(/^sibylline-labs\/gates-action@[0-9a-f]{40}$/);
    expect(actionStep?.with?.policy).toBe("gates.yaml");
    expect(actionStep?.with?.["base-ref"]).toBe("${{ github.event.pull_request.base.sha }}");
  });
});
