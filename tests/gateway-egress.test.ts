/**
 * When a hosted-service verb lets a credential or a request body go somewhere it was not meant for: a
 * redirect followed to another origin, or a capability in the environment of a process that serves other
 * sessions. Observed at a second loopback origin, and in the environment a child program records.
 */

import { afterEach, beforeEach, describe, expect, it, setDefaultTimeout } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { withoutBearers, withoutCapabilities } from "../src/cli/gateway";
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
});
