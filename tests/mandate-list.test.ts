/**
 * When `eris mandate list` prints a field a caller must not see (`jws`), presents a handle, hides a node
 * the login may read, or prints a reply that carries a bearer. Observed through the real entrypoint
 * against the loopback service (`tests/helpers/mandate-gateway.ts`), whose recorded requests show what
 * left the machine.
 */

import { afterEach, beforeEach, describe, expect, it, setDefaultTimeout } from "bun:test";
import { parseMandateHandle, type MandateScope } from "../plugins/mandate/wire";
import { expectStatus, expectStdoutEmpty, expectStdoutJson, sandbox, type Sandbox } from "./helpers/blackbox";
import { makeMandateFake, type MandateFake } from "./helpers/mandate-fake";
import { mandateGatewayAnswer, mandateGatewayState, type MandateGatewayState } from "./helpers/mandate-gateway";
import { startRegistry, type Registry } from "./helpers/loopback";

setDefaultTimeout(60_000);

const ORG = "01JZ8K3M4N5P6Q7R8S9T0V1W2Z";
const T0 = 1_794_400_000;
const SESSION = "session:ses_list";
const SCOPE = "sr:us:mandate:surface:widen?surface=auth&work_ref=linear:ABC-1" as MandateScope;

let sb: Sandbox;
let reg: Registry;
let fake: MandateFake;
let state: MandateGatewayState;
let root: { mandate_id: string; handle: string };

beforeEach(async () => {
  sb = sandbox("eris-mandate-list-");
  fake = makeMandateFake({ orgId: ORG, now: () => T0 });
  state = mandateGatewayState(ORG, fake);
  reg = await startRegistry(mandateGatewayAnswer(state));
  root = fake.mintRoot({ exp: T0 + 86_400, max_depth: 1, max_uses: 3, scopes: [SCOPE] });
  fake.use(root.handle, SESSION, SCOPE);
});
afterEach(async () => {
  await reg.close();
  sb.cleanup();
});

const list = (args: string[], env: Record<string, string> = {}) => sb.run(["mandate", "list", ...args], { env: { ERIS_YAKS_TOKEN: state.token, ERIS_YAKS_URL: reg.url, ...env } });

describe("eris mandate list", () => {
  it("prints one tab-separated line per mandate and presents only the login, never the ambient handle", async () => {
    /** When the list sends ERIS_MANDATE, drops a node, or prints a different column order than --help documents. */
    const r = await list([], { ERIS_MANDATE: root.handle });
    expectStatus(r, 0);
    expect(r.stdout).toBe(`${root.mandate_id}\tno\t${new Date((T0 + 86_400) * 1000).toISOString()}\t1/3\t1\t${SCOPE}\n`);
    expect(reg.requests.map((q) => [q.method, q.path, q.body])).toEqual([["GET", "/v1/mandates", ""]]);
    expect(r.stdout + r.stderr).not.toContain(parseMandateHandle(root.handle)!.secret);
  });

  it("--output json prints the service record without jws", async () => {
    /** When the signed attestation (jws) of every node reaches stdout, or a field a caller reads is dropped. */
    fake.revoke(root.mandate_id);
    const r = await list(["--output", "json"]);
    expectStatus(r, 0);
    const out = expectStdoutJson(r) as { visibility: string; nodes: Array<Record<string, unknown>>; uses: Array<Record<string, unknown>> };
    expect(out.visibility).toBe("org");
    expect(out.nodes).toHaveLength(1);
    expect(Object.keys(out.nodes[0]!).sort()).toEqual(["claims", "created_at", "digest", "id", "parent_id", "revoked", "revoked_at", "root_id", "signer_grant_id", "uses_spent"]);
    expect(out.nodes[0]).toMatchObject({ id: root.mandate_id, parent_id: null, revoked: true, uses_spent: 1 });
    expect(out.uses).toHaveLength(1);
    expect(Object.keys(out.uses[0]!).sort()).toEqual(["mandate_id", "scope", "use_id", "used_at", "widened_by"]);
    expect(r.stdout).not.toContain("jws");
  });

  it("sends --session, so a service token lists only the mandates its session holds", async () => {
    /** When a service token lists mandates of another session, or --session is not sent. */
    state.callerKind = "agent";
    const none = await list([]);
    expectStatus(none, 0);
    expect(none.stdout).toBe("");
    const held = await list(["--session", SESSION]);
    expectStatus(held, 0);
    expect(held.stdout.startsWith(`${root.mandate_id}\t`)).toBe(true);
    expect(reg.requests.map((q) => q.path)).toEqual(["/v1/mandates", `/v1/mandates?session=${encodeURIComponent(SESSION)}`]);
  });

  it("refuses a 200 that carries a mandate bearer, printing none of it", async () => {
    /** When a schema-valid reply holding a handle-shaped value is printed. */
    state.tamper = "list-use-bearer";
    for (const format of [[], ["--output", "json"]]) {
      const r = await list(format);
      expectStatus(r, 3);
      if (format.length === 0) expectStdoutEmpty(r);
      else expect(expectStdoutJson(r)).toMatchObject({ error: { slug: "mandate-contract-mismatch" } });
      expect(r.stderr).toContain("slug: mandate-contract-mismatch");
      expect(r.stdout + r.stderr).not.toContain("A".repeat(43));
    }
  });

  it("refuses an argument it does not take before any request", async () => {
    /** When a stray id or --mandate is accepted and a request leaves, or a refusal exits 0. */
    for (const args of [[root.mandate_id], ["--mandate", root.handle]]) {
      const r = await list(args);
      expect([r.status, r.stdout]).toEqual([2, ""]);
      expect(r.stderr).toContain("slug: mandate-usage");
      expect(r.stderr).not.toContain(root.handle);
    }
    expect(reg.requests).toEqual([]);
  });
});
