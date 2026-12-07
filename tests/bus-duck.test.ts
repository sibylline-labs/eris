/**
 * `eris bus duck`: the real `eris` entrypoint as a child process
 * (tests/helpers/blackbox.ts) against a loopback gateway that records each publish request. What the
 * hub would receive is the oracle: the message's kind, delivery and subject, the expiry line in its body,
 * and no request at all for a refused announcement.
 */

import { afterEach, beforeEach, describe, expect, it, setDefaultTimeout } from "bun:test";
import { randomBytes } from "node:crypto";
import type { Server } from "bun";
import { sandbox } from "./helpers/blackbox";
import type { Run, Sandbox } from "./helpers/blackbox";

setDefaultTimeout(60_000);

const BOOT_MS = 20_000;
const FOUR_HOURS_MS = 4 * 60 * 60 * 1000;

interface Seen {
  readonly method: string;
  readonly path: string;
  readonly body: unknown;
}

let sb: Sandbox;
let gw: Server<undefined>;
let seen: Seen[];
let token: string;

const slugOf = (r: Run): string | undefined => /^slug: (\S+)$/m.exec(r.stderr)?.[1];
const login = (): Record<string, string> => ({ ERIS_YAKS_TOKEN: token, ERIS_YAKS_URL: `http://127.0.0.1:${gw.port}` });
const duck = (args: string[], stdin?: string): Promise<Run> =>
  sb.run(["bus", "duck", ...args], { env: login(), timeoutMs: BOOT_MS, ...(stdin === undefined ? {} : { stdin }) });

beforeEach(() => {
  sb = sandbox("eris-bus-duck-");
  seen = [];
  token = `sib_test_${randomBytes(16).toString("hex")}`;
  gw = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      seen.push({ method: req.method, path: new URL(req.url).pathname, body: await req.json().catch(() => null) });
      return Response.json({ c_seq: 9, delivered: 3 });
    },
  });
});

afterEach(() => {
  void gw.stop(true);
  sb.cleanup();
});

describe("eris bus duck", () => {
  // admits: boundary-io: the message as the hub decodes it must be a non-waking duck.context on the repo subject, with an expiry 4 h out in the body; the contract carries no TTL field, so this line is the only place the 4 h exists
  it("publishes a duck.context on repo:<owner/name> as context, expiring 4 h from now", async () => {
    const before = Date.now();
    const r = await duck(["--repo", "acme/app", "--title", "gateway 502s", "--id", "d-1"], "Bursts since 22:52Z.\nTreat as an early sign.");
    expect([r.status, r.stdout]).toEqual([0, "9\t3\n"]);
    expect(seen).toHaveLength(1);
    const { id, message } = (seen[0]?.body ?? {}) as { id: string; message: Record<string, unknown> };
    expect(id).toBe("d-1");
    expect(message).toMatchObject({ channel: "bus-channel@1", kind: "duck.context", to: "repo:acme/app", delivery: "context", reply_to: null });
    const body = String(message.body);
    expect(body.split("\n")[0]).toBe("Duck announcement: gateway 502s");
    expect(body.split("\n").slice(2).join("\n")).toBe("Bursts since 22:52Z.\nTreat as an early sign.");
    const expires = Date.parse(/^expires (\S+)$/m.exec(body)?.[1] ?? "");
    expect(expires).toBeGreaterThanOrEqual(before + FOUR_HOURS_MS - 2000);
    expect(expires).toBeLessThanOrEqual(Date.now() + FOUR_HOURS_MS + 2000);
  });

  // admits: boundary-io: an announcement that reaches the wrong repo's sessions is worse than a refusal, so a missing, malformed or uppercase repo, or a title that is not one line, must stop before any request
  it.each([
    ["no --repo", ["--title", "t", "text"]],
    ["a bare repo name", ["--repo", "app", "--title", "t", "text"]],
    ["an uppercase repo", ["--repo", "Acme/App", "--title", "t", "text"]],
    ["no --title", ["--repo", "a/b", "text"]],
    ["a two-line title", ["--repo", "a/b", "--title", "one\ntwo", "text"]],
  ])("refuses %s with exit 2 bus-send-invalid before any request", async (_label, argv) => {
    const r = await duck(argv);
    expect([r.status, slugOf(r), r.stdout]).toEqual([2, "bus-send-invalid", ""]);
    expect(seen).toEqual([]);
  });

  // admits: boundary-io: a duck limited to recently active sessions must carry active_within_seconds in the publish body; an off-grammar window must stop before any request
  it("sends --active-within 2h as active_within_seconds 7200 and refuses an off-grammar window with exit 2", async () => {
    const r = await duck(["--repo", "a/b", "--title", "t", "--active-within", "2h", "text"]);
    expect(r.status).toBe(0);
    expect(seen.map((s) => (s.body as { active_within_seconds?: number }).active_within_seconds)).toEqual([7200]);
    const bad = await duck(["--repo", "a/b", "--title", "t", "--active-within", "2 hours", "text"]);
    expect([bad.status, slugOf(bad)]).toEqual([2, "bus-send-invalid"]);
    expect(seen).toHaveLength(1);
  });

  // admits: boundary-io: a credential in an announcement every session on the repo would read must never leave the machine; the refusal names the prefix, never the text
  it("refuses an announcement holding a credential prefix and sends nothing", async () => {
    const secret = `ghp_${"x".repeat(36)}`;
    const r = await duck(["--repo", "a/b", "--title", "t", `token: ${secret}`]);
    expect([r.status, slugOf(r)]).toEqual([2, "bus-send-secret"]);
    expect(seen).toEqual([]);
    expect(r.stderr).not.toContain(secret);
  });
});
