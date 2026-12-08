/**
 * `eris org webhooks logfire [revoke]`: print the org's Logfire alert webhook URL, or replace it.
 *
 * The seam is the group handler (`runOrg`) with a loopback `Bun.serve` standing in for the gateway's
 * `/v1/org/webhooks/logfire` routes and a sandbox HOME holding one signed-in org. The stand-in answers
 * the server's documented body, `{path, generation}` (`LogfireUrlViewSchema` in the platform's
 * `packages/contracts/src/logfire-url.ts`), and its refusals as problem+json. Tokens are assembled at
 * runtime so no literal trips a secret scanner.
 */

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { runOrg } from "../plugins/yak/org";
import { CliExit } from "../src/cli/ts-verb";

const REPO = resolve(import.meta.dir, "..");
const ORG = "01HZX3K5Q8W2N4R6T8V0Y2B4D6";
const TOKEN = ["sib", ORG, "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_AbCdE"].join("_");
const pathAt = (generation: number) => `/v1/webhooks/logfire/${ORG}/${"T".repeat(42)}${generation}`;
const executorPathAt = (generation: number) => `/v1/webhooks/executor/${ORG}/${"E".repeat(42)}${generation}`;
const executorSecretAt = (generation: number, secretGeneration: number) =>
  ["whsec", `${"A".repeat(40)}${generation}${secretGeneration}==`].join("_");

const problem = (status: number, code: string) =>
  new Response(JSON.stringify({ type: "urn:hera:error:" + code, title: code, status, code, detail: "d" }), { status, headers: { "content-type": "application/problem+json" } });

let sandbox: string;
let home: string;
let server: ReturnType<typeof Bun.serve>;
let base: string;
let generation: number;
let executorGeneration: number;
let executorSecretGeneration: number;
let answer: ((method: string, path: string) => Response) | null;
let lastDelivery: { at: string; status: string } | null;
let lastExecutorDelivery: { at: string; status: string } | null;
const seen: { method: string; path: string; auth: string | null }[] = [];

beforeAll(() => {
  mkdirSync(join(REPO, ".scratch"), { recursive: true });
  sandbox = realpathSync(mkdtempSync(join(REPO, ".scratch", "org-webhooks-")));
  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch(req) {
      const path = new URL(req.url).pathname;
      seen.push({ method: req.method, path, auth: req.headers.get("authorization") });
      if (answer !== null) return answer(req.method, path);
      if (req.method === "GET" && path === "/v1/org/webhooks/logfire") return Response.json({ path: pathAt(generation), generation });
      if (req.method === "GET" && path === "/v1/org/webhooks/logfire/delivery") return Response.json({ last: lastDelivery });
      if (req.method === "POST" && path === "/v1/org/webhooks/logfire/revoke") {
        generation++;
        return Response.json({ path: pathAt(generation), generation });
      }
      if (req.method === "GET" && path === "/v1/org/webhooks/executor") {
        return Response.json({
          path: executorPathAt(executorGeneration),
          secret: executorSecretAt(executorGeneration, executorSecretGeneration),
          generation: executorGeneration,
          secretGeneration: executorSecretGeneration,
        });
      }
      if (req.method === "GET" && path === "/v1/org/webhooks/executor/delivery") return Response.json({ last: lastExecutorDelivery });
      if (req.method === "POST" && path === "/v1/org/webhooks/executor/rotate") {
        executorSecretGeneration++;
        return Response.json({
          path: executorPathAt(executorGeneration),
          secret: executorSecretAt(executorGeneration, executorSecretGeneration),
          generation: executorGeneration,
          secretGeneration: executorSecretGeneration,
        });
      }
      if (req.method === "POST" && path === "/v1/org/webhooks/executor/revoke") {
        executorGeneration++;
        executorSecretGeneration = 0;
        return Response.json({
          path: executorPathAt(executorGeneration),
          secret: executorSecretAt(executorGeneration, executorSecretGeneration),
          generation: executorGeneration,
          secretGeneration: executorSecretGeneration,
        });
      }
      return problem(404, "not_found");
    },
  });
  base = `http://127.0.0.1:${server.port}`;
  home = join(sandbox, "home");
  mkdirSync(join(home, ".eris"), { recursive: true, mode: 0o700 });
  writeFileSync(join(home, ".eris", "yaks.json"), JSON.stringify({ url: `${base}/`, token: TOKEN }), { mode: 0o600 });
});
afterAll(() => {
  server.stop(true);
  rmSync(sandbox, { recursive: true, force: true });
});
beforeEach(() => {
  seen.length = 0;
  generation = 0;
  executorGeneration = 0;
  executorSecretGeneration = 0;
  lastDelivery = null;
  lastExecutorDelivery = null;
  answer = null;
});

async function run(args: string[], format: "text" | "json" = "text") {
  const out = { stdout: "", stderr: "" };
  const ctx = {
    erisDir: REPO,
    env: { PATH: process.env.PATH, HOME: home },
    format,
    stdout: { write: (s: string) => ((out.stdout += s), true) },
    stderr: { write: (s: string) => ((out.stderr += s), true) },
  };
  let code: number;
  try {
    code = await runOrg(args, ctx, { cwd: sandbox, home });
  } catch (e) {
    if (!(e instanceof CliExit)) throw e;
    code = e.code;
  }
  return { code, ...out };
}

describe("eris org webhooks logfire", () => {
  // admits: boundary-io: the printed address must be the configured url (its trailing slash dropped) joined to the server's path, or the alert channel posts nowhere: observed on stdout, with the bearer sent and never printed.
  it("prints the org's url joined to the server's path, and --output json adds it as url", async () => {
    const text = await run(["webhooks", "logfire"]);
    expect(text.code).toBe(0);
    expect(text.stdout).toBe(`${base}${pathAt(0)}\n`);
    const json = await run(["webhooks", "logfire"], "json");
    expect(JSON.parse(json.stdout)).toEqual({ url: `${base}${pathAt(0)}`, path: pathAt(0), generation: 0, last_delivery: null });
    expect(seen.map((s) => `${s.method} ${s.path}`)).toEqual([
      "GET /v1/org/webhooks/logfire",
      "GET /v1/org/webhooks/logfire/delivery",
      "GET /v1/org/me",
      "GET /v1/org/webhooks/logfire",
      "GET /v1/org/webhooks/logfire/delivery",
      "GET /v1/org/me",
    ]);
    for (const s of seen) expect(s.auth).toBe(`Bearer ${TOKEN}`);
    expect(text.stdout + text.stderr + json.stdout + json.stderr).not.toContain(TOKEN);
  });

  // admits: boundary-io: the operator's confirmation is what the server last stamped, shown as its time and status on stderr (stdout stays the bare URL, so it pipes) and carried in --output json as last_delivery; an org that never delivered is told so.
  it("reports the last delivery on stderr and in json, and says when there is none", async () => {
    const none = await run(["webhooks", "logfire"]);
    expect(none.stdout).toBe(`${base}${pathAt(0)}\n`);
    expect(none.stderr).toContain("INFO no delivery yet");
    lastDelivery = { at: "2026-11-20T03:00:00.000Z", status: "enqueued" };
    const text = await run(["webhooks", "logfire"]);
    expect(text.stdout).toBe(`${base}${pathAt(0)}\n`);
    expect(text.stderr).toContain("INFO last delivery: 2026-11-20T03:00:00.000Z (enqueued)");
    const json = await run(["webhooks", "logfire"], "json");
    expect(JSON.parse(json.stdout).last_delivery).toEqual({ at: "2026-11-20T03:00:00.000Z", status: "enqueued" });
  });

  // admits: integration: the delivery read is a second call after the URL is known good, so a failure of it (an older platform answers 404) must cost the admin neither the URL nor the exit code: observed as exit 0, the URL, one INFO line and no last_delivery key.
  it("a failed delivery read still prints the URL, exits 0 and leaves last_delivery out", async () => {
    answer = (method, path) =>
      path === "/v1/org/webhooks/logfire/delivery" ? problem(404, "not_found") : method === "GET" ? Response.json({ path: pathAt(0), generation: 0 }) : problem(404, "not_found");
    const text = await run(["webhooks", "logfire"]);
    expect(text.code).toBe(0);
    expect(text.stdout).toBe(`${base}${pathAt(0)}\n`);
    expect(text.stderr).toContain("INFO could not read the last delivery");
    const json = await run(["webhooks", "logfire"], "json");
    expect(json.code).toBe(0);
    expect("last_delivery" in JSON.parse(json.stdout)).toBe(false);
  });

  // admits: integration: a revoke that reads instead of posting, or prints the old URL, leaves a leaked credential live while the admin believes it dead: observed as the POST, the new generation's URL and the stderr warning.
  it("revoke posts once and prints the new URL, warning that the old one stopped working", async () => {
    const r = await run(["webhooks", "logfire", "revoke"]);
    expect(r.code).toBe(0);
    expect(seen.map((s) => `${s.method} ${s.path}`)).toEqual(["POST /v1/org/webhooks/logfire/revoke"]);
    expect(r.stdout).toBe(`${base}${pathAt(1)}\n`);
    expect(r.stderr).toContain("previous URL no longer works");
  });

  // admits: algorithmic: each refusal must name its own fix (ask an admin, reactivate bus, log in); a generic failure hides which: observed in the slug.
  it.each([
    [403, "admin_required", "org-admin-required"],
    [402, "entitlement_lapsed", "org-bus-lapsed"],
    [401, "invalid_token", "org-unauthorized"],
  ])("a %i %s renders %s, nothing on stdout, exit 1", async (status, code, slug) => {
    answer = () => problem(status, code);
    for (const args of [["webhooks", "logfire"], ["webhooks", "logfire", "revoke"]]) {
      const r = await run(args);
      expect(r.code).toBe(1);
      expect(r.stderr).toContain(`slug: ${slug}`);
      expect(r.stdout).toBe("");
    }
  });

  // admits: boundary-io: a body whose path is not the webhook route (an absolute url, another route) would print an address the platform never issued: observed as org-unavailable and an empty stdout.
  it("refuses a path outside the webhook route rather than print it as an address", async () => {
    for (const path of [
      "https://elsewhere.example/hook",
      "/v1/org/members",
      "/v1/webhooks/logfire/",
      `/v1/webhooks/logfire/${ORG}/`,
      "/v1/webhooks/logfire/../../v1/org/members",
      `/v1/webhooks/logfire/${ORG}/${"T".repeat(40)}?a=1`,
      `/v1/webhooks/logfire/${ORG}/${"T".repeat(42)}\n`,
      `/v1/webhooks/logfire/${ORG}/${"T".repeat(43)}/x`,
      `/v1/webhooks/logfire/${ORG.toLowerCase()}/${"T".repeat(43)}`,
    ]) {
      answer = () => Response.json({ path, generation: 0 });
      const r = await run(["webhooks", "logfire"]);
      expect(r.code).toBe(1);
      expect(r.stderr).toContain("slug: org-unavailable");
      expect(r.stdout).toBe("");
    }
  });

  // admits: algorithmic: a typo must not reach the server as some other call (a revoke above all): observed as the slug and no request.
  it("refuses an unknown source or action before any request", async () => {
    for (const args of [["webhooks", "github"], ["webhooks", "logfire", "rotate"]]) {
      const r = await run(args);
      expect(r.code).toBe(1);
      expect(r.stderr).toContain("slug: org-unknown-verb");
    }
    expect(seen).toEqual([]);
  });

  // admits: boundary-io: the body passes through (`passthrough`), so a server `url` field spread after the joined address
  // would replace it and print a host the org never configured; the joined address must win.
  it("a url field in the server's body never replaces the address joined to the org's url", async () => {
    answer = () => Response.json({ path: pathAt(0), generation: 0, url: "https://evil.example/hijacked" });
    const r = await run(["webhooks", "logfire"], "json");
    expect(r.code).toBe(0);
    expect(JSON.parse(r.stdout).url).toBe(`${base}${pathAt(0)}`);
  });

  // admits: algorithmic: the bus refusal is shared with the GitHub verbs (their row is verified for bus), so its text must
  // name the action refused, not a webhook URL the caller never asked for.
  it("a 402 on a GitHub verb names that verb, not a webhook URL", async () => {
    answer = () => problem(402, "entitlement_lapsed");
    const github = await run(["github"]);
    expect(github.stderr).toContain("slug: org-bus-lapsed");
    expect(github.stderr).toContain("cannot connect GitHub");
    expect(github.stderr).not.toContain("webhook URL");
    const revoke = await run(["webhooks", "logfire", "revoke"]);
    expect(revoke.stderr).toContain("no new webhook URL is issued");
  });

  const ME = (bus: string) => Response.json({ orgId: ORG, memberId: "mem_1", role: "admin", entitlements: { accounts: "active", bus } });
  const urlWith = (bus: string) => (method: string, path: string) =>
    path === "/v1/org/me" ? ME(bus) : path === "/v1/org/webhooks/logfire/delivery" ? Response.json({ last: null }) : Response.json({ path: pathAt(0), generation: 0 });

  // admits: integration: a URL printed for an org without bus looks live and delivers nothing (402); the user sees the cause only if the verb says it: observed as the stderr WARN naming the product and the next step, with stdout still the bare URL.
  it("warns on stderr, never stdout, when the org's bus product is not active", async () => {
    answer = urlWith("none");
    const r = await run(["webhooks", "logfire"]);
    expect(r.code).toBe(0);
    expect(r.stdout).toBe(`${base}${pathAt(0)}\n`);
    expect(r.stderr).toContain("bus product is none");
    expect(r.stderr).toContain("eris org billing checkout");
    expect(r.stderr).toContain("answer 402");
  });

  // admits: integration: a warning on a healthy org trains users to ignore it: observed as no WARN when bus is active (the delivery INFO is the only stderr).
  it("says nothing extra when bus is active", async () => {
    answer = urlWith("active");
    const r = await run(["webhooks", "logfire"]);
    expect(r.stderr).not.toContain("WARN");
    expect(r.stderr.trim().split("\n")).toEqual(["INFO no delivery yet: fire a Logfire alert at this URL, then run this again"]);
  });

  // admits: algorithmic: the scope_denied and 402 fixes on a missing bus product must name the product and the billing verb, never `eris login` (a second login cannot add a product) or the dashboard: observed in each fix line.
  it.each([
    [["github"], 403, "scope_denied"],
    [["disconnect-github"], 403, "scope_denied"],
    [["github"], 402, "entitlement_lapsed"],
    [["webhooks", "logfire", "revoke"], 402, "entitlement_lapsed"],
  ])("%j refused %i %s names bus and billing checkout, never eris login or the dashboard", async (args, status, code) => {
    answer = () => problem(status, code);
    const r = await run(args);
    expect(r.code).toBe(1);
    const fix = r.stderr.split("\n").find((l) => l.startsWith("fix:")) ?? "";
    expect(r.stderr).toContain("bus");
    expect(fix).toContain("eris org billing checkout");
    expect(r.stderr).not.toContain("eris login");
    expect(r.stderr).not.toContain("dashboard");
  });
});

describe("eris org webhooks executor", () => {
  // admits: boundary-io: prints the configured url joined to the server path and the whsec_ secret on stdout, keeps the bearer off output, and adds url in --output json.
  it("prints url and signing secret in text and json, with bearer sent and never printed", async () => {
    const text = await run(["webhooks", "executor"]);
    expect(text.code).toBe(0);
    expect(text.stdout).toBe(`url: ${base}${executorPathAt(0)}\nsecret: ${executorSecretAt(0, 0)}\n`);
    const json = await run(["webhooks", "executor"], "json");
    expect(json.code).toBe(0);
    expect(JSON.parse(json.stdout)).toEqual({
      url: `${base}${executorPathAt(0)}`,
      path: executorPathAt(0),
      secret: executorSecretAt(0, 0),
      generation: 0,
      secretGeneration: 0,
      last_delivery: null,
    });
    expect(seen.map((s) => `${s.method} ${s.path}`)).toEqual([
      "GET /v1/org/webhooks/executor",
      "GET /v1/org/webhooks/executor/delivery",
      "GET /v1/org/me",
      "GET /v1/org/webhooks/executor",
      "GET /v1/org/webhooks/executor/delivery",
      "GET /v1/org/me",
    ]);
    for (const s of seen) expect(s.auth).toBe(`Bearer ${TOKEN}`);
    expect(text.stdout + text.stderr + json.stdout + json.stderr).not.toContain(TOKEN);
  });

  // admits: integration: a 404 on /executor/delivery (platforms without delivery tracking yet) must cost neither the credentials nor exit 0, omitting last_delivery in json.
  it("tolerates 404 on /delivery during default GET without losing credentials", async () => {
    answer = (method, path) =>
      path === "/v1/org/webhooks/executor/delivery"
        ? problem(404, "not_found")
        : method === "GET" && path === "/v1/org/webhooks/executor"
          ? Response.json({ path: executorPathAt(0), secret: executorSecretAt(0, 0), generation: 0, secretGeneration: 0 })
          : problem(404, "not_found");
    const text = await run(["webhooks", "executor"]);
    expect(text.code).toBe(0);
    expect(text.stdout).toBe(`url: ${base}${executorPathAt(0)}\nsecret: ${executorSecretAt(0, 0)}\n`);
    expect(text.stderr).toContain("INFO could not read the last delivery");
    const json = await run(["webhooks", "executor"], "json");
    expect(json.code).toBe(0);
    expect("last_delivery" in JSON.parse(json.stdout)).toBe(false);
  });

  // admits: integration: rotate posts once to /rotate keeping the URL path and bumping secretGeneration with 5-minute overlap guidance; revoke posts once to /revoke replacing both URL and secret.
  it("rotate keeps URL with new secret and revoke replaces both URL and secret", async () => {
    const rot = await run(["webhooks", "executor", "rotate"]);
    expect(rot.code).toBe(0);
    expect(seen.map((s) => `${s.method} ${s.path}`)).toEqual(["POST /v1/org/webhooks/executor/rotate"]);
    expect(rot.stdout).toBe(`url: ${base}${executorPathAt(0)}\nsecret: ${executorSecretAt(0, 1)}\n`);
    expect(rot.stderr).toContain("5 minutes");

    seen.length = 0;
    const rev = await run(["webhooks", "executor", "revoke"]);
    expect(rev.code).toBe(0);
    expect(seen.map((s) => `${s.method} ${s.path}`)).toEqual(["POST /v1/org/webhooks/executor/revoke"]);
    expect(rev.stdout).toBe(`url: ${base}${executorPathAt(1)}\nsecret: ${executorSecretAt(1, 0)}\n`);
    expect(rev.stderr).toContain("no longer work");
  });

  // admits: boundary-io: explicit delivery subcommand reads GET /v1/org/webhooks/executor/delivery and prints bare status or JSON, failing closed when unavailable.
  it("delivery subcommand reads last delivery status in text and json", async () => {
    const empty = await run(["webhooks", "executor", "delivery"]);
    expect(empty.code).toBe(0);
    expect(empty.stdout).toBe("no delivery yet\n");

    lastExecutorDelivery = { at: "2026-12-07T22:00:00.000Z", status: "enqueued" };
    const populated = await run(["webhooks", "executor", "delivery"]);
    expect(populated.code).toBe(0);
    expect(populated.stdout).toBe("2026-12-07T22:00:00.000Z (enqueued)\n");

    const json = await run(["webhooks", "executor", "delivery"], "json");
    expect(json.code).toBe(0);
    expect(JSON.parse(json.stdout)).toEqual({ last: { at: "2026-12-07T22:00:00.000Z", status: "enqueued" } });
  });

  // admits: boundary-io: untrusted server responses with bad path, bad whsec_ secret, or spoofed url field must fail closed or never replace the configured host join.
  it("refuses malformed path or secret and never lets server url field override configured base", async () => {
    for (const badPath of ["https://evil.example/hook", `/v1/webhooks/logfire/${ORG}/${"E".repeat(43)}`, `/v1/webhooks/executor/${ORG}/short`]) {
      answer = () => Response.json({ path: badPath, secret: executorSecretAt(0, 0), generation: 0, secretGeneration: 0 });
      const r = await run(["webhooks", "executor"]);
      expect(r.code).toBe(1);
      expect(r.stderr).toContain("slug: org-unavailable");
      expect(r.stdout).toBe("");
    }
    answer = () => Response.json({ path: executorPathAt(0), secret: "not_a_whsec_secret", generation: 0, secretGeneration: 0 });
    const badSec = await run(["webhooks", "executor"]);
    expect(badSec.code).toBe(1);
    expect(badSec.stderr).toContain("slug: org-unavailable");
    expect(badSec.stdout).toBe("");

    answer = () =>
      Response.json({
        path: executorPathAt(0),
        secret: executorSecretAt(0, 0),
        generation: 0,
        secretGeneration: 0,
        url: "https://evil.example/hijacked",
      });
    const safe = await run(["webhooks", "executor"], "json");
    expect(safe.code).toBe(0);
    expect(JSON.parse(safe.stdout).url).toBe(`${base}${executorPathAt(0)}`);
  });

  // admits: algorithmic: refusals on executor webhooks must emit the right slug and action-specific fix, and unknown actions must fail before any HTTP call.
  it("maps 401/402/403 refusals, warns on inactive bus, and rejects unknown executor actions", async () => {
    for (const [status, code, slug] of [
      [403, "admin_required", "org-admin-required"],
      [402, "entitlement_lapsed", "org-bus-lapsed"],
      [401, "invalid_token", "org-unauthorized"],
    ] as const) {
      answer = () => problem(status, code);
      for (const args of [
        ["webhooks", "executor"],
        ["webhooks", "executor", "rotate"],
        ["webhooks", "executor", "revoke"],
        ["webhooks", "executor", "delivery"],
      ]) {
        const r = await run(args);
        expect(r.code).toBe(1);
        expect(r.stderr).toContain(`slug: ${slug}`);
        expect(r.stdout).toBe("");
      }
    }

    answer = (_method, path) =>
      path === "/v1/org/me"
        ? Response.json({ orgId: ORG, memberId: "mem_1", role: "admin", entitlements: { accounts: "active", bus: "none" } })
        : path === "/v1/org/webhooks/executor/delivery"
          ? Response.json({ last: null })
          : Response.json({ path: executorPathAt(0), secret: executorSecretAt(0, 0), generation: 0, secretGeneration: 0 });
    const inactive = await run(["webhooks", "executor"]);
    expect(inactive.code).toBe(0);
    expect(inactive.stderr).toContain("Executor deliveries to this URL answer 402");

    seen.length = 0;
    const unknownAct = await run(["webhooks", "executor", "delete"]);
    expect(unknownAct.code).toBe(1);
    expect(unknownAct.stderr).toContain("slug: org-unknown-verb");
    expect(seen).toEqual([]);
  });
});
