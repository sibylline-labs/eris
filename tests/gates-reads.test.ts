/**
 * `eris gates` reads and `retention set`, `eris yak metrics` and `eris org billing inference`.
 *
 * The seam is each verb's handler with a loopback `Bun.serve` standing in for the gateway and a sandbox
 * HOME holding the login. Every request crosses real HTTP and the server records each one, so a test can
 * assert what was sent (route, query, method, bearer) and what a refusal became. The bearer is assembled
 * at runtime so no literal trips a secret scanner.
 */

import { afterAll, beforeAll, beforeEach, describe, expect, it, setDefaultTimeout } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { runGates } from "../plugins/gates/gates";
import { runYakVerb } from "../plugins/yak/handlers";
import { runOrg } from "../plugins/yak/org";
import { CliExit } from "../src/cli/ts-verb";

setDefaultTimeout(60_000);

const REPO = resolve(import.meta.dir, "..");
const ORG = "01HZX3K5Q8W2N4R6T8V0Y2B4D6";
const TOKEN = ["sib", ORG, "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_AbCdE"].join("_");
const SHA = "ab".repeat(32);

let sandbox: string;
let home: string;
let server: ReturnType<typeof Bun.serve>;
let answer: (req: Request, body: string) => Response;
const seen: { method: string; path: string; auth: string | null; body: string }[] = [];

const problem = (status: number, code: string) => Response.json({ type: `urn:hera:error:${code}`, title: "x", status, code }, { status, headers: { "content-type": "application/problem+json" } });

beforeAll(() => {
  mkdirSync(join(REPO, ".scratch"), { recursive: true });
  sandbox = realpathSync(mkdtempSync(join(REPO, ".scratch", "gates-reads-")));
  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const u = new URL(req.url);
      const body = req.method === "GET" ? "" : await req.text();
      seen.push({ method: req.method, path: u.pathname + u.search, auth: req.headers.get("authorization"), body });
      return answer(req, body);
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
  writeFileSync(join(home, ".eris", "yaks.json"), JSON.stringify({ url: `http://127.0.0.1:${server.port}`, token: TOKEN }), { mode: 0o600 });
  seen.length = 0;
  answer = () => Response.json({});
});

type Handler = (args: string[], ctx: never) => Promise<number>;
async function drive(call: (ctx: never) => Promise<number>, format: "text" | "json" = "text") {
  const out = { stdout: "", stderr: "" };
  const ctx = { erisDir: REPO, env: { PATH: process.env.PATH, HOME: home }, format, stdout: { write: (s: string) => ((out.stdout += s), true) }, stderr: { write: (s: string) => ((out.stderr += s), true) } } as never;
  let rc: number;
  try {
    rc = await call(ctx);
  } catch (e) {
    if (!(e instanceof CliExit)) throw e;
    rc = e.code;
  }
  return { rc, ...out };
}
const gates = (args: string[], format: "text" | "json" = "text") => drive((ctx) => (runGates as Handler)(args, ctx), format);
const slugOf = (stderr: string) => /^slug: (\S+)$/m.exec(stderr)?.[1];

describe("eris gates reads", () => {
  // admits: a verb that drops --limit, reads the wrong route, or omits the bearer returns the wrong page; observed in the recorded request.
  it("recent and attestations send one bearer GET with the limit and print the body", async () => {
    answer = () => Response.json({ receipts: [{ issue: "ABC-1" }] });
    const r = await gates(["recent", "--limit", "3"], "json");
    expect(r.rc).toBe(0);
    expect(JSON.parse(r.stdout)).toEqual({ receipts: [{ issue: "ABC-1" }] });
    await gates(["attestations", "--limit", "5"]);
    expect(seen.map((s) => `${s.method} ${s.path} ${s.auth}`)).toEqual([`GET /v1/gates/receipts/recent?limit=3 Bearer ${TOKEN}`, `GET /v1/gates/attestations?limit=5 Bearer ${TOKEN}`]);
  });

  // admits: a limit past the route's cap reaching the gateway as a 400 instead of a usage refusal before any request.
  it("refuses an out-of-range --limit before sending anything", async () => {
    const r = await gates(["recent", "--limit", "51"]);
    expect(r.rc).toBe(2);
    expect(slugOf(r.stderr)).toBe("gates-usage");
    expect(seen).toHaveLength(0);
  });

  // admits: show mapping a kind to the wrong route, so a doctrine read hits the receipts store; observed per kind in the path.
  it("show routes each kind to its own read and refuses a non-hex sha", async () => {
    for (const kind of ["receipt", "doctrine", "review", "artifact"]) await gates(["show", kind, SHA], "json");
    expect(seen.map((s) => s.path)).toEqual([`/v1/gates/records/${SHA}`, `/v1/gates/doctrine/${SHA}`, `/v1/gates/reviews/${SHA}`, `/v1/gates/artifacts/${SHA}`]);
    seen.length = 0;
    const bad = await gates(["show", "receipt", "../x"]);
    expect(slugOf(bad.stderr)).toBe("gates-usage");
    expect(seen).toHaveLength(0);
  });

  // admits: usage text dropping a field a script reads, or the cap printing 'null'; observed on stdout.
  it("usage prints one key per line, an absent cap as '-'", async () => {
    answer = () => Response.json({ contract: "gates-billing/v1", period: "2026-12", calls: 7, included_calls: 100, seats: 2, spend_cap_calls: null });
    const r = await gates(["usage"]);
    expect(r.stdout).toBe("period\t2026-12\ncalls\t7\nincluded_calls\t100\nseats\t2\nspend_cap_calls\t-\n");
  });

  // admits: the archive off-state reading as a contract mismatch ('update eris') instead of naming the retention fix.
  it("archive with retention off is gates-retention-off, and --after rides the query", async () => {
    answer = () => problem(409, "forensic_retention_off");
    const r = await gates(["archive", "--after", "c1", "--limit", "2"]);
    expect(r.rc).toBe(3);
    expect(slugOf(r.stderr)).toBe("gates-retention-off");
    expect(seen[0]!.path).toBe("/v1/gates/archive?after=c1&limit=2");
  });

  // admits: --refresh not reaching the gateway, so the picker keeps a stale team list.
  it("linear-teams sends refresh only when asked; linear-projects reads its route", async () => {
    await gates(["linear-teams"]);
    await gates(["linear-teams", "--refresh"]);
    await gates(["linear-projects"]);
    expect(seen.map((s) => s.path)).toEqual(["/v1/linear/teams", "/v1/linear/teams?refresh=1", "/v1/linear/projects"]);
  });
});

describe("eris gates retention", () => {
  const window = (w: string) => ({ contract: "gates-billing/v1", window: w, updated_at: w === "off" ? null : "2026-12-24T00:00:00.000Z" });
  let current = "off";
  beforeEach(() => {
    current = "off";
    answer = (req, body) => {
      if (req.method === "PUT") {
        current = (JSON.parse(body) as { window: string }).window;
      }
      return Response.json(window(current));
    };
  });

  // admits: the change not being shown before the write, or the write carrying the wrong body or bearer; observed in stderr and the PUT.
  it("set prints old -> new on stderr, then sends one PUT {window}", async () => {
    const r = await gates(["retention", "set", "3y"]);
    expect(r.rc).toBe(0);
    expect(r.stderr).toBe("INFO retention: off -> 3y\n");
    expect(seen.map((s) => s.method)).toEqual(["GET", "PUT"]);
    expect(seen[1]).toMatchObject({ path: "/v1/gates/retention", auth: `Bearer ${TOKEN}`, body: JSON.stringify({ window: "3y" }) });
    expect(r.stdout).toBe("window\t3y\nupdated_at\t2026-12-24T00:00:00.000Z\napplied\tyes\n");
  });

  // admits: a dry run, or a window already held, writing anyway.
  it("--dry-run and an unchanged window send no PUT", async () => {
    const dry = await gates(["retention", "set", "7y", "--dry-run"]);
    expect(dry.stderr).toContain("off -> 7y (dry run, nothing sent)");
    const same = await gates(["retention", "set", "off"]);
    expect(same.stderr).toContain("off -> off (unchanged, nothing sent)");
    expect(seen.some((s) => s.method === "PUT")).toBe(false);
  });

  // admits: the gateway's admin refusal reading as success or as an unrelated slug; the CLI makes no role check of its own.
  it("a non-admin's PUT is gate-store-forbidden", async () => {
    answer = (req) => (req.method === "PUT" ? problem(403, "admin_required") : Response.json(window("off")));
    const r = await gates(["retention", "set", "1y"]);
    expect(r.rc).toBe(3);
    expect(slugOf(r.stderr)).toBe("gate-store-forbidden");
  });

  // admits: a typo'd window reaching the gateway.
  it("refuses an unknown window before any request", async () => {
    const r = await gates(["retention", "set", "2y"]);
    expect(r.rc).toBe(2);
    expect(seen).toHaveLength(0);
  });

  // admits: show printing the window in a shape scripts cannot read.
  it("show prints the window and its set time", async () => {
    const r = await gates(["retention"], "json");
    expect(JSON.parse(r.stdout)).toEqual({ window: "off", updated_at: null });
  });
});

describe("eris yak metrics", () => {
  const run = (args: string[], format: "text" | "json" = "text") => drive((ctx) => runYakVerb(["metrics", ...args], ctx as never, { cwd: sandbox }), format);
  const metrics = { days: 7, series: [{ day: "2026-12-23", issue: 1, suggest: 2, fatal: 0 }], totals: { received: 3, filed: 3, pending: 0, failed: 0 } };

  // admits: --days not reaching the route, or a window outside 7|30|90 being sent.
  it("sends the window, prints the series, and refuses a window the route does not count", async () => {
    answer = () => Response.json(metrics);
    const r = await run(["--days", "7"]);
    expect(r.stdout).toMatch(/^day\s+issue\s+suggest\s+fatal\n2026-12-23\s+1\s+2\s+0\n$/);
    expect(r.stderr).toBe("INFO last 7 days: received 3, filed 3, pending 0, failed 0\n");
    expect(seen[0]!.path).toBe("/v1/yaks/metrics?days=7");
    const bad = await run(["--days", "14"]);
    expect(bad.rc).not.toBe(0);
    expect(seen).toHaveLength(1);
    expect(JSON.parse((await run([], "json")).stdout)).toEqual(metrics);
  });
});

describe("eris org billing inference", () => {
  const run = (format: "text" | "json" = "text") => drive((ctx) => runOrg(["billing", "inference"], ctx as never, { cwd: sandbox, home }), format);

  // admits: micro-USD or cents printed unconverted, or a null credit printed as a number.
  it("prints spend in USD and credit in USD, '-' when credit is unreadable", async () => {
    answer = () => Response.json({ inference: { period: "2026-12", spendMicroUsd: 12_500_000, creditCents: 4500 } });
    expect((await run()).stdout).toBe("2026-12\t12.50\t45.00\n");
    answer = () => Response.json({ inference: { period: "2026-12", spendMicroUsd: 0, creditCents: null } });
    expect((await run()).stdout).toBe("2026-12\t0.00\t-\n");
    expect(seen.at(-1)).toMatchObject({ method: "GET", path: "/v1/org/billing/inference", auth: `Bearer ${TOKEN}` });
  });

  // admits: an org with no customer failing instead of reading as nothing to report.
  it("a null inference reads 'no inference spend'; JSON is the body's inference", async () => {
    answer = () => Response.json({ inference: null });
    expect((await run()).stdout).toBe("no inference spend\n");
    expect(JSON.parse((await run("json")).stdout)).toEqual({ inference: null });
  });

  // admits: the billing-off 404 (the route is absent) reading as a generic outage; observed live as 404 not_found.
  it("billing off (404) is org-billing-unavailable", async () => {
    answer = () => problem(404, "not_found");
    const r = await run();
    expect(slugOf(r.stderr)).toBe("org-billing-unavailable");
  });
});
