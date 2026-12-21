/**
 * The gates client's `/v1/linear` routes and the yak lookup (docs/dev/GATES-CLIENT.md), and the
 * bounded 429 retry every verb shares (`retryRateLimited`).
 *
 * The seam is the client function over a loopback `Bun.serve` standing in for the gateway: every
 * request crosses real HTTP, and the server records what it was sent. The request keys and reply
 * shapes are the gateway's `linear-contract/v1` (`ClaimBody`, `ReleaseBody`, `CommentBody`,
 * `TransitionBody`). The bearer is assembled at runtime so no literal trips a secret scanner.
 */

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "bun:test";
import {
  claimIssue,
  commentIssue,
  type GatesEndpoint,
  gatesEndpoint,
  getIssue,
  releaseIssue,
  resolveYakIssue,
  retryRateLimited,
  transitionIssue,
} from "eris/gates-contract";

const TOKEN = ["sib", "01HZX3K5Q8W2N4R6T8V0Y2B4D6", "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_AbCdE"].join("_");
const V1 = "linear-contract/v1";
const SHA = "a".repeat(6) + "0".repeat(6);

interface Seen {
  method: string;
  path: string;
  headers: Headers;
  body: unknown;
}

type Route = (req: Seen) => Response;

let server: ReturnType<typeof Bun.serve>;
let routes: Record<string, Route>;
let seen: Seen[];

const problem = (status: number, code: string, extra: Record<string, unknown> = {}, headers: Record<string, string> = {}) =>
  Response.json({ type: "about:blank", status, code, ...extra }, { status, headers: { "content-type": "application/problem+json", ...headers } });

beforeAll(() => {
  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const url = new URL(req.url);
      const text = await req.text();
      seen.push({ method: req.method, path: url.pathname, headers: req.headers, body: text === "" ? undefined : JSON.parse(text) });
      const route = routes[`${req.method} ${url.pathname}`];
      return route ? route(seen[seen.length - 1]!) : problem(404, "not_found");
    },
  });
});

afterAll(() => server.stop(true));

beforeEach(() => {
  routes = {};
  seen = [];
});

const endpoint = (): GatesEndpoint => {
  const ep = gatesEndpoint(`http://127.0.0.1:${server.port}`, TOKEN);
  if (!ep.ok) throw new Error(ep.failure.what);
  return ep.value;
};

const CLAIM = { issue: "ABC-7", loop: "one-shot", runtime: "claude", session_id: null, pr_url: null, claimed_at: "2026-11-17T12:00:00Z", expires_at: "2026-11-17T16:00:00Z", agent_session_id: null };
const ISSUE = { id: "i1", identifier: "ABC-7", title: "t", url: "u", state: { id: "s1", name: "Todo", type: "unstarted" }, team: { id: "t1", key: "ABC" }, parent: { id: "p1", identifier: "ABC-1", state: { id: "s0", name: "Backlog", type: "backlog" } } };

describe("the /v1/linear routes", () => {
  it("sends each route's body keys exactly, on the bearer, and decodes each reply", async () => {
    /** When a request carries a key the gateway's body schema does not name (or misses one), the route answers 400 and no loop can claim, release, comment or move an issue: observed on the bodies the loopback gateway records. */
    routes["POST /v1/linear/issues/ABC-7/claim"] = () => Response.json({ claim: CLAIM, delegate_status: "pending", bundle_sha: SHA, contract_version: V1 }, { status: 201 });
    routes["POST /v1/linear/issues/ABC-7/release"] = () => Response.json({ released: false, reason: "superseded", contract_version: V1 });
    routes["POST /v1/linear/issues/ABC-7/comments"] = () => Response.json({ comment: { id: "c1", createdAt: "2026-11-17T12:00:00Z", body: "hi" }, contract_version: V1 });
    routes["POST /v1/linear/issues/ABC-7/transition"] = () => Response.json({ issue: ISSUE, contract_version: V1 });
    routes["GET /v1/linear/issues/ABC-7"] = () => Response.json({ issue: { ...ISSUE, labels: { nodes: [], pageInfo: { hasNextPage: false } } }, contract_version: V1 });
    const ep = endpoint();

    const reserved = await claimIssue(ep, "ABC-7", { claimId: "claim-0001", loop: "one-shot", runtime: "claude" });
    const bound = await claimIssue(ep, "ABC-7", { claimId: "claim-0001", loop: "one-shot", runtime: "claude", sessionId: "job00001" });
    const released = await releaseIssue(ep, "ABC-7", { claimId: "claim-0001", outcome: "handed_back", body: "done" });
    const blank = await releaseIssue(ep, "ABC-7", { claimId: "claim-0001", outcome: "aborted" });
    const comment = await commentIssue(ep, "ABC-7", "hi");
    const moved = await transitionIssue(ep, "ABC-7", { type: "started", name: "In Progress" });
    const read = await getIssue(ep, "ABC-7");

    expect(seen.map((s) => [s.method, s.path, s.body])).toEqual([
      ["POST", "/v1/linear/issues/ABC-7/claim", { claim_id: "claim-0001", loop: "one-shot", runtime: "claude" }],
      ["POST", "/v1/linear/issues/ABC-7/claim", { claim_id: "claim-0001", loop: "one-shot", runtime: "claude", session_id: "job00001" }],
      ["POST", "/v1/linear/issues/ABC-7/release", { claim_id: "claim-0001", outcome: "handed_back", body: "done" }],
      ["POST", "/v1/linear/issues/ABC-7/release", { claim_id: "claim-0001", outcome: "aborted" }],
      ["POST", "/v1/linear/issues/ABC-7/comments", { body: "hi" }],
      ["POST", "/v1/linear/issues/ABC-7/transition", { state_type: "started", state: "In Progress" }],
      ["GET", "/v1/linear/issues/ABC-7", undefined],
    ]);
    expect(seen.every((s) => s.headers.get("authorization") === `Bearer ${TOKEN}`)).toBe(true);
    expect(reserved).toEqual({ ok: true, value: { claim: CLAIM, delegateStatus: "pending", bundleSha: SHA } });
    expect(bound.ok).toBe(true);
    expect(released).toEqual({ ok: true, value: { released: false, reason: "superseded" } });
    expect(blank.ok).toBe(true);
    expect(comment).toEqual({ ok: true, value: { id: "c1" } });
    expect(moved).toEqual({ ok: true, value: { identifier: "ABC-7", state: { name: "Todo", type: "unstarted" }, parent: { identifier: "ABC-1", state: { name: "Backlog", type: "backlog" } } } });
    expect(read).toEqual(moved);
  });

  it("maps the gateway's refusals to their slugs: another holder, an unknown issue or state, a rate limit, a reply off the contract", async () => {
    /** When a refusal reaches the verb as a generic mismatch, an operator cannot tell another loop's claim from a typo or a contract skew, and the hand-back retry never sees the 429: observed on each failure's slug, its holder text and its retryAfterMs. */
    const holder = { loop: "fixer", runtime: "claude", session_id: "job00002", claimed_at: "2026-11-17T11:00:00Z", expires_at: "2026-11-17T15:00:00Z" };
    routes["POST /v1/linear/issues/ABC-7/claim"] = () => problem(409, "issue_already_claimed", { fields: { holder } });
    routes["GET /v1/linear/issues/ABC-8"] = () => problem(404, "issue_not_found");
    routes["POST /v1/linear/issues/ABC-7/transition"] = () => problem(404, "state_not_found");
    routes["POST /v1/linear/issues/ABC-7/comments"] = () => problem(429, "rate_limited", {}, { "retry-after": "7" });
    routes["GET /v1/linear/issues/ABC-7"] = () => Response.json({ issue: ISSUE });
    const ep = endpoint();

    const claimed = await claimIssue(ep, "ABC-7", { claimId: "claim-0001", loop: "one-shot", runtime: "claude" });
    expect(claimed.ok ? null : claimed.failure.slug).toBe("linear-issue-claimed");
    expect(claimed.ok ? "" : claimed.failure.what).toContain("loop fixer");
    expect(claimed.ok ? "" : claimed.failure.what).toContain("session job00002");
    expect(claimed.ok ? "" : claimed.failure.what).toContain("2026-11-17T15:00:00Z");

    const missing = await getIssue(ep, "ABC-8");
    expect(missing.ok ? null : missing.failure.slug).toBe("linear-issue-not-found");
    const state = await transitionIssue(ep, "ABC-7", { type: "started", name: "In Progress" });
    expect(state.ok ? null : state.failure.slug).toBe("linear-state-not-found");
    const limited = await commentIssue(ep, "ABC-7", "hi");
    expect(limited.ok ? null : [limited.failure.slug, limited.failure.retryAfterMs]).toEqual(["linear-rate-limited", 7000]);
    const unversioned = await getIssue(ep, "ABC-7");
    expect(unversioned.ok ? null : unversioned.failure.slug).toBe("gate-contract-mismatch");
  });

  // admits: boundary-io: claimIssue 409 must validate fields.holder against bounded single-line identifiers/timestamps and reject bearer prefixes or ep.token secret reflection before interpolating into ContractFailure.what while still returning linear-issue-claimed.
  it("sanitizes or omits unsafe 409 fields.holder values without reflecting control chars, over-long text, or bearers", async () => {
    /** When an upstream 409 issue_already_claimed carries newlines, ANSI escapes, oversized strings, bad timestamps, bearer prefixes, or the caller's bearer secret suffix in fields.holder, interpolating verbatim forges failure-block lines or leaks credentials: observed on claimIssue's slug and what text over loopback HTTP. */
    const secretSuffix = TOKEN.slice(-43);
    const fakeMandate = ["mnd", "01HZX3K5Q8W2N4R6T8V0Y2B4D6", "B".repeat(43)].join("_");
    const fakeGithub = ["ghp", "x".repeat(36)].join("_");
    const fakeAws = ["AKIA", "0123456789AB"].join("");
    const fakeSlack = ["xoxb", "1234567890-abcdef"].join("-");
    const fakeLinear = ["lin", "api", "abcdef0123456789"].join("_");
    const valid = {
      loop: "one-shot",
      runtime: "opencode",
      session_id: "ses_abc123:block-1",
      claimed_at: "2026-11-17T11:00:00+00:00",
      expires_at: "2026-11-17T15:00:00.250Z",
    };
    const ep = endpoint();

    // Valid bounded holder with session_id (including ses_ and colon) and explicit-TZ timestamps renders normally.
    routes["POST /v1/linear/issues/ABC-7/claim"] = () => problem(409, "issue_already_claimed", { fields: { holder: valid } });
    const okHolder = await claimIssue(ep, "ABC-7", { claimId: "claim-0001", loop: "one-shot", runtime: "claude" });
    expect(okHolder.ok ? null : okHolder.failure.slug).toBe("linear-issue-claimed");
    expect(okHolder.ok ? "" : okHolder.failure.what).toBe("ABC-7 is claimed by loop one-shot (runtime opencode, session ses_abc123:block-1) since 2026-11-17T11:00:00+00:00, until 2026-11-17T15:00:00.250Z");

    // Valid holder with null session_id renders "none bound".
    routes["POST /v1/linear/issues/ABC-7/claim"] = () => problem(409, "issue_already_claimed", { fields: { holder: { ...valid, session_id: null } } });
    const nullSession = await claimIssue(ep, "ABC-7", { claimId: "claim-0001", loop: "one-shot", runtime: "claude" });
    expect(nullSession.ok ? "" : nullSession.failure.what).toContain("session none bound");

    const unsafeCases: ReadonlyArray<readonly [string, unknown, string]> = [
      ["newline forged slug in loop", { ...valid, loop: "fixer\nslug: forged" }, "slug: forged"],
      ["ANSI escape in runtime", { ...valid, runtime: "claude\x1b[31m" }, "\x1b"],
      ["over-long session_id", { ...valid, session_id: "s".repeat(129) }, "s".repeat(32)],
      ["invalid claimed_at", { ...valid, claimed_at: "yesterday\nforged" }, "yesterday"],
      ["timezone-less expires_at", { ...valid, expires_at: "2026-11-17T15:00:00" }, "2026-11-17T15:00:00"],
      ["full sib_ bearer in session_id", { ...valid, session_id: TOKEN }, TOKEN],
      ["bare 43-char ep.token secret suffix in session_id", { ...valid, session_id: secretSuffix }, secretSuffix],
      ["42-of-43-char ep.token secret slice", { ...valid, session_id: secretSuffix.slice(0, 42) }, secretSuffix.slice(0, 42)],
      ["pre-underscore segment of base64url secret", { ...valid, session_id: secretSuffix.slice(0, 20) }, secretSuffix.slice(0, 20)],
      ["split ep.token secret with delimiter", { ...valid, loop: `${secretSuffix.slice(0, 22)}-`, runtime: secretSuffix.slice(22), session_id: null }, secretSuffix.slice(0, 22)],
      ["split ep.token secret in reversed order", { ...valid, loop: secretSuffix.slice(22), runtime: secretSuffix.slice(0, 22), session_id: null }, secretSuffix.slice(22)],
      ["mnd_ bearer prefix in loop", { ...valid, loop: fakeMandate.slice(0, 40) }, fakeMandate.slice(0, 12)],
      ["ghp_ prefix in session_id", { ...valid, session_id: fakeGithub }, fakeGithub],
      ["AKIA prefix in session_id", { ...valid, session_id: fakeAws }, fakeAws],
      ["xoxb- prefix in session_id", { ...valid, session_id: fakeSlack }, fakeSlack],
      ["lin_api_ prefix in session_id", { ...valid, session_id: fakeLinear }, fakeLinear],
      ["missing holder object", undefined, "undefined"],
    ];

    for (const [label, holder, forbidden] of unsafeCases) {
      routes["POST /v1/linear/issues/ABC-7/claim"] = () => problem(409, "issue_already_claimed", holder === undefined ? {} : { fields: { holder } });
      const res = await claimIssue(ep, "ABC-7", { claimId: "claim-0001", loop: "one-shot", runtime: "claude" });
      expect(res.ok, label).toBe(false);
      if (!res.ok) {
        expect(res.failure.slug, label).toBe("linear-issue-claimed");
        expect(res.failure.what, label).toBe("ABC-7 is already claimed by another loop (holder details omitted)");
        expect(`${res.failure.what} ${res.failure.fix}`, label).not.toContain(forbidden);
      }
    }

    // Non-sib 64-hex token prefix reflection is also caught by the 10-char sliding window.
    const hexTok = "0123456789abcdef".repeat(4);
    const hexEp = gatesEndpoint(`http://127.0.0.1:${server.port}`, hexTok);
    if (!hexEp.ok) throw new Error(hexEp.failure.what);
    routes["POST /v1/linear/issues/ABC-7/claim"] = () => problem(409, "issue_already_claimed", { fields: { holder: { ...valid, session_id: hexTok.slice(0, 42) } } });
    const hexRes = await claimIssue(hexEp.value, "ABC-7", { claimId: "claim-0001", loop: "one-shot", runtime: "claude" });
    expect(hexRes.ok ? "" : hexRes.failure.what).toBe("ABC-7 is already claimed by another loop (holder details omitted)");
  });

  // admits: boundary-io: direct library callers passing malformed, control-char, path-traversal, or bearer-shaped issue keys must fail closed before any network call or ContractFailure.what interpolation without echoing the refused key.
  it("refuses malformed issue keys across claimIssue and sibling /v1/linear helpers without sending requests or echoing the key", async () => {
    /** When claimIssue or sibling Linear helpers accept arbitrary strings as key, direct callers can inject newlines/ANSI escapes into ContractFailure.what or send malformed paths: observed on Outcome slug/what and loopback request count. */
    const ep = endpoint();
    const badKeys = [
      "ABC-7\nslug: forged",
      "ABC-7\x1b[31m",
      "abc-7",
      "ABC-0",
      "123-456",
      "../admin",
      "ABC/7",
      "",
      "A".repeat(17) + "-1",
      "ABC-" + "1".repeat(10),
      TOKEN,
    ];
    for (const bad of badKeys) {
      const before = seen.length;
      const results = await Promise.all([
        claimIssue(ep, bad, { claimId: "claim-0001", loop: "one-shot", runtime: "claude" }),
        getIssue(ep, bad),
        releaseIssue(ep, bad, { claimId: "claim-0001", outcome: "aborted" }),
        commentIssue(ep, bad, "hi"),
        transitionIssue(ep, bad, { type: "started" }),
      ]);
      expect(seen.length, bad).toBe(before);
      for (const r of results) {
        expect(r.ok, bad).toBe(false);
        if (!r.ok) {
          expect(r.failure.slug, bad).toBe("gate-contract-mismatch");
          if (bad.length > 0) expect(`${r.failure.what} ${r.failure.fix}`, bad).not.toContain(bad);
        }
      }
    }

    // Valid alphanumeric team key (e.g. 4U-12) still reaches the gateway.
    routes["GET /v1/linear/issues/4U-12"] = () => Response.json({ issue: { identifier: "4U-12", state: { name: "Todo", type: "unstarted" }, parent: null }, contract_version: "linear-contract/v1" });
    const okKey = await getIssue(ep, "4U-12");
    expect(okKey.ok).toBe(true);
  });

  // admits: boundary-io: transitionIssue must strip control chars/ANSI escapes, cap length, and omit ep.token echoes when interpolating caller-supplied to.name into linear-state-not-found ContractFailure.what over HTTP.
  it("sanitizes and bounds caller-supplied to.name in transitionIssue state_not_found errors without echoing control chars or bearers", async () => {
    /** When transitionIssue interpolates unsanitized to.name into ContractFailure.what on 404 state_not_found, newlines/ANSI escapes forge failure-block lines and bearer strings leak: observed on failure.what over loopback HTTP. */
    routes["POST /v1/linear/issues/ABC-7/transition"] = () => problem(404, "state_not_found");
    const ep = endpoint();
    const secretSlice = TOKEN.slice(-20);

    const ctrl = await transitionIssue(ep, "ABC-7", { type: "started", name: "In\nProgress\x1b[31m" });
    expect(ctrl.ok).toBe(false);
    if (!ctrl.ok) {
      expect(ctrl.failure.slug).toBe("linear-state-not-found");
      expect(ctrl.failure.what).toBe("ABC-7's team has no In Progress state (started)");
      expect(ctrl.failure.what).not.toContain("\n");
      expect(ctrl.failure.what).not.toContain("\x1b");
    }

    const emptyAfterStrip = await transitionIssue(ep, "ABC-7", { type: "started", name: "\n\r\t\x1b[2J" });
    expect(emptyAfterStrip.ok ? "" : emptyAfterStrip.failure.what).toBe("ABC-7's team has no started state (started)");

    const longName = "S".repeat(250);
    const bounded = await transitionIssue(ep, "ABC-7", { type: "started", name: longName });
    expect(bounded.ok ? "" : bounded.failure.what).toBe(`ABC-7's team has no ${"S".repeat(128)} state (started)`);

    for (const poisoned of [TOKEN, secretSlice, ["mnd", "01HZX3K5Q8W2N4R6T8V0Y2B4D6", "B".repeat(43)].join("_"), `${secretSlice.slice(0, 8)} ${secretSlice.slice(8)}`, `In\u202eProgress`]) {
      const res = await transitionIssue(ep, "ABC-7", { type: "started", name: poisoned });
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.failure.what).not.toContain(secretSlice);
        expect(res.failure.what).not.toContain("\u202e");
        expect(res.failure.what).not.toContain(TOKEN);
      }
    }

    // Invalid runtime to.type is refused before any HTTP request without echoing the refused value.
    const before = seen.length;
    const badType = await transitionIssue(ep, "ABC-7", { type: "started\nslug: forged" as unknown as "started" });
    expect(seen.length).toBe(before);
    expect(badType.ok).toBe(false);
    if (!badType.ok) {
      expect(badType.failure.slug).toBe("gate-contract-mismatch");
      expect(badType.failure.what).not.toContain("forged");
    }
  });
});

describe("resolveYakIssue", () => {
  it("reads a ULID on /v1 and a UUID on /v0: the observation's cluster, then its current issue", async () => {
    /** When the lookup reads the wrong version's routes or skips the cluster hop, a yak id launches nothing or the wrong issue: observed on the paths asked and the key returned. */
    const ulid = "01HZX3K5Q8W2N4R6T8V0Y2B4D7";
    const uuid = "0f8fad5b-d9cb-469f-a165-70867728950e";
    routes[`GET /v1/yaks/observations/${ulid}`] = () => Response.json({ cluster_id: "c-1" });
    routes["GET /v1/yaks/clusters/c-1"] = () => Response.json({ current_issue_identifier: "ABC-9" });
    routes[`GET /v0/yaks/observations/${uuid}`] = () => Response.json({ cluster_id: "c-2" });
    routes["GET /v0/yaks/clusters/c-2"] = () => Response.json({ current_issue_identifier: null });
    const ep = endpoint();

    expect(await resolveYakIssue(ep, ulid)).toEqual({ ok: true, value: "ABC-9" });
    const pending = await resolveYakIssue(ep, uuid);
    expect(pending.ok ? null : pending.failure.slug).toBe("yak-unresolved");
    expect(seen.map((s) => s.path)).toEqual([`/v1/yaks/observations/${ulid}`, "/v1/yaks/clusters/c-1", `/v0/yaks/observations/${uuid}`, "/v0/yaks/clusters/c-2"]);
  });

  // admits: boundary-io: resolveYakIssue must validate caller id against YAK_ULID_RE/YAK_UUID_RE and server cluster_id as a bounded single path segment (never . or .., no slashes/control chars/bearer echoes) before sending requests or interpolating errors.
  it("refuses malformed yak ids and path-traversal or malformed cluster_ids without follow-up requests or echoing rejected values", async () => {
    /** When resolveYakIssue skips id or cluster_id validation, malformed ids inject control chars into ContractFailure.what and cluster_id=".." traverses to /v1/yaks/ carrying Authorization: Bearer: observed on loopback request paths and Outcome failures. */
    const ep = endpoint();
    const ulid = "01HZX3K5Q8W2N4R6T8V0Y2B4D7";
    const badIds = ["", "bad\nslug: forged", "bad\x1b[31m", "../admin", "not-a-ulid-or-uuid", "01HZX3K5Q8W2N4R6T8V0Y2B4D", TOKEN];
    for (const badId of badIds) {
      const before = seen.length;
      const res = await resolveYakIssue(ep, badId);
      expect(seen.length, badId).toBe(before);
      expect(res.ok, badId).toBe(false);
      if (!res.ok) {
        expect(res.failure.slug, badId).toBe("gate-contract-mismatch");
        if (badId.length > 0) expect(`${res.failure.what} ${res.failure.fix}`, badId).not.toContain(badId);
      }
    }

    const secret43 = TOKEN.slice(-43);
    const dotSplitSecret = `${secret43.slice(0, 9)}.${secret43.slice(9, 18)}.${secret43.slice(18, 27)}.${secret43.slice(27, 36)}.${secret43.slice(36)}`;
    const badClusters = [
      ".",
      "..",
      "../admin",
      "a/b",
      "a\\b",
      "%2e%2e",
      "c-1?x=1",
      "c-1#frag",
      "c-1\nforged",
      "c-1\x1b[31m",
      " c-1",
      "c-1 ",
      "c".repeat(129),
      TOKEN,
      TOKEN.slice(-20),
      dotSplitSecret,
      secret43.toUpperCase(),
    ];
    routes["GET /v1/yaks/"] = () => Response.json({ current_issue_identifier: "TRAVERSED-1" });
    for (const badCluster of badClusters) {
      seen.length = 0;
      routes[`GET /v1/yaks/observations/${ulid}`] = () => Response.json({ cluster_id: badCluster });
      const res = await resolveYakIssue(ep, ulid);
      expect(seen.map((s) => s.path), badCluster).toEqual([`/v1/yaks/observations/${ulid}`]);
      expect(res.ok, badCluster).toBe(false);
      if (!res.ok) {
        expect(res.failure.slug, badCluster).toBe("gate-contract-mismatch");
        expect(res.failure.what, badCluster).toBe(`the gateway answered the lookup of yak ${ulid} with an invalid cluster_id`);
      }
    }

    // Invalid server-returned current_issue_identifier (e.g. echoed bearer or malformed key) fails closed without echoing it.
    for (const badIssue of [TOKEN, "not-an-issue", "ABC-0", "ABC-1\nforged"]) {
      routes[`GET /v1/yaks/observations/${ulid}`] = () => Response.json({ cluster_id: "c-1" });
      routes["GET /v1/yaks/clusters/c-1"] = () => Response.json({ current_issue_identifier: badIssue });
      const res = await resolveYakIssue(ep, ulid);
      expect(res.ok, badIssue).toBe(false);
      if (!res.ok) {
        expect(res.failure.slug, badIssue).toBe("gate-contract-mismatch");
        expect(res.failure.what, badIssue).toBe(`the gateway answered the lookup of yak ${ulid}'s cluster with an invalid issue key`);
      }
    }
  });

  it("never follows a redirect, so the bearer cannot be carried to another host", async () => {
    /** When the lookup follows a 3xx, the login bearer is sent on to whatever host the redirect names: observed on the requests the loopback sees (no follow-up) and the failure. */
    const ulid = "01HZX3K5Q8W2N4R6T8V0Y2B4D7";
    routes[`GET /v1/yaks/observations/${ulid}`] = () => new Response(null, { status: 302, headers: { location: `http://127.0.0.1:${server.port}/elsewhere` } });
    routes["GET /elsewhere"] = () => Response.json({ cluster_id: "c-1" });
    const r = await resolveYakIssue(endpoint(), ulid);
    expect(r.ok).toBe(false);
    expect(seen.map((s) => s.path)).toEqual([`/v1/yaks/observations/${ulid}`]);
  });
});

describe("retryRateLimited", () => {
  it("retries only a rate-limited failure, waits the reply's Retry-After, and stops at the bound", async () => {
    /** When a 429 is not retried (or anything else is), a hand-back shed by the gateway's rate limit is lost, or a refused write is repeated: observed on the attempt count, the waits and the outcome. */
    const limited = { ok: false as const, failure: { slug: "linear-rate-limited", what: "w", fix: "f", docs: "d", exit: 3 as const, retryAfterMs: 4000 } };
    const waits: number[] = [];
    let calls = 0;
    const opts = { delaysMs: [1000, 2000], maxWaitMs: 60_000, sleep: async (ms: number) => void waits.push(ms), jitter: () => 0 };

    const gaveUp = await retryRateLimited(async () => (calls++, limited), opts);
    expect(gaveUp).toEqual(limited);
    expect(calls).toBe(3);
    expect(waits).toEqual([4000, 4000]);

    calls = 0;
    const refused = { ok: false as const, failure: { slug: "gate-contract-mismatch", what: "w", fix: "f", docs: "d", exit: 3 as const } };
    expect(await retryRateLimited(async () => (calls++, refused), opts)).toEqual(refused);
    expect(calls).toBe(1);

    calls = 0;
    expect(await retryRateLimited(async () => (calls++ === 0 ? limited : { ok: true as const, value: 5 }), opts)).toEqual({ ok: true, value: 5 });
    expect(calls).toBe(2);
  });
});
