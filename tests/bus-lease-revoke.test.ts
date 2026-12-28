/**
 * `eris bus lease revoke`: the real `eris` entrypoint as a child process (tests/helpers/blackbox.ts)
 * against a loopback gateway that records each request's method, path and bearer and answers as the
 * hosted lease route does (`200 { lease_id, closed }`, refusals as problem+json). What a caller sees
 * is the oracle: exit status, stdout and stderr apart, and the request on the wire.
 */

import { afterEach, beforeEach, describe, expect, it, setDefaultTimeout } from "bun:test";
import { randomBytes } from "node:crypto";
import type { Server } from "bun";
import { sandbox } from "./helpers/blackbox";
import type { Run, Sandbox } from "./helpers/blackbox";

setDefaultTimeout(60_000);

const BOOT_MS = 20_000;
const LEASE = "01J0Z3NDEKTSV4RRFFQ69G5FAV";

interface Seen {
  readonly method: string;
  readonly path: string;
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

beforeEach(() => {
  sb = sandbox("eris-bus-lease-revoke-");
  seen = [];
  answer = () => Response.json({ lease_id: LEASE, closed: 2 });
  token = `sib_test_${randomBytes(16).toString("hex")}`;
  gw = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req) {
      seen.push({ method: req.method, path: new URL(req.url).pathname, authorization: req.headers.get("authorization") });
      return answer();
    },
  });
});

afterEach(() => {
  void gw.stop(true);
  sb.cleanup();
});

describe("eris bus lease revoke", () => {
  // admits: the route, method and bearer are only visible from the gateway's side of the wire, and
  // `bus lease` (a leaf with flags) must still hand its `revoke` word to the subcommand.
  it("sends DELETE /v1/bus/leases/<id> with the bearer and prints the tab line", async () => {
    const r = await sb.run(["bus", "lease", "revoke", LEASE], { env: login(), timeoutMs: BOOT_MS });
    expect([r.status, r.stdout]).toEqual([0, `${LEASE}\t2\n`]);
    expect(seen).toEqual([{ method: "DELETE", path: `/v1/bus/leases/${LEASE}`, authorization: `Bearer ${token}` }]);
  });

  // admits: --output json carries the same two fields on stdout only.
  it("prints one JSON object under --output json", async () => {
    const r = await sb.run(["bus", "lease", "revoke", LEASE, "--output", "json"], { env: login(), timeoutMs: BOOT_MS });
    expect(r.status).toBe(0);
    expect(JSON.parse(r.stdout)).toEqual({ lease_id: LEASE, closed: 2 });
  });

  // admits: each status is a different fix for the caller; the hub's body is runtime data.
  it.each([
    [401, "invalid_token", "eris-login-required"],
    [403, "member_required", "bus-lease-revoke-forbidden"],
    [404, "lease_not_found", "bus-lease-not-found"],
    [503, "bus_unavailable", "bus-hub-unreachable"],
  ])("maps HTTP %i (%s) to %s with exit 3 and an empty stdout", async (status, code, slug) => {
    answer = () => problem(status, code);
    const r = await sb.run(["bus", "lease", "revoke", LEASE], { env: login(), timeoutMs: BOOT_MS });
    expect([r.status, slugOf(r), r.stdout]).toEqual([3, slug, ""]);
  });

  // admits: a malformed id must stop before any request leaves the machine.
  it.each([
    ["no id", ["bus", "lease", "revoke"]],
    ["a lowercase id", ["bus", "lease", "revoke", LEASE.toLowerCase()]],
    ["an id with a slash", ["bus", "lease", "revoke", "a/b"]],
  ])("refuses %s with exit 2 before any request", async (_label, argv) => {
    const r = await sb.run(argv, { env: login(), timeoutMs: BOOT_MS });
    expect([r.status, slugOf(r), r.stdout]).toEqual([2, "bus-usage", ""]);
    expect(seen).toEqual([]);
  });
});
