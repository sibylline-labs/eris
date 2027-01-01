/**
 * When `eris mandate policy get|set` drops optimistic concurrency, bypasses passkey approval on
 * widening, accepts a hostile `sign_url`, leaks a handle, silently retries on conflict, or breaks
 * `--file`, `--dry-run`, `--no-wait`, `--mandate`, or `--timeout`.
 * Observed through both the real CLI entrypoint (binary-oracle compatible) and the handler seam
 * against the loopback gateway (`tests/helpers/mandate-gateway.ts`).
 */

import { afterEach, beforeEach, describe, expect, it, setDefaultTimeout } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseMandateHandle, type MandateScope } from "../plugins/mandate/wire";
import { runMandatePolicy, type MandatePolicyDeps } from "../plugins/mandate/policy";
import { CliExit } from "../src/cli/gateway";
import { expectStatus, expectStdoutEmpty, expectStdoutJson, sandbox, type Sandbox } from "./helpers/blackbox";
import { makeMandateFake, type MandateFake } from "./helpers/mandate-fake";
import { mandateGatewayAnswer, mandateGatewayState, type MandateGatewayState } from "./helpers/mandate-gateway";
import { startRegistry, type Registry } from "./helpers/loopback";

setDefaultTimeout(60_000);

const REPO = resolve(import.meta.dir, "..");
const ORG = "01JZ8K3M4N5P6Q7R8S9T0V1W2Z";
const T0 = 1_794_400_000;
const SESSION = "session:ses_policy";
const CONFIGURE_SCOPE = "sr:us:mandate:org:configure?surface=mandate" as MandateScope;

let sb: Sandbox;
let reg: Registry;
let fake: MandateFake;
let state: MandateGatewayState;
const extraDirs: string[] = [];

beforeEach(async () => {
  sb = sandbox("eris-mandate-policy-");
  fake = makeMandateFake({ orgId: ORG, now: () => T0, signOrigin: "https://dash.sibylline.group" });
  state = mandateGatewayState(ORG, fake);
  reg = await startRegistry(mandateGatewayAnswer(state));
});

afterEach(async () => {
  for (const d of extraDirs.splice(0)) rmSync(d, { recursive: true, force: true });
  await reg.close();
  sb.cleanup();
});

const run = (args: string[], env: Record<string, string> = {}) =>
  sb.run(["mandate", "policy", ...args], { env: { ERIS_YAKS_TOKEN: state.token, ERIS_YAKS_URL: reg.url, ...env } });

async function runHandler(
  args: string[],
  opts: {
    env?: Record<string, string | undefined>;
    format?: "text" | "json";
    deps?: MandatePolicyDeps;
  } = {},
): Promise<{ rc: number; stdout: string; stderr: string }> {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "eris-mandate-policy-h-")));
  extraDirs.push(dir);
  mkdirSync(join(dir, "home"));
  let stdout = "";
  let stderr = "";
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH,
    HOME: join(dir, "home"),
    ERIS_YAKS_TOKEN: state.token,
    ERIS_YAKS_URL: reg.url,
    ...opts.env,
  };
  for (const [k, v] of Object.entries(env)) if (v === undefined) delete env[k];
  const ctx = {
    erisDir: REPO,
    env,
    stdout: { write: (s: string) => ((stdout += s), true) },
    stderr: { write: (s: string) => ((stderr += s), true) },
    format: opts.format ?? ("text" as const),
  };
  let rc: number;
  try {
    rc = await runMandatePolicy(args, ctx, { cwd: dir, pollMs: 5, ...opts.deps });
  } catch (e) {
    if (!(e instanceof CliExit)) throw e;
    rc = e.code;
  }
  return { rc, stdout, stderr };
}

describe("eris mandate policy get", () => {
  it("renders current policy ceilings, defaults, browser rules and history in text and JSON", async () => {
    /** When policy get drops bounds, browser settings, or version history. */
    const text = await run(["get"]);
    expectStatus(text, 0);
    expect(text.stdout).toContain("version\t1\n");
    expect(text.stdout).toContain("browser_mode\tenforce\n");
    expect(text.stdout).toContain("browser_deny\tcheckout.example.com\n");
    expect(text.stdout).toContain("ceiling.exp_seconds\t86400\n");
    expect(text.stdout).toContain("default.max_uses\t1\n");
    expect(text.stdout).toContain(`history\t1\t2026-12-01T00:00:00.000Z\t${state.memberId}\ttightened\t-\t-\n`);

    const js = await run(["get", "--output", "json"]);
    expectStatus(js, 0);
    const view = expectStdoutJson(js) as { version: number; policy: { browser_mode: string }; history: unknown[] };
    expect(view.version).toBe(1);
    expect(view.policy.browser_mode).toBe("enforce");
    expect(view.history).toHaveLength(1);
  });
});

describe("eris mandate policy set — tightening, dry-run, --file, and concurrency", () => {
  it("tightens directly without passkey approval, sends expected_version, and ignores ambient ERIS_MANDATE", async () => {
    /** When tightening triggers passkey handoff, omits expected_version, or forwards ambient ERIS_MANDATE. */
    const unrelated = fake.mintRoot({ exp: T0 + 3_600, max_depth: 0, max_uses: 1, scopes: ["sr:us:mandate:gate:skip?gate=x" as MandateScope] });
    const r = await run(["set", "--ceiling-max-uses", "5", "--browser-deny", "checkout.example.com", "--browser-deny", "billing.example.com"], {
      ERIS_MANDATE: unrelated.handle,
    });
    expectStatus(r, 0);
    expect(r.stdout).toContain("version\t2\nwidened\tno\nuse_id\t-\n");
    expect(state.policyPuts).toHaveLength(1);
    expect(state.policyPuts[0]!.body).toEqual({
      policy: {
        ceilings: { exp_seconds: 86_400, max_depth: 2, max_uses: 5 },
        defaults: { exp_seconds: 3_600, max_depth: 0, max_uses: 1 },
        browser_mode: "enforce",
        browser_deny: ["checkout.example.com", "billing.example.com"],
      },
      expected_version: 1,
    });
    expect(r.stdout + r.stderr).not.toContain(parseMandateHandle(unrelated.handle)!.secret);
  });

  it("--dry-run prints the candidate policy and sends no PUT", async () => {
    /** When --dry-run still writes to PUT /v1/mandates/policy. */
    const r = await run(["set", "--ceiling-max-uses", "4", "--dry-run", "--output", "json"]);
    expectStatus(r, 0);
    const out = expectStdoutJson(r) as { dry_run: boolean; expected_version: number; policy: { ceilings: { max_uses: number } } };
    expect(out.dry_run).toBe(true);
    expect(out.expected_version).toBe(1);
    expect(out.policy.ceilings.max_uses).toBe(4);
    expect(state.policyPuts).toEqual([]);
  });

  it("loads a full policy from --file and fails closed on 409 policy_version_conflict without retrying", async () => {
    /** When --file drops expected_version or silently retries after a 409 version conflict. */
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "eris-mandate-policy-file-")));
    extraDirs.push(dir);
    const file = join(dir, "policy.json");
    writeFileSync(
      file,
      JSON.stringify({
        ceilings: { exp_seconds: 43_200, max_depth: 1, max_uses: 5 },
        defaults: { exp_seconds: 1_800, max_depth: 0, max_uses: 1 },
        browser_mode: "enforce",
        browser_deny: ["checkout.example.com"],
      }),
    );

    const conflict = await run(["set", "--file", file, "--expected-version", "99"]);
    expectStatus(conflict, 3);
    expectStdoutEmpty(conflict);
    expect(conflict.stderr).toContain("slug: mandate-policy-version-conflict");
    expect(state.policyPuts).toHaveLength(1);

    const okRes = await run(["set", "--file", file, "--output", "json"]);
    expectStatus(okRes, 0);
    expect(expectStdoutJson(okRes)).toMatchObject({ version: 2, widened: false });
    expect(state.policyPuts[1]!.body.expected_version).toBe(1);
  });

  it("reads policy JSON from stdin via --file - and maps 422 policy_invalid and 403 admin_required", async () => {
    /** When --file - fails to parse stdin or server 422/403 refusals lose their slugs. */
    const invalidJson = JSON.stringify({
      ceilings: { exp_seconds: 1_000, max_depth: 1, max_uses: 2 },
      defaults: { exp_seconds: 3_600, max_depth: 0, max_uses: 1 },
      browser_mode: "enforce",
      browser_deny: ["checkout.example.com"],
    });
    const bad = await runHandler(["set", "--file", "-", "--expected-version", "1"], {
      deps: { stdinText: () => invalidJson },
    });
    expect(bad.rc).toBe(3);
    expect(bad.stderr).toContain("slug: mandate-policy-invalid");

    state.isAdmin = false;
    const nonAdmin = await run(["set", "--ceiling-max-uses", "3"]);
    expectStatus(nonAdmin, 3);
    expect(nonAdmin.stderr).toContain("slug: mandate-store-forbidden");
  });
});

describe("eris mandate policy set — widening passkey handoff & explicit --mandate", () => {
  it("hands off widening to browser passkey request+claim and resends one PUT with the claimed handle", async () => {
    /** When widening fails to request sr:us:mandate:org:configure?surface=mandate, skips claim, leaks a handle, or fails to save. */
    state.autoSignAfterClaims = 1;
    const r = await run(["set", "--browser-mode", "audit", "--no-open", "--output", "json"], {
      OPENCODE_SESSION_ID: "ses_widen_e2e",
    });
    expectStatus(r, 0);
    const saved = expectStdoutJson(r) as { version: number; widened: boolean; reasons: string[]; use_id: string | null };
    expect(saved.version).toBe(2);
    expect(saved.widened).toBe(true);
    expect(saved.use_id).not.toBeNull();
    expect(saved.reasons.some((x) => x.includes("browser_mode"))).toBe(true);
    expect(r.stderr).toContain("Passkey approval required. Open to sign:");
    expect(r.stderr).toContain("https://dash.sibylline.group/mandate/requests/");
    expect(r.stdout + r.stderr).not.toMatch(/(?:mnd|mct)_[A-Za-z0-9_-]{20,}/);
    expect(state.policyPuts).toHaveLength(2);
    expect(state.policyPuts[0]!.body.handle).toBeUndefined();
    expect(typeof state.policyPuts[1]!.body.handle).toBe("string");
    expect(state.policyPuts[1]!.body.session).toBe("session:ses_widen_e2e");
    expect(state.policyPuts[1]!.body.expected_version).toBe(1);
    expect(state.claims.every((c) => c.viaHeader && !c.viaQuery)).toBe(true);
  });

  it("refuses widening immediately under --no-wait without opening any passkey request", async () => {
    /** When --no-wait still opens a request or exits 0 on widening. */
    const r = await run(["set", "--ceiling-max-uses", "50", "--no-wait"]);
    expectStatus(r, 3);
    expectStdoutEmpty(r);
    expect(r.stderr).toContain("slug: mandate-policy-widening-requires-passkey");
    expect(fake.requests()).toHaveLength(0);
  });

  it("refuses a hostile sign_url outside the expected origin before printing or opening a browser", async () => {
    /** When a hostile gateway returns an untrusted sign_url and the CLI prints or opens it. */
    state.overrideSignUrl = "https://evil.example/mandate/requests/01JZ8K3M4N0000000000000001";
    const opened: string[] = [];
    const r = await runHandler(["set", "--clear-browser-deny"], {
      deps: {
        isTTY: () => true,
        platform: "darwin",
        openBrowser: (url) => void opened.push(url),
      },
    });
    expect(r.rc).toBe(3);
    expect(r.stderr).toContain("slug: mandate-contract-mismatch");
    expect(r.stdout + r.stderr).not.toContain("evil.example");
    expect(opened).toEqual([]);
  });

  it("exits 124 (mandate-request-timeout) when passkey approval is not signed before --timeout", async () => {
    /** When an unsigned passkey approval loops forever or exits with the wrong code. */
    let nowMs = T0 * 1000;
    const opened: string[] = [];
    const r = await runHandler(["set", "--browser-mode", "off", "--timeout", "60s"], {
      deps: {
        now: () => nowMs,
        sleep: async (ms) => {
          nowMs += ms;
        },
        isTTY: () => true,
        platform: "darwin",
        openBrowser: (url) => void opened.push(url),
      },
    });
    expect(r.rc).toBe(124);
    expect(r.stderr).toContain("slug: mandate-request-timeout");
    expect(opened).toHaveLength(1);
    expect(opened[0]!.startsWith("https://dash.sibylline.group/mandate/requests/")).toBe(true);
  });

  it("uses explicit --mandate for widening without browser handoff and refuses wrong scope / bearer echo", async () => {
    /** When explicit --mandate fails to widen, silently launches browser handoff on refusal, or leaks bearer echo. */
    const approval = fake.mintRoot({ exp: T0 + 3_600, max_depth: 0, max_uses: 1, scopes: [CONFIGURE_SCOPE] });
    const okRes = await run(["set", "--ceiling-max-uses", "25", "--mandate", approval.handle, "--session", SESSION, "--output", "json"]);
    expectStatus(okRes, 0);
    expect(expectStdoutJson(okRes)).toMatchObject({ version: 2, widened: true });
    expect(fake.requests()).toHaveLength(0);
    expect(okRes.stdout + okRes.stderr).not.toContain(parseMandateHandle(approval.handle)!.secret);

    // Second use of the single-use handle -> 403 exhausted (no browser handoff!).
    const exhausted = await run(["set", "--ceiling-max-uses", "50", "--mandate", approval.handle, "--session", SESSION]);
    expectStatus(exhausted, 3);
    expect(exhausted.stderr).toContain("slug: mandate-exhausted");
    expect(fake.requests()).toHaveLength(0);

    // Bearer-shaped reply on policy save is refused before printing.
    state.tamper = "policy-bearer";
    const tampered = await run(["set", "--ceiling-max-uses", "10"]);
    expectStatus(tampered, 3);
    expect(tampered.stderr).toContain("slug: mandate-contract-mismatch");
    expect(tampered.stdout + tampered.stderr).not.toContain("A".repeat(43));
  });

  it("refuses invalid arguments before reading login or making any HTTP call", async () => {
    /** When invalid flag combinations or values reach the network or exit 0. */
    const badCases: string[][] = [
      ["set"],
      ["set", "--file", "/nonexistent/policy.json", "--browser-mode", "audit"],
      ["set", "--browser-deny", "a.example", "--clear-browser-deny"],
      ["set", "--browser-mode", "invalid"],
      ["set", "--ceiling-max-depth", "99"],
      ["set", "--ceiling-max-uses", "0"],
      ["set", "--expected-version", "-1"],
      ["set", "--timeout", "10s", "--browser-mode", "audit"],
    ];
    for (const args of badCases) {
      const r = await run(args);
      expect([args, r.status, r.stdout]).toEqual([args, 2, ""]);
      expect(r.stderr).toContain("slug: mandate-usage");
    }
    expect(reg.requests).toEqual([]);
  });
});
