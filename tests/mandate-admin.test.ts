/**
 * When `eris mandate status | tree | signers | break-glass | requests | passkeys` breaks its wire
 * contract, sends a body where the route takes none, accepts a bad argument before network, drops
 * a refusal slug, leaks `jws` or a bearer-shaped reply, or renders an inconsistent tree.
 * Observed through the real CLI entrypoint (including the compiled binary under `ERIS_BIN`) against
 * the loopback gateway (`tests/helpers/mandate-gateway.ts`).
 */

import { afterEach, beforeEach, describe, expect, it, setDefaultTimeout } from "bun:test";
import { parseMandateHandle, type MandatePrincipal, type MandateScope } from "../plugins/mandate/wire";
import { expectStatus, expectStdoutEmpty, expectStdoutJson, sandbox, type Sandbox } from "./helpers/blackbox";
import { makeMandateFake, type MandateFake } from "./helpers/mandate-fake";
import { mandateGatewayAnswer, mandateGatewayState, type MandateGatewayState } from "./helpers/mandate-gateway";
import { startRegistry, type Registry } from "./helpers/loopback";

setDefaultTimeout(60_000);

const ORG = "01JZ8K3M4N5P6Q7R8S9T0V1W2Z";
const T0 = 1_794_400_000;
const SESSION = "session:ses_admin";
const SCOPE = "sr:us:mandate:surface:widen?surface=auth&work_ref=linear:ABC-1" as MandateScope;

let sb: Sandbox;
let reg: Registry;
let fake: MandateFake;
let state: MandateGatewayState;

beforeEach(async () => {
  sb = sandbox("eris-mandate-admin-");
  fake = makeMandateFake({ orgId: ORG, now: () => T0 });
  state = mandateGatewayState(ORG, fake);
  reg = await startRegistry(mandateGatewayAnswer(state));
});

afterEach(async () => {
  await reg.close();
  sb.cleanup();
});

const run = (args: string[], env: Record<string, string> = {}) =>
  sb.run(["mandate", ...args], { env: { ERIS_YAKS_TOKEN: state.token, ERIS_YAKS_URL: reg.url, ...env } });

describe("eris mandate status", () => {
  it("renders org status, caller capabilities, keys and break-glass in text and JSON, ignoring ERIS_MANDATE", async () => {
    /** When status drops fields, sends ambient ERIS_MANDATE, or omits break-glass/keys details. */
    const root = fake.mintRoot({ exp: T0 + 3_600, max_depth: 1, max_uses: 2, scopes: [SCOPE] });
    state.breakGlass = {
      id: "bg_01JZ8K3M4N5P6Q7R8S9T0V1W29",
      status: "pending",
      initiated_at: "2026-12-25T10:00:00.000Z",
      completes_at: "2026-12-27T10:00:00.000Z",
      notified_at: "2026-12-25T10:01:00.000Z",
      vetoed_at: null,
      vetoed_by: null,
      completed_at: null,
      target_member_ids: [state.memberId],
    };

    const text = await run(["status"], { ERIS_MANDATE: root.handle });
    expectStatus(text, 0);
    expect(text.stdout).toContain("has_owner\tyes\n");
    expect(text.stdout).toContain(`member_id\t${state.memberId}\n`);
    expect(text.stdout).toContain("key\tcred_owner_primary\t2026-12-01T00:00:00.000Z\n");
    expect(text.stdout).toContain("break_glass\tbg_01JZ8K3M4N5P6Q7R8S9T0V1W29\tpending\t2026-12-25T10:00:00.000Z\t2026-12-27T10:00:00.000Z\n");
    expect(text.stdout + text.stderr).not.toContain(parseMandateHandle(root.handle)!.secret);
    expect(reg.requests.map((q) => [q.method, q.path, q.body])).toEqual([["GET", "/v1/mandates/status", ""]]);

    const js = await run(["status", "--output", "json"]);
    expectStatus(js, 0);
    const out = expectStdoutJson(js) as { has_owner: boolean; break_glass: { id: string }; me: { member_id: string; passkeys: number } };
    expect(out.has_owner).toBe(true);
    expect(out.break_glass.id).toBe("bg_01JZ8K3M4N5P6Q7R8S9T0V1W29");
    expect(out.me.member_id).toBe(state.memberId);
    expect(out.me.passkeys).toBe(2);
  });

  it("refuses a 200 status reply carrying a bearer-shaped value and maps service-token 403 signer_required", async () => {
    /** When a hostile status reply echoes a bearer or a service token's 403 is misclassified. */
    state.tamper = "status-bearer";
    const tampered = await run(["status"]);
    expectStatus(tampered, 3);
    expectStdoutEmpty(tampered);
    expect(tampered.stderr).toContain("slug: mandate-contract-mismatch");
    expect(tampered.stdout + tampered.stderr).not.toContain("A".repeat(43));

    state.tamper = null;
    state.callerKind = "agent";
    const forbidden = await run(["status"]);
    expectStatus(forbidden, 3);
    expectStdoutEmpty(forbidden);
    expect(forbidden.stderr).toContain("slug: mandate-store-forbidden");
  });
});

describe("eris mandate tree", () => {
  it("renders a parent-to-child delegation tree in text and strips jws in JSON", async () => {
    /** When tree drops descendants, prints jws, or omits connectors between root and child. */
    const root = fake.mintRoot({ exp: T0 + 86_400, max_depth: 2, max_uses: 5, scopes: [SCOPE] });
    const principal: MandatePrincipal = { _tag: "member", member_id: state.memberId as never };
    const childA = fake.mintChild(root.handle, SESSION, { exp: T0 + 3_600, max_depth: 1, max_uses: 2, scopes: [SCOPE] }, principal);
    if (childA._tag !== "minted") throw new Error("expected minted childA");
    const childB = fake.mintChild(root.handle, SESSION, { exp: T0 + 3_600, max_depth: 0, max_uses: 1, scopes: [SCOPE] }, principal);
    if (childB._tag !== "minted") throw new Error("expected minted childB");
    const grand = fake.mintChild(childA.handle, SESSION, { exp: T0 + 1_800, max_depth: 0, max_uses: 1, scopes: [SCOPE] }, principal);
    if (grand._tag !== "minted") throw new Error("expected minted grandchild");

    const text = await run(["tree"]);
    expectStatus(text, 0);
    const lines = text.stdout.trimEnd().split("\n");
    expect(lines).toHaveLength(4);
    expect(lines[0]!.startsWith(`${root.mandate_id}\t`)).toBe(true);
    expect(lines[1]!.startsWith(`├─ ${childA.mandate_id}\t`)).toBe(true);
    expect(lines[2]!.startsWith(`│  └─ ${grand.mandate_id}\t`)).toBe(true);
    expect(lines[3]!.startsWith(`└─ ${childB.mandate_id}\t`)).toBe(true);

    const js = await run(["tree", "--output", "json"]);
    expectStatus(js, 0);
    const out = expectStdoutJson(js) as { visibility: string; nodes: unknown[] };
    expect(out.visibility).toBe("org");
    expect(out.nodes).toHaveLength(4);
    expect(js.stdout).not.toContain("jws");
  });

  it("renders empty output for an empty tree and passes --session for service tokens", async () => {
    /** When an empty tree prints bogus lines or --session is not forwarded. */
    const empty = await run(["tree"]);
    expectStatus(empty, 0);
    expect(empty.stdout).toBe("");

    state.callerKind = "agent";
    const root = fake.mintRoot({ exp: T0 + 86_400, max_depth: 1, max_uses: 3, scopes: [SCOPE] });
    fake.use(root.handle, SESSION, SCOPE);
    const held = await run(["tree", "--session", SESSION]);
    expectStatus(held, 0);
    expect(held.stdout.startsWith(`${root.mandate_id}\t`)).toBe(true);
    expect(reg.requests.at(-1)?.path).toBe(`/v1/mandates?session=${encodeURIComponent(SESSION)}`);
  });
});

describe("eris mandate signers", () => {
  it("lists signer grants and revokes one with no request body", async () => {
    /** When signers list drops fields or signers revoke sends a body or misformats output. */
    const listed = await run(["signers", "list"]);
    expectStatus(listed, 0);
    const lines = listed.stdout.trimEnd().split("\n");
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain("sg_01JZ8K3M4N5P6Q7R8S9T0V1W21\towner\tactive\tyes\t");
    expect(lines[1]).toContain("sg_01JZ8K3M4N5P6Q7R8S9T0V1W22\tadmin\tactive\tyes\t");

    const listedJson = await run(["signers", "list", "--output", "json"]);
    expectStatus(listedJson, 0);
    expect((expectStdoutJson(listedJson) as { grants: unknown[] }).grants).toHaveLength(2);

    const revoked = await run(["signers", "revoke", "sg_01JZ8K3M4N5P6Q7R8S9T0V1W22"]);
    expectStatus(revoked, 0);
    expect(revoked.stdout).toBe("sg_01JZ8K3M4N5P6Q7R8S9T0V1W22\trevoked\t2\n");
    expect(revoked.stderr).toContain("revoked (2 mandates ended)");
    const revokeReq = reg.requests.at(-1)!;
    expect([revokeReq.method, revokeReq.path, revokeReq.body]).toEqual([
      "POST",
      "/v1/mandates/signers/sg_01JZ8K3M4N5P6Q7R8S9T0V1W22/revoke",
      "",
    ]);
  });

  it("maps signer_grant_not_found (404), last_owner_passkey (409), bearer-echo, and invalid ids before network", async () => {
    /** When signer revoke misclassifies refusals or sends a request for a missing/bearer id. */
    const notFound = await run(["signers", "revoke", "sg_missing"]);
    expectStatus(notFound, 3);
    expectStdoutEmpty(notFound);
    expect(notFound.stderr).toContain("slug: mandate-signer-grant-not-found");

    const lastOwner = await run(["signers", "revoke", "sg_01JZ8K3M4N5P6Q7R8S9T0V1W21", "--output", "json"]);
    expectStatus(lastOwner, 3);
    expect(expectStdoutJson(lastOwner)).toMatchObject({ error: { slug: "mandate-last-owner-passkey" } });

    state.tamper = "signers-bearer";
    const tampered = await run(["signers", "list"]);
    expectStatus(tampered, 3);
    expect(tampered.stderr).toContain("slug: mandate-contract-mismatch");
    expect(tampered.stdout + tampered.stderr).not.toContain("A".repeat(43));

    const before = reg.requests.length;
    const badBearer = await run(["signers", "revoke", `mnd_${ORG}_${"B".repeat(43)}`]);
    expect([badBearer.status, badBearer.stdout]).toEqual([2, ""]);
    expect(badBearer.stderr).toContain("slug: mandate-usage");
    expect(badBearer.stderr).not.toContain("B".repeat(43));
    expect(reg.requests.length).toBe(before);
  });
});

describe("eris mandate break-glass veto", () => {
  it("vetoes a pending break-glass with no body and maps all refusals", async () => {
    /** When break-glass veto sends a body, misformats output, or drops any of its 4 refusal codes. */
    state.breakGlass = {
      id: "bg_01JZ8K3M4N5P6Q7R8S9T0V1W29",
      status: "pending",
      initiated_at: "2026-12-25T10:00:00.000Z",
      completes_at: "2026-12-27T10:00:00.000Z",
      notified_at: null,
      vetoed_at: null,
      vetoed_by: null,
      completed_at: null,
      target_member_ids: [state.memberId],
    };

    const okRes = await run(["break-glass", "veto", "bg_01JZ8K3M4N5P6Q7R8S9T0V1W29"]);
    expectStatus(okRes, 0);
    expect(okRes.stdout).toBe("bg_01JZ8K3M4N5P6Q7R8S9T0V1W29\tvetoed\t2026-12-26T01:00:00.000Z\n");
    const req = reg.requests.at(-1)!;
    expect([req.method, req.path, req.body]).toEqual(["POST", "/v1/mandates/break-glass/bg_01JZ8K3M4N5P6Q7R8S9T0V1W29/veto", ""]);

    // Second veto on the same id is no longer pending (409 break_glass_not_pending).
    const notPending = await run(["break-glass", "veto", "bg_01JZ8K3M4N5P6Q7R8S9T0V1W29"]);
    expectStatus(notPending, 3);
    expect(notPending.stderr).toContain("slug: mandate-break-glass-not-pending");

    const notFound = await run(["break-glass", "veto", "bg_missing"]);
    expectStatus(notFound, 3);
    expect(notFound.stderr).toContain("slug: mandate-break-glass-not-found");

    state.memberInactive = true;
    const inactive = await run(["break-glass", "veto", "bg_01JZ8K3M4N5P6Q7R8S9T0V1W29"]);
    expectStatus(inactive, 3);
    expect(inactive.stderr).toContain("slug: mandate-member-inactive");
  });
});

describe("eris mandate requests", () => {
  it("lists requests and rejects a pending request with no body, mapping conflict and inactive refusals", async () => {
    /** When requests list/reject drops fields, sends a body on reject, or misclassifies conflict codes. */
    const created = fake.createRequest({ exp: T0 + 3_600, max_depth: 0, max_uses: 1, scopes: [SCOPE] });

    const listed = await run(["requests", "list"]);
    expectStatus(listed, 0);
    expect(listed.stdout).toContain(`${created.request_id}\tpending\t`);
    expect(listed.stdout).toContain(`\t${SCOPE}\n`);

    const listedJson = await run(["requests", "list", "--output", "json"]);
    expectStatus(listedJson, 0);
    expect((expectStdoutJson(listedJson) as { requests: Array<{ request_id: string }> }).requests[0]!.request_id).toBe(created.request_id);

    const rejected = await run(["requests", "reject", created.request_id, "--output", "json"]);
    expectStatus(rejected, 0);
    expect(expectStdoutJson(rejected)).toEqual({ _tag: "rejected", request_id: created.request_id });
    const rejectReq = reg.requests.at(-1)!;
    expect([rejectReq.method, rejectReq.path, rejectReq.body]).toEqual([
      "POST",
      `/v1/mandates/requests/${created.request_id}/reject`,
      "",
    ]);

    // Rejecting again hits 409 request_rejected.
    const again = await run(["requests", "reject", created.request_id]);
    expectStatus(again, 3);
    expect(again.stderr).toContain("slug: mandate-request-rejected");

    // Signed request hits 409 already_signed.
    const signedReq = fake.createRequest({ exp: T0 + 3_600, max_depth: 0, max_uses: 1, scopes: [SCOPE] });
    fake.signNext();
    const alreadySigned = await run(["requests", "reject", signedReq.request_id]);
    expectStatus(alreadySigned, 3);
    expect(alreadySigned.stderr).toContain("slug: mandate-already-signed");

    // Invalid (non-ULID) request_id fails before network.
    const before = reg.requests.length;
    const badId = await run(["requests", "reject", "not-a-ulid"]);
    expect([badId.status, badId.stdout]).toEqual([2, ""]);
    expect(badId.stderr).toContain("slug: mandate-usage");
    expect(reg.requests.length).toBe(before);
  });
});

describe("eris mandate passkeys remove", () => {
  it("removes a passkey by credential_id and maps passkey_not_found, last_owner_passkey, and member_inactive", async () => {
    /** When passkeys remove sends the wrong body shape or drops any of its refusal slugs. */
    const removed = await run(["passkeys", "remove", "cred_backup_yubikey"]);
    expectStatus(removed, 0);
    expect(removed.stdout).toBe("cred_backup_yubikey\tremoved\n");
    const req = reg.requests.at(-1)!;
    expect([req.method, req.path, JSON.parse(req.body)]).toEqual([
      "POST",
      "/v1/mandates/passkeys/remove",
      { credential_id: "cred_backup_yubikey" },
    ]);

    // Removing again -> 404 passkey_not_found.
    const notFound = await run(["passkeys", "remove", "cred_backup_yubikey"]);
    expectStatus(notFound, 3);
    expect(notFound.stderr).toContain("slug: mandate-passkey-not-found");

    // Removing last owner passkey -> 409 last_owner_passkey.
    const lastOwner = await run(["passkeys", "remove", "cred_owner_primary", "--output", "json"]);
    expectStatus(lastOwner, 3);
    expect(expectStdoutJson(lastOwner)).toMatchObject({ error: { slug: "mandate-last-owner-passkey" } });

    state.memberInactive = true;
    const inactive = await run(["passkeys", "remove", "cred_owner_primary"]);
    expectStatus(inactive, 3);
    expect(inactive.stderr).toContain("slug: mandate-member-inactive");

    // Bearer-shaped credential_id refused locally before network.
    const before = reg.requests.length;
    const bad = await run(["passkeys", "remove", `mnd_${ORG}_${"C".repeat(43)}`]);
    expect([bad.status, bad.stdout]).toEqual([2, ""]);
    expect(bad.stderr).toContain("slug: mandate-usage");
    expect(bad.stderr).not.toContain("C".repeat(43));
    expect(reg.requests.length).toBe(before);
  });
});
