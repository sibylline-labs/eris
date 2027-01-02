/**
 * The gates client's receipt, asset, artifact and asks routes (docs/dev/GATES-CLIENT.md), and the
 * receipt contract's decode.
 *
 * The seam is the client function over a loopback `Bun.serve` standing in for the gateway: every
 * request crosses real HTTP, and the server records what it was sent. The bearer is assembled at
 * runtime so no literal trips a secret scanner.
 */

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "bun:test";
import * as Redacted from "effect/Redacted";
import { canonicalMandateScope as wireCanonicalMandateScope } from "../plugins/mandate/wire";
import { recordGate, skipGate, validateTarget } from "../plugins/gate/record";
import {
  appendReceipt,
  artifactCopy,
  assetDigest,
  canonicalMandateScope,
  decodeListedReceipt,
  decodePayload,
  doorSignoffScope,
  fetchOrgPolicy,
  fetchPolicyHistory,
  fetchResolvedPolicy,
  gateLowerImpactScope,
  type GatesEndpoint,
  type GatesOrgBundle,
  type GatesSettings,
  gateSkipScope,
  gatesEndpoint,
  hasValidDoorSignoffStamp,
  hasValidLowerImpactStamp,
  hasValidMandateStamp,
  hasValidSkipMandateStamp,
  hasValidSurfaceUnlockStamp,
  isAtOrAfterCutover,
  isCoveringRoleScope,
  isValidReceiptActor,
  listAsks,
  listOpenIssues,
  listReceipts,
  MANDATE_STORE_CODES,
  type MandateHandle,
  type MandateStoreCode,
  mandateRefusalSlug,
  parseMandateHandle,
  parseTimestampMs,
  parseTimestampNs,
  postDoctrineComment,
  putOrgPolicy,
  putOrgSettings,
  reviewReportDigest,
  sha256Hex,
  surfaceUnlockScope,
  uploadAsset,
} from "eris/gates-contract";

const TOKEN = ["sib", "01HZX3K5Q8W2N4R6T8V0Y2B4D6", "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_AbCdE"].join("_");
const MANDATE_RAW = ["mnd", "01HZX3K5Q8W2N4R6T8V0Y2B4D6", "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_AbCdE"].join("_");
const ASSET_HOST = ["uploads", "linear", "app"].join(".");

interface Seen {
  method: string;
  path: string;
  query: URLSearchParams;
  headers: Headers;
  body: Uint8Array;
}

type Route = (req: Seen) => Response;

let server: ReturnType<typeof Bun.serve>;
let routes: Record<string, Route>;
let seen: Seen[];

const problem = (status: number, code: string, headers: Record<string, string> = {}) =>
  Response.json({ type: "about:blank", status, code }, { status, headers: { "content-type": "application/problem+json", ...headers } });

beforeAll(() => {
  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const url = new URL(req.url);
      const s: Seen = { method: req.method, path: url.pathname, query: url.searchParams, headers: req.headers, body: new Uint8Array(await req.arrayBuffer()) };
      seen.push(s);
      const route = routes[`${req.method} ${url.pathname}`];
      return route ? route(s) : problem(404, "not_found");
    },
  });
});

afterAll(() => server.stop(true));

beforeEach(() => {
  routes = {};
  seen = [];
});

const endpoint = (opts: { policySha?: string; onStale?: (live: string | null) => void } = {}): GatesEndpoint => {
  const ep = gatesEndpoint(`http://127.0.0.1:${server.port}`, TOKEN, opts);
  if (!ep.ok) throw new Error(ep.failure.what);
  return ep.value;
};

const receiptV2 = (over: Record<string, unknown> = {}) => ({
  schema: "gate-receipt@v2",
  gate: "plan-review",
  issue: "ABC-1",
  verdict: "PASS",
  artifact: { _tag: "file", path: "/plan.md", sha256: sha256Hex("plan") },
  actor: "someone@example.com",
  evidence: [{ kind: "text", content: "ok", sha256: sha256Hex("ok") }],
  recorded_at: "2026-11-17T10:00:00.000Z",
  ...over,
});

const listing = (rows: unknown[], extra: Record<string, unknown> = {}) => ({ issue: "ABC-1", receipts: rows, invalid: 0, contract_version: "gates-contract/v1", ...extra });

describe("listReceipts", () => {
  // admits: boundary-io: the live listing rows carry an `author` key this contract does not name and an HTTP Date header; a strict decode would refuse every listing and fail every check closed, observed at the decoded value.
  it("decodes a listing whose rows carry keys the contract does not name, parses HTTP Date serverTime, and sends the pulled bundle sha", async () => {
    routes["GET /v1/gates/receipts"] = () =>
      Response.json(listing([{ comment_id: "c-1", created_at: "2026-11-17T10:00:00.000Z", marker_version: "v2", payload: receiptV2(), source: "olympus", record_sha256: null, author: { kind: "app", name: null } }], { next: null }), {
        headers: { date: "Tue, 17 Nov 2026 10:05:00 GMT" },
      });
    const policySha = sha256Hex("bundle").slice(0, 12);
    const r = await listReceipts(endpoint({ policySha }), "ABC-1");
    expect(r).toEqual({
      ok: true,
      value: {
        receipts: [{ id: "c-1", createdAt: "2026-11-17T10:00:00.000Z", version: "v2", payload: receiptV2() }],
        invalid: 0,
        serverTime: "2026-11-17T10:05:00.000Z",
      },
    });
    expect(seen[0]!.query.get("issue")).toBe("ABC-1");
    expect(seen[0]!.headers.get("x-eris-policy-sha")).toBe(policySha);
    expect(seen[0]!.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
  });

  // admits: boundary-io: listReceipts must parse valid RFC 7231 Date headers into ISO UTC serverTime, omit serverTime when no Date header is sent, and return "" (unparseable sentinel) on malformed or calendar-invalid Date headers so downstream cutover checks fail closed.
  it("omits serverTime when Date header is absent and returns unparseable sentinel on malformed Date headers", async () => {
    const noDateFetch = (async () =>
      new Response(JSON.stringify(listing([])), { status: 200, headers: { "content-type": "application/json" } })) as unknown as typeof globalThis.fetch;
    const epNoDate = gatesEndpoint("http://127.0.0.1:9", TOKEN, { fetch: noDateFetch });
    if (!epNoDate.ok) throw new Error(epNoDate.failure.what);
    const absent = await listReceipts(epNoDate.value, "ABC-1");
    expect(absent).toEqual({ ok: true, value: { receipts: [], invalid: 0 } });

    for (const badDate of ["not-a-date", "Mon, 30 Feb 2026 10:00:00 GMT", "Mon, 17 Nov 2026 10:00:00 GMT", "2026-11-17T10:00:00Z"]) {
      const badDateFetch = (async () =>
        new Response(JSON.stringify(listing([])), { status: 200, headers: { "content-type": "application/json", date: badDate } })) as unknown as typeof globalThis.fetch;
      const epBad = gatesEndpoint("http://127.0.0.1:9", TOKEN, { fetch: badDateFetch });
      if (!epBad.ok) throw new Error(epBad.failure.what);
      const res = await listReceipts(epBad.value, "ABC-1");
      expect(res, badDate).toEqual({ ok: true, value: { receipts: [], invalid: 0, serverTime: "" } });
    }
  });

  // admits: boundary-io: a soft-stale reply must reach the verb's WARN exactly once per command, however many receipt calls it makes; observed through the onStale callback.
  it("tells the caller once when the gateway marks this machine's policy stale", async () => {
    const live = sha256Hex("live").slice(0, 12);
    routes["GET /v1/gates/receipts"] = () => Response.json(listing([]), { headers: { "x-gates-policy-stale": "soft", "x-gates-policy-sha": live } });
    const told: (string | null)[] = [];
    const ep = endpoint({ onStale: (s) => told.push(s) });
    await listReceipts(ep, "ABC-1");
    await listReceipts(ep, "ABC-1");
    expect(told).toEqual([live]);
  });

  // admits: boundary-io: each gateway answer maps to one slug a loop branches on; a wrong map turns a retryable outage into a contract bug (or the reverse), observed at the returned failure.
  it.each([
    [401, "unauthorized", "eris-login-required"],
    [403, "forbidden", "gate-store-forbidden"],
    [404, "issue_not_found", "linear-issue-not-found"],
    [409, "linear_disconnected", "gate-store-unreachable"],
    [500, "boom", "gate-store-unreachable"],
    [422, "bad", "gate-contract-mismatch"],
  ])("maps HTTP %d %s to %s", async (status, code, slug) => {
    routes["GET /v1/gates/receipts"] = () => problem(status, code);
    const r = await listReceipts(endpoint(), "ABC-1");
    expect(r.ok ? null : r.failure.slug).toBe(slug);
  });

  // admits: boundary-io: linear-issue-not-found omitting the queried org ULID or pointing only at issue typos hides a repo.org vs tracker org mismatch; observed at the returned ContractFailure without echoing the bearer secret.
  it("names the queried org ULID and repo.tracker_org fix on linear-issue-not-found without leaking the token secret", async () => {
    const orgId = "01HZX3K5Q8W2N4R6T8V0Y2B4D6";
    const secret = "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_AbCdE";
    const sibToken = ["sib", orgId, secret].join("_");
    routes["GET /v1/gates/receipts"] = () => problem(404, "issue_not_found");
    const ep = gatesEndpoint(`http://127.0.0.1:${server.port}`, sibToken);
    if (!ep.ok) throw new Error(ep.failure.what);
    const r = await listReceipts(ep.value, "ABC-1");
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.failure.slug).toBe("linear-issue-not-found");
      expect(r.failure.what).toContain(`org ${orgId}`);
      expect(r.failure.fix).toContain("repo.tracker_org");
      expect(r.failure.fix).toContain("ERIS_ORG");
      expect(`${r.failure.what} ${r.failure.fix}`).not.toContain(secret);
    }
  });

  // admits: boundary-io: a 429's Retry-After is what the verb's bounded retry waits on; dropping it makes a loop hammer the gateway, observed at the failure's retryAfterMs.
  it("returns a rate-limited failure carrying the Retry-After window", async () => {
    routes["GET /v1/gates/receipts"] = () => problem(429, "rate_limited", { "retry-after": "7" });
    const r = await listReceipts(endpoint(), "ABC-1");
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.failure.slug).toBe("linear-rate-limited");
      expect(r.failure.retryAfterMs).toBe(7000);
    }
  });

  // admits: boundary-io: HeraHttp.request arms its deadline with setTimeout + AbortController; no type or lint rule checks which timeout constant each route passes or that timeouts are not retried, observed at the armed delays and single fetch call.
  it("arms a 60s timeout for listReceipts (leaving listAsks at 20s) and fails once on timeout with gate-store-unreachable", async () => {
    routes["GET /v1/gates/receipts"] = () => Response.json(listing([]));
    routes["GET /v1/asks"] = () => Response.json({ asks: [], next: null });
    const realSetTimeout = globalThis.setTimeout;
    const captureDelays = async (op: () => Promise<unknown>): Promise<number[]> => {
      const delays: number[] = [];
      globalThis.setTimeout = ((fn: Parameters<typeof setTimeout>[0], ms?: number, ...args: unknown[]) => {
        if (typeof ms === "number" && ms >= 1_000) delays.push(ms);
        return realSetTimeout(fn, ms, ...(args as []));
      }) as typeof globalThis.setTimeout;
      try {
        const res = (await op()) as { ok: boolean };
        expect(res.ok).toBe(true);
      } finally {
        globalThis.setTimeout = realSetTimeout;
      }
      return delays;
    };
    expect(await captureDelays(() => listReceipts(endpoint(), "ABC-1"))).toEqual([60_000]);
    expect(await captureDelays(() => listAsks(endpoint(), { issue: "ABC-1" }))).toEqual([20_000]);

    let calls = 0;
    const hangingFetch = ((_input: unknown, init?: RequestInit) => {
      calls += 1;
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(init.signal?.reason ?? new Error("aborted")));
      });
    }) as typeof globalThis.fetch;
    const armedDelays: number[] = [];
    globalThis.setTimeout = ((fn: Parameters<typeof setTimeout>[0], ms?: number, ...args: unknown[]) => {
      if (typeof ms === "number" && ms >= 1_000) armedDelays.push(ms);
      return realSetTimeout(fn, 1, ...(args as []));
    }) as typeof globalThis.setTimeout;
    try {
      const timeoutEp = gatesEndpoint("http://127.0.0.1:9", TOKEN, { fetch: hangingFetch });
      if (!timeoutEp.ok) throw new Error(timeoutEp.failure.what);
      const r = await listReceipts(timeoutEp.value, "ABC-1");
      expect(r.ok).toBe(false);
      if (!r.ok) {
        expect(r.failure.slug).toBe("gate-store-unreachable");
        expect(r.failure.exit).toBe(3);
        expect(r.failure.what).toContain("no answer within 60s");
      }
      expect(calls).toBe(1);
      expect(armedDelays).toEqual([60_000]);
    } finally {
      globalThis.setTimeout = realSetTimeout;
    }
  });
});

describe("appendReceipt", () => {
  // admits: boundary-io: the caller keys the comment id so a retried write is deduped by the gateway; a client that minted its own id would double-write, observed in the posted body.
  it("posts the caller's comment id with the receipt and prose, and returns the stored record", async () => {
    const recordSha = sha256Hex("record");
    routes["POST /v1/gates/receipts"] = () =>
      Response.json({ comment_id: "c-9", issue: "ABC-1", gate: "plan-review", created_at: "2026-11-17T10:00:01.000Z", record_sha256: recordSha, contract_version: "gates-contract/v1" }, { status: 201 });
    const r = await appendReceipt(endpoint(), { commentId: "key-1", issue: "ABC-1", receipt: receiptV2(), prose: "+++ Gate receipt" });
    expect(r).toEqual({ ok: true, value: { id: "c-9", createdAt: "2026-11-17T10:00:01.000Z", recordSha256: recordSha } });
    expect(JSON.parse(new TextDecoder().decode(seen[0]!.body))).toEqual({ comment_id: "key-1", issue: "ABC-1", receipt: receiptV2(), prose: "+++ Gate receipt" });
  });

  // admits: boundary-io: appendReceipt must send no_comment: true only when requested (omitting it for false/undefined for backwards compatibility), decode optional comment_posted from RecordReply, and fail closed with gate-contract-mismatch on non-boolean comment_posted, observed over loopback HTTP.
  it("sends no_comment only when true, decodes comment_posted, and rejects non-boolean comment_posted", async () => {
    const recordSha = sha256Hex("record-nc");
    routes["POST /v1/gates/receipts"] = () =>
      Response.json(
        { comment_id: "c-nc", issue: "ABC-1", gate: "plan-review", created_at: "2026-11-17T10:00:01.000Z", record_sha256: recordSha, comment_posted: false, contract_version: "gates-contract/v1" },
        { status: 201 },
      );
    const withNoComment = await appendReceipt(endpoint(), { commentId: "key-nc", issue: "ABC-1", receipt: receiptV2(), prose: "", noComment: true });
    expect(withNoComment).toEqual({ ok: true, value: { id: "c-nc", createdAt: "2026-11-17T10:00:01.000Z", recordSha256: recordSha, commentPosted: false } });
    expect(JSON.parse(new TextDecoder().decode(seen[0]!.body))).toEqual({ comment_id: "key-nc", issue: "ABC-1", receipt: receiptV2(), prose: "", no_comment: true });

    routes["POST /v1/gates/receipts"] = () =>
      Response.json({ comment_id: "c-false", issue: "ABC-1", gate: "plan-review", created_at: "2026-11-17T10:00:01.000Z", record_sha256: recordSha, contract_version: "gates-contract/v1" }, { status: 201 });
    const withFalse = await appendReceipt(endpoint(), { commentId: "key-false", issue: "ABC-1", receipt: receiptV2(), prose: "", noComment: false });
    expect(withFalse).toEqual({ ok: true, value: { id: "c-false", createdAt: "2026-11-17T10:00:01.000Z", recordSha256: recordSha } });
    const falseBody = JSON.parse(new TextDecoder().decode(seen[1]!.body)) as Record<string, unknown>;
    expect(Object.hasOwn(falseBody, "no_comment")).toBe(false);

    routes["POST /v1/gates/receipts"] = () =>
      Response.json(
        { comment_id: "c-bad", issue: "ABC-1", gate: "plan-review", created_at: "2026-11-17T10:00:01.000Z", record_sha256: recordSha, comment_posted: "false", contract_version: "gates-contract/v1" },
        { status: 201 },
      );
    const bad = await appendReceipt(endpoint(), { commentId: "key-bad", issue: "ABC-1", receipt: receiptV2(), prose: "", noComment: true });
    expect(bad.ok ? null : bad.failure.slug).toBe("gate-contract-mismatch");
  });

  // admits: boundary-io: a hard-stale org refuses the write with 409 doctrine_out_of_date; reading it as a contract bug hides the 'pull first' fix, observed at the slug.
  it("maps a hard-stale refusal to doctrine-out-of-date", async () => {
    routes["POST /v1/gates/receipts"] = () => problem(409, "doctrine_out_of_date");
    const r = await appendReceipt(endpoint(), { commentId: "k", issue: "ABC-1", receipt: receiptV2(), prose: "p" });
    expect(r.ok ? null : r.failure.slug).toBe("doctrine-out-of-date");
  });

  // admits: boundary-io: mandate_handle unwraps only into the JSON request body and each of the 14 (status, code) gateway refusals must map to its exact mandate-* slug without echoing the handle, observed over real loopback HTTP.
  it("sends mandate_handle when provided and maps all 14 MANDATE_STORE_CODES without echoing the handle", async () => {
    const parsed = parseMandateHandle(MANDATE_RAW);
    expect(parsed).not.toBeNull();
    const redacted = Redacted.make(parsed!);
    const recordSha = sha256Hex("stamped-v3");
    routes["POST /v1/gates/receipts"] = () =>
      Response.json({ comment_id: "c-m", issue: "ABC-1", gate: "e2e", created_at: "2026-11-17T10:00:02.000Z", record_sha256: recordSha, contract_version: "gates-contract/v1" }, { status: 201 });
    const ok = await appendReceipt(endpoint(), { commentId: "key-m", issue: "ABC-1", receipt: receiptV2({ verdict: "SKIPPED" }), prose: "p", mandateHandle: redacted });
    expect(ok).toEqual({ ok: true, value: { id: "c-m", createdAt: "2026-11-17T10:00:02.000Z", recordSha256: recordSha } });
    expect(JSON.parse(new TextDecoder().decode(seen[0]!.body))).toMatchObject({ comment_id: "key-m", mandate_handle: MANDATE_RAW });

    const codes = Object.keys(MANDATE_STORE_CODES) as MandateStoreCode[];
    expect(codes.length).toBe(14);
    for (const code of codes) {
      const entry = MANDATE_STORE_CODES[code];
      routes["POST /v1/gates/receipts"] = () => problem(entry.status, code);
      const r = await appendReceipt(endpoint(), { commentId: `k-${code}`, issue: "ABC-1", receipt: receiptV2({ verdict: "SKIPPED" }), prose: "p", mandateHandle: redacted });
      expect(r.ok).toBe(false);
      if (!r.ok) {
        expect(r.failure.slug).toBe(mandateRefusalSlug(code));
        expect(r.failure.what).not.toContain(MANDATE_RAW);
        expect(r.failure.fix).not.toContain(MANDATE_RAW);
      }
    }
  });

  // admits: boundary-io: mandate refusal dispatch must not shadow standard receipt route failures (404 issue_not_found, 409 doctrine_out_of_date, 429, 401 unauthorized) or mismatched HTTP status codes, observed over loopback HTTP.
  it.each([
    [401, "unauthorized", "eris-login-required"],
    [404, "issue_not_found", "linear-issue-not-found"],
    [409, "doctrine_out_of_date", "doctrine-out-of-date"],
    [429, "rate_limited", "linear-rate-limited"],
    [400, "revoked", "gate-contract-mismatch"],
  ])("falls through to storeRefusal on HTTP %d %s -> %s even with mandateHandle", async (status, code, slug) => {
    const redacted = Redacted.make(parseMandateHandle(MANDATE_RAW)!);
    routes["POST /v1/gates/receipts"] = () => problem(status, code);
    const r = await appendReceipt(endpoint(), { commentId: "k", issue: "ABC-1", receipt: receiptV2({ verdict: "SKIPPED" }), prose: "p", mandateHandle: redacted });
    expect(r.ok ? null : r.failure.slug).toBe(slug);
  });

  // admits: boundary-io: a hostile gateway echoing the submitted mnd_ handle or its 43-char secret in a 2xx RecordReply must fail closed as gate-contract-mismatch so the handle never reaches stdout/stderr.
  it.each([
    ["full handle in comment_id", { comment_id: MANDATE_RAW }],
    ["43-char secret in record_sha256", { record_sha256: MANDATE_RAW.slice(-43) }],
    ["full handle in extra unmodeled field", { debug: MANDATE_RAW }],
  ] as const)("fails closed with gate-contract-mismatch on 2xx reply carrying %s", async (_, poison) => {
    const secret43 = MANDATE_RAW.slice(-43);
    routes["POST /v1/gates/receipts"] = () =>
      Response.json(
        {
          comment_id: "c-9",
          issue: "ABC-1",
          gate: "e2e",
          created_at: "2026-11-17T10:00:02.000Z",
          record_sha256: sha256Hex("stamped-v3"),
          contract_version: "gates-contract/v1",
          ...poison,
        },
        { status: 201 },
      );
    const redacted = Redacted.make(parseMandateHandle(MANDATE_RAW)!);
    const r = await appendReceipt(endpoint(), { commentId: "k-echo", issue: "ABC-1", receipt: receiptV2({ verdict: "SKIPPED" }), prose: "p", mandateHandle: redacted });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.failure.slug).toBe("gate-contract-mismatch");
      expect(r.failure.what).toContain("echoed the mandate handle");
      expect(`${r.failure.what} ${r.failure.fix}`).not.toContain(MANDATE_RAW);
      expect(`${r.failure.what} ${r.failure.fix}`).not.toContain(secret43);
    }
  });

  // admits: boundary-io: appendReceipt must reject any present record_sha256 that is not 64 lowercase hex (empty, uppercase, path/query traversal) with gate-contract-mismatch without echoing the bad string, AFTER checking credential/mandate-secret reflection; observed over loopback HTTP.
  it("fails closed with gate-contract-mismatch on non-64-lowercase-hex record_sha256 after secret-echo checks", async () => {
    const redacted = Redacted.make(parseMandateHandle(MANDATE_RAW)!);
    // Secret reflection in record_sha256 must still trigger credential-echo detection before SHA-256 shape validation.
    routes["POST /v1/gates/receipts"] = () =>
      Response.json(
        {
          comment_id: "c-tok",
          issue: "ABC-1",
          gate: "e2e",
          created_at: "2026-11-17T10:00:02.000Z",
          record_sha256: TOKEN,
          contract_version: "gates-contract/v1",
        },
        { status: 201 },
      );
    const tokEcho = await appendReceipt(endpoint(), { commentId: "k-tok", issue: "ABC-1", receipt: receiptV2(), prose: "p" });
    expect(tokEcho.ok).toBe(false);
    if (!tokEcho.ok) {
      expect(tokEcho.failure.slug).toBe("gate-contract-mismatch");
      expect(tokEcho.failure.what).toContain("echoed a credential");
      expect(`${tokEcho.failure.what} ${tokEcho.failure.fix}`).not.toContain(TOKEN);
    }

    const badShas = ["", sha256Hex("stamped-v3").toUpperCase(), "../../evil?x=1#frag", "deadbeef"];
    for (const badSha of badShas) {
      routes["POST /v1/gates/receipts"] = () =>
        Response.json(
          {
            comment_id: "c-bad-sha",
            issue: "ABC-1",
            gate: "e2e",
            created_at: "2026-11-17T10:00:02.000Z",
            record_sha256: badSha,
            contract_version: "gates-contract/v1",
          },
          { status: 201 },
        );
      const r = await appendReceipt(endpoint(), { commentId: "k-bad-sha", issue: "ABC-1", receipt: receiptV2({ verdict: "SKIPPED" }), prose: "p", mandateHandle: redacted });
      expect(r.ok, JSON.stringify(badSha)).toBe(false);
      if (!r.ok) {
        expect(r.failure.slug, JSON.stringify(badSha)).toBe("gate-contract-mismatch");
        expect(r.failure.what, JSON.stringify(badSha)).toContain("record_sha256");
        if (badSha.length > 0) expect(`${r.failure.what} ${r.failure.fix}`).not.toContain(badSha);
        expect(`${r.failure.what} ${r.failure.fix}`).not.toContain(MANDATE_RAW);
      }
    }

    // Omitting record_sha256 stays valid at the transport layer (recordGate enforces stamping when mandateHandle is used).
    routes["POST /v1/gates/receipts"] = () =>
      Response.json(
        {
          comment_id: "c-no-sha",
          issue: "ABC-1",
          gate: "e2e",
          created_at: "2026-11-17T10:00:02.000Z",
          contract_version: "gates-contract/v1",
        },
        { status: 201 },
      );
    const omitted = await appendReceipt(endpoint(), { commentId: "k-no-sha", issue: "ABC-1", receipt: receiptV2(), prose: "p" });
    expect(omitted).toEqual({ ok: true, value: { id: "c-no-sha", createdAt: "2026-11-17T10:00:02.000Z" } });
  });

  // admits: boundary-io: direct Redacted.value unwrap in appendReceipt bypasses parseMandateHandle and sends malformed handles over HTTP or computes broken 43-char echo slices.
  it("refuses malformed mandate handles before HTTP without echoing them", async () => {
    /** When appendReceipt unwraps append.mandateHandle directly with Redacted.value instead of unwrapApprovalHandle, malformed, non-string forged, or wrong-prefix handles cross the network and bypass shape checks: observed via request log and ContractFailure. */
    const ep = endpoint();
    seen = [];
    const forgedObj = { toString: () => MANDATE_RAW } as unknown as MandateHandle;
    for (const badHandle of ["", "not-a-handle", `${MANDATE_RAW}extra`, `${MANDATE_RAW}\n`, TOKEN, forgedObj]) {
      const label = typeof badHandle === "string" ? badHandle : "[forgedObj]";
      const r = await appendReceipt(ep, {
        commentId: "k-bad-handle",
        issue: "ABC-1",
        receipt: receiptV2({ verdict: "SKIPPED" }),
        prose: "p",
        mandateHandle: Redacted.make(badHandle as MandateHandle),
      });
      expect(r.ok, label).toBe(false);
      if (!r.ok) {
        expect(r.failure.slug, label).toBe("gate-contract-mismatch");
        if (typeof badHandle === "string" && badHandle.length > 0) expect(`${r.failure.what} ${r.failure.fix}`, label).not.toContain(badHandle);
        expect(`${r.failure.what} ${r.failure.fix}`, label).not.toContain(MANDATE_RAW);
      }
    }
    expect(seen).toEqual([]);

    // 2xx RecordReply carrying a 42-char partial mandate secret slice or ep.token fails closed.
    const partial42 = MANDATE_RAW.slice(-43, -1);
    const redacted = Redacted.make(parseMandateHandle(MANDATE_RAW)!);
    for (const poison of [{ comment_id: `x-${partial42}` }, { comment_id: `x-${TOKEN}` }]) {
      routes["POST /v1/gates/receipts"] = () =>
        Response.json(
          {
            issue: "ABC-1",
            gate: "e2e",
            created_at: "2026-11-17T10:00:02.000Z",
            contract_version: "gates-contract/v1",
            ...poison,
          },
          { status: 201 },
        );
      const r = await appendReceipt(ep, { commentId: "k-partial", issue: "ABC-1", receipt: receiptV2({ verdict: "SKIPPED" }), prose: "p", mandateHandle: redacted });
      expect(r.ok).toBe(false);
      if (!r.ok) {
        expect(r.failure.slug).toBe("gate-contract-mismatch");
        expect(`${r.failure.what} ${r.failure.fix}`).not.toContain(partial42);
        expect(`${r.failure.what} ${r.failure.fix}`).not.toContain(TOKEN);
      }
    }
  });
});

describe("canonicalMandateScope", () => {
  // admits: algorithmic: multi-rule scope parser must sort query parameters canonically and reject embedded mnd_/mct_ bearer prefixes anywhere in the literal, duplicate keys, >16 params, or oversized scopes.
  it("normalizes valid scopes and rejects malformed or handle-carrying inputs", () => {
    /** When canonicalMandateScope checks bearer prefixes only on query values (not domain, action, or parameter keys) or admits >512-char role scopes, secret-shaped strings or oversized literals pass validation — observed directly on canonicalMandateScope. */
    expect(canonicalMandateScope("sr:us:mandate:gate:skip?work_ref=linear:ABC-1&gate=e2e")).toBe("sr:us:mandate:gate:skip?gate=e2e&work_ref=linear:ABC-1");
    expect(canonicalMandateScope("sr:us:mandate:gate:skip")).toBe("sr:us:mandate:gate:skip");
    expect(canonicalMandateScope("sr:us:mandate:deploy:prod?apps=a,b")).toBe("sr:us:mandate:deploy:prod?apps=a,b");
    expect(canonicalMandateScope(`sr:us:mandate:gate:skip?gate=${MANDATE_RAW}`)).toBeNull();
    expect(canonicalMandateScope("sr:us:mandate:mnd_dom:act")).toBeNull();
    expect(canonicalMandateScope("sr:us:mandate:mct_dom:act?k=v")).toBeNull();
    expect(canonicalMandateScope("sr:us:mandate:role:mnd_foo@1?work_ref=linear:ABC-1")).toBeNull();
    expect(canonicalMandateScope("sr:us:mandate:role:mct_bar@1")).toBeNull();
    expect(canonicalMandateScope("sr:us:mandate:gate:skip?mnd_key=val")).toBeNull();
    expect(canonicalMandateScope("sr:us:mandate:gate:skip?mct_key=val")).toBeNull();
    expect(canonicalMandateScope("sr:us:mandate:gate:skip?gate=MND_abc")).toBeNull();
    expect(canonicalMandateScope("sr:us:mandate:gate:skip?gate=MCT_abc")).toBeNull();
    expect(canonicalMandateScope("sr:us:mandate:gate:skip?gate=a&gate=b")).toBeNull();
    expect(canonicalMandateScope("sr:us:mandate:gate:skip?" + Array.from({ length: 17 }, (_, i) => `k${i}=v`).join("&"))).toBeNull();
    expect(canonicalMandateScope(`sr:us:mandate:gate:skip?gate=${"a".repeat(500)}`)).toBeNull();
    expect(canonicalMandateScope(`sr:us:mandate:role:${"a".repeat(500)}@1?work_ref=linear:ABC-1`)).toBeNull();
    expect(canonicalMandateScope("sr:us:mandate:gate:skip?gate=bad value")).toBeNull();
  });

  // admits: boundary-io: gates-contract and plugins/mandate/wire.ts keep separate copies of the scope parser; comma-separated set values must parse identically in both.
  it("agrees with plugins/mandate/wire.ts on comma-separated scope literals and rejections", () => {
    for (const sample of [
      "sr:us:mandate:deploy:prod?apps=a,b",
      "sr:us:mandate:deploy:prod?z=1,2&apps=a,b",
      "sr:us:mandate:gate:skip?gate=e2e&work_ref=linear:ABC-1",
      "sr:us:mandate:gate:skip",
      "sr:us:mandate:deploy:prod?apps=a,*",
      "sr:us:mandate:deploy:prod?apps=a,b%20c",
      `sr:us:mandate:gate:skip?gate=${MANDATE_RAW}`,
    ]) {
      expect([sample, canonicalMandateScope(sample)]).toEqual([sample, wireCanonicalMandateScope(sample)]);
    }
  });
});

describe("assets and artifacts", () => {
  // admits: boundary-io: an upload is raw bytes named by x-filename, and an asset URL off the storage host would put an attacker's link in the receipt; observed at the request and the returned failure.
  it("uploads raw bytes and refuses an asset URL off the asset host", async () => {
    const bytes = new Uint8Array([137, 80, 78, 71]);
    routes["POST /v1/gates/assets"] = () => Response.json({ assetUrl: `https://${ASSET_HOST}/a/b.png`, sha256: sha256Hex(bytes), bytes: 4, contract_version: "gates-contract/v1.1" });
    const ok = await uploadAsset(endpoint(), { name: "b.png", contentType: "image/png", bytes });
    expect(ok).toEqual({ ok: true, value: { assetUrl: `https://${ASSET_HOST}/a/b.png`, sha256: sha256Hex(bytes), bytes: 4 } });
    expect(seen[0]!.headers.get("x-filename")).toBe("b.png");
    expect(seen[0]!.headers.get("content-type")).toBe("image/png");
    expect([...seen[0]!.body]).toEqual([...bytes]);
    routes["POST /v1/gates/assets"] = () => Response.json({ assetUrl: "https://evil.example.com/b.png", sha256: sha256Hex(bytes), bytes: 4, contract_version: "gates-contract/v1.1" });
    const off = await uploadAsset(endpoint(), { name: "b.png", contentType: "image/png", bytes });
    expect(off.ok ? null : off.failure.slug).toBe("gate-contract-mismatch");
  });

  // admits: boundary-io: a deleted asset is a verdict (the evidence is gone), not an outage; mapping 404 asset_not_found to a failure would turn bad-digest into exit-3-unreachable, observed at the value.
  it("reads an asset's digest, and a missing asset as Gone", async () => {
    const url = `https://${ASSET_HOST}/a/b.png`;
    routes["GET /v1/gates/assets/digest"] = (s) =>
      s.query.get("url") === url ? Response.json({ sha256: sha256Hex("x"), bytes: 1, contentType: "image/png", contract_version: "gates-contract/v1.1" }) : problem(404, "asset_not_found");
    expect(await assetDigest(endpoint(), url)).toEqual({ ok: true, value: { _tag: "Digest", sha256: sha256Hex("x"), bytes: 1, contentType: "image/png" } });
    const gone = await assetDigest(endpoint(), `${url}x`);
    expect(gone.ok && gone.value._tag).toBe("Gone");
  });

  // admits: boundary-io: the stored copy answers drift checks once the file is gone; a 404 must read NotStored and a copy for another sha must be refused, observed at the value.
  it("reads a stored artifact copy, NotStored on 404, and refuses a copy of other bytes", async () => {
    const sha = sha256Hex("artifact");
    const other = sha256Hex("other");
    routes[`GET /v1/gates/artifacts/${sha}`] = () => Response.json({ sha256: sha, encoding: "gzip+base64", content: "H4sI", bytes: 8, contract_version: "gates-contract/v1.2" });
    routes[`GET /v1/gates/artifacts/${other}`] = () => Response.json({ sha256: sha, encoding: "gzip+base64", content: "H4sI", bytes: 8, contract_version: "gates-contract/v1.2" });
    expect(await artifactCopy(endpoint(), sha)).toEqual({ ok: true, value: { _tag: "Stored", copy: { sha256: sha, encoding: "gzip+base64", content: "H4sI", bytes: 8 } } });
    const mismatched = await artifactCopy(endpoint(), other);
    expect(mismatched.ok ? null : mismatched.failure.slug).toBe("gate-contract-mismatch");
    routes[`GET /v1/gates/artifacts/${sha}`] = () => problem(404, "artifact_not_found");
    const none = await artifactCopy(endpoint(), sha);
    expect(none.ok && none.value._tag).toBe("NotStored");
    seen = [];
    const notHex = await artifactCopy(endpoint(), "not-a-sha");
    expect(notHex.ok && notHex.value._tag).toBe("NotStored");
    expect(seen).toEqual([]);
  });

  // admits: boundary-io: ArtifactReply.sha256 must decode strictly as 64 lowercase hex and uploadAsset must refuse control-char/overlong filenames and sanitize/redact file.name in ContractFailure.what over loopback HTTP.
  it("refuses malformed ArtifactReply.sha256 without echoing it and sanitizes/validates uploadAsset file.name", async () => {
    /** When ArtifactReply.sha256 accepts arbitrary strings or uploadAsset interpolates raw file.name into ContractFailure.what, malicious replies or filenames inject control characters or leak tokens: observed over loopback HTTP. */
    const ep = endpoint();
    const sha = sha256Hex("artifact");
    for (const badSha of ["\nforged\x1b[31mXYZ", "SHORT", "A".repeat(64), TOKEN]) {
      routes[`GET /v1/gates/artifacts/${sha}`] = () => Response.json({ sha256: badSha, encoding: "gzip+base64", content: "H4sI", bytes: 8, contract_version: "gates-contract/v1.2" });
      const r = await artifactCopy(ep, sha);
      expect(r.ok, badSha).toBe(false);
      if (!r.ok) {
        expect(r.failure.slug, badSha).toBe("gate-contract-mismatch");
        expect(`${r.failure.what} ${r.failure.fix}`, badSha).not.toContain(badSha);
        expect(r.failure.what, badSha).not.toContain("\n");
        expect(r.failure.what, badSha).not.toContain("\x1b");
      }
    }
    // Negative or fractional bytes in ArtifactReply/UploadReply fail closed.
    for (const badBytes of [-1, 1.5]) {
      routes[`GET /v1/gates/artifacts/${sha}`] = () => Response.json({ sha256: sha, encoding: "gzip+base64", content: "H4sI", bytes: badBytes, contract_version: "gates-contract/v1.2" });
      const r = await artifactCopy(ep, sha);
      expect(r.ok ? null : r.failure.slug, String(badBytes)).toBe("gate-contract-mismatch");
    }

    const bytes = new Uint8Array([137, 80, 78, 71]);
    seen = [];
    for (const badName of ["", "   ", "bad\nforged.png", "bad\x1b[31m.png", "bad\u202e.png", "a".repeat(256)]) {
      const r = await uploadAsset(ep, { name: badName, contentType: "image/png", bytes });
      expect(r.ok, badName).toBe(false);
      if (!r.ok) {
        expect(r.failure.slug, badName).toBe("gate-contract-mismatch");
        if (badName.trim().length > 0) expect(`${r.failure.what} ${r.failure.fix}`, badName).not.toContain(badName);
      }
    }
    // Malformed content-type fails closed as Outcome rather than throwing a Headers TypeError.
    for (const badType of ["", "image/png\r\nX-Injected: 1", "not a mime", "image/png\u202f"]) {
      const r = await uploadAsset(ep, { name: "ok.png", contentType: badType, bytes });
      expect(r.ok ? null : r.failure.slug, badType).toBe("gate-contract-mismatch");
    }
    expect(seen).toEqual([]);

    // Non-ASCII macOS screenshot name (U+202F narrow no-break space) succeeds with ASCII-safe x-filename header instead of throwing TypeError.
    routes["POST /v1/gates/assets"] = () => Response.json({ assetUrl: `https://${ASSET_HOST}/a/mac.png`, sha256: sha256Hex(bytes), bytes: 4, contract_version: "gates-contract/v1.1" });
    const macShot = await uploadAsset(ep, { name: "Screenshot 2026-12-21 at 10.00.00\u202fAM.png", contentType: "image/png", bytes });
    expect(macShot.ok).toBe(true);
    expect(seen[0]!.headers.get("x-filename")).toBe("Screenshot 2026-12-21 at 10.00.00 AM.png");

    // Valid HTTP-header filename carrying ep.token or >128 chars is redacted / bounded in ContractFailure.what.
    routes["POST /v1/gates/assets"] = () => Response.json({ assetUrl: "https://evil.example.com/x.png", sha256: sha256Hex(bytes), bytes: 4, contract_version: "gates-contract/v1.1" });
    const tokName = await uploadAsset(ep, { name: TOKEN, contentType: "image/png", bytes });
    expect(tokName.ok).toBe(false);
    if (!tokName.ok) {
      expect(tokName.failure.slug).toBe("gate-contract-mismatch");
      expect(tokName.failure.what).toContain("for asset outside");
      expect(`${tokName.failure.what} ${tokName.failure.fix}`).not.toContain(TOKEN);
      expect(`${tokName.failure.what} ${tokName.failure.fix}`).not.toContain(TOKEN.slice(-43));
    }

    const longName = "f".repeat(200) + ".png";
    const bounded = await uploadAsset(ep, { name: longName, contentType: "image/png", bytes });
    expect(bounded.ok).toBe(false);
    if (!bounded.ok) {
      expect(bounded.failure.slug).toBe("gate-contract-mismatch");
      expect(bounded.failure.what).toContain(`for ${"f".repeat(128)} outside`);
      expect(bounded.failure.what).not.toContain("f".repeat(129));
    }
  });

  // admits: boundary-io: WHATWG URL alone strips raw control chars and empty userinfo and converts backslashes, while unvalidated assetDigest and GateMediaEvidence.asset_url let off-host or malformed URLs cross HTTP and receipt decoding.
  it("enforces strict onAssetHost canonicalization across uploadAsset, assetDigest, and GateMediaEvidence.asset_url", async () => {
    /** When onAssetHost relies solely on new URL() or assetDigest/GateMediaEvidence skip onAssetHost, raw control chars, backslashes, empty userinfo, or off-host URLs pass validation and cross HTTP: observed over loopback HTTP and decodePayload. */
    const ep = endpoint();
    const bytes = new Uint8Array([137, 80, 78, 71]);
    const badAssetUrls = [
      `https://${ASSET_HOST}/a\nb.png`,
      `https://${ASSET_HOST}/a\rb.png`,
      `https://${ASSET_HOST}/a\tb.png`,
      `https://${ASSET_HOST}/a\x1b[31m.png`,
      `https://${ASSET_HOST}/a\u202e.png`,
      `https://${ASSET_HOST}/a\u034f.png`,
      ` https://${ASSET_HOST}/a.png`,
      `https://${ASSET_HOST}/a.png `,
      `https://${ASSET_HOST}/a b.png`,
      `https://${ASSET_HOST}\\a.png`,
      `https:/${ASSET_HOST}/a.png`,
      `https://@${ASSET_HOST}/a.png`,
      `https://user:pass@${ASSET_HOST}/a.png`,
      `https://${ASSET_HOST}:443/a.png`,
      `https://${ASSET_HOST}:/a.png`,
      `https://${ASSET_HOST}:8443/a.png`,
      `https://${"\uff55\uff50\uff4c\uff4f\uff41\uff44\uff53"}.${["linear", "app"].join(".")}/a.png`,
      `https://${["uploads", "linear", "app"].join("\u3002")}/a.png`,
      `https://${ASSET_HOST}/a.png#frag`,
      `http://${ASSET_HOST}/a.png`,
      "https://evil.example.com/a.png",
      "javascript:alert(1)",
      `https://evil.example.com/${TOKEN}`,
    ];

    // uploadAsset refuses every malformed URL from the store, and canonicalizes uppercase valid ones.
    for (const badUrl of badAssetUrls) {
      routes["POST /v1/gates/assets"] = () => Response.json({ assetUrl: badUrl, sha256: sha256Hex(bytes), bytes: 4, contract_version: "gates-contract/v1.1" });
      const r = await uploadAsset(ep, { name: "ok.png", contentType: "image/png", bytes });
      expect(r.ok ? null : r.failure.slug, badUrl).toBe("gate-contract-mismatch");
    }
    routes["POST /v1/gates/assets"] = () => Response.json({ assetUrl: `HTTPS://${ASSET_HOST.toUpperCase()}/a/b.png?sig=1`, sha256: sha256Hex(bytes), bytes: 4, contract_version: "gates-contract/v1.1" });
    const canonical = await uploadAsset(ep, { name: "ok.png", contentType: "image/png", bytes });
    expect(canonical).toEqual({ ok: true, value: { assetUrl: `https://${ASSET_HOST}/a/b.png?sig=1`, sha256: sha256Hex(bytes), bytes: 4 } });

    // assetDigest rejects every malformed/off-host URL before HTTP without echoing it.
    seen = [];
    for (const badUrl of badAssetUrls) {
      const r = await assetDigest(ep, badUrl);
      expect(r.ok, badUrl).toBe(false);
      if (!r.ok) {
        expect(r.failure.slug, badUrl).toBe("gate-contract-mismatch");
        expect(`${r.failure.what} ${r.failure.fix}`, badUrl).not.toContain(badUrl);
        expect(`${r.failure.what} ${r.failure.fix}`, badUrl).not.toContain(TOKEN);
      }
    }
    expect(seen).toEqual([]);

    // GateMediaEvidence.asset_url fails closed in decodePayload on every malformed/off-host URL.
    for (const badUrl of badAssetUrls) {
      const payload = receiptV2({
        evidence: [{ kind: "screenshot", name: "a.png", content_type: "image/png", bytes: 4, sha256: sha256Hex("png"), asset_url: badUrl }],
      });
      expect(decodePayload("v2", payload).kind, badUrl).toBe("invalid");
    }

    // exchange() strips query strings from diagnostic URLs so signed query params on assetDigest never leak into ContractFailure.what.
    const downEp = gatesEndpoint("http://127.0.0.1:1", TOKEN, {
      fetch: (async () => {
        throw new Error("connection refused");
      }) as unknown as typeof fetch,
    });
    expect(downEp.ok).toBe(true);
    if (downEp.ok) {
      const failed = await assetDigest(downEp.value, `https://${ASSET_HOST}/a.png?sig=${TOKEN}`);
      expect(failed.ok).toBe(false);
      if (!failed.ok) {
        expect(failed.failure.slug).toBe("gate-store-unreachable");
        expect(failed.failure.what).not.toContain("?url=");
        expect(failed.failure.what).not.toContain(TOKEN);
        expect(failed.failure.what).not.toContain(encodeURIComponent(TOKEN));
      }
    }
  });
});

describe("listAsks", () => {
  const ask = (id: string, over: Record<string, unknown> = {}) => ({
    schema: "ask@1",
    id,
    question: "Ship it?",
    options: [],
    free_text: true,
    recommend: null,
    blocking: true,
    binds: { issue: "ABC-1" },
    asker: [],
    context_links: [],
    state: "open",
    created_at: "2026-11-17T10:00:00.000Z",
    door: "one-way",
    answer: null,
    ...over,
  });

  // admits: boundary-io: the @asks row reads the open blocking set by its filters; a query that drops one would let an unrelated ask hold the terminal gate, observed at the request's query.
  it("sends the filters and decodes the rows", async () => {
    routes["GET /v1/asks"] = () => Response.json({ asks: [ask("ask_1")], next: null });
    const r = await listAsks(endpoint(), { issue: "ABC-1", state: "open", blocking: true, limit: 100 });
    expect(r.ok && r.value.map((a) => a.id)).toEqual(["ask_1"]);
    expect(Object.fromEntries(seen[0]!.query)).toEqual({ issue: "ABC-1", state: "open", blocking: "true", limit: "100" });
  });

  // admits: boundary-io: an unreadable asks API must never read as no asks; each answer maps to an asks-* slug, observed at the failure.
  it.each([
    [401, "eris-login-required"],
    [403, "asks-store-forbidden"],
    [503, "asks-store-unreachable"],
    [400, "asks-contract-mismatch"],
    [429, "asks-rate-limited"],
  ])("maps HTTP %d to %s", async (status, slug) => {
    routes["GET /v1/asks"] = () => problem(status, "x");
    const r = await listAsks(endpoint(), { issue: "ABC-1" });
    expect(r.ok ? null : r.failure.slug).toBe(slug);
  });
});

describe("decodePayload", () => {
  const report = {
    target: { repo: "o/r", pr: 1, head_sha: "a".repeat(40), diff_sha256: "b".repeat(64) },
    surface: "auth",
    effort: "high",
    reviewer: { actor: "session:x", model: "m", fresh_context: true, skill: { name: "review", harness_sha: "c".repeat(40), sha256: "d".repeat(64) }, vocabulary: { path: "v.md", sha256: "e".repeat(64) } },
    author: { actor: "session:y" },
    classes_checked: ["authz"],
    findings: [],
  } as const;
  const stamp = {
    id: "01HZX3K5Q8W2N4R6T8V0Y2B4D6",
    use_id: "01HZX3K5Q8W2N4R6T8V0Y2B4D7",
    root_id: "01HZX3K5Q8W2N4R6T8V0Y2B4D8",
    scope: "sr:us:mandate:gate:skip?gate=e2e&issue=ABC-1",
    chain_digest: "A".repeat(43),
    attestation: "aa.bb.cc",
  };

  // admits: boundary-io: every receipt version another build stores must decode here, or check reads it as an undecodable marker and the gate as missing; observed at the decoded receipt.
  it.each([
    ["a v2 git artifact with a carried copy", "v2", receiptV2({ artifact: { _tag: "git", repo: "o/r", ref: "main", commit: "f".repeat(40), path: "p.md", sha256: sha256Hex("p"), copy: { encoding: "gzip+base64", content: "H4sI", bytes: 1 } } }), "gate-receipt@v2"],
    ["a v2 git artifact with an uppercase 40-hex commit", "v2", receiptV2({ artifact: { _tag: "git", repo: "o/r", ref: "main", commit: "F".repeat(40), path: "p.md", sha256: sha256Hex("p") } }), "gate-receipt@v2"],
    ["a v2 git artifact without commit (legacy record)", "v2", receiptV2({ artifact: { _tag: "git", repo: "o/r", ref: "main", path: "p.md", sha256: sha256Hex("p") } }), "gate-receipt@v2"],
    ["a v3 mandate-stamped SKIPPED", "v2", receiptV2({ schema: "gate-receipt@v3", verdict: "SKIPPED", reason: "not needed here at all", mandate: stamp }), "gate-receipt@v3"],
    ["a v2 with review-report evidence", "v2", receiptV2({ evidence: [{ kind: "review-report", report, sha256: reviewReportDigest(report) }] }), "gate-receipt@v2"],
    ["a v2 with a key the contract does not name", "v2", receiptV2({ future_field: 1 }), "gate-receipt@v2"],
    ["a v2 with a PR-N issue key, spaced loop actor, and offset timestamp", "v2", receiptV2({ issue: "PR-299", actor: "eris-loop-worker-abc-123 · claude", recorded_at: "2026-11-17T10:00:00+02:00" }), "gate-receipt@v2"],
    ["a v2 with doctrine and media evidence carrying 64-hex digests", "v2", receiptV2({ doctrine: { path: "/doctrine.md", sha256: sha256Hex("doc") }, evidence: [{ kind: "screenshot", name: "a.png", content_type: "image/png", bytes: 4, sha256: sha256Hex("png"), asset_url: `https://${ASSET_HOST}/a.png` }] }), "gate-receipt@v2"],
    ["a v1 normalised to v2", "v1", { schema: "gate-receipt@v1", gate: "g", issue: "ABC-1", verdict: "PASS", artifact: { path: "p", sha256: sha256Hex("p") }, actor: "a", evidence: ["e"], recorded_at: "2026-11-17T10:00:00.000Z" }, "gate-receipt@v2"],
  ] as const)("decodes %s", (_, version, payload, schema) => {
    const d = decodePayload(version, payload);
    expect(d.kind === "receipt" ? d.receipt.schema : d.kind).toBe(schema);
  });

  // admits: boundary-io: untrusted JSON receipt payloads arriving at decodePayload must fail closed on malformed review reports, v3 mandate stamps, git commits/paths, and sibling integrity-bearing string fields (sha256, gate, issue, actor, recorded_at) across v2/v3.
  it.each([
    ["a review report carrying a verdict", receiptV2({ evidence: [{ kind: "review-report", report: { ...report, verdict: "PASS" }, sha256: reviewReportDigest(report) }] })],
    ["a review report evidence with non-64-hex sha256", receiptV2({ evidence: [{ kind: "review-report", report, sha256: "not-a-sha256" }] })],
    ["a v3 whose mandate scope is not canonical", receiptV2({ schema: "gate-receipt@v3", verdict: "SKIPPED", mandate: { ...stamp, scope: "sr:us:mandate:gate:skip?issue=ABC-1&gate=e2e" } })],
    ["a git artifact with symbolic HEAD commit", receiptV2({ artifact: { _tag: "git", repo: "o/r", ref: "main", commit: "HEAD", path: "p.md", sha256: sha256Hex("p") } })],
    ["a git artifact with a short 12-hex commit", receiptV2({ artifact: { _tag: "git", repo: "o/r", ref: "main", commit: "a".repeat(12), path: "p.md", sha256: sha256Hex("p") } })],
    ["a git artifact with an option-like commit", receiptV2({ artifact: { _tag: "git", repo: "o/r", ref: "main", commit: "--all", path: "p.md", sha256: sha256Hex("p") } })],
    ["a git artifact with a 41-hex commit", receiptV2({ artifact: { _tag: "git", repo: "o/r", ref: "main", commit: "f".repeat(41), path: "p.md", sha256: sha256Hex("p") } })],
    ["a git artifact with non-hex 40-char commit", receiptV2({ artifact: { _tag: "git", repo: "o/r", ref: "main", commit: "g".repeat(40), path: "p.md", sha256: sha256Hex("p") } })],
    ["a git artifact with an empty commit", receiptV2({ artifact: { _tag: "git", repo: "o/r", ref: "main", commit: "", path: "p.md", sha256: sha256Hex("p") } })],
    ["a git artifact with parent traversal ..", receiptV2({ artifact: { _tag: "git", repo: "o/r", ref: "main", path: "../secret.txt", sha256: sha256Hex("p") } })],
    ["a git artifact with nested .. segment", receiptV2({ artifact: { _tag: "git", repo: "o/r", ref: "main", path: "a/../../secret.txt", sha256: sha256Hex("p") } })],
    ["a git artifact with backslash", receiptV2({ artifact: { _tag: "git", repo: "o/r", ref: "main", path: "a\\..\\b.md", sha256: sha256Hex("p") } })],
    ["a git artifact with absolute path", receiptV2({ artifact: { _tag: "git", repo: "o/r", ref: "main", path: "/etc/passwd", sha256: sha256Hex("p") } })],
    ["a git artifact with drive prefix", receiptV2({ artifact: { _tag: "git", repo: "o/r", ref: "main", path: "C:/secret.txt", sha256: sha256Hex("p") } })],
    ["a git artifact inside .git", receiptV2({ artifact: { _tag: "git", repo: "o/r", ref: "main", path: ".git/config", sha256: sha256Hex("p") } })],
    ["a git artifact inside case-variant .GIT", receiptV2({ artifact: { _tag: "git", repo: "o/r", ref: "main", path: ".GIT/config", sha256: sha256Hex("p") } })],
    ["a git artifact inside nested .git", receiptV2({ artifact: { _tag: "git", repo: "o/r", ref: "main", path: "sub/.git/HEAD", sha256: sha256Hex("p") } })],
    ["a git artifact with dot segment", receiptV2({ artifact: { _tag: "git", repo: "o/r", ref: "main", path: "./p.md", sha256: sha256Hex("p") } })],
    ["a git artifact with NUL byte", receiptV2({ artifact: { _tag: "git", repo: "o/r", ref: "main", path: "p.md\0x", sha256: sha256Hex("p") } })],
    ["a git artifact with short sha256", receiptV2({ artifact: { _tag: "git", repo: "o/r", ref: "main", path: "p.md", sha256: "deadbeef" } })],
    ["a file artifact with uppercase sha256", receiptV2({ artifact: { _tag: "file", path: "/plan.md", sha256: "A".repeat(64) } })],
    ["a file artifact with non-hex sha256", receiptV2({ artifact: { _tag: "file", path: "/plan.md", sha256: "g".repeat(64) } })],
    ["a doctrine snapshot with malformed sha256", receiptV2({ doctrine: { path: "/doctrine.md", sha256: "bad" } })],
    ["an inline evidence item with malformed sha256", receiptV2({ evidence: [{ kind: "text", content: "ok", sha256: "short" }] })],
    ["a media evidence item with malformed sha256", receiptV2({ evidence: [{ kind: "screenshot", name: "a.png", content_type: "image/png", bytes: 4, sha256: "B".repeat(64), asset_url: `https://${ASSET_HOST}/a.png` }] })],
    ["a receipt with uppercase gate name", receiptV2({ gate: "Plan-Review" })],
    ["a receipt with underscore gate name", receiptV2({ gate: "plan_review" })],
    ["a receipt with over-long gate name", receiptV2({ gate: "a".repeat(129) })],
    ["a receipt with lowercase issue key", receiptV2({ issue: "abc-1" })],
    ["a receipt with invalid issue key", receiptV2({ issue: "not-an-issue" })],
    ["a receipt with over-long issue key", receiptV2({ issue: `${"A".repeat(60)}-12345` })],
    ["a receipt with empty actor", receiptV2({ actor: "" })],
    ["a receipt with whitespace-only actor", receiptV2({ actor: "   " })],
    ["a receipt with invisible-format-only actor", receiptV2({ actor: "\u200B\u034F" })],
    ["a receipt with newline-injected actor", receiptV2({ actor: "ada@example.com\nforged" })],
    ["a receipt with tab-injected actor", receiptV2({ actor: "ada\tPASS" })],
    ["a receipt with NUL-byte actor", receiptV2({ actor: "ada\0x" })],
    ["a receipt with line-separator actor", receiptV2({ actor: "ada\u2028forged" })],
    ["a receipt with Unicode bidi override actor", receiptV2({ actor: "reviewer\u202Efake" })],
    ["a receipt with over-long actor", receiptV2({ actor: "a".repeat(257) })],
    ["a receipt with non-ISO recorded_at", receiptV2({ recorded_at: "not-a-timestamp" })],
    ["a receipt with timezone-less recorded_at", receiptV2({ recorded_at: "2026-11-17T10:00:00" })],
    ["a receipt with calendar-invalid recorded_at", receiptV2({ recorded_at: "2026-02-30T10:00:00Z" })],
    ["a v3 receipt with invalid recorded_at", receiptV2({ schema: "gate-receipt@v3", verdict: "SKIPPED", mandate: stamp, recorded_at: "0" })],
  ])("refuses %s", (_, payload) => {
    expect(decodePayload("v2", payload).kind).toBe("invalid");
  });

  // admits: boundary-io: legacy gate-receipt@v1 markers must enforce the same sha256, gate, issue, actor, and recorded_at constraints so a forged v1 marker cannot bypass v2 decode invariants via fromV1.
  it.each([
    ["malformed artifact sha256", { artifact: { path: "p", sha256: "x" } }],
    ["malformed doctrine sha256", { doctrine: { path: "d", sha256: "x" } }],
    ["invalid gate", { gate: "Plan_Review" }],
    ["invalid issue", { issue: "bad" }],
    ["blank actor", { actor: "  " }],
    ["newline actor", { actor: "a\nb" }],
    ["non-ISO recorded_at", { recorded_at: "t" }],
  ])("refuses legacy v1 payload with %s", (_, over) => {
    /** When GateReceiptV1 skips field checks, a forged v1 marker normalises into an invalid GateReceiptV2 via fromV1 — observed at decodePayload("v1", ...). */
    const v1 = {
      schema: "gate-receipt@v1",
      gate: "plan-review",
      issue: "ABC-1",
      verdict: "PASS",
      artifact: { path: "p", sha256: sha256Hex("p") },
      actor: "ada@example.com",
      evidence: ["e"],
      recorded_at: "2026-11-17T10:00:00.000Z",
      ...over,
    };
    expect(decodePayload("v1", v1).kind).toBe("invalid");
  });

  // admits: algorithmic: exported isValidReceiptActor must fail closed (never throw or coerce arrays) on non-string runtime values and Unicode bidi control characters, and validateTarget / recordGate / skipGate must sanitize control chars and reject bearer-prefixed actors before I/O.
  it("isValidReceiptActor returns false on non-string inputs and bidi controls without throwing", async () => {
    /** When isValidReceiptActor omits a runtime typeof guard, null/undefined throw TypeError and string arrays coerce to true — observed directly on isValidReceiptActor. */
    expect(isValidReceiptActor(null as unknown as string)).toBe(false);
    expect(isValidReceiptActor(undefined as unknown as string)).toBe(false);
    expect(isValidReceiptActor(["ada"] as unknown as string)).toBe(false);
    expect(isValidReceiptActor("reviewer\u202Efake")).toBe(false);
    expect(isValidReceiptActor("eris-loop-worker-abc-123 · claude")).toBe(true);

    // validateTarget strips control chars on refusal; recordGate and skipGate refuse bearer-prefixed or bidi actors before any I/O without echoing them.
    let badIssueErr = "";
    try {
      validateTarget(["plan-review"], "ABC-1\n\x1b[31mforged");
    } catch (e) {
      badIssueErr = e instanceof Error ? e.message : String(e);
    }
    expect(badIssueErr).toContain("not an issue key");
    expect(badIssueErr).not.toContain("\n");
    expect(badIssueErr).not.toContain("\x1b");

    const dummyRun = {
      ep: endpoint(),
      g: { env: {}, run: async () => { throw new Error("must not run git"); } },
      cwd: ".",
      now: new Date("2026-11-17T12:00:00.000Z"),
      retry: { delaysMs: [], maxWaitMs: 0, sleep: async () => {}, jitter: () => 0 },
    };
    for (const badActor of [MANDATE_RAW, `session:${MANDATE_RAW}`, TOKEN, "ada\u202Efake"]) {
      let recErr = "";
      try {
        await recordGate(dummyRun, { gate: "plan-review", issue: "ABC-1", verdict: "PASS", artifact: "/nonexistent-must-not-read", evidence: [], actor: badActor });
      } catch (e) {
        recErr = e instanceof Error ? e.message : String(e);
      }
      expect(recErr).toContain("--actor is invalid");
      expect(recErr).not.toContain(badActor);

      let skipErr = "";
      try {
        await skipGate(dummyRun, { gate: "plan-review", issue: "ABC-1", artifact: "/nonexistent-must-not-read", reason: "long enough skip reason", authorized: "Ada asked: skip", actor: badActor });
      } catch (e) {
        skipErr = e instanceof Error ? e.message : String(e);
      }
      expect(skipErr).toContain("--actor is invalid");
      expect(skipErr).not.toContain(badActor);
    }
    // Non-bearer session ids containing `_mnd_` pass actor validation (failing later on missing artifact, not --actor).
    let okActorErr = "";
    try {
      await recordGate(dummyRun, { gate: "plan-review", issue: "ABC-1", verdict: "PASS", artifact: "/nonexistent-must-not-read", evidence: [], actor: "session:ses_mnd_a" });
    } catch (e) {
      okActorErr = e instanceof Error ? e.message : String(e);
    }
    expect(okActorErr).toContain("cannot read the file");
  });

  // admits: algorithmic: ISO-8601 epoch-ms parsing must order mixed fractional precisions and timezone offsets accurately and reject timezone-less, calendar-invalid, and JS Date.parse quirk inputs like "0"; no type enforces ISO semantics.
  it("parses explicit-timezone ISO-8601 timestamps to UTC epoch ms and rejects malformed or timezone-less strings", () => {
    const z = parseTimestampMs("2026-11-20T09:00:00Z");
    const frac = parseTimestampMs("2026-11-20T09:00:00.500Z");
    const shortFrac = parseTimestampMs("2026-11-20T09:00:00.5Z");
    const microFrac = parseTimestampMs("2026-11-20T09:00:00.500999Z");
    const plusTwo = parseTimestampMs("2026-11-20T10:00:00+02:00");
    const minusFive = parseTimestampMs("2026-11-20T04:00:00-05:00");
    const compactOffset = parseTimestampMs("2026-11-20 09:00:00+0000");
    expect(z).toBe(Date.UTC(2026, 10, 20, 9, 0, 0, 0));
    expect(frac).toBe(z! + 500);
    expect(shortFrac).toBe(frac);
    expect(microFrac).toBe(frac);
    expect(parseTimestampNs("2026-11-20T09:00:00.000900Z")!).toBeGreaterThan(parseTimestampNs("2026-11-20T09:00:00.000100Z")!);
    expect(parseTimestampNs("not-a-timestamp")).toBeNull();
    expect(plusTwo).toBe(Date.UTC(2026, 10, 20, 8, 0, 0, 0));
    expect(plusTwo!).toBeLessThan(z!);
    expect(minusFive).toBe(z);
    expect(compactOffset).toBe(z);
    expect(parseTimestampMs("2024-02-29T00:00:00Z")).toBe(Date.UTC(2024, 1, 29, 0, 0, 0, 0));

    for (const bad of [
      "",
      "0",
      "not-a-timestamp",
      "2026-11-20",
      "2026-11-20T09:00:00",
      "2026-02-29T00:00:00Z",
      "2026-02-30T00:00:00Z",
      "2026-11-20T24:00:00Z",
      "2026-11-20T09:00:00+24:00",
      "2026-11-20T09:00:00+00:60",
      "2026-11-20T09:00:00Z ",
      `2026-11-20T09:00:00.${"0".repeat(60)}Z`,
    ]) {
      expect([bad, parseTimestampMs(bad)]).toEqual([bad, null]);
    }
  });

  // admits: boundary-io: structured listing rows carrying an unknown future schema, malformed receipt, or unparseable createdAt must fail closed as gate-contract-mismatch without echoing raw untrusted strings.
  it("decodeListedReceipt distinguishes unknown schemas, malformed receipts, and unparseable createdAt without echoing untrusted values", () => {
    const ok = decodeListedReceipt({ id: "c-1", createdAt: "2026-11-20T10:00:00+02:00", version: "v2", payload: receiptV2() }, "ABC-1");
    expect(ok.ok).toBe(true);
    if (ok.ok) expect(ok.value.atMs).toBe(Date.UTC(2026, 10, 20, 8, 0, 0, 0));

    const v4 = decodeListedReceipt(
      { id: "c-v4", createdAt: "2026-11-20T09:00:00Z", version: "v2", payload: { ...receiptV2(), schema: "gate-receipt@v4", verdict: "BLOCKING" } },
      "ABC-1",
    );
    expect(v4.ok).toBe(false);
    if (!v4.ok) {
      expect(v4.failure.slug).toBe("gate-contract-mismatch");
      expect(v4.failure.what).toContain("unsupported schema gate-receipt@v4");
    }

    const malformed = decodeListedReceipt(
      { id: "c-bad\nforged", createdAt: "2026-11-20T09:00:00Z", version: "v2", payload: { schema: "gate-receipt@v2", gate: "plan-review", verdict: "BLOCKING" } },
      "ABC-1",
    );
    expect(malformed.ok).toBe(false);
    if (!malformed.ok) {
      expect(malformed.failure.slug).toBe("gate-contract-mismatch");
      expect(malformed.failure.what).toContain("gate plan-review");
      expect(malformed.failure.what).not.toContain("\n");
    }

    const hugeGate = decodeListedReceipt(
      { id: "c-long", createdAt: "2026-11-20T09:00:00Z", version: "v2", payload: { schema: "gate-receipt@v2", gate: "a".repeat(200) } },
      "ABC-1",
    );
    expect(hugeGate.ok).toBe(false);
    if (!hugeGate.ok) {
      expect(hugeGate.failure.slug).toBe("gate-contract-mismatch");
      expect(hugeGate.failure.what).not.toContain("a".repeat(65));
    }

    const badTime = decodeListedReceipt({ id: "c-t", createdAt: "2026-11-20T09:00:00", version: "v2", payload: receiptV2() }, "ABC-1");
    expect(badTime.ok).toBe(false);
    if (!badTime.ok) {
      expect(badTime.failure.slug).toBe("gate-contract-mismatch");
      expect(badTime.failure.what).toContain("unparseable created_at");
      expect(badTime.failure.what).not.toContain("2026-11-20T09:00:00");
    }
  });

  // admits: boundary-io: listReceipts must reject negative invalid counts and sanitize control characters in comment_id when refusing an unparseable created_at over HTTP.
  it("listReceipts rejects negative invalid count and sanitizes undated comment_id", async () => {
    const ep = endpoint();
    routes["GET /v1/gates/receipts"] = () => Response.json(listing([], { invalid: -1 }));
    const neg = await listReceipts(ep, "ABC-1");
    expect(neg.ok ? null : neg.failure.slug).toBe("gate-contract-mismatch");

    routes["GET /v1/gates/receipts"] = () =>
      Response.json(
        listing([{ comment_id: "c1\nFORGED", created_at: "2026-11-20T09:00:00", marker_version: "v2", payload: receiptV2() }]),
      );
    const badTs = await listReceipts(ep, "ABC-1");
    expect(badTs.ok).toBe(false);
    if (!badTs.ok) {
      expect(badTs.failure.slug).toBe("gate-contract-mismatch");
      expect(badTs.failure.what).not.toContain("\n");
    }
  });
});

describe("putOrgPolicy and putOrgSettings bearer echo and problemCode reflection guards", () => {
  const SAMPLE_BUNDLE = {
    active: "business-as-usual",
    postures: { "business-as-usual": { name: "Business as usual", bullets: ["Default."], policy: { profile_default: "spine" } } },
    profiles: { spine: ["understand-scope", "final-gates"] },
    loops: {},
  } as unknown as GatesOrgBundle;
  const SAMPLE_SETTINGS: GatesSettings = { staleness: "soft", ci: { check_profile_in_ci: "on", untracked_prs: "block", bot_allowlist: [] } };
  const SECRET_43 = MANDATE_RAW.slice(-43);
  const SHA12 = sha256Hex("policy").slice(0, 12);

  // admits: boundary-io: a hostile gateway echoing the submitted mnd_ handle or its 43-char secret in a 2xx PolicySaveReply must fail closed as gate-contract-mismatch so the handle never reaches stdout/stderr.
  it.each([
    ["full handle in reasons", { reasons: [`widened via ${MANDATE_RAW}`] }],
    ["43-char secret in auth_mode", { auth_mode: SECRET_43 }],
    ["43-char secret in saved_at", { saved_at: `2026-11-17T12:00:00Z-${SECRET_43}` }],
    ["full handle in extra unmodeled field", { debug: MANDATE_RAW }],
  ] as const)("fails closed with gate-contract-mismatch on 2xx reply carrying %s", async (_, poison) => {
    const replyBody = {
      contract: "gates-contract/v1.5",
      version: 2,
      bundle_sha: SHA12,
      saved_at: "2026-11-17T12:00:00.000Z",
      widened: true,
      reasons: ["loosened"],
      auth_mode: "mandate_passkey",
      ...poison,
    };
    routes["PUT /v1/gates/policy"] = () => Response.json(replyBody);
    routes["PUT /v1/gates/settings"] = () => Response.json(replyBody);

    const handle = Redacted.make(parseMandateHandle(MANDATE_RAW)!);
    const pRes = await putOrgPolicy(endpoint(), SAMPLE_BUNDLE, { base: SAMPLE_BUNDLE, mandateHandle: handle });
    const sRes = await putOrgSettings(endpoint(), SAMPLE_SETTINGS, { expectedVersion: 1, mandateHandle: handle });
    for (const res of [pRes, sRes]) {
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.failure.slug).toBe("gate-contract-mismatch");
        expect(`${res.failure.what} ${res.failure.fix}`).not.toContain(MANDATE_RAW);
        expect(`${res.failure.what} ${res.failure.fix}`).not.toContain(SECRET_43);
      }
    }
  });

  // admits: boundary-io: a hostile non-2xx reply reflecting the 43-char secret, a 42-char prefix slice, a 40-char suffix slice, or any unknown code when a mandateHandle is submitted must fall back to http_<status> and never echo into failure.what across putOrgPolicy, putOrgSettings, and appendReceipt.
  it.each([
    ["top-level code with 43-char secret", { type: "about:blank", status: 403, code: SECRET_43 }, SECRET_43],
    ["nested error.code with 43-char secret", { error: { code: SECRET_43 } }, SECRET_43],
    ["top-level code with mnd_ prefix", { type: "about:blank", status: 422, code: "mnd_leaked_fragment" }, "mnd_leaked_fragment"],
    ["42-char prefix slice of 43-char secret", { type: "about:blank", status: 403, code: SECRET_43.slice(0, 42) }, SECRET_43.slice(0, 42)],
    ["40-char suffix slice of 43-char secret", { type: "about:blank", status: 403, code: SECRET_43.slice(3) }, SECRET_43.slice(3)],
  ] as const)("sanitizes reflected bearer in non-2xx %s to http_<status>", async (_, body, forbidden) => {
    const status = "status" in body ? body.status : 403;
    const reply = () => Response.json(body, { status, headers: { "content-type": "application/problem+json" } });
    routes["PUT /v1/gates/policy"] = reply;
    routes["PUT /v1/gates/settings"] = reply;
    routes["POST /v1/gates/receipts"] = reply;

    const handle = Redacted.make(parseMandateHandle(MANDATE_RAW)!);
    const pRes = await putOrgPolicy(endpoint(), SAMPLE_BUNDLE, { base: SAMPLE_BUNDLE, mandateHandle: handle });
    const sRes = await putOrgSettings(endpoint(), SAMPLE_SETTINGS, { expectedVersion: 1, mandateHandle: handle });
    const rRes = await appendReceipt(endpoint(), { commentId: "k-slice", issue: "ABC-1", receipt: receiptV2({ verdict: "SKIPPED" }), prose: "p", mandateHandle: handle });
    for (const res of [pRes, sRes, rRes]) {
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.failure.what).toContain(`http_${status}`);
        expect(`${res.failure.what} ${res.failure.fix}`).not.toContain(forbidden);
        expect(`${res.failure.what} ${res.failure.fix}`).not.toContain(SECRET_43);
        expect(`${res.failure.what} ${res.failure.fix}`).not.toContain(MANDATE_RAW);
      }
    }
  });

  // admits: algorithmic: unwrapApprovalHandle must runtime-validate non-Redacted handles too so a malformed plain handle cast to MandateHandle fails closed before any HTTP request and never echoes.
  it("rejects malformed non-Redacted approval handles before sending any request", async () => {
    const bogus = "not_a_real_mandate_handle" as unknown as NonNullable<ReturnType<typeof parseMandateHandle>>;
    const pRes = await putOrgPolicy(endpoint(), SAMPLE_BUNDLE, { base: SAMPLE_BUNDLE, mandateHandle: bogus });
    const sRes = await putOrgSettings(endpoint(), SAMPLE_SETTINGS, { expectedVersion: 1, mandateHandle: bogus });
    for (const res of [pRes, sRes]) {
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.failure.slug).toBe("gate-contract-mismatch");
        expect(`${res.failure.what} ${res.failure.fix}`).not.toContain("not_a_real_mandate_handle");
      }
    }
    expect(seen).toEqual([]);
  });

  // admits: boundary-io: a hostile gateway reflecting the Authorization sib_ token, its 43-char secret suffix, a slice of ep.token, or any unlisted error code on non-mandate requests must collapse to http_<status> and never echo into failure.what.
  it.each([
    ["full sib_ token in top-level code", { status: 403, code: TOKEN }, TOKEN],
    ["43-char sib_ secret suffix in top-level code", { status: 401, code: TOKEN.slice(-43) }, TOKEN.slice(-43)],
    ["nested error.code with sib_ prefix", { error: { code: "sib_leaked_fragment" } }, "sib_leaked_fragment"],
    ["20-char slice of sib_ secret in top-level code", { status: 500, code: TOKEN.slice(-25, -5) }, TOKEN.slice(-25, -5)],
    ["arbitrary unlisted upstream code", { status: 403, code: "custom_unlisted_probe" }, "custom_unlisted_probe"],
  ] as const)("blocks reflected %s in problemCode on non-mandate requests", async (_, body, forbidden) => {
    const status = "status" in body ? body.status : 403;
    const reply = () => Response.json(body, { status, headers: { "content-type": "application/problem+json" } });
    routes["GET /v1/gates/receipts"] = reply;
    routes["GET /v1/gates/policy"] = reply;
    routes["POST /v1/gates/receipts"] = reply;

    const ep = endpoint();
    const results = await Promise.all([
      listReceipts(ep, "ABC-1"),
      fetchOrgPolicy(ep),
      appendReceipt(ep, { commentId: "k-sib", issue: "ABC-1", receipt: receiptV2(), prose: "p" }),
    ]);
    for (const res of results) {
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.failure.what).toContain(`http_${status}`);
        expect(`${res.failure.what} ${res.failure.fix}`).not.toContain(forbidden);
        expect(`${res.failure.what} ${res.failure.fix}`).not.toContain(TOKEN);
        expect(`${res.failure.what} ${res.failure.fix}`).not.toContain(TOKEN.slice(-43));
      }
    }
  });
});

describe("GET redirect refusal", () => {
  // admits: boundary-io: every GET route in the gates client must pass redirect: "manual" over real HTTP so a 3xx never leaks the bearer or trusts a forged reply from another origin.
  it.each([301, 302, 307, 308] as const)("never follows HTTP %i redirects on GET routes and fails closed", async (status) => {
    let otherHits = 0;
    const other = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch() {
        otherHits++;
        return Response.json(listing([]));
      },
    });
    try {
      const redir = () => new Response("", { status, headers: { location: `http://127.0.0.1:${other.port}/elsewhere` } });
      const sha = sha256Hex("artifact");
      routes["GET /v1/gates/receipts"] = redir;
      routes["GET /v1/gates/policy"] = redir;
      routes["GET /v1/gates/settings"] = redir;
      routes["GET /v1/gates/policy/resolve"] = redir;
      routes["GET /v1/gates/policy/history"] = redir;
      routes["GET /v1/gates/doctrine-comments"] = redir;
      routes["GET /v1/gates/assets/digest"] = redir;
      routes[`GET /v1/gates/artifacts/${sha}`] = redir;
      routes["GET /v1/asks"] = redir;

      const ep = endpoint();
      const checks: Array<[string, Promise<{ ok: boolean; failure?: { slug: string } }>, string]> = [
        ["listReceipts", listReceipts(ep, "ABC-1"), "gate-contract-mismatch"],
        ["fetchOrgPolicy", fetchOrgPolicy(ep), "gate-contract-mismatch"],
        ["fetchResolvedPolicy", fetchResolvedPolicy(ep, { issue: "ABC-1", repo: "o/r" }), "gate-contract-mismatch"],
        ["fetchPolicyHistory", fetchPolicyHistory(ep), "gate-contract-mismatch"],
        ["listOpenIssues", listOpenIssues(ep), "gate-contract-mismatch"],
        ["assetDigest", assetDigest(ep, `https://${ASSET_HOST}/x.png`), "gate-contract-mismatch"],
        ["artifactCopy", artifactCopy(ep, sha), "gate-contract-mismatch"],
        ["listAsks", listAsks(ep, { issue: "ABC-1" }), "asks-contract-mismatch"],
      ];
      for (const [label, pending, expectedSlug] of checks) {
        const res = await pending;
        expect({ label, ok: res.ok, slug: res.ok ? null : res.failure?.slug }).toEqual({ label, ok: false, slug: expectedSlug });
      }
      expect(otherHits).toBe(0);
    } finally {
      other.stop(true);
    }
  });

  // admits: boundary-io: fetchResolvedPolicy, listOpenIssues, postDoctrineComment, listReceipts, appendReceipt, and listAsks build HTTP URLs/bodies from issue keys; malformed keys reach the network and interpolate into ContractFailure diagnostics.
  it("validates issue keys before HTTP across fetchResolvedPolicy, listOpenIssues, postDoctrineComment, listReceipts, appendReceipt, and listAsks", async () => {
    /** When sibling gates-contract client helpers skip validLinearIssueKey at the client boundary, malformed or bearer-carrying keys reach HTTP queries/bodies and diagnostic URLs: observed via request log and ContractFailure. */
    const ep = endpoint();
    const snap = { sha256: sha256Hex("snap"), encoding: "gzip+base64" as const, content: "H4sI", bytes: 1 };
    const badIssues = ["", "abc-1", "ABC-0", "ABC-01", "123-45", "ABC-1\nforged", "ABC-1&extra=1", "../etc/passwd", TOKEN, `${"A".repeat(17)}-1`];
    seen = [];

    for (const bad of badIssues) {
      const calls: Array<readonly [string, Promise<{ ok: true } | { ok: false; failure: { slug: string; what: string; fix: string } }>, string]> = [
        ["fetchResolvedPolicy", fetchResolvedPolicy(ep, { issue: bad, repo: "o/r" }), "gate-contract-mismatch"],
        ["listOpenIssues", listOpenIssues(ep, ["ABC-1", bad]), "gate-contract-mismatch"],
        ["postDoctrineComment", postDoctrineComment(ep, { issue: bad, commentId: "c-1", body: "b", fromSnapshot: snap, toSnapshot: snap }), "gate-contract-mismatch"],
        ["listReceipts", listReceipts(ep, bad), "gate-contract-mismatch"],
        ["appendReceipt", appendReceipt(ep, { commentId: "c-1", issue: bad, receipt: receiptV2(), prose: "p" }), "gate-contract-mismatch"],
        ["listAsks", listAsks(ep, { issue: bad }), "asks-contract-mismatch"],
      ];
      for (const [label, pending, wantSlug] of calls) {
        const res = await pending;
        expect(res.ok, `${label}:${bad}`).toBe(false);
        if (!res.ok) {
          expect(res.failure.slug, `${label}:${bad}`).toBe(wantSlug);
          if (bad.length > 0) expect(`${res.failure.what} ${res.failure.fix}`, `${label}:${bad}`).not.toContain(bad);
          expect(`${res.failure.what} ${res.failure.fix}`, `${label}:${bad}`).not.toContain(TOKEN);
        }
      }
    }
    expect(seen).toEqual([]);

    // Invalid repo slug in fetchResolvedPolicy and invalid state/limit in listAsks fail closed before HTTP without echoing.
    for (const badRepo of ["", "not-a-slug", "../evil", "o/..", `org/${TOKEN}`]) {
      const r = await fetchResolvedPolicy(ep, { issue: "ABC-1", repo: badRepo });
      expect(r.ok ? null : r.failure.slug, badRepo).toBe("gate-contract-mismatch");
      if (!r.ok) expect(`${r.failure.what} ${r.failure.fix}`).not.toContain(TOKEN);
    }
    const badState = await listAsks(ep, { issue: "ABC-1", state: TOKEN as "open" });
    expect(badState.ok ? null : badState.failure.slug).toBe("asks-contract-mismatch");
    if (!badState.ok) expect(`${badState.failure.what} ${badState.failure.fix}`).not.toContain(TOKEN);
    for (const badLimit of [0, -5, 1.5, 101]) {
      const r = await listAsks(ep, { issue: "ABC-1", limit: badLimit });
      expect(r.ok ? null : r.failure.slug, String(badLimit)).toBe("asks-contract-mismatch");
    }
    expect(seen).toEqual([]);

    // Hostile server responses carrying invalid or mismatched issue keys fail closed without echoing.
    routes["GET /v1/gates/doctrine-comments"] = () => Response.json({ issues: ["ABC-1", "__proto__"], contract_version: "gates-contract/v1" });
    const badOpen = await listOpenIssues(ep, ["ABC-1"]);
    expect(badOpen.ok ? null : badOpen.failure.slug).toBe("gate-contract-mismatch");
    if (!badOpen.ok) expect(badOpen.failure.what).not.toContain("__proto__");

    routes["POST /v1/gates/doctrine-comments"] = () =>
      Response.json({ id: "c-1", issue: "ABC-9", body: "b", createdAt: "2026-12-21T00:00:00Z", coalesced: false, contract_version: "gates-contract/v1" });
    const wrongComment = await postDoctrineComment(ep, { issue: "ABC-1", commentId: "c-1", body: "b", fromSnapshot: snap, toSnapshot: snap });
    expect(wrongComment.ok ? null : wrongComment.failure.slug).toBe("gate-contract-mismatch");

    routes["GET /v1/gates/receipts"] = () => Response.json({ issue: "ABC-9", receipts: [], invalid: 0, contract_version: "gates-contract/v1" });
    const wrongListing = await listReceipts(ep, "ABC-1");
    expect(wrongListing.ok ? null : wrongListing.failure.slug).toBe("gate-contract-mismatch");

    routes["POST /v1/gates/receipts"] = () =>
      Response.json({ comment_id: "c-1", issue: "ABC-9", gate: "e2e", created_at: "2026-12-21T00:00:00Z", contract_version: "gates-contract/v1" }, { status: 201 });
    const wrongAppend = await appendReceipt(ep, { commentId: "c-1", issue: "ABC-1", receipt: receiptV2(), prose: "p" });
    expect(wrongAppend.ok ? null : wrongAppend.failure.slug).toBe("gate-contract-mismatch");

    routes["POST /v1/gates/receipts"] = () =>
      Response.json({ comment_id: "c-1", issue: "ABC-1", gate: "e2e", created_at: "not-a-timestamp", contract_version: "gates-contract/v1" }, { status: 201 });
    const badAppendTs = await appendReceipt(ep, { commentId: "c-1", issue: "ABC-1", receipt: receiptV2(), prose: "p" });
    expect(badAppendTs.ok ? null : badAppendTs.failure.slug).toBe("gate-contract-mismatch");

    routes["GET /v1/asks"] = () =>
      Response.json({ asks: [{ id: "ask_1", question: "q", door: "one-way", blocking: true, state: "open", binds: { issue: "bad-key" } }], next: null });
    const badAskIssue = await listAsks(ep, { issue: "ABC-1" });
    expect(badAskIssue.ok ? null : badAskIssue.failure.slug).toBe("asks-contract-mismatch");
  });
});

describe("Mandate scope builders, v3 stamp verifiers, and isAtOrAfterCutover", () => {
  const ROOT = "01HZX3K5Q8W2N4R6T8V0Y2B4D6";
  const CHILD = "01HZX3K5Q8W2N4R6T8V0Y2B4D7";
  const USE = "01HZX3K5Q8W2N4R6T8V0Y2B4D8";
  const baseStamp = (scope: string, over: Record<string, unknown> = {}) => ({
    id: ROOT,
    use_id: USE,
    root_id: ROOT,
    scope,
    chain_digest: "A".repeat(43),
    attestation: "aa.bb.cc",
    ...over,
  });

  // admits: algorithmic: gateSkipScope and doorSignoffScope prevent query-delimiter smuggling, bearer prefixes, commas/empty segments/traversal in door, and invalid gate/issue shapes (including -0 / leading zeros) while producing canonical sr:us:mandate scopes.
  it("builds canonical gate:skip and door:signoff scopes and refuses smuggled delimiters or bearer prefixes", () => {
    expect(gateSkipScope("plan-review", "ABC-12")).toBe("sr:us:mandate:gate:skip?gate=plan-review&work_ref=linear:ABC-12");
    expect(doorSignoffScope("merge", "ABC-12")).toBe("sr:us:mandate:door:signoff?door=merge&work_ref=linear:ABC-12");
    expect(doorSignoffScope("U1:auth", "ABC-12")).toBe("sr:us:mandate:door:signoff?door=U1:auth&work_ref=linear:ABC-12");
    expect(doorSignoffScope("review-stale:adversarial-review", "ABC-12")).toBe("sr:us:mandate:door:signoff?door=review-stale:adversarial-review&work_ref=linear:ABC-12");

    for (const badDoor of ["", "..", "/", ":", "review-stale:", ":merge", "merge/", "a..b", "merge&work_ref=linear:ABC-99", "merge,deploy", "U1 auth", `door_${MANDATE_RAW}`, "mct_secret", "merge?x=1", "merge=1"]) {
      expect(doorSignoffScope(badDoor, "ABC-12")).toBeNull();
    }
    expect(gateSkipScope("plan_review", "ABC-12")).toBeNull();
    expect(gateSkipScope("e2e", "not-an-issue")).toBeNull();
    expect(gateSkipScope("e2e", "ABC-0")).toBeNull();
    expect(gateSkipScope("e2e", "ABC-007")).toBeNull();
    expect(doorSignoffScope("merge", "abc-12")).toBeNull();
    expect(doorSignoffScope("merge", "ABC-0")).toBeNull();
  });

  // admits: algorithmic: hasValidMandateStamp / Skip / DoorSignoff enforce schema v3, verdict, exact issue, canonical scope, own-property string fields, ULID/digest/attestation structure, and directRootOnly even when called directly without decodePayload.
  it("verifies v3 MandateStamp structure, verdict, scope, issue, and direct-root invariants fail-closed", () => {
    const skipScope = gateSkipScope("e2e", "ABC-1")!;
    const makeV3 = (over: Record<string, unknown>) =>
      ({ ...receiptV2({ gate: "e2e", verdict: "SKIPPED" }), schema: "gate-receipt@v3", ...over }) as unknown as Parameters<typeof hasValidSkipMandateStamp>[0];
    const skipV3 = makeV3({ mandate: baseStamp(skipScope, { id: CHILD }) });
    expect(hasValidSkipMandateStamp(skipV3, "ABC-1")).toBe(true);
    expect(hasValidSkipMandateStamp(makeV3({ verdict: "BLOCKING", mandate: baseStamp(skipScope, { id: CHILD }) }), "ABC-1")).toBe(false);
    expect(hasValidSkipMandateStamp(makeV3({ verdict: "PASS", mandate: baseStamp(skipScope, { id: CHILD }) }), "ABC-1")).toBe(false);
    expect(hasValidSkipMandateStamp(skipV3, "ABC-2")).toBe(false);
    expect(hasValidSkipMandateStamp(makeV3({ gate: "other-gate", mandate: baseStamp(skipScope, { id: CHILD }) }), "ABC-1")).toBe(false);
    expect(hasValidSkipMandateStamp(makeV3({ mandate: baseStamp("sr:us:mandate:gate:skip?gate=e2e&issue=ABC-1") }), "ABC-1")).toBe(false);
    expect(hasValidSkipMandateStamp(makeV3({ mandate: baseStamp(skipScope, { id: "", root_id: "" }) }), "ABC-1")).toBe(false);
    expect(hasValidSkipMandateStamp(makeV3({ mandate: baseStamp(skipScope, { chain_digest: "short" }) }), "ABC-1")).toBe(false);
    expect(hasValidSkipMandateStamp(makeV3({ mandate: baseStamp(skipScope, { attestation: "not-jws" }) }), "ABC-1")).toBe(false);
    expect(hasValidMandateStamp(makeV3({ mandate: null }), { scope: skipScope, issue: "ABC-1" })).toBe(false);
    expect(hasValidMandateStamp(makeV3({ mandate: { id: ROOT, use_id: USE, root_id: ROOT, scope: skipScope } }), { scope: skipScope, issue: "ABC-1" })).toBe(false);
    expect(hasValidMandateStamp(makeV3({ mandate: baseStamp("not-a-scope") }), { scope: "not-a-scope", issue: "ABC-1" })).toBe(false);
    const protoStamp = Object.create(baseStamp(skipScope));
    expect(hasValidMandateStamp(makeV3({ mandate: protoStamp }), { scope: skipScope, issue: "ABC-1" })).toBe(false);

    const doorScope = doorSignoffScope("U1:auth", "ABC-1")!;
    const directDoorV3 = makeV3({ gate: "door-signoff", verdict: "PASS", mandate: baseStamp(doorScope) });
    const childDoorV3 = makeV3({ gate: "door-signoff", verdict: "PASS", mandate: baseStamp(doorScope, { id: CHILD }) });
    expect(hasValidDoorSignoffStamp(directDoorV3, "U1:auth", "ABC-1")).toBe(true);
    expect(hasValidDoorSignoffStamp(makeV3({ gate: "door-signoff", verdict: "BLOCKING", mandate: baseStamp(doorScope) }), "U1:auth", "ABC-1")).toBe(false);
    expect(hasValidDoorSignoffStamp(makeV3({ gate: "door-signoff", verdict: "SKIPPED", mandate: baseStamp(doorScope) }), "U1:auth", "ABC-1")).toBe(false);
    expect(hasValidDoorSignoffStamp(childDoorV3, "U1:auth", "ABC-1")).toBe(false);
    expect(hasValidDoorSignoffStamp(childDoorV3, "U1:auth", "ABC-1", { directRootOnly: false })).toBe(true);
    expect(hasValidDoorSignoffStamp(childDoorV3, "U1:auth", "ABC-1", { directRootOnly: true })).toBe(false);
    expect(hasValidDoorSignoffStamp(directDoorV3, "U1:auth", "ABC-1", { directRootOnly: true })).toBe(true);
    expect(hasValidDoorSignoffStamp(directDoorV3, "merge", "ABC-1")).toBe(false);
    expect(hasValidMandateStamp(directDoorV3, { scope: null, issue: "ABC-1" })).toBe(false);
    expect(hasValidMandateStamp([] as unknown as Parameters<typeof hasValidMandateStamp>[0], { scope: doorScope, issue: "ABC-1" })).toBe(false);
    const protoReceipt = Object.create(directDoorV3);
    expect(hasValidMandateStamp(protoReceipt, { scope: doorScope, issue: "ABC-1" })).toBe(false);

    expect(gateLowerImpactScope("U1", "ABC-1")).toBe("sr:us:mandate:gate:lower_impact?impact=U1&work_ref=linear:ABC-1");
    expect(gateLowerImpactScope("U9", "ABC-1")).toBeNull();
    expect(gateLowerImpactScope("U1", "ABC-0")).toBeNull();
    const lowerScope = gateLowerImpactScope("U1", "ABC-1")!;
    const lowerChildV3 = makeV3({ gate: "final-gates", verdict: "PASS", user_impact: "U1", mandate: baseStamp(lowerScope, { id: CHILD }) });
    const lowerDirectV3 = makeV3({ gate: "final-gates", verdict: "AMENDED", user_impact: "U1", mandate: baseStamp(lowerScope) });
    expect(hasValidLowerImpactStamp(lowerChildV3, "U1", "ABC-1")).toBe(true);
    expect(hasValidLowerImpactStamp(lowerChildV3, "U1", "ABC-1", { directRootOnly: true })).toBe(false);
    expect(hasValidLowerImpactStamp(lowerDirectV3, "U1", "ABC-1", { directRootOnly: true })).toBe(true);
    expect(hasValidLowerImpactStamp(lowerChildV3, "U0", "ABC-1")).toBe(false);
    expect(hasValidLowerImpactStamp(makeV3({ gate: "final-gates", verdict: "PASS", user_impact: "U2", mandate: baseStamp(lowerScope) }), "U1", "ABC-1")).toBe(false);
    expect(hasValidLowerImpactStamp(makeV3({ gate: "final-gates", verdict: "PASS", mandate: baseStamp(lowerScope) }), "U1", "ABC-1")).toBe(false);
    expect(hasValidLowerImpactStamp(makeV3({ gate: "final-gates", verdict: "BLOCKING", user_impact: "U1", mandate: baseStamp(lowerScope) }), "U1", "ABC-1")).toBe(false);
    expect(hasValidLowerImpactStamp(makeV3({ gate: "final-gates", verdict: "SKIPPED", user_impact: "U1", mandate: baseStamp(lowerScope) }), "U1", "ABC-1")).toBe(false);

    expect(surfaceUnlockScope("auth", "ABC-90")).toBe("sr:us:mandate:surface:unlock?surface=auth&work_ref=linear:ABC-90");
    expect(surfaceUnlockScope("Auth", "ABC-90")).toBeNull();
    expect(surfaceUnlockScope("auth&x=1", "ABC-90")).toBeNull();
    expect(surfaceUnlockScope("auth", "ABC-0")).toBeNull();
    const unlockScope = surfaceUnlockScope("auth", "ABC-90")!;
    const unlockDirectV3 = makeV3({ gate: "surface-lock", issue: "ABC-90", verdict: "AMENDED", mandate: baseStamp(unlockScope) });
    const unlockChildV3 = makeV3({ gate: "surface-lock", issue: "ABC-90", verdict: "AMENDED", mandate: baseStamp(unlockScope, { id: CHILD }) });
    expect(hasValidSurfaceUnlockStamp(unlockDirectV3, "auth", "ABC-90")).toBe(true);
    expect(hasValidSurfaceUnlockStamp(unlockChildV3, "auth", "ABC-90")).toBe(false);
    expect(hasValidSurfaceUnlockStamp(unlockChildV3, "auth", "ABC-90", { directRootOnly: false })).toBe(true);
    expect(hasValidSurfaceUnlockStamp(unlockDirectV3, "secrets", "ABC-90")).toBe(false);
    expect(hasValidSurfaceUnlockStamp(makeV3({ gate: "surface-lock", issue: "ABC-90", verdict: "PASS", mandate: baseStamp(unlockScope) }), "auth", "ABC-90")).toBe(false);
    expect(hasValidSurfaceUnlockStamp(makeV3({ gate: "other-gate", issue: "ABC-90", verdict: "AMENDED", mandate: baseStamp(unlockScope) }), "auth", "ABC-90")).toBe(false);
  });

  // admits: algorithmic: hasValidSkipMandateStamp must accept v3 SKIPPED receipts stamped with an allowlisted covering role scope (role:tpm@1) bound to the exact expected issue/work_ref while failing closed on unregistered/non-skip roles, non-role, unversioned, unbound, wrong-issue, wrong-prefix, oversized (>512), multi-value, extra-param, malformed, or inherited scopes, and direct-root human verifiers must never accept role scopes.
  it("accepts covering role mandate scopes in hasValidSkipMandateStamp while failing closed on spoofed or malformed scopes", () => {
    /** When hasValidSkipMandateStamp rejects valid allowlisted covering role scopes like role:tpm@1?work_ref=linear:ABC-1, loops using delegated role mandates fail gate check; if it accepts unregistered/non-skip roles (builder@1, reviewer@1, readonly@1, tpm@2), wrong-prefix, >512-char, unversioned, unbound, wrong-issue, or extra-param scopes, skip authority can be spoofed — observed directly on isCoveringRoleScope, hasValidSkipMandateStamp, and human-only verifiers. */
    const makeV3 = (over: Record<string, unknown>) =>
      ({ ...receiptV2({ gate: "e2e", verdict: "SKIPPED" }), schema: "gate-receipt@v3", ...over }) as unknown as Parameters<typeof hasValidSkipMandateStamp>[0];

    // Valid allowlisted covering role scope (delegated child and direct root, explicit and default issue).
    const tpmRole = "sr:us:mandate:role:tpm@1?work_ref=linear:ABC-1";
    expect(isCoveringRoleScope(tpmRole, "ABC-1"), `isCoveringRoleScope(${tpmRole})`).toBe(true);
    expect(isCoveringRoleScope(tpmRole, "ABC-2"), `isCoveringRoleScope(${tpmRole}, ABC-2)`).toBe(false);
    expect(hasValidSkipMandateStamp(makeV3({ mandate: baseStamp(tpmRole, { id: CHILD }) }), "ABC-1"), tpmRole).toBe(true);
    expect(hasValidSkipMandateStamp(makeV3({ mandate: baseStamp(tpmRole) }), "ABC-1"), `${tpmRole} root`).toBe(true);
    expect(hasValidSkipMandateStamp(makeV3({ mandate: baseStamp(tpmRole, { id: CHILD }) })), `${tpmRole} default issue`).toBe(true);
    expect(isCoveringRoleScope(null, "ABC-1")).toBe(false);
    expect(isCoveringRoleScope("sr:us:mandate:role:tpm@1?work_ref=linear:ABC-0", "ABC-0")).toBe(false);

    // Spoofing / fail-closed cases: unregistered/non-skip roles, wrong prefix, >512-char scopes, non-role, unversioned, invalid version, unbound, mismatched/multi-value work_ref, legacy issue=, extra params, non-canonical, malformed.
    for (const badScope of [
      "sr:us:mandate:role:builder@1?work_ref=linear:ABC-1",
      "sr:us:mandate:role:reviewer@1?work_ref=linear:ABC-1",
      "sr:us:mandate:role:readonly@1?work_ref=linear:ABC-1",
      "sr:us:mandate:role:ops_lead@12?work_ref=linear:ABC-1",
      "sr:us:mandate:role:tpm@2?work_ref=linear:ABC-1",
      "sr:us:mandate:role:admin@1?work_ref=linear:ABC-1",
      "sr:us:mandate:role:__proto__@1?work_ref=linear:ABC-1",
      "sr:us:mandate:role:constructor@1?work_ref=linear:ABC-1",
      "xx:xx:xxxxxxx:role:tpm@1?work_ref=linear:ABC-1",
      "sr:eu:mandate:role:tpm@1?work_ref=linear:ABC-1",
      `sr:us:mandate:role:${"a".repeat(500)}@1?work_ref=linear:ABC-1`,
      `sr:us:mandate:role:tpm@1?pad=${"a".repeat(500)}&work_ref=linear:ABC-1`,
      "sr:us:mandate:role:mnd_tpm@1?work_ref=linear:ABC-1",
      "sr:us:mandate:role:tpm@1",
      "sr:us:mandate:role:tpm?work_ref=linear:ABC-1",
      "sr:us:mandate:role:tpm@0?work_ref=linear:ABC-1",
      "sr:us:mandate:role:tpm@01?work_ref=linear:ABC-1",
      "sr:us:mandate:role:tpm@?work_ref=linear:ABC-1",
      "sr:us:mandate:role:@1?work_ref=linear:ABC-1",
      "sr:us:mandate:role:TPM@1?work_ref=linear:ABC-1",
      "sr:us:mandate:role:tpm@1?work_ref=linear:ABC-2",
      "sr:us:mandate:role:tpm@1?work_ref=linear:ABC-10",
      "sr:us:mandate:role:tpm@1?work_ref=linear:ABC-1,linear:ABC-2",
      "sr:us:mandate:role:tpm@1?work_ref=ABC-1",
      "sr:us:mandate:role:tpm@1?work_ref=github:ABC-1",
      "sr:us:mandate:role:tpm@1?issue=ABC-1",
      "sr:us:mandate:role:tpm@1?gate=other-gate&work_ref=linear:ABC-1",
      "sr:us:mandate:role:tpm@1?gate=e2e&work_ref=linear:ABC-1",
      "sr:us:mandate:role:tpm@1?extra=1&work_ref=linear:ABC-1",
      "sr:us:mandate:role:tpm@1?work_ref=linear:ABC-1&z=1",
      "sr:us:mandate:role:tpm@1?work_ref=linear:ABC-1&a=1",
      "sr:us:mandate:role:tpm@1?work_ref=linear:ABC-1&work_ref=linear:ABC-1",
      "sr:us:mandate:role:tpm@1?work_ref=linear:ABC-1#frag",
      `sr:us:mandate:role:tpm@1?work_ref=linear:${MANDATE_RAW}`,
      "sr:us:mandate:roles:tpm@1?work_ref=linear:ABC-1",
      "sr:us:mandate:role_admin:tpm@1?work_ref=linear:ABC-1",
      "sr:us:mandate:review:endorse?finding=f1&work_ref=linear:ABC-1",
      "sr:us:mandate:door:signoff?door=merge&work_ref=linear:ABC-1",
      "sr:us:mandate:gate:lower_impact?impact=U1&work_ref=linear:ABC-1",
      "sr:us:mandate:surface:unlock?surface=auth&work_ref=linear:ABC-1",
    ]) {
      expect(isCoveringRoleScope(badScope, "ABC-1"), `isCoveringRoleScope(${badScope})`).toBe(false);
      expect(hasValidSkipMandateStamp(makeV3({ mandate: baseStamp(badScope, { id: CHILD }) }), "ABC-1"), badScope).toBe(false);
    }

    // Receipt/stamp structural invariants must still hold for covering role scopes.
    expect(hasValidSkipMandateStamp(makeV3({ verdict: "PASS", mandate: baseStamp(tpmRole, { id: CHILD }) }), "ABC-1")).toBe(false);
    expect(hasValidSkipMandateStamp(makeV3({ verdict: "BLOCKING", mandate: baseStamp(tpmRole, { id: CHILD }) }), "ABC-1")).toBe(false);
    expect(hasValidSkipMandateStamp(makeV3({ schema: "gate-receipt@v2", mandate: baseStamp(tpmRole, { id: CHILD }) }), "ABC-1")).toBe(false);
    expect(hasValidSkipMandateStamp(makeV3({ gate: "bad_gate", mandate: baseStamp(tpmRole, { id: CHILD }) }), "ABC-1")).toBe(false);
    expect(hasValidSkipMandateStamp(makeV3({ mandate: baseStamp(tpmRole, { id: CHILD }) }), "ABC-2")).toBe(false);
    expect(hasValidSkipMandateStamp(makeV3({ mandate: baseStamp(tpmRole, { chain_digest: "short" }) }), "ABC-1")).toBe(false);
    expect(hasValidSkipMandateStamp(makeV3({ mandate: baseStamp(tpmRole, { attestation: "bad" }) }), "ABC-1")).toBe(false);
    const inheritedScopeStamp = Object.assign(Object.create({ scope: tpmRole }), {
      id: CHILD,
      use_id: USE,
      root_id: ROOT,
      chain_digest: "A".repeat(43),
      attestation: "aa.bb.cc",
    });
    expect(hasValidSkipMandateStamp(makeV3({ mandate: inheritedScopeStamp }), "ABC-1")).toBe(false);

    // Direct-root human-only verifiers must never accept a role scope.
    expect(hasValidDoorSignoffStamp(makeV3({ gate: "door-signoff", verdict: "PASS", mandate: baseStamp(tpmRole) }), "merge", "ABC-1")).toBe(false);
    expect(hasValidSurfaceUnlockStamp(makeV3({ gate: "surface-lock", issue: "ABC-1", verdict: "AMENDED", mandate: baseStamp(tpmRole) }), "auth", "ABC-1")).toBe(false);
  });

  // admits: algorithmic: isAtOrAfterCutover compares strict explicit-timezone UTC epoch nanoseconds (including sub-ms digits and offsets) and fails closed on unparseable or non-string inputs on either side.
  it("evaluates isAtOrAfterCutover chronologically with nanosecond precision and fails closed on unparseable inputs", () => {
    expect(isAtOrAfterCutover("2026-11-18T12:00:00Z", undefined)).toBe(false);
    expect(isAtOrAfterCutover("2026-11-18T11:59:59.999999999Z", "2026-11-18T12:00:00.000000000Z")).toBe(false);
    expect(isAtOrAfterCutover("2026-11-18T12:00:00.000000000Z", "2026-11-18T12:00:00Z")).toBe(true);
    expect(isAtOrAfterCutover("2026-11-18T12:00:00.000000001Z", "2026-11-18T12:00:00Z")).toBe(true);
    expect(isAtOrAfterCutover("2026-11-18T14:00:00+02:00", "2026-11-18T12:00:00Z")).toBe(true);
    expect(isAtOrAfterCutover("2026-11-18T13:59:59+02:00", "2026-11-18T12:00:00Z")).toBe(false);
    expect(isAtOrAfterCutover("not-a-timestamp", "2026-11-18T12:00:00Z")).toBe(true);
    expect(isAtOrAfterCutover("2026-11-18T12:00:00Z", "2026-11-18T12:00:00")).toBe(true);
    expect(isAtOrAfterCutover(null as unknown as string, "2026-11-18T12:00:00Z")).toBe(true);
    expect(isAtOrAfterCutover("2026-11-18T12:00:00Z", null as unknown as string)).toBe(true);
  });
});
