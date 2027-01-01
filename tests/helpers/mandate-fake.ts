/**
 * An in-memory mandate service for the CLI suites: enough of a delegation chain to grant, refuse,
 * attenuate, request, claim, inspect and revoke. It holds no signing key, so `attestation` is a
 * shape, and `mintRoot` and `signNext` stand in for the signer's passkey ceremony.
 *
 * `tests/helpers/mandate-gateway.ts` puts it behind loopback HTTP.
 */

import { createHash, randomBytes } from "node:crypto";
import type { MandatePrincipal, MandateRequestContext, MandateScope } from "../../plugins/mandate/wire";

export type RefusalCode = "widened" | "mandate_out_of_path" | "revoked" | "expired" | "not_covered" | "exhausted" | "unknown_mandate";
export type RequestRefusalCode = "unknown_request" | "request_expired" | "already_claimed";

export interface Terms {
  readonly exp: number;
  readonly max_depth: number;
  readonly max_uses: number;
  readonly scopes: readonly string[];
}

export interface Claims extends Terms {
  readonly id: string;
  readonly parent: { readonly id: string; readonly digest: string } | null;
  readonly root_id: string;
  readonly iat: number;
  readonly principal: MandatePrincipal;
  readonly holder_session: string | null;
}

export interface FakeNode {
  claims: Claims;
  readonly digest: string;
  revoked: boolean;
  uses_spent: number;
  readonly uses: Array<{ use_id: string; mandate_id: string; scope: string; used_at: string }>;
}

export interface Minted {
  readonly _tag: "minted";
  readonly mandate_id: string;
  readonly handle: string;
  readonly digest: string;
  readonly claims: Claims;
}

interface FakeRequest {
  readonly request_id: string;
  readonly terms: Terms;
  readonly ttl_seconds?: number | undefined;
  readonly context?: MandateRequestContext | undefined;
  readonly token: string;
  readonly iat: number;
  readonly expires_at: number;
  mandate_id: string | null;
  status: "pending" | "signed" | "claimed" | "rejected" | "expired";
}

const refused = (code: RefusalCode) => ({ _tag: "refused", code }) as const;
const requestRefused = (code: RequestRefusalCode) => ({ _tag: "request_refused", code }) as const;
const digestOf = (value: unknown): string => createHash("sha256").update(JSON.stringify(value)).digest("base64url");
const secret = (): string => randomBytes(32).toString("base64url");

export const SIGNER = { _tag: "member", member_id: "mem_01JZ8K3M4N5P6Q7R8S9T0V1W2Y" } as unknown as MandatePrincipal;

export function makeMandateFake(opts: { readonly orgId: string; readonly now?: () => number; readonly signOrigin?: string; readonly expiresAtOverride?: number }) {
  const now = opts.now ?? (() => Math.floor(Date.now() / 1000));
  const signOrigin = (opts.signOrigin ?? "https://dash.example").replace(/\/+$/, "");
  const nodes = new Map<string, FakeNode>();
  const byHandle = new Map<string, string>();
  const requests: FakeRequest[] = [];
  let seq = 0;
  const ulid = (): string => `01JZ8K3M4N${String((seq += 1)).padStart(16, "0")}`;

  const store = (terms: Terms, principal: MandatePrincipal, parent: FakeNode | null): Minted => {
    const id = ulid();
    const claims: Claims = {
      id,
      parent: parent === null ? null : { id: parent.claims.id, digest: parent.digest },
      root_id: parent === null ? id : parent.claims.root_id,
      iat: now(),
      exp: terms.exp,
      max_depth: terms.max_depth,
      max_uses: terms.max_uses,
      scopes: terms.scopes,
      principal,
      holder_session: null,
    };
    const digest = digestOf(claims);
    const handle = `mnd_${opts.orgId}_${secret()}`;
    nodes.set(id, { claims, digest, revoked: false, uses_spent: 0, uses: [] });
    byHandle.set(handle, id);
    return { _tag: "minted", mandate_id: id, handle, digest, claims };
  };

  /** The node and its ancestors, the node first. */
  const chain = (id: string): FakeNode[] => {
    const out: FakeNode[] = [];
    for (let at = nodes.get(id); at !== undefined; at = at.claims.parent === null ? undefined : nodes.get(at.claims.parent.id)) out.push(at);
    return out;
  };

  /** The node a handle holds, once live and presented by its one session; the first presentation binds it. */
  const present = (handle: string, session: string): FakeNode | ReturnType<typeof refused> => {
    const node = nodes.get(byHandle.get(handle) ?? "");
    if (node === undefined) return refused("unknown_mandate");
    const path = chain(node.claims.id);
    if (path.some((n) => n.revoked)) return refused("revoked");
    if (path.some((n) => n.claims.exp <= now())) return refused("expired");
    if (node.claims.holder_session !== null && node.claims.holder_session !== session) return refused("mandate_out_of_path");
    node.claims = { ...node.claims, holder_session: session };
    return node;
  };

  return {
    node: (id: string): FakeNode | undefined => nodes.get(id),
    allNodes: (): ReadonlyArray<FakeNode> => [...nodes.values()],
    idOf: (handle: string): string | undefined => byHandle.get(handle),
    chain,
    requests: (): ReadonlyArray<FakeRequest> => requests,

    mintRoot: (terms: Terms): Minted => store(terms, SIGNER, null),

    mintChild(parent: string, session: string, child: Terms, principal: MandatePrincipal) {
      const held = present(parent, session);
      if ("_tag" in held) return held;
      const p = held.claims;
      const wider = child.exp > p.exp || child.max_depth >= p.max_depth || child.max_uses > p.max_uses || child.scopes.some((s) => !p.scopes.includes(s));
      return wider ? refused("widened") : store(child, principal, held);
    },

    use(handle: string, session: string, scope: MandateScope) {
      const node = present(handle, session);
      if ("_tag" in node) return node;
      if (!node.claims.scopes.includes(scope)) return refused("not_covered");
      const path = chain(node.claims.id);
      if (path.some((n) => n.uses_spent >= n.claims.max_uses)) return refused("exhausted");
      const use_id = ulid();
      for (const n of path) n.uses_spent += 1;
      node.uses.unshift({ use_id, mandate_id: node.claims.id, scope, used_at: new Date(now() * 1000).toISOString() });
      return {
        _tag: "granted",
        id: node.claims.id,
        use_id,
        root_id: node.claims.root_id,
        scope,
        chain_digest: digestOf(path.map((n) => n.digest)),
        attestation: "aGRy.cGF5bG9hZA.c2ln",
        used_at: now(),
      } as const;
    },

    leaf: (handle: string, session: string) => present(handle, session),

    /** End a mandate and every live descendant. */
    revoke(id: string): { readonly revoked: string[] } {
      const ended = [...nodes.values()].filter((n) => !n.revoked && chain(n.claims.id).some((a) => a.claims.id === id));
      for (const n of ended) n.revoked = true;
      return { revoked: ended.map((n) => n.claims.id) };
    },

    createRequest(terms: Terms, reqOpts: { readonly ttl_seconds?: number | undefined; readonly context?: MandateRequestContext | undefined } = {}) {
      const ttl = reqOpts.ttl_seconds ?? 3_600;
      const iat = now();
      const expires_at = opts.expiresAtOverride ?? Math.min(iat + ttl, terms.exp);
      const req: FakeRequest = {
        request_id: ulid(),
        terms,
        ...(reqOpts.ttl_seconds !== undefined ? { ttl_seconds: reqOpts.ttl_seconds } : {}),
        ...(reqOpts.context !== undefined ? { context: { ...reqOpts.context } } : {}),
        token: `mct_${secret()}`,
        iat,
        expires_at,
        mandate_id: null,
        status: "pending",
      };
      requests.unshift(req);
      return { request_id: req.request_id, sign_url: `${signOrigin}/mandate/requests/${req.request_id}`, claim_token: req.token, expires_at: req.expires_at };
    },

    /** Sign the newest pending request, as its signer would. */
    signNext(): void {
      const req = requests.find((q) => q.status === "pending");
      if (req === undefined) throw new Error("no pending request to sign");
      req.status = "signed";
    },

    /** Reject a request by id, mirroring `POST /v1/mandates/requests/:id/reject`. */
    rejectRequest(requestId: string): { readonly _tag: "rejected"; readonly request_id: string } | { readonly _tag: "request_refused"; readonly code: "unknown_request" | "request_expired" | "already_signed" | "already_claimed" | "request_rejected" } {
      const req = requests.find((q) => q.request_id === requestId);
      if (req === undefined) return { _tag: "request_refused", code: "unknown_request" };
      if (req.status === "rejected") return { _tag: "request_refused", code: "request_rejected" };
      if (req.status === "signed") return { _tag: "request_refused", code: "already_signed" };
      if (req.status === "claimed") return { _tag: "request_refused", code: "already_claimed" };
      if (req.status === "expired" || req.expires_at <= now()) {
        req.status = "expired";
        return { _tag: "request_refused", code: "request_expired" };
      }
      req.status = "rejected";
      return { _tag: "rejected", request_id: req.request_id };
    },

    claimRequest(requestId: string, token: string | undefined) {
      const req = requests.find((q) => q.request_id === requestId && q.token === token);
      if (req === undefined) return requestRefused("unknown_request");
      if (req.status === "claimed") return requestRefused("already_claimed");
      if (req.status === "rejected") return { _tag: "request_refused", code: "request_rejected" } as const;
      if (req.status === "expired" || req.expires_at <= now()) return requestRefused("request_expired");
      if (req.status === "pending") return { _tag: "pending", request_id: req.request_id, expires_at: req.expires_at } as const;
      req.status = "claimed";
      const minted = store(req.terms, SIGNER, null);
      req.mandate_id = minted.mandate_id;
      return minted;
    },
  };
}

export type MandateFake = ReturnType<typeof makeMandateFake>;
