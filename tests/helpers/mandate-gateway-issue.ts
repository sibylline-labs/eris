/**
 * Every route of the loopback mandate gateway (`mandate-gateway.ts`) but `/use`:
 *
 *   POST /v1/mandates/requests            { terms }
 *   GET  /v1/mandates/requests/:id/claim  header mandate-claim-token
 *   GET  /v1/mandates/status              { has_owner, me } for a user token; 403 signer_required for a service token
 *   POST /v1/mandates/children            { parent, session, child }
 *   POST /v1/mandates/:id/revoke          { handle?, session? }
 *   GET  /v1/mandates/:id?session=        a service token reads only the mandates its session holds
 *   POST /v1/mandates/leaf                { handle, session }
 *
 * Signing a request is a person's job, so a test signs through `fake.signNext` directly.
 */

import { parseMandateHandle, type MandatePrincipal, type MandateRequestContext } from "../../plugins/mandate/wire";
import type { Answer, Recorded } from "./loopback";
import type { FakeNode, Terms } from "./mandate-fake";
import { REFUSAL_STATUS, type MandateGatewayState } from "./mandate-gateway";

const REQUEST_STATUS = { unknown_request: 404, request_expired: 409, already_claimed: 409 } as const;

const problem = (status: number, code: string, headers?: Record<string, string>): Answer => ({
  status,
  body: JSON.stringify({ type: `urn:hera:error:${code}`, title: code, status, code }),
  headers: { "content-type": "application/problem+json", ...(headers ?? {}) },
});
const json = (value: unknown): Answer => ({ status: 200, body: JSON.stringify(value), headers: { "cache-control": "no-store" } });

/** The submitted bearer, so a hostile server can reflect it: the claim header, or the parent / holder handle in the body. */
function submittedBearer(r: Recorded, body: Record<string, unknown>): string | undefined {
  const header = r.headers?.["mandate-claim-token"];
  if (header !== undefined) return header;
  const handle = body.parent ?? body.handle;
  return typeof handle === "string" ? handle : undefined;
}

export async function issueRoutes(state: MandateGatewayState, r: Recorded, path: string): Promise<Answer> {
  if (r.authorization !== `Bearer ${state.token}`) return problem(401, "invalid_token");
  if (state.rateLimited) return problem(429, "rate_limited", { "retry-after": "30" });
  if (state.fail !== null) return problem(state.fail.status, state.fail.code);
  if (state.mandate === undefined) return problem(503, "mandate_unavailable");
  const fake = state.mandate;

  let body: Record<string, unknown> = {};
  if (r.method === "POST") {
    try {
      body = JSON.parse(r.body) as Record<string, unknown>;
    } catch {
      return problem(400, "invalid_request");
    }
  }
  if (state.echoBearerInIssueError) {
    const bearer = submittedBearer(r, body);
    if (bearer !== undefined) return problem(403, bearer);
  }

  if (path === "/v1/mandates/status" && r.method === "GET") {
    if (state.callerKind === "agent") return problem(403, "signer_required");
    return json({ has_owner: true, me: { member_id: state.memberId, owner: false, passkeys: 0 } });
  }

  if (path === "/v1/mandates/requests" && r.method === "POST") {
    try {
      const created = fake.createRequest(body.terms as Terms, {
        ...(typeof body.ttl_seconds === "number" ? { ttl_seconds: body.ttl_seconds } : {}),
        ...(body.context !== undefined ? { context: body.context as MandateRequestContext } : {}),
      });
      if (state.tamper === "request-sign-url") {
        return json({ ...created, sign_url: `https://dash.example/mandate/requests/${created.claim_token.slice("mct_".length)}` });
      }
      return json(created);
    } catch {
      return problem(400, "invalid_request");
    }
  }

  const claim = /^\/v1\/mandates\/requests\/([^/]+)\/claim$/.exec(path);
  if (claim !== null && r.method === "GET") {
    const token = r.headers?.["mandate-claim-token"];
    state.claims.push({ requestId: claim[1]!, viaHeader: token !== undefined, viaQuery: r.path.includes("?") });
    if (state.failClaim !== null) return problem(state.failClaim.status, state.failClaim.code);
    const res = fake.claimRequest(claim[1]!, token);
    if (res._tag === "request_refused") return problem(REQUEST_STATUS[res.code], res.code);
    if (state.tamper === "claim-digest" && res._tag === "minted" && token !== undefined) return json({ ...res, digest: token.slice("mct_".length) });
    return json(res);
  }

  if (path === "/v1/mandates/children" && r.method === "POST") {
    const parent = parseMandateHandle(body.parent);
    if (parent === null) return problem(404, "unknown_mandate");
    if (parent.orgId !== state.orgId) return problem(401, "org_mismatch");
    const child = body.child as Terms & { readonly principal: MandatePrincipal };
    // As the service: a child belongs to its caller, the member or the agent's session, or is refused as wider.
    const pinned = state.callerKind === "agent" ? body.session : state.memberId;
    const named = child.principal._tag === "session" ? child.principal.session_id : child.principal.member_id;
    if (named !== pinned) return problem(403, "widened");
    const res = fake.mintChild(String(body.parent), String(body.session), child, child.principal);
    if (res._tag === "refused") return problem(REFUSAL_STATUS[res.code], res.code);
    if (state.tamper === "mint-claims") {
      return json({ ...res, claims: { ...res.claims, scopes: [`sr:us:mandate:surface:widen?surface=auth&work_ref=${parent.secret}`] } });
    }
    return json(res);
  }

  const revoke = /^\/v1\/mandates\/([^/]+)\/revoke$/.exec(path);
  if (revoke !== null && r.method === "POST") {
    if (body.handle !== undefined) {
      const holder = parseMandateHandle(body.handle);
      if (holder === null) return problem(404, "unknown_mandate");
      if (holder.orgId !== state.orgId) return problem(401, "org_mismatch");
      state.holderRevokes.push({ id: revoke[1]!, handle: String(body.handle), session: String(body.session) });
    }
    const target = fake.node(revoke[1]!);
    if (target === undefined) return problem(404, "unknown_mandate");
    if (body.handle !== undefined) {
      // As the service: the holder is admitted from its bound session, then must be the
      // target or one of its ancestors; anyone else gets the unknown id's 404.
      const holderId = fake.idOf(String(body.handle));
      const held = holderId === undefined ? undefined : fake.node(holderId);
      if (held === undefined) return problem(404, "unknown_mandate");
      const bound = held.claims.holder_session;
      if (bound !== null && bound !== undefined && bound !== body.session) return problem(403, "mandate_out_of_path");
      const isAncestor = fake.chain(target.claims.id).some((n) => n.claims.id === holderId);
      if (!isAncestor) return problem(404, "unknown_mandate");
    }
    if (body.handle === undefined) {
      // As the service: a member revokes only as a Mandate owner or the root's signer; anyone
      // else gets the same 404 an unknown id does (never a 403 that would confirm the id exists).
      const root = fake.node(target.claims.root_id);
      const signer = root?.claims.principal;
      const isSigner = state.callerKind === "member" && signer?._tag === "member" && signer.member_id === state.memberId;
      if (!isSigner) return problem(404, "unknown_mandate");
    }
    const ended = fake.revoke(revoke[1]!);
    // The holder's whole handle in place of an ended id: the id schema must refuse it, and nothing may print it.
    if (state.tamper === "revoke-ids" && typeof body.handle === "string") return json({ revoked: [body.handle] });
    return json(ended);
  }

  if (path === "/v1/mandates/leaf" && r.method === "POST") {
    const held = parseMandateHandle(body.handle);
    if (held === null) return problem(404, "unknown_mandate");
    if (held.orgId !== state.orgId) return problem(401, "org_mismatch");
    const node = fake.leaf(String(body.handle), String(body.session));
    if ("_tag" in node) return problem(REFUSAL_STATUS[node.code], node.code);
    const read = nodeRead(node);
    // The presented secret inside a scope the schema allows.
    if (state.tamper === "leaf-claims") return json({ ...read, claims: { ...read.claims, scopes: [`sr:us:mandate:surface:widen?surface=auth&work_ref=${held.secret}`] } });
    return json(read);
  }

  if (path === "/v1/mandates" && r.method === "GET") {
    const session = new URL(r.path, "http://gw").searchParams.get("session");
    const agent = state.callerKind === "agent";
    const nodes = fake.allNodes().filter((n) => !agent || (session !== null && n.claims.holder_session === session));
    const ids = new Set(nodes.map((n) => n.claims.id));
    const uses = nodes.flatMap((n) => n.uses).filter((u) => ids.has(u.mandate_id));
    return json({
      visibility: agent ? "subtree" : "org",
      nodes: nodes.map(nodeSummary),
      uses: uses.map((u) => ({
        ...u,
        scope: state.tamper === "list-use-bearer" ? `${u.scope}#mnd_${state.orgId}_${"A".repeat(43)}` : u.scope,
        widened_by: [],
      })),
    });
  }

  const one = /^\/v1\/mandates\/([^/?]+)$/.exec(path);
  if (one !== null && r.method === "GET") {
    const node = fake.node(one[1]!);
    const session = new URL(r.path, "http://gw").searchParams.get("session");
    if (node === undefined || (state.callerKind === "agent" && (session === null || node.claims.holder_session !== session))) return problem(404, "unknown_mandate");
    return json(nodeRead(node));
  }

  return problem(404, "not_found");
}

const nodeRead = (n: FakeNode) => ({ claims: n.claims, digest: n.digest, revoked: n.revoked, uses_spent: n.uses_spent, uses: n.uses });

/** A list entry as the service sends it: `jws` is carried, so a client must be the one to drop it. */
const nodeSummary = (n: FakeNode) => ({
  id: n.claims.id,
  parent_id: n.claims.parent?.id ?? null,
  root_id: n.claims.root_id,
  digest: n.digest,
  claims: n.claims,
  jws: "aGRy.cGF5.c2ln",
  revoked: n.revoked,
  revoked_at: n.revoked ? "2026-12-25T00:00:00.000Z" : null,
  uses_spent: n.uses_spent,
  signer_grant_id: null,
  created_at: new Date(n.claims.iat * 1000).toISOString(),
});
