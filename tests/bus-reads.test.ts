/**
 * `eris bus machines` and `eris bus recent`: the real `eris` entrypoint as a child process
 * (tests/helpers/blackbox.ts) against a loopback gateway that records each request and answers as the
 * hosted routes do. What a caller sees is the oracle: exit status, stdout and stderr apart, and the
 * request on the wire.
 */

import { afterEach, beforeEach, describe, expect, it, setDefaultTimeout } from "bun:test";
import { randomBytes } from "node:crypto";
import type { Server } from "bun";
import { sandbox } from "./helpers/blackbox";
import type { Run, Sandbox } from "./helpers/blackbox";

setDefaultTimeout(60_000);

const MEMBER = "01J0Z3NDEKTSV4RRFFQ69G5FAV";
const AT = "2026-11-05T10:00:00.000Z";
const machine = (machine_id: string, connected: boolean, lag: number) => ({ member_id: MEMBER, machine_id, cursor: 40 - lag, lag, connected, connected_at: AT, last_seen_at: AT });
const MACHINES = { head: 40, machines: [machine("mac-1", true, 0), machine("old-vm", false, 12)] };
const RECENT = { entries: [{ seq: 40, type: "linear.issue", subject: "linear:issue:ABC-1", appended_at: AT }, { seq: 39, type: "later.kind", subject: "gh:pr:acme/web#7", appended_at: AT }] };

let sb: Sandbox;
let gw: Server<undefined>;
let seen: string[];
let answer: (path: string) => Response;
let token: string;

const slugOf = (r: Run): string | undefined => /^slug: (\S+)$/m.exec(r.stderr)?.[1];
const run = (argv: string[]): Promise<Run> => sb.run(argv, { env: { ERIS_YAKS_TOKEN: token, ERIS_YAKS_URL: `http://127.0.0.1:${gw.port}` } });

beforeEach(() => {
  sb = sandbox("eris-bus-reads-");
  seen = [];
  answer = (path) => Response.json(path === "/v1/bus/machines" ? { kind: "machines", ...MACHINES } : { kind: "recent", ...RECENT });
  token = `sib_test_${randomBytes(16).toString("hex")}`;
  gw = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req) {
      const url = new URL(req.url);
      seen.push(`${req.method} ${url.pathname}${url.search} ${req.headers.get("authorization")}`);
      return answer(url.pathname);
    },
  });
});

afterEach(() => {
  void gw.stop(true);
  sb.cleanup();
});

describe("eris bus machines and recent", () => {
  // admits: boundary-io: the route, query and bearer are visible only from the gateway's side of the wire, and the lines are what a script cuts into fields.
  it("read their own route with the bearer and print one tab line per row", async () => {
    const machines = await run(["bus", "machines"]);
    expect([machines.status, machines.stdout]).toEqual([0, `mac-1\tconnected\t0\t${AT}\t${MEMBER}\nold-vm\toffline\t12\t${AT}\t${MEMBER}\n`]);
    const recent = await run(["bus", "recent"]);
    expect([recent.status, recent.stdout]).toEqual([0, `40\t${AT}\tlinear.issue\tlinear:issue:ABC-1\n39\t${AT}\tlater.kind\tgh:pr:acme/web#7\n`]);
    await run(["bus", "recent", "--limit", "50"]);
    expect(seen).toEqual(["/v1/bus/machines", "/v1/bus/recent?limit=20", "/v1/bus/recent?limit=50"].map((path) => `GET ${path} Bearer ${token}`));
  });

  // admits: boundary-io: an empty org must still be one parseable object under --output json, and an empty stdout in text.
  it("print one object under --output json, and an empty list is exit 0", async () => {
    expect(JSON.parse((await run(["--output", "json", "bus", "machines"])).stdout)).toEqual(MACHINES);
    expect(JSON.parse((await run(["--output", "json", "bus", "recent"])).stdout)).toEqual(RECENT);
    answer = () => Response.json({ kind: "machines", head: 0, machines: [] });
    const text = await run(["bus", "machines"]);
    expect([text.status, text.stdout]).toEqual([0, ""]);
    expect(text.stderr).toContain("no machines are subscribed");
    expect(JSON.parse((await run(["--output", "json", "bus", "machines"])).stdout)).toEqual({ head: 0, machines: [] });
  });

  // admits: boundary-io: the gateway's status is runtime data and each one is a different fix for the caller.
  it.each([
    [401, "eris-login-required"],
    [402, "bus-read-forbidden"],
    [403, "bus-read-forbidden"],
    [404, "bus-hub-unreachable"],
    [503, "bus-hub-unreachable"],
  ])("map HTTP %i to %s with exit 3 and an empty stdout", async (status, slug) => {
    answer = () => new Response(JSON.stringify({ type: "about:blank", title: "refused", status, code: "refused" }), { status, headers: { "content-type": "application/problem+json" } });
    const r = await run(["bus", "machines"]);
    expect([r.status, slugOf(r), r.stdout]).toEqual([3, slug, ""]);
  });

  // admits: boundary-io: a 200 with another shape must not print a made-up empty list.
  it("fail on a reply that is not the route's", async () => {
    answer = () => Response.json({ kind: "recent", rows: [] });
    const r = await run(["bus", "recent"]);
    expect([r.status, slugOf(r), r.stdout]).toEqual([3, "bus-hub-unreachable", ""]);
  });

  // admits: boundary-io: a limit the server refuses must stop before the request, with the range in the message.
  it.each(["0", "51", "5x"])("refuse --limit %s with exit 2 before any request", async (limit) => {
    const r = await run(["bus", "recent", "--limit", limit]);
    expect([r.status, slugOf(r), r.stdout, seen.length]).toEqual([2, "bus-usage", "", 0]);
    expect(r.stderr).toContain("from 1 to 50");
  });
});
