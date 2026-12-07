/**
 * `eris bus lease`: the real `eris` entrypoint as a child process
 * (tests/helpers/blackbox.ts) against a loopback gateway that records each request's method, path,
 * bearer and body and answers as the hosted `POST /v1/bus/leases` does (201 `BusLeaseMinted`,
 * refusals as problem+json). What a caller sees is the oracle: exit status, stdout and stderr apart,
 * and the request on the wire.
 */

import { afterEach, beforeEach, describe, expect, it, setDefaultTimeout } from "bun:test";
import { randomBytes } from "node:crypto";
import type { Server } from "bun";
import { sandbox } from "./helpers/blackbox";
import type { Run, Sandbox } from "./helpers/blackbox";

setDefaultTimeout(60_000);

const BOOT_MS = 20_000;
const LEASE_ID = "01J0Z3NDEKTSV4RRFFQ69G5FAV";
const LEASE = `obl_01J0Z3NDEKTSV4RRFFQ69G5FAW_${"b".repeat(43)}`;
const MINTED = { lease_id: LEASE_ID, lease: LEASE, expires_at: "2026-11-18T18:00:00Z" };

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
const problem = (status: number, code: string): Response =>
  new Response(JSON.stringify({ type: "about:blank", title: code, status, code }), { status, headers: { "content-type": "application/problem+json" } });
const mint = (args: string[]): Promise<Run> => sb.run(["bus", "lease", ...args], { env: login(), timeoutMs: BOOT_MS });

beforeEach(() => {
  sb = sandbox("eris-bus-lease-");
  seen = [];
  answer = () => Response.json(MINTED, { status: 201 });
  token = `sib_test_${randomBytes(16).toString("hex")}`;
  gw = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      seen.push({ method: req.method, path: url.pathname, authorization: req.headers.get("authorization"), body: await req.json().catch(() => null) });
      return answer();
    },
  });
});

afterEach(() => {
  void gw.stop(true);
  sb.cleanup();
});

describe("eris bus lease", () => {
  // admits: the route, bearer and body are only visible from the gateway's side of the wire; the
  // patterns must reach the gateway exactly as typed (it holds the lease to its issuer's
  // grant), with the optional fields absent unless asked for
  it("posts /v1/bus/leases with the bearer and the patterns unchanged, and prints the lease alone", async () => {
    const r = await mint(["--subscribe", "session:s1,issue:ABC-5030", "--publish", "issue:ABC-5030", "--caller", "tpm-1", "--ttl", "3600"]);
    expect([r.status, r.stdout]).toEqual([0, `${LEASE}\n`]);
    expect(seen).toEqual([
      {
        method: "POST",
        path: "/v1/bus/leases",
        authorization: `Bearer ${token}`,
        body: { can_subscribe: ["session:s1", "issue:ABC-5030"], can_publish: ["issue:ABC-5030"], caller_session: "tpm-1", ttl_seconds: 3600 },
      },
    ]);
    expect(r.stderr).toContain(`lease ${LEASE_ID} expires 2026-11-18T18:00:00Z`);
    expect(r.stderr).not.toContain("obl_");
  });

  // admits: the default publish list and caller (the contract's own decode default, caller_session null); a mint with only --subscribe is valid
  it("sends an empty publish list, a null caller and no ttl when only --subscribe is given", async () => {
    const r = await mint(["--subscribe", "repo:acme/*"]);
    expect(r.status).toBe(0);
    expect(seen[0]?.body).toEqual({ can_subscribe: ["repo:acme/*"], can_publish: [], caller_session: null });
  });

  // admits: --output json carries the three fields the mint answered, on stdout only
  it("prints one JSON object under --output json", async () => {
    const r = await mint(["--subscribe", "session:s1", "--output", "json"]);
    expect(r.status).toBe(0);
    expect(JSON.parse(r.stdout)).toEqual(MINTED);
  });

  // admits: each status is a different fix for the caller, and the hub's body is runtime data
  it.each([
    [401, "invalid_token", "eris-login-required"],
    [402, "entitlement_lapsed", "bus-lease-forbidden"],
    [403, "member_required", "bus-lease-forbidden"],
    [404, "feature_disabled", "bus-lease-unavailable"],
    [503, "unavailable", "bus-hub-unreachable"],
  ])("maps HTTP %i (%s) to %s with exit 3 and an empty stdout", async (status, code, slug) => {
    answer = () => problem(status, code);
    const r = await mint(["--subscribe", "session:s1"]);
    expect([r.status, slugOf(r), r.stdout]).toEqual([3, slug, ""]);
  });

  // admits: a 200 whose body is not a BusLeaseMinted must not print a made-up lease; the body is decoded from unknown
  it("fails bus-hub-unreachable on a reply that is not a lease", async () => {
    answer = () => Response.json({ lease: "not-a-lease" }, { status: 201 });
    const r = await mint(["--subscribe", "session:s1"]);
    expect([r.status, slugOf(r), r.stdout]).toEqual([3, "bus-hub-unreachable", ""]);
  });

  // admits: input the vendored grammar refuses must stop before any request, with exit 2
  it.each([
    ["no --subscribe", []],
    ["a webhook subject", ["--subscribe", "gh:pr:a/b#1"]],
    ["a glob in the middle", ["--subscribe", "issue:*-1"]],
    ["a duplicate subject", ["--subscribe", "session:s1,session:s1"]],
    ["33 subjects", ["--subscribe", Array.from({ length: 33 }, (_, i) => `session:s${i}`).join(",")]],
    ["a ttl under the minimum", ["--subscribe", "session:s1", "--ttl", "59"]],
    ["a ttl over the maximum", ["--subscribe", "session:s1", "--ttl", "86401"]],
    ["a non-numeric ttl", ["--subscribe", "session:s1", "--ttl", "soon"]],
    ["the reserved caller", ["--subscribe", "session:s1", "--caller", "operator"]],
  ])("refuses %s with exit 2 before any request", async (_label, argv) => {
    const r = await mint(argv);
    expect([r.status, slugOf(r), r.stdout]).toEqual([2, "bus-usage", ""]);
    expect(seen).toEqual([]);
  });

  // admits: a missing login must stop before any request leaves the machine
  it("fails eris-login-required with no login and sends nothing", async () => {
    const r = await sb.run(["bus", "lease", "--subscribe", "session:s1"], { env: { ERIS_YAKS_URL: `http://127.0.0.1:${gw.port}` }, timeoutMs: BOOT_MS });
    expect([r.status, slugOf(r), r.stdout]).toEqual([3, "eris-login-required", ""]);
    expect(seen).toEqual([]);
  });
});
