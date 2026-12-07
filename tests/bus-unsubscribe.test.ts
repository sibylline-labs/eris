/**
 * `eris bus unsubscribe` and the `ephemeral=1` connects: the real `eris` entrypoint as a
 * child process (tests/helpers/blackbox.ts) against a loopback gateway that records each request's
 * method, path, query and bearer and answers as the hosted bus route does (`200 { removed,
 * closed }`, refusals as problem+json). What a caller sees is the oracle: exit status, stdout and
 * stderr apart, and the request on the wire.
 */

import { afterEach, beforeEach, describe, expect, it, setDefaultTimeout } from "bun:test";
import { randomBytes } from "node:crypto";
import type { Server } from "bun";
import * as Effect from "effect/Effect";
import { connectUrl } from "../plugins/bus/hub";
import { sandbox } from "./helpers/blackbox";
import type { Run, Sandbox } from "./helpers/blackbox";

setDefaultTimeout(60_000);

const BOOT_MS = 20_000;
const MEMBER = "01J0Z3NDEKTSV4RRFFQ69G5FAV";

interface Seen {
  readonly method: string;
  readonly path: string;
  readonly query: string;
  readonly authorization: string | null;
}

let sb: Sandbox;
let gw: Server<undefined>;
let seen: Seen[];
let answer: () => Response;
let token: string;

const slugOf = (r: Run): string | undefined => /^slug: (\S+)$/m.exec(r.stderr)?.[1];
const login = (): Record<string, string> => ({ ERIS_YAKS_TOKEN: token, ERIS_YAKS_URL: `http://127.0.0.1:${gw.port}` });
const problem = (status: number, code: string): Response =>
  new Response(JSON.stringify({ type: "about:blank", title: code, status, code }), { status, headers: { "content-type": "application/problem+json" } });
const ok = (body: unknown): Response => Response.json(body);

beforeEach(() => {
  sb = sandbox("eris-bus-unsubscribe-");
  seen = [];
  answer = () => ok({ removed: true, closed: 1 });
  token = `sib_test_${randomBytes(16).toString("hex")}`;
  gw = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req) {
      const url = new URL(req.url);
      seen.push({ method: req.method, path: url.pathname, query: url.search, authorization: req.headers.get("authorization") });
      return answer();
    },
  });
});

afterEach(() => {
  void gw.stop(true);
  sb.cleanup();
});

describe("eris bus unsubscribe", () => {
  // admits: the route, query, bearer and the printed answer are only visible from the gateway's side
  // of the wire; the request is made by the compiled entrypoint, not by an in-process call.
  it("sends DELETE /v1/bus/machines/<machine> with the bearer and prints the tab line", async () => {
    const r = await sb.run(["bus", "unsubscribe", "pull-mac"], { env: login(), timeoutMs: BOOT_MS });
    expect([r.status, r.stdout]).toEqual([0, "pull-mac\tremoved\t1\n"]);
    expect(seen).toEqual([{ method: "DELETE", path: "/v1/bus/machines/pull-mac", query: "", authorization: `Bearer ${token}` }]);
  });

  // admits: not_found is a normal answer (the row was already gone), not a failure; the member query is an encoded value.
  it("prints not_found with exit 0 and encodes --member into the query", async () => {
    answer = () => ok({ removed: false, closed: 0 });
    const r = await sb.run(["bus", "unsubscribe", "doctor-probe", "--member", MEMBER], { env: login(), timeoutMs: BOOT_MS });
    expect([r.status, r.stdout]).toEqual([0, "doctor-probe\tnot_found\t0\n"]);
    expect(seen.map((s) => `${s.path}${s.query}`)).toEqual([`/v1/bus/machines/doctor-probe?member=${MEMBER}`]);
  });

  // admits: --output json must carry the same three fields on stdout only.
  it("prints one JSON object under --output json", async () => {
    answer = () => ok({ removed: true, closed: 2 });
    const r = await sb.run(["bus", "unsubscribe", "m1", "--output", "json"], { env: login(), timeoutMs: BOOT_MS });
    expect(r.status).toBe(0);
    expect(JSON.parse(r.stdout)).toEqual({ machine: "m1", removed: true, closed: 2 });
  });

  // admits: the problem-code mapping: each status is a different fix for the caller, and the hub's body is runtime data.
  it.each([
    [401, "invalid_token", "eris-login-required"],
    [402, "entitlement_required", "bus-unsubscribe-forbidden"],
    [403, "member_required", "bus-unsubscribe-forbidden"],
    [404, "not_found", "bus-hub-unreachable"],
    [503, "unavailable", "bus-hub-unreachable"],
  ])("maps HTTP %i (%s) to %s with exit 3 and an empty stdout", async (status, code, slug) => {
    answer = () => problem(status, code);
    const r = await sb.run(["bus", "unsubscribe", "m1"], { env: login(), timeoutMs: BOOT_MS });
    expect([r.status, slugOf(r), r.stdout]).toEqual([3, slug, ""]);
  });

  // admits: a 429 must word its retry window through rateLimitedText, or the caller is told to "re-run in a
  // moment" with no window; the Retry-After header is runtime data from the gateway.
  it("names the Retry-After window on a 429", async () => {
    answer = () => new Response("slow down", { status: 429, headers: { "retry-after": "7" } });
    const r = await sb.run(["bus", "unsubscribe", "m1"], { env: login(), timeoutMs: BOOT_MS });
    expect([r.status, slugOf(r), r.stdout]).toEqual([3, "bus-hub-unreachable", ""]);
    expect(r.stderr).toContain("retry after 7s");
  });

  // admits: a 200 whose body is not { removed, closed } must not print a made-up answer; the body is decoded from unknown.
  it("fails bus-hub-unreachable on a reply that is not { removed, closed }", async () => {
    answer = () => ok({ removed: "yes" });
    const r = await sb.run(["bus", "unsubscribe", "m1"], { env: login(), timeoutMs: BOOT_MS });
    expect([r.status, slugOf(r), r.stdout]).toEqual([3, "bus-hub-unreachable", ""]);
  });

  // admits: a malformed machine id must stop before any request; the gateway log shows none.
  it.each([
    ["a machine id with a slash", ["bus", "unsubscribe", "a/b"]],
    ["a machine id over 64 characters", ["bus", "unsubscribe", "a".repeat(65)]],
    ["no machine", ["bus", "unsubscribe"]],
    ["a --member that is not a ULID", ["bus", "unsubscribe", "m1", "--member", "01J:x.y"]],
    ["a lowercase --member ULID", ["bus", "unsubscribe", "m1", "--member", MEMBER.toLowerCase()]],
  ])("refuses %s with exit 2 before any request", async (_label, argv) => {
    const r = await sb.run(argv, { env: login(), timeoutMs: BOOT_MS });
    expect([r.status, slugOf(r), r.stdout]).toEqual([2, "bus-usage", ""]);
    expect(seen).toEqual([]);
  });

  // admits: a missing login must stop before any request leaves the machine.
  it("fails eris-login-required with no login and sends nothing", async () => {
    const r = await sb.run(["bus", "unsubscribe", "m1"], { env: { ERIS_YAKS_URL: `http://127.0.0.1:${gw.port}` }, timeoutMs: BOOT_MS });
    expect([r.status, slugOf(r), r.stdout]).toEqual([3, "eris-login-required", ""]);
    expect(seen).toEqual([]);
  });
});

describe("ephemeral connects", () => {
  // admits: the daemon must keep its subscriber row, so its URL must stay free of ephemeral; only a one-shot opts in.
  it("connectUrl adds ephemeral=1 only when asked", () => {
    expect(connectUrl("https://gw.example.test", "mac-1a2b3c4d")).toBe("wss://gw.example.test/v1/bus/connect?machine=mac-1a2b3c4d");
    expect(connectUrl("https://gw.example.test", "pull-mac", { ephemeral: true })).toBe("wss://gw.example.test/v1/bus/connect?machine=pull-mac&ephemeral=1");
  });

  // admits: whether the compiled verb sends the param is only visible on the wire.
  it("eris bus pull connects with machine=pull-<host>&ephemeral=1", async () => {
    answer = () => problem(403, "scope_denied");
    const r = await sb.run(["bus", "pull"], { env: login(), timeoutMs: BOOT_MS });
    expect(r.status).toBe(3);
    expect(seen).toHaveLength(1);
    const q = new URLSearchParams(seen[0]?.query);
    expect([seen[0]?.path, q.get("machine")?.startsWith("pull-"), q.get("ephemeral")]).toEqual(["/v1/bus/connect", true, "1"]);
  });
});
