/**
 * When `eris mandate request | mint | revoke` breaks its contract: a bearer on the wrong stream, a
 * wrong exit code or slug, a request sent for an argument it should have refused, a redirect followed.
 * Observed through the handler seam and the real entrypoint against the loopback service
 * (`tests/helpers/mandate-gateway.ts`).
 */

import { afterEach, describe, expect, it, setDefaultTimeout } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseMandateHandle, type MandateScope } from "../plugins/mandate/wire";
import { CliExit } from "../src/cli/gateway";
import { runMandate } from "../plugins/mandate/mandate";
import { expectStatus, expectStdoutEmpty, sandbox } from "./helpers/blackbox";
import { makeMandateFake, type MandateFake } from "./helpers/mandate-fake";
import { mandateGatewayAnswer, mandateGatewayState, type MandateGatewayState } from "./helpers/mandate-gateway";
import { startRegistry, type Registry } from "./helpers/loopback";

setDefaultTimeout(60_000);

const REPO = resolve(import.meta.dir, "..");
const ORG = "01JZ8K3M4N5P6Q7R8S9T0V1W2Z";
const OTHER_ORG = "01JZ8K3M4N5P6Q7R8S9T0V1W2A";
const T0 = 1_794_400_000;
const SESSION = "session:ses_issue_a";
const SCOPE = "sr:us:mandate:surface:widen?surface=auth&work_ref=linear:ABC-5383" as MandateScope;

const dirs: string[] = [];
let reg: Registry | null = null;
afterEach(async () => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  await reg?.close();
  reg = null;
});

function tmp(): string {
  const d = realpathSync(mkdtempSync(join(tmpdir(), "eris-mandate-issue-")));
  dirs.push(d);
  mkdirSync(join(d, "home"));
  return d;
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
  opts: { env?: Record<string, string | undefined>; format?: "text" | "json"; now?: () => number; pollMs?: number; noLogin?: boolean } = {},
): Promise<RunResult> {
  if (reg === null) reg = await startRegistry(mandateGatewayAnswer(state));
  let stdout = "";
  let stderr = "";
  const env: NodeJS.ProcessEnv = { PATH: process.env.PATH, HOME: join(cwd, "home"), ERIS_YAKS_TOKEN: state.token, ERIS_YAKS_URL: reg.url, ...opts.env };
  if (opts.noLogin === true) {
    delete env.ERIS_YAKS_TOKEN;
    delete env.ERIS_YAKS_URL;
  }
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
    rc = await runMandate(args, ctx, { cwd, now: opts.now, pollMs: opts.pollMs ?? 10 } as never);
  } catch (e) {
    if (!(e instanceof CliExit)) throw e;
    rc = e.code;
  }
  return { rc, stdout, stderr };
}

/** A signed root with `max_depth` 1 and 3 uses: the parent a child is minted from. */
function mintRoot(fake: MandateFake, exp = T0 + 86_400): { id: string; handle: string } {
  const root = fake.mintRoot({ exp, max_depth: 1, max_uses: 3, scopes: [SCOPE] });
  return { id: root.mandate_id, handle: root.handle };
}

const freshState = () => {
  const fake = makeMandateFake({ orgId: ORG, now: () => T0 });
  return { fake, state: mandateGatewayState(ORG, fake) };
};

describe("eris mandate request", () => {
  // admits: boundary-io: a real HTTP round trip decides what reaches stdout versus stderr; the claim token is the stdout payload and must never reach stderr
  it("without --wait opens a request and prints id, sign url, claim token and expiry on stdout only", async () => {
    const d = tmp();
    const { fake, state } = freshState();
    const run = await cli(["request", "--scope", SCOPE], d, state, { now: () => T0 * 1000 });
    expect(run.rc).toBe(0);
    const [id, url, token, exp] = run.stdout.trimEnd().split("\t");
    expect(run.stdout.endsWith("\n")).toBe(true);
    expect(id).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
    expect(url).toStartWith("https://");
    expect(token).toMatch(/^mct_[A-Za-z0-9_-]{43}$/);
    expect(Number(exp)).toBeGreaterThan(T0);
    expect(run.stderr).not.toContain(token!);
    expect(fake.requests().map((q) => [q.request_id as string, q.status as string])).toEqual([[id!, "pending"]]);
    // The terms the signer sees are the defaults: one use, no delegation, 24 h from the injected clock.
    expect(fake.requests()[0]!.terms).toEqual({ exp: T0 + 86_400, max_depth: 0, max_uses: 1, scopes: [SCOPE] });

    const jsonRun = await cli(["request", "--scope", SCOPE, "--max-uses", "2", "--max-depth", "1"], d, state, { format: "json", now: () => T0 * 1000 });
    expect(jsonRun.rc).toBe(0);
    expect(Object.keys(JSON.parse(jsonRun.stdout) as object).sort()).toEqual(["claim_token", "expires_at", "request_id", "sign_url"]);
    expect(jsonRun.stderr).toBe("");
  });

  // admits: boundary-io: the claim handoff crosses real HTTP; pending -> minted ordering, the header-only token and the stdout-only handle are runtime behaviours
  it("--wait polls while pending, then prints only the minted handle; the token travels in a header, never a URL", async () => {
    const d = tmp();
    const { fake, state } = freshState();
    const running = cli(["request", "--scope", SCOPE, "--wait"], d, state, { now: () => T0 * 1000 });
    while (fake.requests().length === 0) await Bun.sleep(5);
    await Bun.sleep(40); // at least one `pending` poll before the signer approves
    fake.signNext();
    const run = await running;
    expect(run.rc).toBe(0);
    const handle = run.stdout.trim();
    expect(run.stdout).toBe(`${handle}\n`);
    expect(parseMandateHandle(handle)?.orgId).toBe(ORG);
    expect(run.stderr).toContain("sign: https://");
    expect(run.stderr).not.toContain(handle);
    expect(state.claims.length).toBeGreaterThanOrEqual(2);
    expect(state.claims.every((c) => c.viaHeader && !c.viaQuery)).toBe(true);
    expect(reg!.requests.some((q) => q.path.includes("mct_"))).toBe(false);
    expect(fake.requests()[0]!.status).toBe("claimed");
  });

  // admits: algorithmic: the wait deadline is min(--timeout, request expiry) against an injected clock; a wrong comparison hangs or ends early
  it("--wait stops at --timeout with exit 124 and an empty stdout", async () => {
    const d = tmp();
    const { state } = freshState();
    let ms = T0 * 1000;
    const run = await cli(["request", "--scope", SCOPE, "--wait", "--timeout", "2s"], d, state, {
      now: () => (ms += 700),
      pollMs: 1,
    });
    expect(run.rc).toBe(124);
    expect(run.stdout).toBe("");
    expect(run.stderr).toContain("slug: mandate-request-timeout");
  });

  // admits: boundary-io: argument refusals happen before any request leaves; the registry's record of requests is the only witness
  it("refuses bad arguments with exit 2 and sends nothing", async () => {
    const d = tmp();
    const { state } = freshState();
    for (const args of [
      ["request"],
      ["request", "--scope", "not-a-scope"],
      ["request", "--scope", SCOPE, "--timeout", "5s"],
      ["request", "--scope", SCOPE, "--max-uses", "0"],
      ["request", "--scope", SCOPE, "--max-depth", "99"],
      ["request", "--scope", SCOPE, "--expires", "soon"],
    ]) {
      const run = await cli(args, d, state);
      expect([args.join(" "), run.rc, run.stdout]).toEqual([args.join(" "), 2, ""]);
      expect(run.stderr).toContain("slug: mandate-usage");
    }
    expect(reg!.requests).toEqual([]);
  });
});

describe("eris mandate mint", () => {
  // admits: integration: CLI + adapter + the Mandate fake decide attenuation; the child handle must actually spend, and a wider ask must be refused with nothing printed
  it("attenuates a parent into a spendable child and refuses a wider one", async () => {
    const d = tmp();
    const { fake, state } = freshState();
    const root = mintRoot(fake);

    const run = await cli(["mint", "--scope", SCOPE, "--parent", root.handle, "--session", SESSION, "--max-uses", "1"], d, state, { now: () => T0 * 1000 });
    expect(run.rc).toBe(0);
    const child = run.stdout.trim();
    expect(run.stdout).toBe(`${child}\n`);
    expect(parseMandateHandle(child)).not.toBeNull();
    expect(child).not.toBe(root.handle);
    expect(run.stderr).not.toContain(child);
    expect(run.stderr).not.toContain(root.handle);
    const used = fake.use(child, SESSION, SCOPE);
    expect(used._tag).toBe("granted");

    const wider = await cli(["mint", "--scope", SCOPE, "--parent", root.handle, "--session", SESSION, "--max-uses", "9"], d, state, { now: () => T0 * 1000 });
    expect([wider.rc, wider.stdout]).toEqual([3, ""]);
    expect(wider.stderr).toContain("slug: mandate-widened");
    expect(wider.stderr).not.toContain(root.handle);
  });

  // admits: integration: --parent over ERIS_MANDATE precedence, the session fallback, and the JSON shape cross the flag reader, adapter and fixture
  it("reads the parent from ERIS_MANDATE, takes --session from the environment and prints JSON on request", async () => {
    const d = tmp();
    const { fake, state } = freshState();
    const root = mintRoot(fake);
    const run = await cli(["mint", "--scope", SCOPE], d, state, {
      env: { ERIS_MANDATE: root.handle, CLAUDE_CODE_SESSION_ID: "ses_issue_a" },
      format: "json",
      now: () => T0 * 1000,
    });
    expect(run.rc).toBe(0);
    const out = JSON.parse(run.stdout) as { mandate_id: string; handle: string; claims: { principal: unknown; parent: { id: string } } };
    expect(parseMandateHandle(out.handle)).not.toBeNull();
    // An `eris login` user token is a member: the child is pinned to it, never to the session.
    expect(out.claims.principal).toEqual({ _tag: "member", member_id: state.memberId });
    expect(out.claims.parent.id).toBe(root.id);
    expect(run.stderr).toBe("");
  });

  // admits: boundary-io: precondition refusals (missing/malformed parent, no session, wrong org) must exit 3 with empty stdout over a real transport
  it("exits 3 with empty stdout when the parent or session is missing, malformed or another org's", async () => {
    const d = tmp();
    const { fake, state } = freshState();
    mintRoot(fake);
    const other = `mnd_${OTHER_ORG}_${"A".repeat(43)}`;
    const cases: Array<[string[], Record<string, string>, string]> = [
      [["mint", "--scope", SCOPE, "--session", SESSION], {}, "mandate-handle-missing"],
      [["mint", "--scope", SCOPE, "--parent", "nope", "--session", SESSION], {}, "mandate-handle-malformed"],
      [["mint", "--scope", SCOPE, "--parent", other], {}, "mandate-session-required"],
      [["mint", "--scope", SCOPE, "--parent", other, "--session", SESSION], {}, "mandate-org-mismatch"],
    ];
    for (const [args, env, slug] of cases) {
      const run = await cli(args, d, state, { env, now: () => T0 * 1000 });
      expect([slug, run.rc, run.stdout]).toEqual([slug, 3, ""]);
      expect(run.stderr).toContain(`slug: ${slug}`);
      expect(run.stderr).not.toContain(other);
    }
  });
});

describe("eris mandate revoke", () => {
  // admits: integration: the default revoke ends the whole subtree server-side; the proof is that the child no longer spends, which only the fake's chain knows
  it("ends the mandate and its live children, printing each ended id", async () => {
    const d = tmp();
    const { fake, state } = freshState();
    const root = mintRoot(fake);
    const child = await cli(["mint", "--scope", SCOPE, "--parent", root.handle, "--session", SESSION], d, state, { now: () => T0 * 1000 });
    const childHandle = child.stdout.trim();

    const run = await cli(["revoke", root.id], d, state);
    expect(run.rc).toBe(0);
    const ended = run.stdout.trim().split("\n");
    expect(ended).toContain(root.id);
    expect(ended).toHaveLength(2);
    expect(JSON.parse(reg!.requests.at(-1)!.body)).toEqual({});
    const spent = fake.use(childHandle, SESSION, SCOPE);
    expect(spent).toEqual({ _tag: "refused", code: "revoked" });

    const jsonRun = await cli(["revoke", root.id], d, state, { format: "json" });
    expect(jsonRun.rc).toBe(0);
    expect(JSON.parse(jsonRun.stdout)).toHaveProperty("revoked");
  });

  // admits: boundary-io: a holder revoke puts the handle and session in the request body; the registry records the wire
  it("revokes as the holder when a handle is given, sending handle and session", async () => {
    const d = tmp();
    const { fake, state } = freshState();
    const root = mintRoot(fake);
    const run = await cli(["revoke", root.id, "--mandate", root.handle, "--session", SESSION], d, state);
    expect(run.rc).toBe(0);
    expect(state.holderRevokes).toEqual([{ id: root.id, handle: root.handle, session: SESSION }]);
    expect(run.stderr).not.toContain(root.handle);

    const noSession = await cli(["revoke", root.id, "--mandate", root.handle], d, state);
    expect([noSession.rc, noSession.stdout]).toEqual([3, ""]);
    expect(noSession.stderr).toContain("slug: mandate-session-required");
  });

  // admits: boundary-io: --invalidate must send nothing; the registry's record of requests is the only witness a skipped network call leaves
  it("refuses --invalidate before any request leaves", async () => {
    const d = tmp();
    const { fake, state } = freshState();
    const root = mintRoot(fake);
    const run = await cli(["revoke", root.id, "--invalidate"], d, state);
    expect([run.rc, run.stdout]).toEqual([3, ""]);
    expect(run.stderr).toContain("slug: mandate-invalidate-unsupported");
    expect(reg!.requests).toEqual([]);
    expect(fake.node(root.id)?.revoked).toBe(false);
  });

  // admits: boundary-io: usage and service refusals map to exit 2 and 3 at the process boundary
  it("exits 2 on a malformed id and 3 on an unknown mandate", async () => {
    const d = tmp();
    const { state } = freshState();
    const bad = await cli(["revoke", "not-an-id"], d, state);
    expect([bad.rc, bad.stdout]).toEqual([2, ""]);
    expect(bad.stderr).toContain("slug: mandate-usage");
    const none = await cli(["revoke"], d, state);
    expect(none.rc).toBe(2);
    const unknown = await cli(["revoke", "01JZ8K3M4N5P6Q7R8S9T0V1W3A"], d, state);
    expect([unknown.rc, unknown.stdout]).toEqual([3, ""]);
    expect(unknown.stderr).toContain("slug: mandate-unknown-mandate");
  });
});

describe("mandate request, mint and revoke refusals", () => {
  // admits: boundary-io: a hostile server reflecting a submitted bearer into an error code must never reach stderr or stdout; only the closed code allow-list may
  it("never prints a handle or claim token a server echoes into an error", async () => {
    const d = tmp();
    const { fake, state } = freshState();
    const root = mintRoot(fake);
    state.echoBearerInIssueError = true;
    const secret = parseMandateHandle(root.handle)!.secret;

    const mint = await cli(["mint", "--scope", SCOPE, "--parent", root.handle, "--session", SESSION], d, state, { now: () => T0 * 1000 });
    const revoke = await cli(["revoke", root.id, "--mandate", root.handle, "--session", SESSION], d, state);
    state.echoBearerInIssueError = false;
    const opened = await cli(["request", "--scope", SCOPE], d, state, { now: () => T0 * 1000 });
    const token = opened.stdout.split("\t")[2]!;
    state.echoBearerInIssueError = true;
    const waited = await cli(["request", "--scope", SCOPE, "--wait", "--timeout", "1s"], d, state, { now: () => T0 * 1000 });

    for (const run of [mint, revoke, waited]) {
      expect(run.rc).toBe(3);
      expect(run.stdout).toBe("");
      expect(run.stderr).not.toContain(secret);
      expect(run.stderr).not.toContain(root.handle);
      expect(run.stderr).not.toMatch(/mct_[A-Za-z0-9_-]{43}/);
    }
    expect(token).toMatch(/^mct_/);
  });

  // admits: boundary-io: a 429 and a 5xx cross a real transport and map to exit 3 with the shared retry wording, never auto-retried
  it("maps a rate limit and an unreachable service to exit 3 without retrying", async () => {
    const d = tmp();
    const { state } = freshState();
    state.rateLimited = true;
    const limited = await cli(["request", "--scope", SCOPE], d, state, { now: () => T0 * 1000 });
    expect([limited.rc, limited.stdout]).toEqual([3, ""]);
    expect(limited.stderr).toContain("slug: mandate-rate-limited");
    expect(reg!.requests).toHaveLength(1);
    state.rateLimited = false;
    state.mandate = undefined;
    const down = await cli(["revoke", "01JZ8K3M4N5P6Q7R8S9T0V1W3A"], d, state);
    expect([down.rc, down.stdout]).toEqual([3, ""]);
    expect(down.stderr).toContain("slug: mandate-unavailable");
  });

  // admits: boundary-io: a gateway refusal's status and problem+json code cross real HTTP; an unlisted code degrades to http_<status> and hides why the call was refused
  it("names the gateway's own refusal code", async () => {
    const d = tmp();
    const { state } = freshState();
    for (const [status, code, slug] of [
      [403, "scope_denied", "mandate-store-forbidden"],
      [402, "no_seat", "mandate-store-forbidden"],
      [403, "feature_disabled", "mandate-store-forbidden"],
      [503, "flags_unavailable", "mandate-store-unreachable"],
    ] as const) {
      state.fail = { status, code };
      const run = await cli(["request", "--scope", SCOPE], d, state, { now: () => T0 * 1000 });
      expect([code, run.rc, run.stdout]).toEqual([code, 3, ""]);
      expect(run.stderr).toContain(`slug: ${slug}`);
      expect(run.stderr).toContain(`${code})`);
    }
  });
});

const UNORDERED = "sr:us:mandate:surface:widen?work_ref=linear:ABC-5383&surface=auth";

describe("eris mandate request and mint scope canonicalization", () => {
  // admits: integration: the same unordered scope `mandate use` accepts must reach the service canonical on both verbs; the contract's MandateScope decode is what once rejected it
  it("accepts a scope whose query parameters are out of order and sends it canonical", async () => {
    const d = tmp();
    const { fake, state } = freshState();
    const root = mintRoot(fake);
    const req = await cli(["request", "--scope", UNORDERED], d, state, { now: () => T0 * 1000 });
    expect([req.rc, req.stderr.includes("slug:")]).toEqual([0, false]);
    expect(fake.requests()[0]!.terms.scopes).toEqual([SCOPE]);
    const mint = await cli(["mint", "--scope", UNORDERED, "--parent", root.handle, "--session", SESSION], d, state, { now: () => T0 * 1000 });
    expect(mint.rc).toBe(0);
    expect(mint.stdout).toMatch(/^mnd_/);
  });
});

describe("eris mandate mint caller kinds", () => {
  // admits: integration: a child is pinned to its caller by the service; the member behind an `eris login` user token and the session behind a service token are different principals, and a fixture that only knew one hid the failure of the other
  it("pins a child to the member for a user token and to the session for a service token", async () => {
    const d = tmp();
    const { fake, state } = freshState();
    const root = mintRoot(fake);
    const asMember = await cli(["mint", "--scope", SCOPE, "--parent", root.handle, "--session", SESSION], d, state, { format: "json", now: () => T0 * 1000 });
    expect(asMember.rc).toBe(0);
    expect((JSON.parse(asMember.stdout) as { claims: { principal: unknown } }).claims.principal).toEqual({ _tag: "member", member_id: state.memberId });

    state.callerKind = "agent";
    const asAgent = await cli(["mint", "--scope", SCOPE, "--parent", root.handle, "--session", SESSION], d, state, { format: "json", now: () => T0 * 1000 });
    expect(asAgent.rc).toBe(0);
    expect((JSON.parse(asAgent.stdout) as { claims: { principal: unknown } }).claims.principal).toEqual({ _tag: "session", session_id: SESSION });
    expect(reg!.requests.filter((q) => q.path === "/v1/mandates/status")).toHaveLength(2);
  });
});

describe("eris mandate request --wait deadline", () => {
  // admits: algorithmic: the wait must last the --timeout it was given; clamping the final sleep to what is left, not the poll interval, is branch logic a short test pollMs once hid
  it("with a poll interval longer than --timeout still waits the timeout out, then polls once more and stops", async () => {
    const d = tmp();
    // A request that expires an hour after the real clock, so only --timeout ends the wait.
    const state = mandateGatewayState(ORG, makeMandateFake({ orgId: ORG }));
    const t0 = Date.now();
    const run = await cli(["request", "--scope", SCOPE, "--wait", "--timeout", "1s"], d, state, { pollMs: 2000 });
    const elapsed = Date.now() - t0;
    expect([run.rc, run.stdout]).toEqual([124, ""]);
    expect(run.stderr).toContain("slug: mandate-request-timeout");
    expect(elapsed).toBeGreaterThanOrEqual(900);
    expect(elapsed).toBeLessThan(1900);
    expect(state.claims.length).toBe(2);
  });
});

describe("hostile 200 answers", () => {
  // admits: boundary-io: a service answer that decodes under the contract can still carry a bearer's secret in a field the schema allows; only the response guard stands between it and a stream
  it("refuses a schema-valid answer that carries a submitted or minted bearer, printing nothing", async () => {
    const d = tmp();
    const { fake, state } = freshState();
    const root = mintRoot(fake);
    const secret = parseMandateHandle(root.handle)!.secret;
    const refuse = (run: RunResult, ...leaks: string[]) => {
      expect([run.rc, run.stdout]).toEqual([3, ""]);
      expect(run.stderr).toContain("slug: mandate-contract-mismatch");
      for (const leak of leaks) expect(run.stdout + run.stderr).not.toContain(leak);
    };

    state.tamper = "mint-claims";
    refuse(await cli(["mint", "--scope", SCOPE, "--parent", root.handle, "--session", SESSION], d, state, { now: () => T0 * 1000 }), secret);
    refuse(await cli(["mint", "--scope", SCOPE, "--parent", root.handle, "--session", SESSION], d, state, { format: "json", now: () => T0 * 1000 }), secret);

    state.tamper = "request-sign-url";
    const signUrl = await cli(["request", "--scope", SCOPE], d, state, { now: () => T0 * 1000 });
    refuse(signUrl);
    expect(signUrl.stderr).not.toMatch(/[A-Za-z0-9_-]{43}/);

    state.tamper = null;
    const opened = fake.requests().length;
    const running = cli(["request", "--scope", SCOPE, "--wait"], d, state, { now: () => T0 * 1000 });
    while (fake.requests().length === opened) await Bun.sleep(5);
    state.tamper = "claim-digest";
    fake.signNext();
    const claimed = await running;
    refuse(claimed);
    expect(claimed.stderr).not.toMatch(/[A-Za-z0-9_-]{43}/);

    // Last: the revoke ends the root the earlier cases minted from.
    state.tamper = "revoke-ids";
    refuse(await cli(["revoke", root.id, "--mandate", root.handle, "--session", SESSION], d, state), root.handle, secret);
  });
});

describe("request, claim and redirect refusals", () => {
  // admits: boundary-io: each service refusal code maps to its own slug only at its exact status, both read off a real response
  it("maps every request refusal to its slug", async () => {
    const d = tmp();
    const { state } = freshState();
    const claimCases: Array<[number, string, string]> = [
      [404, "unknown_request", "mandate-unknown-request"],
      [409, "request_expired", "mandate-request-expired"],
      [409, "request_rejected", "mandate-request-rejected"],
      [409, "already_signed", "mandate-already-signed"],
      [409, "already_claimed", "mandate-already-claimed"],
    ];
    for (const [status, code, slug] of claimCases) {
      state.failClaim = { status, code };
      const run = await cli(["request", "--scope", SCOPE, "--wait", "--timeout", "5s"], d, state, { now: () => T0 * 1000 });
      expect([code, run.rc, run.stdout]).toEqual([code, 3, ""]);
      expect(run.stderr).toContain(`slug: ${slug}`);
    }
    state.failClaim = null;
    for (const [status, code, slug] of [
      [422, "scope_unregistered", "mandate-scope-unregistered"],
      [422, "root_request_stale", "mandate-root-request-stale"],
      [422, "root_terms_exceeded", "mandate-root-terms-exceeded"],
    ] as const) {
      state.fail = { status, code };
      const run = await cli(["request", "--scope", SCOPE], d, state, { now: () => T0 * 1000 });
      expect([code, run.rc, run.stdout]).toEqual([code, 3, ""]);
      expect(run.stderr).toContain(`slug: ${slug}`);
      expect(run.stderr).not.toContain("slug: mandate-contract-mismatch");
    }
    // A code at the wrong status is not the refusal it names.
    state.fail = { status: 500, code: "unknown_request" };
    expect((await cli(["request", "--scope", SCOPE], d, state, { now: () => T0 * 1000 })).stderr).toContain("slug: mandate-store-unreachable");
    state.fail = null;
  });

  // admits: boundary-io: whether a 307 is followed with a bearer in flight is transport behaviour, and each route sets it on its own call
  it("refuses to follow a redirect on each route that carries a bearer", async () => {
    const d = tmp();
    const { fake, state } = freshState();
    const root = mintRoot(fake);
    const request = ["request", "--scope", SCOPE];
    const mint = ["mint", "--scope", SCOPE, "--parent", root.handle, "--session", SESSION];
    // A live attacker origin: a followed redirect would land a request here with the bearer in it.
    const attacker = await startRegistry(async () => ({ status: 200, body: "{}" }));
    try {
      for (const [path, args] of [
        [/\/requests$/, request],
        [/\/claim$/, [...request, "--wait", "--timeout", "5s"]],
        [/\/status$/, mint],
        [/\/children$/, mint],
        [/\/revoke$/, ["revoke", root.id, "--mandate", root.handle, "--session", SESSION]],
        [/\/leaf$/, ["inspect", "--mandate", root.handle, "--session", SESSION]],
        [new RegExp(`/${root.id}$`), ["inspect", root.id]],
      ] as const) {
        state.redirectTo = { status: 307, location: `${attacker.url}/steal`, path };
        const before = reg?.requests.length ?? 0;
        const run = await cli([...args], d, state, { now: () => T0 * 1000 });
        expect([path, run.rc, run.stdout]).toEqual([path, 3, ""]);
        expect(run.stderr).toContain("slug: mandate-store-unreachable");
        // The redirected route was reached once, and nothing was sent after it.
        const sent = reg!.requests.slice(before).map((r) => r.path.split("?")[0]!);
        expect(sent.filter((p) => path.test(p))).toEqual([sent.at(-1)!]);
        expect(attacker.requests).toEqual([]);
      }
    } finally {
      await attacker.close();
    }
  });
});

describe("arguments are refused before any login is read", () => {
  // admits: boundary-io: a signed-out caller with a bad argument must get the usage or refusal slug, not eris-login-required; the order of the login layer and the local checks is process behaviour
  it("answers mandate-usage or mandate-invalidate-unsupported with no login at all", async () => {
    const d = tmp();
    const { state } = freshState();
    const cases: Array<[string[], number, string]> = [
      [["request", "--scope", SCOPE, "--timeout", "5s"], 2, "mandate-usage"],
      [["request", "--scope", SCOPE, "--max-uses", "0"], 2, "mandate-usage"],
      [["request", "--scope", "nope"], 2, "mandate-usage"],
      [["mint", "--scope", SCOPE, "--max-depth", "99", "--parent", `mnd_${ORG}_${"A".repeat(43)}`], 2, "mandate-usage"],
      [["revoke", "01JZ8K3M4N5P6Q7R8S9T0V1W3A", "--invalidate"], 3, "mandate-invalidate-unsupported"],
      [["revoke", "not-an-id"], 2, "mandate-usage"],
    ];
    for (const [args, rc, slug] of cases) {
      const run = await cli(args, d, state, { noLogin: true });
      expect([args.join(" "), run.rc, run.stdout]).toEqual([args.join(" "), rc, ""]);
      expect(run.stderr).toContain(`slug: ${slug}`);
      expect(run.stderr).not.toContain("eris-login-required");
    }
  });

  // admits: algorithmic: the refusal text names the flag the caller used; `mint` reads --parent, not --mandate
  it("names --parent, not --mandate, when the parent handle is malformed or missing", async () => {
    const d = tmp();
    const { state } = freshState();
    const bad = await cli(["mint", "--scope", SCOPE, "--parent", "bad", "--session", SESSION], d, state);
    expect(bad.stderr).toContain("slug: mandate-handle-malformed");
    expect(bad.stderr).toContain("in --parent or ERIS_MANDATE");
    expect(bad.stderr).not.toContain("--mandate");
    const none = await cli(["mint", "--scope", SCOPE, "--session", SESSION], d, state);
    expect(none.stderr).toContain("in --parent or ERIS_MANDATE");
  });
});

describe("black-box eris mandate request, mint and revoke", () => {
  // admits: boundary-io: plugin manifest composition, the global --output pre-pass and the compiled ERIS_BIN oracle decide whether the three new verbs route, parse and exit as documented
  it("runs through the real shim/binary entrypoint over loopback HTTP", async () => {
    const sb = sandbox("eris-mandate-issue-bb-");
    try {
      const { fake, state } = freshState();
      // The child's expiry is the real clock plus an hour, so the root must outlive it.
      const root = mintRoot(fake, 4_102_444_800);
      reg = await startRegistry(mandateGatewayAnswer(state));
      const env = { ERIS_YAKS_TOKEN: state.token, ERIS_YAKS_URL: reg.url, ERIS_MANDATE: root.handle, CLAUDE_CODE_SESSION_ID: "ses_issue_a" };

      const req = await sb.run(["mandate", "request", "--scope", SCOPE], { env });
      expectStatus(req, 0);
      expect(req.stdout.trimEnd().split("\t")).toHaveLength(4);
      expect(req.stdout.split("\t")[2]).toMatch(/^mct_/);

      const mint = await sb.run(["mandate", "mint", "--scope", SCOPE, "--max-uses", "1"], { env });
      expectStatus(mint, 0);
      const child = mint.stdout.trim();
      expect(parseMandateHandle(child)).not.toBeNull();
      expect(mint.stderr).not.toContain(child);

      const noInvalidate = await sb.run(["mandate", "revoke", root.id, "--invalidate"], { env });
      expectStatus(noInvalidate, 3);
      expectStdoutEmpty(noInvalidate);
      expect(noInvalidate.stderr).toContain("slug: mandate-invalidate-unsupported");

      const bad = await sb.run(["mandate", "request", "--scope", SCOPE, "--max-uses", "0"], { env });
      expectStatus(bad, 2);
      expectStdoutEmpty(bad);

      const revoke = await sb.run(["mandate", "revoke", root.id], { env: { ...env, ERIS_MANDATE: "" } });
      expectStatus(revoke, 0);
      expect(revoke.stdout.trim().split("\n")).toContain(root.id);
    } finally {
      sb.cleanup();
    }
  });
});
