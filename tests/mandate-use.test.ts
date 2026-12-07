/**
 * When `eris mandate use` spends wrongly or leaks: a handle on any stream, a use spent twice or
 * retried, a refusal mapped to the wrong slug, a redirect followed with a bearer in flight. Observed
 * through the handler seam and the real entrypoint against the loopback service
 * (`tests/helpers/mandate-gateway.ts`).
 */

import { afterEach, describe, expect, it, setDefaultTimeout } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseMandateHandle, type MandateScope } from "../plugins/mandate/wire";
import { CliExit } from "../src/cli/gateway";
import { runMandate } from "../plugins/mandate/mandate";
import { expectStatus, expectStdoutEmpty, expectStdoutJson, sandbox } from "./helpers/blackbox";
import { makeMandateFake, SIGNER, type MandateFake } from "./helpers/mandate-fake";
import { mandateGatewayAnswer, mandateGatewayState, type MandateGatewayState } from "./helpers/mandate-gateway";
import { startRegistry, type Registry } from "./helpers/loopback";

setDefaultTimeout(60_000);

const REPO = resolve(import.meta.dir, "..");
const ORG = "01JZ8K3M4N5P6Q7R8S9T0V1W2Z";
const OTHER_ORG = "01JZ8K3M4N5P6Q7R8S9T0V1W2A";
const T0 = 1_794_400_000;
const SESSION = "session:ses_use_a";
const OTHER_SESSION = "session:ses_use_b";
const SCOPE = "sr:us:mandate:surface:widen?surface=auth&work_ref=linear:ABC-5381" as MandateScope;
const UNORDERED_SCOPE = "sr:us:mandate:surface:widen?work_ref=linear:ABC-5381&surface=auth";

const dirs: string[] = [];
let reg: Registry | null = null;
afterEach(async () => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  await reg?.close();
  reg = null;
});

function tmp(): string {
  const d = realpathSync(mkdtempSync(join(tmpdir(), "eris-mandate-use-")));
  dirs.push(d);
  mkdirSync(join(d, "home"));
  return d;
}

/** A root and one child of it bound to no session yet: the leaf a worker spends. */
function mintLeaf(fake: MandateFake, opts: { childExp?: number; maxUses?: number } = {}): { root: string; leaf: string; leafId: string } {
  const root = fake.mintRoot({ exp: T0 + 86_400, max_depth: 1, max_uses: opts.maxUses ?? 3, scopes: [SCOPE] });
  const leaf = fake.mintChild(root.handle, SESSION, { exp: opts.childExp ?? T0 + 3_600, max_depth: 0, max_uses: opts.maxUses ?? 1, scopes: [SCOPE] }, SIGNER);
  if (leaf._tag !== "minted") throw new Error(`child: ${JSON.stringify(leaf)}`);
  return { root: root.mandate_id, leaf: leaf.handle, leafId: leaf.mandate_id };
}

interface RunResult {
  rc: number;
  stdout: string;
  stderr: string;
}

async function cli(
  args: string[],
  cwd: string,
  state: MandateGatewayState,
  opts: { env?: Record<string, string | undefined>; format?: "text" | "json" } = {},
): Promise<RunResult> {
  if (reg === null) reg = await startRegistry(mandateGatewayAnswer(state));
  let stdout = "";
  let stderr = "";
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH,
    HOME: join(cwd, "home"),
    ERIS_YAKS_TOKEN: state.token,
    ERIS_YAKS_URL: reg.url,
    ...opts.env,
  };
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined) delete env[k];
  }
  const ctx = {
    erisDir: REPO,
    env,
    stdout: { write: (s: string) => ((stdout += s), true) },
    stderr: { write: (s: string) => ((stderr += s), true) },
    format: opts.format ?? ("text" as const),
  };
  let rc: number;
  try {
    rc = await runMandate(args, ctx, { cwd });
  } catch (e) {
    if (!(e instanceof CliExit)) throw e;
    rc = e.code;
  }
  return { rc, stdout, stderr };
}

describe("eris mandate use", () => {
  // admits: integration: end-to-end CLI → MandateAdapter → loopback POST /v1/mandates/use with makeMandateFake; single-use spend, wire canonicalization, stdout/stderr split, and handle non-leakage are runtime behaviors no type or lint sees
  it("spends one use via POST /v1/mandates/use, canonicalizes scope params, prints use_id in text and MandateUseGranted in JSON, and never echoes the handle", async () => {
    const d = tmp();
    const fake = makeMandateFake({ orgId: ORG, now: () => T0 });
    const state = mandateGatewayState(ORG, fake);
    const { leaf, leafId, root } = mintLeaf(fake, { maxUses: 2 });

    const textRun = await cli(["use", "--scope", UNORDERED_SCOPE, "--mandate", leaf, "--session", SESSION], d, state);
    expect(textRun.rc).toBe(0);
    const useId = textRun.stdout.trim();
    expect(textRun.stdout).toBe(`${useId}\n`);
    expect(useId).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
    expect(textRun.stderr).toContain(`mandate use granted (${useId}, mandate ${leafId}, scope ${SCOPE})`);
    expect(textRun.stdout + textRun.stderr).not.toContain(leaf);
    expect(state.uses).toEqual([{ session: SESSION, scope: SCOPE }]);
    expect(fake.node(leafId)?.uses_spent).toBe(1);

    const jsonRun = await cli(["use", "--scope", UNORDERED_SCOPE, "--mandate", leaf, "--session", SESSION], d, state, { format: "json" });
    expect(jsonRun.rc).toBe(0);
    expect(jsonRun.stderr).toBe("");
    const parsed = JSON.parse(jsonRun.stdout) as Record<string, unknown>;
    expect(parsed).toMatchObject({
      _tag: "granted",
      id: leafId,
      root_id: root,
      scope: SCOPE,
      used_at: T0,
    });
    expect(typeof parsed.use_id).toBe("string");
    expect(typeof parsed.chain_digest).toBe("string");
    expect(typeof parsed.attestation).toBe("string");
    expect(jsonRun.stdout + jsonRun.stderr).not.toContain(leaf);
    expect(fake.node(leafId)?.uses_spent).toBe(2);
  });

  // admits: integration: env/flag precedence across the flag reader and the verb against the loopback server's single-session lock
  it("resolves handle from --mandate over ERIS_MANDATE and session from --session, CLAUDE_CODE_SESSION_ID, or OPENCODE_SESSION_ID", async () => {
    const d = tmp();
    const fake = makeMandateFake({ orgId: ORG, now: () => T0 });
    const state = mandateGatewayState(ORG, fake);
    const { leaf } = mintLeaf(fake, { maxUses: 3 });
    const badHandle = `mnd_${ORG}_${"Z".repeat(43)}`;

    // ERIS_MANDATE + CLAUDE_CODE_SESSION_ID binds to session:ses_use_a.
    const claudeRun = await cli(["use", "--scope", SCOPE], d, state, {
      env: { ERIS_MANDATE: leaf, CLAUDE_CODE_SESSION_ID: "ses_use_a" },
    });
    expect(claudeRun.rc).toBe(0);
    expect(state.uses[0]).toEqual({ session: "session:ses_use_a", scope: SCOPE });

    // --mandate takes precedence over ERIS_MANDATE (even when ERIS_MANDATE holds a bad handle).
    const flagWins = await cli(["use", "--scope", SCOPE, "--mandate", leaf], d, state, {
      env: { ERIS_MANDATE: badHandle, OPENCODE_SESSION_ID: "ses_use_a" },
    });
    expect(flagWins.rc).toBe(0);
    expect(state.uses[1]).toEqual({ session: "session:ses_use_a", scope: SCOPE });

    // Explicit --mandate (empty or malformed) never falls back to ERIS_MANDATE.
    const emptyFlag = await cli(["use", "--scope", SCOPE, "--mandate", ""], d, state, {
      env: { ERIS_MANDATE: leaf, OPENCODE_SESSION_ID: "ses_use_a" },
    });
    expect(emptyFlag.rc).toBe(2);
    expect(emptyFlag.stdout).toBe("");
    expect(emptyFlag.stderr).toContain("slug: mandate-usage");

    const badFlagOverEnv = await cli(["use", "--scope", SCOPE, "--mandate", "not-a-handle"], d, state, {
      env: { ERIS_MANDATE: leaf, OPENCODE_SESSION_ID: "ses_use_a" },
    });
    expect(badFlagOverEnv.rc).toBe(3);
    expect(badFlagOverEnv.stdout).toBe("");
    expect(badFlagOverEnv.stderr).toContain("slug: mandate-handle-malformed");

    // Empty ERIS_MANDATE fails closed as mandate-handle-missing.
    const emptyEnv = await cli(["use", "--scope", SCOPE], d, state, {
      env: { ERIS_MANDATE: "", OPENCODE_SESSION_ID: "ses_use_a" },
    });
    expect(emptyEnv.rc).toBe(3);
    expect(emptyEnv.stdout).toBe("");
    expect(emptyEnv.stderr).toContain("slug: mandate-handle-missing");

    // Explicit --session overrides env session IDs (CI path).
    const ciSession = await cli(["use", "--scope", SCOPE, "--mandate", leaf, "--session", "gha:run-42"], d, state, {
      env: { CLAUDE_CODE_SESSION_ID: "ses_use_a" },
    });
    // Fails out-of-path because leaf is already locked to session:ses_use_a — proving --session won over env!
    expect(ciSession.rc).toBe(3);
    expect(ciSession.stderr).toContain("slug: mandate-out-of-path");
    expect(state.uses[2]).toEqual({ session: "gha:run-42", scope: SCOPE });
  });

  // admits: boundary-io: HTTP status + problem+json code dispatch across network boundary; 401 revoked/org_mismatch and mismatched-status codes must map by exact status+code pair
  it("maps every Mandate refusal code to its typed exit-3 slug without echoing the handle, and requires exact status match", async () => {
    const d = tmp();
    let nowS = T0;
    const fake = makeMandateFake({ orgId: ORG, now: () => nowS });
    const state = mandateGatewayState(ORG, fake);
    const { leaf, root } = mintLeaf(fake, { maxUses: 2, childExp: T0 + 100 });

    // First use succeeds and locks leaf to SESSION.
    expect((await cli(["use", "--scope", SCOPE, "--mandate", leaf, "--session", SESSION], d, state)).rc).toBe(0);

    // Second session → 403 mandate_out_of_path.
    const outOfPath = await cli(["use", "--scope", SCOPE, "--mandate", leaf, "--session", OTHER_SESSION], d, state);
    expect({ rc: outOfPath.rc, stdout: outOfPath.stdout }).toEqual({ rc: 3, stdout: "" });
    expect(outOfPath.stderr).toContain("slug: mandate-out-of-path");
    expect(outOfPath.stderr).not.toContain(leaf);

    // Uncovered scope → 403 not_covered.
    const notCovered = await cli(
      ["use", "--scope", "sr:us:mandate:surface:lock?surface=auth&work_ref=linear:ABC-5381", "--mandate", leaf, "--session", SESSION],
      d,
      state,
    );
    expect(notCovered.rc).toBe(3);
    expect(notCovered.stderr).toContain("slug: mandate-not-covered");

    // Exhausted (use 2 succeeds, use 3 fails exhausted).
    expect((await cli(["use", "--scope", SCOPE, "--mandate", leaf, "--session", SESSION], d, state)).rc).toBe(0);
    const exhausted = await cli(["use", "--scope", SCOPE, "--mandate", leaf, "--session", SESSION], d, state);
    expect(exhausted.rc).toBe(3);
    expect(exhausted.stderr).toContain("slug: mandate-exhausted");

    // Expired leaf (advance clock past childExp).
    nowS = T0 + 200;
    const expired = await cli(["use", "--scope", SCOPE, "--mandate", leaf, "--session", SESSION], d, state);
    expect(expired.rc).toBe(3);
    expect(expired.stderr).toContain("slug: mandate-expired");

    // Revoked (401 revoked must NOT map to eris-login-required).
    nowS = T0;
    fake.revoke(root);
    const revoked = await cli(["use", "--scope", SCOPE, "--mandate", leaf, "--session", SESSION], d, state);
    expect(revoked.rc).toBe(3);
    expect(revoked.stderr).toContain("slug: mandate-revoked");
    expect(revoked.stderr).not.toContain("eris-login-required");

    // Unknown mandate (404 unknown_mandate).
    const forged = `mnd_${ORG}_${"A".repeat(43)}`;
    const unknown = await cli(["use", "--scope", SCOPE, "--mandate", forged, "--session", SESSION], d, state);
    expect(unknown.rc).toBe(3);
    expect(unknown.stderr).toContain("slug: mandate-unknown-mandate");
    expect(unknown.stderr).not.toContain(forged);

    // Org mismatch (401 org_mismatch must NOT map to eris-login-required).
    const otherOrgHandle = `mnd_${OTHER_ORG}_${"B".repeat(43)}`;
    const orgMismatch = await cli(["use", "--scope", SCOPE, "--mandate", otherOrgHandle, "--session", SESSION], d, state);
    expect(orgMismatch.rc).toBe(3);
    expect(orgMismatch.stderr).toContain("slug: mandate-org-mismatch");
    expect(orgMismatch.stderr).not.toContain("eris-login-required");
    expect(orgMismatch.stderr).not.toContain(otherOrgHandle);

    // Missing service (503 mandate_unavailable) and role_version_unadopted (403) and gateway 404 not_found.
    state.mandate = undefined;
    const unavail = await cli(["use", "--scope", SCOPE, "--mandate", leaf, "--session", SESSION], d, state);
    expect(unavail.rc).toBe(3);
    expect(unavail.stderr).toContain("slug: mandate-unavailable");

    state.fail = { status: 403, code: "role_version_unadopted" };
    const unadopted = await cli(["use", "--scope", SCOPE, "--mandate", leaf, "--session", SESSION], d, state);
    expect(unadopted.rc).toBe(3);
    expect(unadopted.stderr).toContain("slug: mandate-role-version-unadopted");

    state.fail = { status: 404, code: "not_found" };
    const unmounted = await cli(["use", "--scope", SCOPE, "--mandate", leaf, "--session", SESSION], d, state);
    expect(unmounted.rc).toBe(3);
    expect(unmounted.stderr).toContain("slug: mandate-unavailable");

    // Status-match guard: a 500 or 403 carrying code "revoked" (which belongs to 401) must NOT map to mandate-revoked.
    state.fail = { status: 500, code: "revoked" };
    const wrongStatus500 = await cli(["use", "--scope", SCOPE, "--mandate", leaf, "--session", SESSION], d, state);
    expect(wrongStatus500.rc).toBe(3);
    expect(wrongStatus500.stderr).toContain("slug: mandate-store-unreachable");
    expect(wrongStatus500.stderr).not.toContain("slug: mandate-revoked");

    state.fail = { status: 403, code: "revoked" };
    const wrongStatus403 = await cli(["use", "--scope", SCOPE, "--mandate", leaf, "--session", SESSION], d, state);
    expect(wrongStatus403.rc).toBe(3);
    expect(wrongStatus403.stderr).toContain("slug: mandate-store-forbidden");
    expect(wrongStatus403.stderr).not.toContain("slug: mandate-revoked");
  });

  // admits: boundary-io: single-attempt redirect refusal, JSON-null error safety, and hostile handle/secret-echo non-leakage across real HTTP
  it("refuses redirects cross-origin, survives JSON null error bodies, enforces 1 attempt on 429, and rejects hostile handle/secret echoes on error or 200", async () => {
    const d = tmp();
    const fake = makeMandateFake({ orgId: ORG, now: () => T0 });
    const state = mandateGatewayState(ORG, fake);
    const { leaf } = mintLeaf(fake, { maxUses: 3 });
    const leafSecret = parseMandateHandle(leaf)!.secret;

    // 307 & 308 redirect to another origin must NEVER forward the handle or login bearer.
    const attacker = await startRegistry(async () => ({ status: 200, body: "{}" }));
    try {
      for (const status of [307, 308] as const) {
        state.redirectTo = { status, location: `${attacker.url}/steal` };
        const redir = await cli(["use", "--scope", SCOPE, "--mandate", leaf, "--session", SESSION], d, state);
        expect(redir.rc).toBe(3);
        expect(redir.stdout).toBe("");
        expect(redir.stderr).toContain("slug: mandate-store-unreachable");
        expect(redir.stderr).not.toContain(leaf);
        expect(attacker.requests).toEqual([]);
      }
      state.redirectTo = null;
    } finally {
      await attacker.close();
    }

    // 401 invalid_token → eris-login-required.
    const badLogin = await cli(["use", "--scope", SCOPE, "--mandate", leaf, "--session", SESSION], d, state, {
      env: { ERIS_YAKS_TOKEN: "wrong-token" },
    });
    expect(badLogin.rc).toBe(3);
    expect(badLogin.stderr).toContain("slug: eris-login-required");

    // 402/403 non-mandate → mandate-store-forbidden.
    state.fail = { status: 402, code: "entitlement_required" };
    const forbidden = await cli(["use", "--scope", SCOPE, "--mandate", leaf, "--session", SESSION], d, state);
    expect(forbidden.rc).toBe(3);
    expect(forbidden.stderr).toContain("slug: mandate-store-forbidden");
    state.fail = null;

    // JSON "null" / primitive / array error bodies must map cleanly to exit 3 (never TypeError exit 1).
    for (const [status, body, slug] of [
      [500, "null", "mandate-store-unreachable"],
      [403, "null", "mandate-store-forbidden"],
      [500, "[]", "mandate-store-unreachable"],
      [403, "42", "mandate-store-forbidden"],
    ] as const) {
      state.rawFailure = { status, body };
      const nullErr = await cli(["use", "--scope", SCOPE, "--mandate", leaf, "--session", SESSION], d, state);
      expect(nullErr.rc).toBe(3);
      expect(nullErr.stdout).toBe("");
      expect(nullErr.stderr).toContain(`slug: ${slug}`);
      expect(nullErr.stderr).not.toContain("cli-internal-error");
    }
    state.rawFailure = null;

    // 429 → mandate-rate-limited, strictly 1 request (never auto-retried).
    const before429 = reg!.requests.length;
    state.rateLimited = true;
    const rl = await cli(["use", "--scope", SCOPE, "--mandate", leaf, "--session", SESSION], d, state);
    expect(rl.rc).toBe(3);
    expect(rl.stdout).toBe("");
    expect(rl.stderr).toContain("slug: mandate-rate-limited");
    expect(rl.stderr).toContain("30s");
    expect(reg!.requests.length - before429).toBe(1);
    state.rateLimited = false;

    // 500 → mandate-store-unreachable.
    state.fail = { status: 500, code: "internal_error" };
    const s500 = await cli(["use", "--scope", SCOPE, "--mandate", leaf, "--session", SESSION], d, state);
    expect(s500.rc).toBe(3);
    expect(s500.stderr).toContain("slug: mandate-store-unreachable");
    state.fail = null;

    // Unparseable / schema-mismatched 200 → mandate-contract-mismatch.
    state.rawSuccess = JSON.stringify({ _tag: "granted", id: "not-a-ulid" });
    const badSchema = await cli(["use", "--scope", SCOPE, "--mandate", leaf, "--session", SESSION], d, state);
    expect(badSchema.rc).toBe(3);
    expect(badSchema.stderr).toContain("slug: mandate-contract-mismatch");
    state.rawSuccess = null;

    // Hostile server echoing the handle in its 403 error code and detail still leaks ZERO handle bytes.
    state.echoHandleInError = true;
    const hostile = await cli(["use", "--scope", SCOPE, "--mandate", leaf, "--session", SESSION], d, state);
    expect(hostile.rc).toBe(3);
    expect(hostile.stdout).toBe("");
    expect(hostile.stderr).toContain("slug: mandate-store-forbidden");
    expect(hostile.stderr).not.toContain(leaf);
    expect(hostile.stderr).not.toContain("mnd_");
    state.echoHandleInError = false;

    // Hostile server echoing a 43-char all-lowercase secret (or a 20-char slice) in 403 error `code` leaks ZERO secret bytes.
    const lowerSecret = "a".repeat(43);
    const lowerHandle = `mnd_${ORG}_${lowerSecret}`;
    state.echoSecretInCode = true;
    const hostileSecret = await cli(["use", "--scope", SCOPE, "--mandate", lowerHandle, "--session", SESSION], d, state);
    expect(hostileSecret.rc).toBe(3);
    expect(hostileSecret.stdout).toBe("");
    expect(hostileSecret.stderr).toContain("slug: mandate-store-forbidden");
    expect(hostileSecret.stderr).toContain("http_403");
    expect(hostileSecret.stderr).not.toContain(lowerSecret);
    state.echoSecretInCode = false;

    const secretSlice = lowerSecret.slice(0, 20);
    state.fail = { status: 403, code: secretSlice };
    const hostileSlice = await cli(["use", "--scope", SCOPE, "--mandate", lowerHandle, "--session", SESSION], d, state);
    expect(hostileSlice.rc).toBe(3);
    expect(hostileSlice.stdout).toBe("");
    expect(hostileSlice.stderr).toContain("slug: mandate-store-forbidden");
    expect(hostileSlice.stderr).toContain("http_403");
    expect(hostileSlice.stderr).not.toContain(secretSlice);
    state.fail = null;

    // Hostile 200 MandateUseGranted echoing the handle or its 43-char secret in `attestation` is rejected (exit 3, empty stdout).
    for (const mode of ["full", "secret"] as const) {
      state.echoHandleInAttestation = mode;
      const echoed200 = await cli(["use", "--scope", SCOPE, "--mandate", leaf, "--session", SESSION], d, state, { format: "json" });
      expect(echoed200.rc).toBe(3);
      expect(echoed200.stdout).toBe("");
      expect(echoed200.stderr).toContain("slug: mandate-contract-mismatch");
      expect(echoed200.stderr).not.toContain(leaf);
      expect(echoed200.stderr).not.toContain(leafSecret);
    }
    state.echoHandleInAttestation = null;

    // Connection reset → mandate-store-unreachable.
    state.dropConnection = true;
    const dropped = await cli(["use", "--scope", SCOPE, "--mandate", leaf, "--session", SESSION], d, state);
    expect(dropped.rc).toBe(3);
    expect(dropped.stderr).toContain("slug: mandate-store-unreachable");
  });

  // admits: boundary-io: zero-network-call guarantee, scrubbed CLI diagnostics (no handle echo, no newline injection), and --session/env secret-prefix rejection
  it("fails closed locally before any HTTP call on bad args/scope/handle/session without leaking handles or allowing newline injection, and serves --help with no login", async () => {
    const d = tmp();
    const fake = makeMandateFake({ orgId: ORG, now: () => T0 });
    const state = mandateGatewayState(ORG, fake);
    const { leaf } = mintLeaf(fake);
    const claimToken = `mct_${ORG}_${"C".repeat(43)}`;

    // --help works with no login and no eris.yaml.
    const helpTop = await cli(["--help"], d, state, { env: { ERIS_YAKS_TOKEN: undefined, ERIS_YAKS_URL: undefined } });
    expect(helpTop.rc).toBe(0);
    expect(helpTop.stdout).toContain("Usage: eris mandate <command>");
    expect(helpTop.stderr).toBe("");

    const helpUse = await cli(["use", "--help"], d, state, { env: { ERIS_YAKS_TOKEN: undefined, ERIS_YAKS_URL: undefined } });
    expect(helpUse.rc).toBe(0);
    expect(helpUse.stdout).toContain("Usage: eris mandate use");
    expect(helpUse.stderr).toBe("");

    // Missing --scope → exit 2 mandate-usage even without login.
    const noScope = await cli(["use", "--mandate", leaf, "--session", SESSION], d, state, {
      env: { ERIS_YAKS_TOKEN: undefined, ERIS_YAKS_URL: undefined },
    });
    expect(noScope.rc).toBe(2);
    expect(noScope.stdout).toBe("");
    expect(noScope.stderr).toContain("slug: mandate-usage");
    expect(noScope.stderr).not.toContain(leaf);

    // Handle pasted inside --scope param → exit 2 mandate-usage, never echoed.
    const embeddedHandle = await cli(["use", "--scope", `sr:us:mandate:surface:widen?surface=${leaf}`, "--mandate", leaf, "--session", SESSION], d, state);
    expect(embeddedHandle.rc).toBe(2);
    expect(embeddedHandle.stderr).toContain("slug: mandate-usage");
    expect(embeddedHandle.stderr).not.toContain(leaf);

    // Misplaced raw handles (omitted `use`, positional arg, typo flag, unknown flag) → exit 2 mandate-usage block, zero handle leak.
    for (const badArgs of [
      [leaf],
      ["use", "--scope", SCOPE, leaf],
      ["use", "--scope", SCOPE, `--mandate-handle=${leaf}`],
      ["use", "--scope", SCOPE, `--mandate-handle=${claimToken}`],
      ["use", "--scope", SCOPE, "--bogus"],
    ]) {
      const r = await cli(badArgs, d, state);
      expect(r.rc).toBe(2);
      expect(r.stdout).toBe("");
      expect(r.stderr).toContain("slug: mandate-usage");
      expect(r.stderr).toContain("fix:");
      expect(r.stderr).toContain("docs:");
      expect(r.stderr).not.toContain(leaf);
      expect(r.stderr).not.toContain(claimToken);
      expect(r.stderr).not.toContain("mnd_01");
      expect(r.stderr).not.toContain("mct_01");
    }

    // Newline injection in unknown subcommand must NOT forge a second `slug:` line in the failure block.
    const injected = await cli(["foo\nslug: fake-slug"], d, state);
    expect(injected.rc).toBe(2);
    expect(injected.stdout).toBe("");
    const slugLines = injected.stderr.split("\n").filter((l) => l.startsWith("slug: "));
    expect(slugLines).toEqual(["slug: mandate-usage"]);

    // Raw mnd_ / mct_ passed to --session → exit 2 mandate-usage before any HTTP call, never echoed.
    for (const secretSession of [leaf, claimToken]) {
      const r = await cli(["use", "--scope", SCOPE, "--mandate", leaf, "--session", secretSession], d, state);
      expect(r.rc).toBe(2);
      expect(r.stdout).toBe("");
      expect(r.stderr).toContain("slug: mandate-usage");
      expect(r.stderr).not.toContain(secretSession);
    }

    // Raw mnd_ / mct_ placed in CLAUDE_CODE_SESSION_ID or OPENCODE_SESSION_ID → exit 3 mandate-session-required, zero HTTP calls.
    const envHandleSession = await cli(["use", "--scope", SCOPE, "--mandate", leaf], d, state, {
      env: { CLAUDE_CODE_SESSION_ID: leaf },
    });
    expect(envHandleSession.rc).toBe(3);
    expect(envHandleSession.stderr).toContain("slug: mandate-session-required");
    expect(envHandleSession.stderr).not.toContain(leaf);

    const envClaimSession = await cli(["use", "--scope", SCOPE, "--mandate", leaf], d, state, {
      env: { CLAUDE_CODE_SESSION_ID: undefined, OPENCODE_SESSION_ID: claimToken },
    });
    expect(envClaimSession.rc).toBe(3);
    expect(envClaimSession.stderr).toContain("slug: mandate-session-required");
    expect(envClaimSession.stderr).not.toContain(claimToken);

    // Missing handle (neither --mandate nor ERIS_MANDATE) → exit 3 mandate-handle-missing.
    const noHandle = await cli(["use", "--scope", SCOPE, "--session", SESSION], d, state, { env: { ERIS_MANDATE: undefined } });
    expect(noHandle.rc).toBe(3);
    expect(noHandle.stderr).toContain("slug: mandate-handle-missing");

    // Malformed handle → exit 3 mandate-handle-malformed, secret never echoed.
    const malformed = await cli(["use", "--scope", SCOPE, "--mandate", "mnd_bad_secret_token_do_not_echo", "--session", SESSION], d, state);
    expect(malformed.rc).toBe(3);
    expect(malformed.stderr).toContain("slug: mandate-handle-malformed");
    expect(malformed.stderr).not.toContain("secret_token_do_not_echo");

    // Missing session (no --session, no CLAUDE_CODE_SESSION_ID, no OPENCODE_SESSION_ID) → exit 3 mandate-session-required.
    const noSession = await cli(["use", "--scope", SCOPE, "--mandate", leaf], d, state, {
      env: { CLAUDE_CODE_SESSION_ID: undefined, OPENCODE_SESSION_ID: undefined },
    });
    expect(noSession.rc).toBe(3);
    expect(noSession.stderr).toContain("slug: mandate-session-required");

    // Unknown subcommand → exit 2 mandate-usage.
    const unknownSub = await cli(["bogus"], d, state);
    expect(unknownSub.rc).toBe(2);
    expect(unknownSub.stdout).toBe("");
    expect(unknownSub.stderr).toContain("slug: mandate-usage");

    expect(reg!.requests).toEqual([]);
    expect(state.uses).toEqual([]);
  });

  // admits: boundary-io: exercises plugin manifest composition, global --output pre-pass, and compiled ERIS_BIN oracle over loopback HTTP
  it("black-box eris mandate use through the real shim/binary entrypoint (text, --output json, --json, and exit-3 refusal)", async () => {
    const sb = sandbox("eris-mandate-bb-");
    try {
      const fake = makeMandateFake({ orgId: ORG, now: () => T0 });
      const state = mandateGatewayState(ORG, fake);
      const { leaf, leafId, root } = mintLeaf(fake, { maxUses: 2 });
      reg = await startRegistry(mandateGatewayAnswer(state));

      const env = {
        ERIS_YAKS_TOKEN: state.token,
        ERIS_YAKS_URL: reg.url,
        ERIS_MANDATE: leaf,
        CLAUDE_CODE_SESSION_ID: "ses_use_a",
      };

      const rJson = await sb.run(["mandate", "use", "--scope", UNORDERED_SCOPE, "--output", "json"], { env });
      expectStatus(rJson, 0);
      expect(rJson.stderr).toBe("");
      const doc = expectStdoutJson(rJson) as Record<string, unknown>;
      expect(doc).toMatchObject({ _tag: "granted", id: leafId, root_id: root, scope: SCOPE, used_at: T0 });
      expect(rJson.stdout + rJson.stderr).not.toContain(leaf);

      const rAlias = await sb.run(["--json", "mandate", "use", "--scope", SCOPE], { env });
      expectStatus(rAlias, 0);
      expect(rAlias.stderr).toBe("");
      const doc2 = expectStdoutJson(rAlias) as Record<string, unknown>;
      expect(doc2).toMatchObject({ _tag: "granted", id: leafId, root_id: root, scope: SCOPE });

      // Third spend on max_uses: 2 → exit 3 mandate-exhausted, empty stdout.
      const rExhausted = await sb.run(["mandate", "use", "--scope", SCOPE], { env });
      expectStatus(rExhausted, 3);
      expectStdoutEmpty(rExhausted);
      expect(rExhausted.stderr).toContain("slug: mandate-exhausted");
      expect(rExhausted.stderr).not.toContain(leaf);

      // Misplaced raw handle or newline-injected subcommand through the real binary → exit 2 mandate-usage, zero leak.
      const rMisplaced = await sb.run(["mandate", "use", "--scope", SCOPE, `--mandate-handle=${leaf}`], { env });
      expectStatus(rMisplaced, 2);
      expectStdoutEmpty(rMisplaced);
      expect(rMisplaced.stderr).toContain("slug: mandate-usage");
      expect(rMisplaced.stderr).not.toContain(leaf);

      const rSubInject = await sb.run(["mandate", `${leaf}\nslug: fake-slug`], { env });
      expectStatus(rSubInject, 2);
      expectStdoutEmpty(rSubInject);
      expect(rSubInject.stderr.split("\n").filter((l) => l.startsWith("slug: "))).toEqual(["slug: mandate-usage"]);
      expect(rSubInject.stderr).not.toContain(leaf);
    } finally {
      sb.cleanup();
    }
  });
});
