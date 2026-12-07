/**
 * `eris bus send`: the real `eris` entrypoint as a child process
 * (tests/helpers/blackbox.ts) against a loopback gateway that records each request's method, path,
 * bearer and body and answers as the hosted `POST /v1/bus/publish` does (200 `{ c_seq, delivered }`,
 * refusals as problem+json, a 429 with `Retry-After`). What a caller sees is the oracle: exit status,
 * slug, stdout and stderr apart, and the requests on the wire (none, for a refused body).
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
const send = (args: string[], stdin?: string): Promise<Run> =>
  sb.run(["bus", "send", ...args], { env: login(), timeoutMs: BOOT_MS, ...(stdin === undefined ? {} : { stdin }) });

beforeEach(() => {
  sb = sandbox("eris-bus-send-");
  seen = [];
  answer = () => Response.json({ c_seq: 42, delivered: 2 });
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

describe("eris bus send", () => {
  // admits: integration: the route, bearer and the message as the hub decodes it are only visible from
  // the gateway's side; defaults (agent.nudge, queue, reply_to null) and the caller's --id must arrive
  // as such, and the answer prints as c_seq<TAB>delivered.
  it("posts /v1/bus/publish with the bearer, the id and the message, and prints c_seq and delivered", async () => {
    const r = await send(["--to", "session:ses_a", "--id", "pub-1", "wake up"]);
    expect([r.status, r.stdout]).toEqual([0, "42\t2\n"]);
    expect(seen).toEqual([
      {
        method: "POST",
        path: "/v1/bus/publish",
        authorization: `Bearer ${token}`,
        body: { id: "pub-1", message: { channel: "bus-channel@1", kind: "agent.nudge", to: "session:ses_a", delivery: "queue", body: "wake up", reply_to: null } },
      },
    ]);
  });

  // admits: integration: a body piped on stdin (the path agents use for multi-line text) must be the
  // message body, and duck.context must default to context delivery or the hub refuses it.
  it("reads the body from stdin and defaults duck.context to context delivery", async () => {
    const r = await send(["--to", "issue:ABC-5031", "--kind", "duck.context", "--reply-to", "tok-1"], "line one\nline two");
    expect(r.status).toBe(0);
    const body = seen[0]?.body as { id: string; message: unknown };
    expect(body.message).toEqual({ channel: "bus-channel@1", kind: "duck.context", to: "issue:ABC-5031", delivery: "context", body: "line one\nline two", reply_to: "tok-1" });
    expect(body.id).toMatch(/^[0-9a-f-]{36}$/);
  });

  // admits: integration: --output json is the machine surface; it must carry the id a retry dedupes on.
  it("prints one JSON object under --output json", async () => {
    const r = await send(["--to", "agent:scout", "--id", "pub-2", "--output", "json", "hi"]);
    expect(r.status).toBe(0);
    expect(JSON.parse(r.stdout)).toEqual({ id: "pub-2", c_seq: 42, delivered: 2 });
  });

  // admits: integration: a duplicate id or no live recipient answers delivered 0; that is not a failure
  // (exit 0) but the sender must be told on stderr, or a nudge that reached nobody looks delivered.
  it("warns on stderr and exits 0 when nothing took the message", async () => {
    answer = () => Response.json({ c_seq: 0, delivered: 0 });
    const r = await send(["--to", "session:ses_a", "hi"]);
    expect([r.status, r.stdout]).toEqual([0, "0\t0\n"]);
    expect(r.stderr).toContain("WARN");
  });

  // admits: integration: a body carrying a credential must never leave the machine: the
  // gateway must see no request at all, and the refusal names the prefix, never the body.
  it.each([["ghp_", "x".repeat(36)], ["mnd_", `01JZ8K3M4N5P6Q7R8S9T0V1W2Z_${"x".repeat(43)}`], ["mct_", "x".repeat(43)]])("refuses a body holding a %s credential with exit 2 and sends nothing", async (prefix, tail) => {
    const secret = `${prefix}${tail}`;
    const r = await send(["--to", "session:ses_a", `here: ${secret}`]);
    expect([r.status, slugOf(r), r.stdout]).toEqual([2, "bus-send-secret", ""]);
    expect(seen).toEqual([]);
    expect(r.stderr).toContain(prefix);
    expect(r.stderr).not.toContain(secret);
  });

  // admits: integration: a message the bus-channel@1 grammar refuses must stop before any request (and
  // before the login is read), with exit 2.
  it.each([
    ["no --to", ["hi"]],
    ["a webhook subject", ["--to", "gh:pr:a/b#1", "hi"]],
    ["an unknown kind", ["--to", "session:s1", "--kind", "agent.poke", "hi"]],
    ["duck.context as a queue delivery", ["--to", "session:s1", "--kind", "duck.context", "--delivery", "queue", "hi"]],
    ["a body over 2048 bytes", ["--to", "session:s1", "x".repeat(2049)]],
    ["a control character", ["--to", "session:s1", "bell\u0007"]],
    ["a malformed --id", ["--to", "session:s1", "--id", "has space", "hi"]],
  ])("refuses %s with exit 2 bus-send-invalid before any request", async (_label, argv) => {
    const r = await send(argv);
    expect([r.status, slugOf(r), r.stdout]).toEqual([2, "bus-send-invalid", ""]);
    expect(seen).toEqual([]);
  });

  // admits: integration: each gateway answer is a different fix and exit class for the caller
  // (anything but a 200 is non-zero); the answer is runtime data from the other side of the wire.
  it.each([
    [400, "secret_in_payload", 2, "bus-send-invalid"],
    [413, "payload_too_large", 2, "bus-send-invalid"],
    [401, "invalid_token", 3, "eris-login-required"],
    [403, "wake_forbidden", 3, "bus-send-forbidden"],
    [404, "feature_disabled", 3, "bus-channels-disabled"],
    [503, "unavailable", 1, "bus-hub-unreachable"],
  ])("maps HTTP %i (%s) to exit %i %s with an empty stdout", async (status, code, exit, slug) => {
    answer = () => problem(status, code);
    const r = await send(["--to", "session:ses_a", "hi"]);
    expect([r.status, slugOf(r), r.stdout]).toEqual([exit, slug, ""]);
  });

  // admits: integration: the publish rate dial trips as a 429; the caller must get exit 1 and the wait
  // the hub named, so a loop backs off instead of hammering.
  it("maps a 429 to exit 1 bus-send-rate-limited with the wait", async () => {
    answer = () => problem(429, "rate_limited", { "retry-after": "7" });
    const r = await send(["--to", "session:ses_a", "hi"]);
    expect([r.status, slugOf(r), r.stdout]).toEqual([1, "bus-send-rate-limited", ""]);
    expect(r.stderr).toContain("7s");
  });

  // admits: integration: a 200 whose body is not a publish result must not print a made-up c_seq.
  it("fails bus-hub-unreachable on a reply that is not a publish result", async () => {
    answer = () => Response.json({ c_seq: -1 });
    const r = await send(["--to", "session:ses_a", "hi"]);
    expect([r.status, slugOf(r), r.stdout]).toEqual([1, "bus-hub-unreachable", ""]);
  });

  // admits: boundary-io: the activity window must reach the hub as active_within_seconds in the publish body, or a nudge meant for active TPMs wakes every stale session; the body is only visible from the gateway's side
  it("sends --active-within 2h as active_within_seconds 7200", async () => {
    const r = await send(["--to", "agent:tpm", "--active-within", "2h", "--id", "pub-3", "hi"]);
    expect(r.status).toBe(0);
    expect(seen.map((s) => (s.body as { active_within_seconds?: number }).active_within_seconds)).toEqual([7200]);
  });

  // admits: boundary-io: a window off the <n>s|m|h grammar, or past the hub's 7-day cap, must stop before any request with exit 2, never publish unwindowed
  it.each([["2d"], ["0h"], ["169h"], ["soon"]])("refuses --active-within %s with exit 2 before any request", async (window) => {
    const r = await send(["--to", "agent:tpm", "--active-within", window, "hi"]);
    expect([r.status, slugOf(r), r.stdout]).toEqual([2, "bus-send-invalid", ""]);
    expect(seen).toEqual([]);
  });

  // admits: integration: a missing login must stop before any request leaves the machine.
  it("fails eris-login-required with no login and sends nothing", async () => {
    const r = await sb.run(["bus", "send", "--to", "session:s1", "hi"], { env: { ERIS_YAKS_URL: `http://127.0.0.1:${gw.port}` }, timeoutMs: BOOT_MS });
    expect([r.status, slugOf(r), r.stdout]).toEqual([3, "eris-login-required", ""]);
    expect(seen).toEqual([]);
  });
});
