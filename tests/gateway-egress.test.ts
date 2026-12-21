/**
 * When a hosted-service verb lets a credential or a request body go somewhere it was not meant for: a
 * redirect followed to another origin, or a capability in the environment of a process that serves other
 * sessions. Observed at a second loopback origin, and in the environment a child program records.
 */

import { afterEach, beforeEach, describe, expect, it, setDefaultTimeout } from "bun:test";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { browserEnv, fromOutcome, mandateRequestGateway, withoutBearers, withoutCapabilities } from "../src/cli/gateway";
import { sandbox, type Sandbox } from "./helpers/blackbox";
import { type Registry, startRegistry } from "./helpers/loopback";

setDefaultTimeout(60_000);

const ORG = "01JZ8K3M4N5P6Q7R8S9T0V1W2Z";
let sb: Sandbox;
let other: Registry;
let gateway: Registry;

beforeEach(async () => {
  sb = sandbox("eris-gateway-env-");
  other = await startRegistry(() => ({ status: 200, body: "{}" }));
  gateway = await startRegistry(() => ({ status: 307, body: "", headers: { location: `${other.url}/elsewhere` } }));
});
afterEach(async () => {
  await gateway.close();
  await other.close();
  sb.cleanup();
});

describe("a redirected call", () => {
  it.each([
    [["ask", "list"]],
    [["ask", "Ship it?", "--issue", "ABC-1"]],
    [["bus", "send", "--to", "agent:a", "hello"]],
    [["bus", "lease", "--subscribe", "session:a"]],
    [["bus", "unsubscribe", "m1"]],
    [["demeter", "runs"]],
    [["gate", "check", "--issue", "ABC-1", "--gates", "plan-review"]],
    [["mandate", "inspect", "01JZ8K3M4N5P6Q7R8S9T0V1W2X"]],
    [["org", "members"]],
    [["yak", "status"]],
    [["socrates", "status"]],
    [["socrates", "resolve", "ABC-1"]],
    [["login", "--url", "<gateway>"]],
  ])("eris %p reaches no other origin", async (argv) => {
    /** When a 307 is followed, the request body (a question, a message) is posted to whatever host the reply named. */
    const r = await sb.run(argv.map((a) => (a === "<gateway>" ? gateway.url : a)), { env: { ERIS_YAKS_TOKEN: ["sib", ORG, "A".repeat(43)].join("_"), ERIS_YAKS_URL: gateway.url } });
    expect([r.status === 0, r.stdout, gateway.requests.length, other.requests.length]).toEqual([false, "", 1, 0]);
    expect(r.stderr).toContain("slug: ");
  });
});

describe("a redirected yak", () => {
  it("is reported undelivered, and its text reaches no other origin", async () => {
    /** When a 307 is followed, the report's summary and body are posted to whatever host the reply named, and its 200 reads as a delivery. Observed at the second origin and the JSON record. */
    const r = await sb.run(["--output", "json", "yak", "issue", "--summary", "s", "--body", "b"], { env: { ERIS_YAKS_TOKEN: ["sib", ORG, "A".repeat(43)].join("_"), ERIS_YAKS_URL: gateway.url } });
    const record = JSON.parse(r.stdout) as { delivered: boolean; error?: { slug: string } };
    expect([record.delivered, record.error?.slug, gateway.requests.length, other.requests.length]).toEqual([false, "yak-unreachable", 1, 0]);
  });
});

describe("a redirected gate receipt", () => {
  it("never posts the mandate handle to another origin", async () => {
    /** When the gates client follows a 307 on the receipt write, the raw handle in its body goes to the host the reply names. */
    const handle = ["mnd", ORG, "B".repeat(43)].join("_");
    const listing = JSON.stringify({ issue: "ABC-1", receipts: [], invalid: 0, contract_version: "gates-contract/v1" });
    const store = await startRegistry((r) => (r.method === "GET" ? { status: 200, body: listing } : { status: 307, body: "", headers: { location: `${other.url}/elsewhere` } }));
    try {
      writeFileSync(join(sb.dir, "note.md"), "why\n");
      const r = await sb.run(["gate", "skip", "e2e", "--issue", "ABC-1", "--reason", "no browser surface here", "--artifact", "note.md"], {
        env: { ERIS_YAKS_TOKEN: ["sib", ORG, "A".repeat(43)].join("_"), ERIS_YAKS_URL: store.url, ERIS_MANDATE: handle, CLAUDE_CODE_SESSION_ID: "s1" },
      });
      // The positive control: the write that carries the handle did reach the store.
      expect(store.requests.filter((q) => q.method === "POST").map((q) => q.body.includes(handle))).toEqual([true]);
      expect([r.status, other.requests.length]).toEqual([3, 0]);
      expect(r.stderr).not.toContain(handle);
    } finally {
      await store.close();
    }
  });
});

describe("a child's environment", () => {
  const env = { PATH: "/bin", ERIS_ORG: ORG, ERIS_YAKS_TOKEN: "t", ERIS_MANDATE: "m", ERIS_GATES_APPROVAL: "g", ERIS_BUS_LEASE: "l", GH_TOKEN: "gh" };

  it("drops capabilities, and for a foreign program the login as well", () => {
    /** When a new capability variable is read by a verb and not named here, a daemon or git inherits it. */
    expect(withoutCapabilities(env)).toEqual({ PATH: "/bin", ERIS_ORG: ORG, ERIS_YAKS_TOKEN: "t", GH_TOKEN: "gh" });
    expect(withoutBearers(env)).toEqual({ PATH: "/bin", ERIS_ORG: ORG, GH_TOKEN: "gh" });
  });

  // admits: algorithmic: browserEnv must keep only the minimal desktop allowlist so browser openers never inherit unrelated cloud/CLI secrets.
  it("browserEnv keeps only desktop allowlist keys and strips unrelated secrets", () => {
    expect(
      browserEnv({
        HOME: "/home/u",
        USER: "u",
        PATH: "/usr/bin",
        LANG: "en_US.UTF-8",
        LC_CTYPE: "UTF-8",
        DISPLAY: ":0",
        WAYLAND_DISPLAY: "wayland-0",
        XDG_RUNTIME_DIR: "/run/user/1000",
        XDG_CONFIG_HOME: "/home/u/.config",
        XDG_API_KEY: "xdg_secret_1",
        DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/user/1/bus",
        BROWSER: "firefox",
        TMPDIR: "/tmp/u",
        GH_TOKEN: "ghp_1",
        AWS_SECRET_ACCESS_KEY: "aws_1",
        ANTHROPIC_API_KEY: "ant_1",
        ERIS_MANDATE: "mnd_1",
        ERIS_YAKS_TOKEN: "sib_1",
      }),
    ).toEqual({
      HOME: "/home/u",
      USER: "u",
      PATH: "/usr/bin",
      LANG: "en_US.UTF-8",
      LC_CTYPE: "UTF-8",
      DISPLAY: ":0",
      WAYLAND_DISPLAY: "wayland-0",
      XDG_RUNTIME_DIR: "/run/user/1000",
      XDG_CONFIG_HOME: "/home/u/.config",
      DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/user/1/bus",
      BROWSER: "firefox",
      TMPDIR: "/tmp/u",
    });
  });
});

describe("mandateRequestGateway origin guard", () => {
  // admits: boundary-io: a non-loopback plain http://, non-http(s), userinfo, query, fragment, or control-char URL must fail closed with login-url-refused before any bearer leaves the process.
  it.each([
    "http://api.evil.example",
    "http://10.0.0.1:8787",
    "ftp://api.example",
    "not-a-url",
    "https://user:secret@api.example",
    "https://@api.example",
    "https:@api.example",
    "https://api.example/?q=1",
    "https://api.example/#frag",
    "https://api.example/\n",
    " https://api.example",
    "https:api.example",
    "https:///api.example",
    "https://api.example\\v1",
  ])("refuses %s with login-url-refused without calling fetch", async (badUrl) => {
    let called = false;
    const res = await Effect.runPromise(
      Effect.result(
        mandateRequestGateway({
          baseUrl: badUrl,
          token: ["sib", ORG, "A".repeat(43)].join("_"),
          fetch: (async () => {
            called = true;
            return new Response(null, { status: 500 });
          }) as unknown as typeof globalThis.fetch,
        }),
      ),
    );
    expect(Result.isFailure(res)).toBe(true);
    if (Result.isFailure(res)) expect(String(res.failure.slug)).toBe("login-url-refused");
    expect(called).toBe(false);
  });
});

describe("fromOutcome exit code mapping", () => {
  // admits: algorithmic: ErisError factories share one return type so only runtime exitCode assertions pin exit 1 -> operational mapping alongside exits 2 and 3.
  it("preserves exit codes 1, 2, and 3 and succeeds on ok outcomes", async () => {
    const okRes = await Effect.runPromise(Effect.result(fromOutcome({ ok: true, value: "ready" })));
    expect(Result.isSuccess(okRes)).toBe(true);
    if (Result.isSuccess(okRes)) expect(okRes.success).toBe("ready");

    for (const exit of [1, 2, 3] as const) {
      const res = await Effect.runPromise(
        Effect.result(
          fromOutcome({
            ok: false,
            failure: { slug: `test-exit-${exit}`, what: `w${exit}`, fix: `f${exit}`, docs: `docs/ERRORS.md#test-exit-${exit}`, exit },
          }),
        ),
      );
      expect(Result.isFailure(res), `exit ${exit}`).toBe(true);
      if (Result.isFailure(res)) {
        expect(res.failure.exitCode, `exit ${exit}`).toBe(exit);
        expect(String(res.failure.slug)).toBe(`test-exit-${exit}`);
        expect(res.failure.what).toBe(`w${exit}`);
      }
    }
  });
});
