/**
 * `eris bus notice`: the real `eris` entrypoint as a child process
 * (tests/helpers/blackbox.ts) against a loopback gateway that records each request's method, path,
 * bearer and body and answers as the hosted `POST /v1/bus/host-notices` does (202 `{ delivery_id }`,
 * refusals as problem+json, a 429 with `Retry-After`). What a caller sees is the oracle: exit status,
 * slug, stdout and stderr apart, and the requests on the wire (none, for a refused target or flag).
 */

import { afterEach, beforeEach, describe, expect, it, setDefaultTimeout } from "bun:test";
import { randomBytes } from "node:crypto";
import type { Server } from "bun";
import { sandbox } from "./helpers/blackbox";
import type { Run, Sandbox } from "./helpers/blackbox";

setDefaultTimeout(60_000);

const BOOT_MS = 20_000;

interface Seen {
  readonly method: string;
  readonly path: string;
  readonly authorization: string | null;
  readonly body: unknown;
}

let sb: Sandbox;
let gw: Server<undefined>;
let seen: Seen[];
let answer: () => Response;
let token: string;

const slugOf = (r: Run): string | undefined => /^slug: (\S+)$/m.exec(r.stderr)?.[1];
const login = (): Record<string, string> => ({ ERIS_YAKS_TOKEN: token, ERIS_YAKS_URL: `http://127.0.0.1:${gw.port}` });
const problem = (status: number, code: string, headers: Record<string, string> = {}): Response =>
  new Response(JSON.stringify({ type: "about:blank", title: code, status, code }), {
    status,
    headers: { "content-type": "application/problem+json", ...headers },
  });
const notice = (args: string[]): Promise<Run> =>
  sb.run(["bus", "notice", ...args], { env: login(), timeoutMs: BOOT_MS });

beforeEach(() => {
  sb = sandbox("eris-bus-notice-");
  seen = [];
  answer = () => Response.json({ delivery_id: "host:user-1:notice-1" }, { status: 202 });
  token = `sib_test_${randomBytes(16).toString("hex")}`;
  gw = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      seen.push({
        method: req.method,
        path: url.pathname,
        authorization: req.headers.get("authorization"),
        body: await req.json().catch(() => null),
      });
      return answer();
    },
  });
});

afterEach(() => {
  void gw.stop(true);
  sb.cleanup();
});

describe("eris bus notice", () => {
  // admits: integration: the route, bearer, envelope shape (both host:notice:<topic>/<host> and
  // host:machine:<host>, source/tag facts, action default) and stdout delivery_id are only visible
  // from the gateway's side across the real CLI boundary.
  it("posts /v1/bus/host-notices with the bearer and bus-envelope@1 host.notice and prints delivery_id", async () => {
    const r = await notice(["change/mini", "--tag", "gcloud-auth", "--source", "ares", "--id", "notice-1"]);
    expect([r.status, r.stdout]).toEqual([0, "host:user-1:notice-1\n"]);
    expect(seen).toHaveLength(1);
    const req = seen[0]!;
    expect([req.method, req.path, req.authorization]).toEqual(["POST", "/v1/bus/host-notices", `Bearer ${token}`]);
    const body = req.body as Record<string, unknown>;
    expect(body.envelope).toBe("bus-envelope@1");
    expect(body.type).toBe("host.notice");
    expect(body.action).toBe("emitted");
    expect(body.subjects).toEqual(["host:notice:change/mini", "host:machine:mini"]);
    expect(body.url).toBe("https://dash.sibylline.group/bus");
    expect(body.delivery_id).toBe("notice-1");
    expect(body.facts).toEqual({ source: "ares", tag: "gcloud-auth" });
  });

  // admits: integration: --output json is the machine surface; it must carry delivery_id, action, subjects and facts.
  it("prints one JSON object under --output json and supports --action cleared", async () => {
    const r = await notice(["horsemen/org", "--action", "cleared", "--source", "horsemen", "--output", "json"]);
    expect(r.status).toBe(0);
    expect(JSON.parse(r.stdout)).toEqual({
      delivery_id: "host:user-1:notice-1",
      action: "cleared",
      subjects: ["host:notice:horsemen/org", "host:machine:org"],
      facts: { source: "horsemen" },
    });
  });

  // admits: integration: invalid target or flag values must be refused locally with exit 2 bus-usage before any login read or network request.
  it.each([
    ["missing target", []],
    ["target without slash", ["mini"]],
    ["uppercase target", ["Change/Mini"]],
    ["bad --action", ["change/mini", "--action", "updated"]],
    ["bad --tag with spaces", ["change/mini", "--tag", "has space"]],
    ["bad --source uppercase", ["change/mini", "--source", "Ares"]],
    ["overlong --id (>90 chars)", ["change/mini", "--id", "a".repeat(91)]],
  ])("refuses %s with exit 2 bus-usage before any request", async (_label, argv) => {
    const r = await notice(argv);
    expect([r.status, slugOf(r), r.stdout]).toEqual([2, "bus-usage", ""]);
    expect(seen).toEqual([]);
  });

  // admits: integration: each gateway refusal maps to its documented exit class and slug (never printing stdout on error).
  it.each([
    [400, "invalid_envelope", 2, "bus-usage"],
    [413, "payload_too_large", 2, "bus-usage"],
    [401, "invalid_token", 3, "eris-login-required"],
    [403, "forbidden", 3, "bus-send-forbidden"],
    [503, "unavailable", 1, "bus-hub-unreachable"],
  ])("maps HTTP %i (%s) to exit %i %s with empty stdout", async (status, code, exit, slug) => {
    answer = () => problem(status, code);
    const r = await notice(["change/mini"]);
    expect([r.status, slugOf(r), r.stdout]).toEqual([exit, slug, ""]);
  });

  // admits: integration: a 429 rate-limit response must map to exit 1 bus-send-rate-limited and surface the wait.
  it("maps a 429 to exit 1 bus-send-rate-limited with the wait", async () => {
    answer = () => problem(429, "rate_limited", { "retry-after": "9" });
    const r = await notice(["change/mini"]);
    expect([r.status, slugOf(r), r.stdout]).toEqual([1, "bus-send-rate-limited", ""]);
    expect(r.stderr).toContain("9s");
  });

  // admits: integration: a missing login must fail with exit 3 eris-login-required before any network request.
  it("fails eris-login-required with no login and sends nothing", async () => {
    const r = await sb.run(["bus", "notice", "change/mini"], {
      env: { ERIS_YAKS_URL: `http://127.0.0.1:${gw.port}` },
      timeoutMs: BOOT_MS,
    });
    expect([r.status, slugOf(r), r.stdout]).toEqual([3, "eris-login-required", ""]);
    expect(seen).toEqual([]);
  });
});
