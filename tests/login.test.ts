/**
 * `eris login` / `eris logout`: the RFC 8628 device-code client that puts a
 * bearer into ~/.eris/yaks.json, the file `eris yak` reads.
 *
 * The seam is the verb handler with a loopback `Bun.serve` standing in for the
 * gateway's `/v1/device/code` and `/v1/device/token`, and a sandbox HOME. The
 * clock and the sleep are injected so a ten-second `slow_down` costs nothing;
 * every request still crosses real HTTP. The token and device code are
 * assembled at runtime so no literal trips a secret scanner.
 */

import { afterAll, beforeAll, beforeEach, describe, expect, it, setDefaultTimeout } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { YAKS_CONTRACT_VERSION } from "eris/yak-contract";
import { runYakVerb } from "../plugins/yak/handlers";
import { seedAfterLogin } from "../plugins/doctrine/pull";
import { defaultOpenBrowser, runLogin, runLogout, type LoginDeps } from "../plugins/yak/login";
import { CliExit } from "../src/cli/ts-verb";

setDefaultTimeout(60_000);

const REPO = resolve(import.meta.dir, "..");

const B64 = "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_AbCdE"; // 43 base64url characters
const TOKEN = ["sib", "01HZX3K5Q8W2N4R6T8V0Y2B4D6", B64].join("_");
const DEVICE_CODE = ["sibdc", "BCDFGHJK", B64].join("_");
const USER_CODE = "BCDF-GHJK";

type Handler = (req: Request, body: Record<string, string>) => Response | Promise<Response>;

/** A refusal as the gateway sends it outside the RFC 6749 poll codes: RFC 7807 problem+json, the code at the top level. */
const problem = (status: number, code: string, detail: string, headers: Record<string, string> = {}) =>
  Response.json({ type: `urn:hera:error:${code}`, title: "Refused", status, detail, code }, { status, headers: { "content-type": "application/problem+json", ...headers } });

let sandbox: string;
let home: string;
let server: ReturnType<typeof Bun.serve>;
let start: Handler;
let polls: Handler[];
const requests: { path: string; contentType: string; body: Record<string, string>; auth: string | null }[] = [];
/** What `DELETE /v1/org/tokens/self` answers, and each request that reached it: method, url tail, raw body, bearer. */
let revoke: () => Response;
const revokes: { method: string; target: string; body: string; auth: string | null }[] = [];

beforeAll(() => {
  mkdirSync(join(REPO, ".scratch"), { recursive: true });
  sandbox = realpathSync(mkdtempSync(join(REPO, ".scratch", "login-")));
  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const path = new URL(req.url).pathname;
      const contentType = req.headers.get("content-type") ?? "";
      const text = await req.text();
      if (path === "/v1/org/tokens/self") {
        revokes.push({ method: req.method, target: path + new URL(req.url).search, body: text, auth: req.headers.get("authorization") });
        return revoke();
      }
      const body: Record<string, string> = contentType.startsWith("application/json")
        ? (JSON.parse(text) as Record<string, string>)
        : Object.fromEntries(new URLSearchParams(text));
      requests.push({ path, contentType, body, auth: req.headers.get("authorization") });
      if (path === "/v1/device/code") return start(req, body);
      if (path === "/v1/device/token") {
        const next = polls.shift();
        if (next === undefined) throw new Error("the client polled past the scripted responses");
        return next(req, body);
      }
      if (path === "/v1/yaks") {
        const parsed = body as unknown as { idempotency_key: string };
        if (req.headers.get("authorization") !== `Bearer ${TOKEN}`) return problem(401, "invalid_token", "bad bearer");
        return Response.json({ id: "obs-1", idempotency_key: parsed.idempotency_key, replay: false, contract_version: YAKS_CONTRACT_VERSION });
      }
      return new Response("not found", { status: 404 });
    },
  });
});

afterAll(() => {
  server.stop(true);
  rmSync(sandbox, { recursive: true, force: true });
});

beforeEach(() => {
  home = realpathSync(mkdtempSync(join(sandbox, "home-")));
  requests.length = 0;
  revokes.length = 0;
  revoke = () => problem(404, "not_found", "no such endpoint");
  start = () => started();
  polls = [];
});

const url = () => `http://127.0.0.1:${server.port}`;
const yaksJson = () => join(home, ".eris", "yaks.json");

function started(overrides: Record<string, unknown> = {}): Response {
  return Response.json({
    device_code: DEVICE_CODE,
    user_code: USER_CODE,
    verification_uri: "https://dash.example.test/device",
    verification_uri_complete: `https://dash.example.test/device?code=${USER_CODE}`,
    expires_in: 600,
    interval: 5,
    ...overrides,
  });
}
const oauth = (error: string, extra: Record<string, unknown> = {}) => () => Response.json({ error, ...extra }, { status: 400 });
const minted = () => () => Response.json({ access_token: TOKEN, token_type: "Bearer", token_id: "tok_1", name: "laptop (eris)", scopes: ["yaks:write"] });

interface Run {
  rc: number;
  stdout: string;
  stderr: string;
  sleeps: number[];
  opened: string[];
}

async function drive(
  handler: typeof runLogin,
  args: string[],
  opts: { env?: Record<string, string | undefined>; deps?: Partial<LoginDeps> } = {},
): Promise<Run> {
  let stdout = "";
  let stderr = "";
  const sleeps: number[] = [];
  const opened: string[] = [];
  let clock = 1_000_000;
  const ctx = {
    erisDir: REPO,
    env: opts.env ?? { PATH: process.env.PATH, HOME: home },
    format: "text" as const,
    stdout: { write: (s: string) => ((stdout += s), true) },
    stderr: { write: (s: string) => ((stderr += s), true) },
  };
  const deps: LoginDeps = {
    home,
    hostname: () => "laptop",
    now: () => clock,
    sleep: async (ms) => {
      sleeps.push(ms);
      clock += ms;
    },
    openBrowser: async (u) => {
      opened.push(u);
    },
    ...opts.deps,
  };
  let rc: number;
  try {
    rc = await handler(args, ctx, deps);
  } catch (e) {
    if (!(e instanceof CliExit)) throw e;
    rc = e.code;
  }
  return { rc, stdout, stderr, sleeps, opened };
}

/** Neither the bearer nor the device code may reach a terminal, a scrollback or a CI log. */
function expectNoSecret(r: Run): void {
  for (const secret of [TOKEN, DEVICE_CODE, B64]) {
    expect(r.stdout).not.toContain(secret);
    expect(r.stderr).not.toContain(secret);
  }
}

describe("eris login — the device-code grant", () => {
  it("pending → slow_down → approved writes {url, token} at 0600, and `eris yak` then authenticates with it", async () => {
    /** When the client ignores slow_down, polls a form the gateway refuses, or writes the bearer anywhere `eris yak` does not read (or readably), login "succeeds" and every yak after it fails or leaks — observed at the stub's requests, yaks.json and the next `eris yak`. */
    polls = [oauth("authorization_pending"), oauth("slow_down", { interval: 10 }), minted()];
    const r = await drive(runLogin, ["--url", url()]);

    expect({ rc: r.rc, stdout: r.stdout }).toEqual({ rc: 0, stdout: `logged in to org 01HZX3K5Q8W2N4R6T8V0Y2B4D6: token "laptop (eris)" written to ${yaksJson()}\n` });
    expect(r.stderr).toContain(USER_CODE);
    expect(r.stderr).toContain(`https://dash.example.test/device?code=${USER_CODE}`);
    expectNoSecret(r);
    expect(r.opened).toEqual([`https://dash.example.test/device?code=${USER_CODE}`]);
    // The advertised interval, again after a pending, then the raised one slow_down carried.
    expect(r.sleeps).toEqual([5000, 5000, 10000]);

    expect(requests[0]).toMatchObject({ path: "/v1/device/code", body: { device: "laptop (eris)" } });
    expect(requests.slice(1).map((q) => [q.path, q.contentType, q.body])).toEqual(
      Array(3).fill(["/v1/device/token", "application/x-www-form-urlencoded", { grant_type: "urn:ietf:params:oauth:grant-type:device_code", device_code: DEVICE_CODE }]),
    );

    expect(JSON.parse(readFileSync(yaksJson(), "utf8"))).toEqual({ url: url(), token: TOKEN });
    expect(statSync(yaksJson()).mode & 0o777).toBe(0o600);

    // `eris yak` with nothing in the environment reads what login wrote.
    let yakOut = "";
    let yakErr = "";
    const yakRc = await runYakVerb(
      ["issue", "--summary", "s", "--body", "b"],
      {
        erisDir: REPO,
        env: { PATH: process.env.PATH, HOME: home },
        format: "text",
        stdout: { write: (s: string) => ((yakOut += s), true) },
        stderr: { write: (s: string) => ((yakErr += s), true) },
      },
      { cwd: sandbox, ppid: 1 },
    );
    expect({ rc: yakRc, stdout: yakOut, stderr: yakErr }).toEqual({ rc: 0, stdout: "recorded: obs-1\n", stderr: "" });
    expect(requests.find((r) => r.path === "/v1/yaks")).toMatchObject({ path: "/v1/yaks", auth: `Bearer ${TOKEN}` });
  });

  it("after the token is written, a policy pull that fails is one WARN and the login still exits 0", async () => {
    /** When the post-login pull runs before the write, or its failure becomes the login's exit, a gateway without the policy route signs nobody in: observed at yaks.json, the exit code and the WARN's slug. */
    polls = [minted()];
    const r = await drive(runLogin, ["--url", url()], { deps: { afterLogin: seedAfterLogin({ home, cwd: sandbox }) } });
    expect({ rc: r.rc, stdout: r.stdout }).toEqual({ rc: 0, stdout: `logged in to org 01HZX3K5Q8W2N4R6T8V0Y2B4D6: token "laptop (eris)" written to ${yaksJson()}\n` });
    expect(JSON.parse(readFileSync(yaksJson(), "utf8"))).toEqual({ url: url(), token: TOKEN });
    // The pull ran on the token just written (the stub has no policy route, so it 404s).
    expect(requests.filter((q) => q.path === "/v1/gates/policy").map((q) => q.auth)).toEqual([`Bearer ${TOKEN}`]);
    expect(r.stderr).toContain("WARN eris login: signed in, but this org's policy was not pulled (gate-contract-mismatch); run 'eris doctrine pull'\nslug: gate-contract-mismatch\n");
    expectNoSecret(r);
  });

  it.each([
    ["access_denied", "login-denied"],
    ["expired_token", "login-expired"],
  ])("a %s poll exits 1 with %s and leaves yaks.json byte-identical", async (error, slug) => {
    /** When a refused or lapsed code still writes (or clears) the credential file, a denied login silently signs the machine out — or in — observed at yaks.json and the exit code. */
    mkdirSync(join(home, ".eris"), { recursive: true });
    const before = `{"url": "${url()}", "token": "previous"}\n`;
    writeFileSync(yaksJson(), before, { mode: 0o600 });
    polls = [oauth("authorization_pending"), oauth(error)];

    const r = await drive(runLogin, []);
    expect({ rc: r.rc, stdout: r.stdout }).toEqual({ rc: 1, stdout: "" });
    expect(r.stderr).toContain(`slug: ${slug}`);
    expectNoSecret(r);
    expect(readFileSync(yaksJson(), "utf8")).toBe(before);
  });

  it("a code the server keeps pending past expires_in ends locally as login-expired, writing nothing", async () => {
    /** When the client trusts the server alone to end the grant, a code that is never approved polls forever — observed at the exit code and the number of polls. */
    start = () => started({ expires_in: 12, interval: 5 });
    polls = [oauth("authorization_pending"), oauth("authorization_pending"), oauth("authorization_pending")];
    const r = await drive(runLogin, ["--url", url()]);
    expect(r.rc).toBe(1);
    expect(r.stderr).toContain("slug: login-expired");
    expect(requests.filter((q) => q.path === "/v1/device/token").length).toBe(2);
    expect(existsSync(yaksJson())).toBe(false);
  });

  it("reads both error shapes: RFC {error} on a 400, Hera problem+json on a 503 and a 429, and waits out the 429", async () => {
    /** When the client reads only one error shape, a misconfigured scope or a rate limit surfaces as "HTTP 503" (or kills an approved login) — observed at stderr and the outcome. */
    start = () => Response.json({ error: "invalid_device" }, { status: 400 });
    const bad = await drive(runLogin, ["--url", url()]);
    expect(bad.rc).toBe(1);
    expect(bad.stderr).toContain("slug: login-refused");
    expect(bad.stderr).toContain("invalid_device");

    start = () => problem(503, "device_unconfigured", "device login is not configured in this scope");
    const off = await drive(runLogin, ["--url", url()]);
    expect(off.rc).toBe(1);
    expect(off.stderr).toContain("slug: login-refused");
    expect(off.stderr).toContain("device_unconfigured: device login is not configured in this scope");

    start = () => started();
    const limited = () => problem(429, "rate_limited", "retry after 30s", { "retry-after": "30" });
    polls = [limited, minted()];
    const ok = await drive(runLogin, ["--url", url()]);
    expect(ok.rc).toBe(0);
    expect(ok.sleeps).toEqual([5000, 30000]);
    expect(JSON.parse(readFileSync(yaksJson(), "utf8")).token).toBe(TOKEN);
  });

  // admits: a poll-time outage reported without its cause; the transient path is the one that gives up
  it("a poll that keeps answering Hera 503s gives up as login-unreachable naming the code, with control characters stripped", async () => {
    /** When the poll reader misses Hera's top-level code, a lost endpoint reads as a bare "HTTP 503", and an unstripped detail lets the server drive the terminal: observed on stderr. */
    polls = Array.from({ length: 4 }, () => () => problem(503, "accounts_unavailable", "accounts \u001b[2Jdid not answer"));
    const r = await drive(runLogin, ["--url", url()]);
    expect(r.rc).toBe(1);
    expect(r.stderr).toContain("slug: login-unreachable");
    expect(r.stderr).toContain("accounts_unavailable: accounts [2Jdid not answer");
    expect(r.stderr).not.toContain("\u001b");
  });

  it("--no-browser prints the code without opening anything, and an ERIS_YAKS_TOKEN in the environment is called out", async () => {
    /** When a headless login spawns a browser, or the env token silently keeps winning over the one just written, the user believes they switched identity and did not — observed at the opener and stderr. */
    polls = [minted()];
    const r = await drive(runLogin, ["--url", url(), "--no-browser"], { env: { PATH: process.env.PATH, HOME: home, ERIS_YAKS_TOKEN: "env-token" } });
    expect(r.rc).toBe(0);
    expect(r.opened).toEqual([]);
    expect(r.stderr).toContain("slug: login-env-token-overrides");
  });
});

describe("eris logout", () => {
  it("removes the token, keeps the url at 0600, and `eris yak` then has no bearer", async () => {
    /** When logout leaves the bearer on disk (or deletes the url with it), the machine stays signed in — or cannot sign back in without re-typing the endpoint — observed at yaks.json. */
    mkdirSync(join(home, ".eris"), { recursive: true });
    writeFileSync(yaksJson(), JSON.stringify({ url: url(), token: TOKEN }), { mode: 0o600 });
    const r = await drive(runLogout, []);
    expect(r.rc).toBe(0);
    expectNoSecret(r);
    expect(JSON.parse(readFileSync(yaksJson(), "utf8"))).toEqual({ url: url() });
    expect(statSync(yaksJson()).mode & 0o777).toBe(0o600);

    const again = await drive(runLogout, []);
    expect({ rc: again.rc, stdout: again.stdout }).toEqual({ rc: 0, stdout: "not logged in: no token in " + yaksJson() + "\n" });
  });
});

describe("eris logout revokes the token it removes", () => {
  const signedIn = (at: string) => {
    mkdirSync(join(home, ".eris"), { recursive: true });
    writeFileSync(yaksJson(), JSON.stringify({ url: at, token: TOKEN }), { mode: 0o600 });
  };

  it("sends the stored bearer to its own url and names no token, whatever the environment holds", async () => {
    /** When logout resolves its bearer or url from the environment, ERIS_YAKS_TOKEN is revoked or the stored token goes to another host, and the logged-out token stays live: observed at the request the endpoint receives. */
    signedIn(url());
    revoke = () => Response.json({ tokenId: "tok_1" });
    const r = await drive(runLogout, [], { env: { PATH: process.env.PATH, HOME: home, ERIS_YAKS_TOKEN: "env-token", ERIS_YAKS_URL: "http://127.0.0.1:1" } });
    expect(r.rc).toBe(0);
    expectNoSecret(r);
    expect(revokes).toEqual([{ method: "DELETE", target: "/v1/org/tokens/self", body: "", auth: `Bearer ${TOKEN}` }]);
    expect(r.stderr).toContain("the token was revoked");
    expect(r.stderr).not.toContain("logout-not-revoked");
    expect(JSON.parse(readFileSync(yaksJson(), "utf8"))).toEqual({ url: url() });
  });

  it("removes the token and warns that it stays valid when the revoke is not confirmed", async () => {
    /** When an unconfirmed revoke blocks the local delete, an offline machine cannot sign out; when it is reported as a revoke, a live token is believed dead: observed at yaks.json and the warning. */
    const html = (status: number) => () => new Response("<html>proxy</html>", { status, headers: { "content-type": "text/html" } });
    const unconfirmed: [string, () => Response][] = [
      ["404 not_found", () => problem(404, "not_found", "no such endpoint")],
      ["403 scope_denied", () => problem(403, "scope_denied", "not this token")],
      ["503 accounts_unavailable", () => problem(503, "accounts_unavailable", "try later")],
      ["answered 401)", html(401)],
      ["answered 200", html(200)],
    ];
    for (const [why, answer] of unconfirmed) {
      signedIn(url());
      revoke = answer;
      const r = await drive(runLogout, []);
      expectNoSecret(r);
      expect({ why, rc: r.rc, file: JSON.parse(readFileSync(yaksJson(), "utf8")) }).toEqual({ why, rc: 0, file: { url: url() } });
      expect(r.stderr).toContain("slug: logout-not-revoked");
      expect(r.stderr).toContain(why);
    }
    signedIn("http://127.0.0.1:1");
    const offline = await drive(runLogout, []);
    expect({ rc: offline.rc, file: JSON.parse(readFileSync(yaksJson(), "utf8")) }).toEqual({ rc: 0, file: { url: "http://127.0.0.1:1" } });
    expect(offline.stderr).toContain("slug: logout-not-revoked");
  });

  it("does not warn when the endpoint says the token was already dead", async () => {
    /** When a refused dead token reads as a failed revoke, a user is sent to revoke a token that is gone: observed at stderr. */
    for (const code of ["revoked", "invalid_token"]) {
      signedIn(url());
      revoke = () => problem(401, code, "no longer valid");
      const r = await drive(runLogout, []);
      expect({ code, rc: r.rc, warned: r.stderr.includes("logout-not-revoked") }).toEqual({ code, rc: 0, warned: false });
      expect(JSON.parse(readFileSync(yaksJson(), "utf8"))).toEqual({ url: url() });
    }
  });
});

describe("eris logout text", () => {
  // admits: logout telling a user to look for a dashboard page when `eris tokens revoke` does it; the printed usage and stderr bytes
  it("names eris tokens revoke in its usage and after removing the token", async () => {
    mkdirSync(join(home, ".eris"), { recursive: true });
    writeFileSync(yaksJson(), JSON.stringify({ url: url(), token: TOKEN }), { mode: 0o600 });
    const r = await drive(runLogout, []);
    expect(r.stderr).toContain("eris tokens revoke");
    const help = await drive(runLogout, ["--help"]);
    expect(help.stdout).toContain("eris tokens revoke");
  });
});

describe("eris login URL guard", () => {
  // admits: boundary-io: runLogin must validate the resolved URL with bearerUrlRefusal before any device-code HTTP call, browser launch, or yaks.json write, across --url, ERIS_YAKS_URL, and persisted yaks.json.
  it("refuses cleartext non-loopback and malformed URLs with login-url-refused before any request or file write", async () => {
    /** When runLogin skips bearerUrlRefusal, a cleartext http:// or malformed URL exchanges a live sib_ bearer over plain HTTP and persists the refused URL into yaks.json: observed on rc, stderr slug, loopback request count, browser opens, and yaks.json contents. */
    const refusedUrls = [
      "http://api.evil.example",
      "http://10.0.0.1:8787",
      "ftp://api.example",
      "not-a-url",
      "https://user:pw_never_echoed_99@api.example",
      "https://@api.example",
      "https://api.example/?q=1",
      "https://api.example/#frag",
      "https://api.example/\n",
      " https://api.example",
      "https:///api.example",
      "https://api.example\\v1",
    ];
    for (const badUrl of refusedUrls) {
      requests.length = 0;
      const r = await drive(runLogin, ["--url", badUrl]);
      expect({ badUrl, rc: r.rc, out: r.stdout, reqs: requests.length, opened: r.opened.length }).toEqual({
        badUrl,
        rc: 1,
        out: "",
        reqs: 0,
        opened: 0,
      });
      expect(r.stderr, badUrl).toContain("slug: login-url-refused");
      expect(r.stderr, badUrl).not.toContain("pw_never_echoed_99");
      expect(r.stderr, badUrl).not.toContain("api.evil.example");
      expect(existsSync(yaksJson()), badUrl).toBe(false);
    }

    // ERIS_YAKS_URL and an existing refused url in yaks.json are also rejected before any request or overwrite.
    const envRefused = await drive(runLogin, [], { env: { PATH: process.env.PATH, HOME: home, ERIS_YAKS_URL: "http://api.evil.example" } });
    expect([envRefused.rc, envRefused.stdout, requests.length, existsSync(yaksJson())]).toEqual([1, "", 0, false]);
    expect(envRefused.stderr).toContain("slug: login-url-refused");

    mkdirSync(join(home, ".eris"), { recursive: true });
    const seed = JSON.stringify({ url: "http://api.evil.example" });
    writeFileSync(yaksJson(), seed, { mode: 0o600 });
    const fileRefused = await drive(runLogin, []);
    expect([fileRefused.rc, fileRefused.stdout, requests.length, readFileSync(yaksJson(), "utf8")]).toEqual([1, "", 0, seed]);
    expect(fileRefused.stderr).toContain("slug: login-url-refused");
  });

  // admits: boundary-io: runLogin must parse verificationUri via new URL permitting https: or loopback http: with query params preserved and rejecting non-loopback http:, userinfo, backslashes, control chars, or device-code echoes before printing or opening.
  it("validates grant.verificationUri with new URL (preserving loopback/https query params) and refuses unsafe or device-code-echoing URIs", async () => {
    /** When grant.verificationUri is only checked with /^https?:\/\//i, plain http:// non-loopback hosts, embedded userinfo, backslashes, or device_code-leaking links are printed and auto-opened: observed on rc, stderr, opened URLs, and poll count. */
    const refusedUris: ReadonlyArray<Record<string, unknown>> = [
      { verification_uri: "http://evil.example/device", verification_uri_complete: undefined },
      { verification_uri: "http://10.0.0.1:8787/device", verification_uri_complete: undefined },
      { verification_uri: "javascript:alert(1)", verification_uri_complete: undefined },
      { verification_uri: "file:///etc/passwd", verification_uri_complete: undefined },
      { verification_uri: "https://user:pw_never_open@dash.example.test/device", verification_uri_complete: undefined },
      { verification_uri: "https://@dash.example.test/device", verification_uri_complete: undefined },
      { verification_uri: "https://evil.example\\@dash.example.test/device", verification_uri_complete: undefined },
      { verification_uri: "https:///dash.example.test/device", verification_uri_complete: undefined },
      { verification_uri: "https://dash.example.test/device\nforged", verification_uri_complete: undefined },
      { verification_uri: "https://dash.example.test/device with spaces", verification_uri_complete: undefined },
      { verification_uri: "https://dash.example.test/device", verification_uri_complete: "http://evil.example/complete?code=1" },
      { verification_uri: "https://dash.example.test/device", verification_uri_complete: "https://other.example.test/phish?code=1" },
      { verification_uri: "https://dash.example.test/device", verification_uri_complete: "https://dash.example.test/device?secret=" + DEVICE_CODE },
      { verification_uri: "https://dash.example.test/device", verification_uri_complete: `https://dash.example.test/device?dc=%73ibdc_BCDFGHJK_%41bCdE%66GhIjK%6cMnOpQr` },
      { verification_uri: "https://dash.example.test/device", verification_uri_complete: 123 },
      { verification_uri: "https://dash.example.test/device", user_code: DEVICE_CODE },
    ];
    for (const overrides of refusedUris) {
      requests.length = 0;
      start = () => started(overrides);
      polls = [minted()];
      const r = await drive(runLogin, ["--url", url()]);
      expect({ overrides, rc: r.rc, opened: r.opened, polls: requests.filter((q) => q.path === "/v1/device/token").length }).toEqual({
        overrides,
        rc: 1,
        opened: [],
        polls: 0,
      });
      expect(r.stderr).toContain("slug: login-refused");
      expectNoSecret(r);
    }

    // Loopback http:// verification_uri_complete preserves query params and opens cleanly.
    const loopbackComplete = `http://127.0.0.1:8787/device?code=${USER_CODE}&next=cli`;
    start = () => started({ verification_uri: "http://127.0.0.1:8787/device", verification_uri_complete: loopbackComplete });
    polls = [minted()];
    const okLoopback = await drive(runLogin, ["--url", url()]);
    expect(okLoopback.rc).toBe(0);
    expect(okLoopback.opened).toEqual([loopbackComplete]);
    expect(okLoopback.stderr).toContain(loopbackComplete);
    expectNoSecret(okLoopback);
  });

  // admits: boundary-io: errorCode and body.name must cap lengths and refuse/redact echoes of live grant.deviceCode, access_token, sliding secret windows, control-char-smuggled secrets, and secrets past the truncation bound.
  it("bounds errorCode and body.name lengths and blocks echoes of live device_code or access_token before slicing", async () => {
    /** When login.ts prints unbounded server errors/names or checks secrets after slicing (or not at all), a hostile gateway reflects grant.deviceCode or access_token to stdout/stderr: observed across start refusals, poll refusals, and 200 replies. */
    // Over-long error code and detail are bounded cleanly.
    start = () => problem(400, "e".repeat(200), "d".repeat(400));
    const longStart = await drive(runLogin, ["--url", url()]);
    expect(longStart.rc).toBe(1);
    expect(longStart.stderr).toContain(`${"e".repeat(64)}: ${"d".repeat(200)}`);
    expect(longStart.stderr).not.toContain("e".repeat(65));
    expect(longStart.stderr).not.toContain("d".repeat(201));

    // Poll errors echoing full device_code, 12-char secret slice, control-char-smuggled slice, percent-encoded slice, space-split, case-folded, forward or reverse cross-field split, or secret past cap collapse to HTTP status without leaking.
    const secretSlice = B64.slice(5, 17);
    const spaceSplitSecret = `${B64.slice(0, 8)} ${B64.slice(8, 16)} ${B64.slice(16, 24)}`;
    const pctEncodedSlice = `%${secretSlice.charCodeAt(0).toString(16)}${secretSlice.slice(1, 6)}%${secretSlice.charCodeAt(6).toString(16)}${secretSlice.slice(7)}`;
    const poisonedPollErrors: ReadonlyArray<() => Response> = [
      () => Response.json({ error: DEVICE_CODE }, { status: 400 }),
      () => Response.json({ error: secretSlice }, { status: 400 }),
      () => Response.json({ error: secretSlice.toUpperCase() }, { status: 400 }),
      () => Response.json({ error: pctEncodedSlice }, { status: 400 }),
      () => Response.json({ error: `${secretSlice.slice(0, 5)}\u0000${secretSlice.slice(5)}` }, { status: 400 }),
      () => problem(400, "refused", spaceSplitSecret),
      () => problem(400, "refused", `${"x".repeat(250)}${secretSlice}`),
      () => problem(400, secretSlice.slice(0, 6), secretSlice.slice(6)),
      () => problem(400, secretSlice.slice(6), secretSlice.slice(0, 6)),
      () => Response.json({ error: { code: "legacy_err", message: DEVICE_CODE } }, { status: 400 }),
      () => problem(503, "down", DEVICE_CODE),
    ];
    for (const resp of poisonedPollErrors) {
      start = () => started();
      polls = [resp, resp, resp, resp];
      const r = await drive(runLogin, ["--url", url()]);
      expect(r.rc).toBe(1);
      expectNoSecret(r);
      expect(r.stderr).not.toContain(secretSlice);
      expect(r.stderr).not.toContain(secretSlice.toUpperCase());
      expect(r.stderr).not.toContain(spaceSplitSecret);
      expect(r.stderr).not.toContain(pctEncodedSlice);
      expect(r.stderr).toMatch(/HTTP (400|503)/);
    }

    // Server-supplied huge interval / Retry-After / expires_in are capped and clamped to deadline so login never sleeps indefinitely.
    start = () => started({ expires_in: 12, interval: 999_999 });
    polls = [];
    const clampedStart = await drive(runLogin, ["--url", url()]);
    expect(clampedStart.rc).toBe(1);
    expect(clampedStart.stderr).toContain("slug: login-expired");
    expect(clampedStart.sleeps).toEqual([12_000]);

    start = () => started({ expires_in: 20, interval: 5 });
    polls = [() => problem(429, "rate_limited", "wait", { "retry-after": "999999" })];
    const clamped429 = await drive(runLogin, ["--url", url()]);
    expect(clamped429.rc).toBe(1);
    expect(clamped429.stderr).toContain("slug: login-expired");
    expect(clamped429.sleeps).toEqual([5_000, 15_000]);

    // 200 body.name is bounded to 128 chars and falls back to "eris" when echoing token, device_code, secret window, or secret past char 128.
    start = () => started();
    polls = [() => Response.json({ access_token: TOKEN, token_type: "Bearer", name: "n".repeat(220) })];
    const longName = await drive(runLogin, ["--url", url()]);
    expect(longName.rc).toBe(0);
    expect(longName.stdout).toContain(`token "${"n".repeat(128)}"`);
    expect(longName.stdout).not.toContain("n".repeat(129));
    expectNoSecret(longName);

    for (const poisonedName of [TOKEN, DEVICE_CODE, secretSlice, `${secretSlice.slice(0, 4)}\u001b${secretSlice.slice(4)}`, `${"p".repeat(180)}${secretSlice}`, "\n\r\t"]) {
      start = () => started();
      polls = [() => Response.json({ access_token: TOKEN, token_type: "Bearer", name: poisonedName })];
      const r = await drive(runLogin, ["--url", url()]);
      expect(r.rc).toBe(0);
      expect(r.stdout).toContain('token "eris" written');
      expectNoSecret(r);
      expect(r.stdout).not.toContain(secretSlice);
    }
  });

  // admits: boundary-io: defaultOpenBrowser must pass ONLY allowlisted browserEnv(env) keys (stripping ERIS_YAKS_TOKEN, ERIS_MANDATE, ERIS_GATES_APPROVAL, ERIS_BUS_LEASE), skip SSH/headless Linux, and refuse unsafe URLs.
  it("defaultOpenBrowser confines child env with browserEnv, skips SSH/headless sessions, and refuses unsafe URLs", async () => {
    /** When defaultOpenBrowser spawns open/xdg-open without browserEnv(env), every ambient bearer and mandate capability leaks into the browser process tree: observed at the command and env handed to the runner. */
    const spawned: Array<{ cmd: string[]; env: Readonly<Record<string, string>> | undefined }> = [];
    const fakeRun = async (cmd: string[], _cwd: string, _ms: number, opts?: { readonly env?: Readonly<Record<string, string>> }) => {
      spawned.push({ cmd, env: opts?.env });
      return { ok: true, stdout: "" };
    };
    const dirtyEnv: Record<string, string | undefined> = {
      PATH: "/usr/bin:/bin",
      HOME: home,
      LANG: "en_US.UTF-8",
      LC_ALL: "en_US.UTF-8",
      DISPLAY: ":0",
      ERIS_YAKS_TOKEN: TOKEN,
      ERIS_MANDATE: ["mnd", "01HZX3K5Q8W2N4R6T8V0Y2B4D6", B64].join("_"),
      ERIS_GATES_APPROVAL: ["mnd", "01HZX3K5Q8W2N4R6T8V0Y2B4D6", B64].join("_"),
      ERIS_BUS_LEASE: ["obl", "01HZX3K5Q8W2N4R6T8V0Y2B4D6", B64].join("_"),
      AWS_SECRET_ACCESS_KEY: "super-secret",
    };

    await defaultOpenBrowser("https://dash.example.test/device?code=BCDF-GHJK", dirtyEnv, { isTTY: true, platform: "darwin", run: fakeRun });
    await defaultOpenBrowser("http://127.0.0.1:8787/device?code=BCDF-GHJK", dirtyEnv, { isTTY: true, platform: "linux", run: fakeRun });
    // Canonicalized parsed.href is passed (shorthand loopback 127.1 normalizes to 127.0.0.1/).
    await defaultOpenBrowser("http://127.1:8787/device", dirtyEnv, { isTTY: true, platform: "darwin", run: fakeRun });
    expect(spawned).toEqual([
      { cmd: ["open", "https://dash.example.test/device?code=BCDF-GHJK"], env: { PATH: "/usr/bin:/bin", HOME: home, LANG: "en_US.UTF-8", LC_ALL: "en_US.UTF-8", DISPLAY: ":0" } },
      { cmd: ["xdg-open", "http://127.0.0.1:8787/device?code=BCDF-GHJK"], env: { PATH: "/usr/bin:/bin", HOME: home, LANG: "en_US.UTF-8", LC_ALL: "en_US.UTF-8", DISPLAY: ":0" } },
      { cmd: ["open", "http://127.0.0.1:8787/device"], env: { PATH: "/usr/bin:/bin", HOME: home, LANG: "en_US.UTF-8", LC_ALL: "en_US.UTF-8", DISPLAY: ":0" } },
    ]);

    // SSH sessions, headless Linux, non-TTY, and unsafe URLs spawn nothing.
    spawned.length = 0;
    await defaultOpenBrowser("https://dash.example.test/device", { ...dirtyEnv, SSH_CONNECTION: "10.0.0.1 1 10.0.0.2 22" }, { isTTY: true, platform: "darwin", run: fakeRun });
    await defaultOpenBrowser("https://dash.example.test/device", { PATH: "/usr/bin", HOME: home }, { isTTY: true, platform: "linux", run: fakeRun });
    await defaultOpenBrowser("https://dash.example.test/device", dirtyEnv, { isTTY: false, platform: "darwin", run: fakeRun });
    await defaultOpenBrowser("http://evil.example/device", dirtyEnv, { isTTY: true, platform: "darwin", run: fakeRun });
    expect(spawned).toEqual([]);
  });
});
