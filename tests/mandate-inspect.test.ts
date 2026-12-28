/**
 * When `eris mandate inspect` reads the wrong mandate, spends a use, or prints a handle: an id and a
 * handle both honoured, an ambient `ERIS_MANDATE` presented for an id read, a service reply echoing the
 * handle passed through. Observed through the real entrypoint against the loopback service
 * (`tests/helpers/mandate-gateway.ts`), whose recorded requests show what left the machine.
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
const SESSION = "session:ses_inspect";
const SCOPE = "sr:us:mandate:surface:widen?surface=auth&work_ref=linear:ABC-1" as MandateScope;

let sb: Sandbox;
let reg: Registry;
let fake: MandateFake;
let state: MandateGatewayState;
let root: { mandate_id: string; handle: string };

beforeEach(async () => {
  sb = sandbox("eris-mandate-inspect-");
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

const inspect = (args: string[], env: Record<string, string> = {}) => sb.run(["mandate", "inspect", ...args], { env: { ERIS_YAKS_TOKEN: state.token, ERIS_YAKS_URL: reg.url, ...env } });

describe("eris mandate inspect", () => {
  it("reads a mandate by id without sending the ambient handle, and spends nothing", async () => {
    /** When an id read presents the handle in the environment, spends a use, or drops a field a caller reads. */
    const text = await inspect([root.mandate_id], { ERIS_MANDATE: root.handle });
    expectStatus(text, 0);
    const rows = text.stdout.trimEnd().split("\n").map((l) => l.split("\t"));
    expect(Object.fromEntries(rows.map(([k, v]) => [k, v]))).toMatchObject({ id: root.mandate_id, root: root.mandate_id, parent: "-", revoked: "no", uses: "1/3", max_depth: "1", holder_session: SESSION, scope: SCOPE });
    expect(rows.filter(([k]) => k === "use")).toHaveLength(1);
    expect(reg.requests.map((r) => [r.method, r.path, r.body])).toEqual([["GET", `/v1/mandates/${root.mandate_id}`, ""]]);
    expect(fake.node(root.mandate_id)?.uses_spent).toBe(1);

    fake.revoke(root.mandate_id);
    const json = await inspect([root.mandate_id, "--output", "json"]);
    expectStatus(json, 0);
    expect(expectStdoutJson(json)).toMatchObject({ revoked: true, uses_spent: 1, claims: { id: root.mandate_id } });
  });

  it("reads the mandate a handle holds, sending the handle only in the body and printing it nowhere", async () => {
    /** When a handle travels in a URL, or reaches stdout or stderr. */
    const r = await inspect([], { ERIS_MANDATE: root.handle, CLAUDE_CODE_SESSION_ID: "ses_inspect" });
    expectStatus(r, 0);
    expect(r.stdout).toContain(`id\t${root.mandate_id}\n`);
    expect(r.stdout + r.stderr).not.toContain(parseMandateHandle(root.handle)!.secret);
    expect(reg.requests.map((q) => [q.method, q.path])).toEqual([["POST", "/v1/mandates/leaf"]]);
    expect(JSON.parse(reg.requests[0]!.body)).toEqual({ handle: root.handle, session: SESSION });
  });

  it("refuses a 200 that echoes the handle's secret, printing none of it", async () => {
    /** When a schema-valid reply carrying the presented secret is printed. */
    state.tamper = "leaf-claims";
    for (const format of [[], ["--output", "json"]]) {
      const r = await inspect(["--mandate", root.handle, "--session", SESSION, ...format]);
      expectStatus(r, 3);
      if (format.length === 0) expectStdoutEmpty(r);
      else expect(expectStdoutJson(r)).toMatchObject({ error: { slug: "mandate-contract-mismatch" } });
      expect(r.stderr).toContain("slug: mandate-contract-mismatch");
      expect(r.stdout + r.stderr).not.toContain(parseMandateHandle(root.handle)!.secret);
    }
  });

  it("a service token sees a mandate only through its own session", async () => {
    /** When a service token reads a mandate its session does not hold, or cannot read the one it does. */
    state.callerKind = "agent";
    const without = await inspect([root.mandate_id]);
    expectStatus(without, 3);
    expectStdoutEmpty(without);
    expect(without.stderr).toContain("slug: mandate-unknown-mandate");
    const held = await inspect([root.mandate_id, "--session", SESSION]);
    expectStatus(held, 0);
  });

  it("refuses an ambiguous, malformed or missing mandate before any request", async () => {
    /** When a refusal exits 0, or a request leaves for arguments that name no one mandate. */
    const cases: Array<[string[], number, string]> = [
      [[root.mandate_id, "--mandate", root.handle], 2, "mandate-usage"],
      [["not-an-id"], 2, "mandate-usage"],
      [[], 3, "mandate-handle-missing"],
      [["--mandate", root.handle], 3, "mandate-session-required"],
    ];
    for (const [args, rc, slug] of cases) {
      const r = await inspect(args);
      expect([args.length, r.status, r.stdout]).toEqual([args.length, rc, ""]);
      expect(r.stderr).toContain(`slug: ${slug}`);
      expect(r.stderr).not.toContain(root.handle);
    }
    expect(reg.requests).toEqual([]);
  });
});
