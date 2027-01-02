/**
 * A loopback stand-in for the hosted asks service, written from the service's behaviour and not from
 * eris's client, so the client is tested against the service. Plug `asksGatewayAnswer` into `startRegistry`.
 *
 *   POST /v1/asks               CreateInput: non-blank question, options
 *        [{id, label}] (two or more, or none and free_text: true, distinct ids),
 *        recommend an option id, door, binds.issue a Linear key; stores the
 *        record with schema "ask@1", a ULID id, state open, recommend/answer
 *        null when unset, and the verified principal appended to asker; answers
 *        201 with the bare record plus `notice`. Else 422 ask_invalid. A
 *        `sign_url` is kept only when it is `${DASH_ORIGIN}/mandate/requests/<ULID>`,
 *        else 400 invalid_request.
 *   GET  /v1/asks/:id           200 bare record | 404 ask_not_found | 400 (not a ULID)
 *   GET  /v1/asks?issue=&state=&blocking=&limit=&cursor=   200 { asks, next }
 *   POST /v1/asks/:id/withdraw  200 bare record | 404 | 409 ask_not_open |
 *        403 human_required (a one-way ask, principal not a user)
 *
 * Errors are problem+json with a `code`: a wrong bearer is 401 invalid_token;
 * `fail` forces a status/code on every route; `rateLimited` answers 429 with
 * `Retry-After: 60`; `failNext` fails only the next N requests.
 */

import type { AskState } from "../../plugins/ask/contract";
import { clusterKey, timeoutHoursOf, type AskIdentity } from "./ask-cluster";
import { pathAndQuery, type Answer, type Recorded } from "./loopback";

export type WireAsk = Record<string, unknown> & {
  id: string;
  question: string;
  options: AskIdentity["options"];
  free_text: boolean;
  recommend: string | null;
  sign_url?: string;
  state: AskState;
  door: string;
  binds: AskIdentity["binds"];
  blocking: boolean;
  created_at: string;
  timeout_at?: string | null;
  duplicates?: number;
  session?: string | null;
  answer: Record<string, unknown> | null;
};

export interface AsksGatewayState {
  token: string;
  /** The verified principal the service appends to every asker chain. */
  principal: { kind: string; name: string };
  asks: WireAsk[];
  seq: number;
  now: string;
  fail: { status: number; code: string } | null;
  failNext: { count: number; status: number; code: string } | null;
  rateLimited: boolean;
}

export function asksGatewayState(token = "tok_test", seed: WireAsk[] = []): AsksGatewayState {
  return {
    token,
    principal: { kind: "user", name: "ana" },
    asks: [...seed],
    seq: 0,
    now: "2026-01-08T00:00:00.000Z",
    fail: null,
    failNext: null,
    rateLimited: false,
  };
}

/** the service's answer side (a Slack press): moves an open record to answered. */
export function answerAsk(state: AsksGatewayState, id: string, answer: Record<string, unknown>): void {
  const a = state.asks.find((x) => x.id === id);
  if (a === undefined || a.state !== "open") throw new Error(`fixture: ${id} is not an open ask`);
  a.state = "answered";
  a.answer = answer;
}

/** the service's timeout job: answers due open two-way asks with their recommend, via timeout. */
/** The service's hold path (a Slack press): an open ask becomes `held`, its answer still null. */
export function holdAsk(state: AsksGatewayState, id: string, hold: Record<string, unknown>): void {
  const a = state.asks.find((x) => x.id === id);
  if (a === undefined || a.state !== "open") throw new Error(`fixture: ${id} is not an open ask`);
  a.state = "held";
  (a as { hold?: unknown }).hold = hold;
}

export function timeoutSweep(state: AsksGatewayState, nowIso: string): void {
  for (const a of state.asks) {
    if (
      a.state === "open" &&
      a.door === "two-way" &&
      typeof a.timeout_at === "string" &&
      a.timeout_at <= nowIso &&
      typeof a.recommend === "string"
    ) {
      a.state = "answered";
      a.answer = { option: a.recommend, by: "asks", at: nowIso, via: "timeout" };
    }
  }
}

/** The service's `DASH_ORIGIN` in this stand-in, and the one `sign_url` shape it keeps. */
export const ASKS_DASH_ORIGIN = "https://dash.example.test";
const SIGN_URL = /^https:\/\/dash\.example\.test\/mandate\/requests\/[0-9A-HJKMNP-TV-Z]{26}$/;
const normalize = (q: string): string => q.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim().replace(/[?.! ]+$/, "");

const identity = (a: WireAsk): string => clusterKey({ ...a, question: normalize(a.question), timeout_hours: timeoutHoursOf(a) });

const problem = (status: number, code: string, headers?: Record<string, string>, fields?: Record<string, unknown>): Answer => ({
  status,
  body: JSON.stringify({ type: "about:blank", title: code, status, code, ...(fields !== undefined ? { fields } : {}) }),
  ...(headers !== undefined ? { headers } : {}),
});

const view = (a: WireAsk) => ({
  ...a,
  timeout_at: a.timeout_at ?? null,
  duplicates: a.duplicates ?? 0,
  notice: a.state === "answered" ? "posted" : "none",
});
const ok = (status: number, body: unknown): Answer => ({ status, body: JSON.stringify(body) });

const OPTION_ID = /^[a-z0-9][a-z0-9_-]{0,39}$/;
const LABEL = /^[^\u0000-\u001f\u007f]{1,200}$/;
const LINEAR_KEY = /^[A-Z][A-Z0-9]*-[1-9][0-9]*$/;
const ULID = /^[0-9A-HJKMNP-TV-Z]{26}$/;
const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

function ulid(n: number): string {
  let out = "";
  for (let v = n; v > 0; v = Math.floor(v / 32)) out = CROCKFORD[v % 32] + out;
  return `01${out.padStart(24, "0")}`;
}

const percentile = (sorted: readonly number[], p: number): number => sorted[Math.max(Math.ceil((p / 100) * sorted.length), 1) - 1]!;

function countersOf(rows: readonly WireAsk[]) {
  const c = {
    asked: 0,
    duplicates: 0,
    open: 0,
    answered: 0,
    withdrawn: 0,
    held: 0,
    via: { slack: 0, cli: 0, dash: 0, timeout: 0 },
    answer_ms: null as { p50: number; p90: number; max: number } | null,
  };
  const waits: number[] = [];
  for (const a of rows) {
    c.asked += 1;
    c.duplicates += a.duplicates ?? 0;
    c[a.state] += 1;
    if (a.state === "answered" && a.answer !== null) {
      const via = a.answer.via;
      if (via === "slack" || via === "cli" || via === "dash" || via === "timeout") c.via[via] += 1;
      waits.push(Date.parse(String(a.answer.at)) - Date.parse(a.created_at));
    }
  }
  if (waits.length > 0) {
    waits.sort((a, b) => a - b);
    c.answer_ms = { p50: percentile(waits, 50), p90: percentile(waits, 90), max: waits[waits.length - 1]! };
  }
  return c;
}

function metricsBody(rows: readonly WireAsk[], since: string, truncated: boolean) {
  const byIssue = new Map<string, WireAsk[]>();
  for (const r of rows) {
    const list = byIssue.get(r.binds.issue) ?? [];
    list.push(r);
    byIssue.set(r.binds.issue, list);
  }
  const issues = [...byIssue.keys()].sort().map((issue) => ({ issue, ...countersOf(byIssue.get(issue) ?? []) }));
  return { since, truncated, issues, totals: countersOf(rows) };
}

/** The service's `CreateInput` decode plus `newRecord`'s cross-field rules; null when 422, "bad" when 400. */
function record(
  b: Record<string, unknown>,
  id: string,
  createdAt: string,
  by: { kind: string; name: string },
): { readonly kind: "ok"; readonly rec: WireAsk; readonly session?: { readonly key: string; readonly budget: number } } | { readonly kind: "bad" } | { readonly kind: "invalid" } {
  if (typeof b.question !== "string" || b.question.trim() === "" || b.question.length > 4000) return { kind: "bad" };
  const options = (b.options ?? []) as unknown;
  if (!Array.isArray(options) || options.length > 10) return { kind: "bad" };
  for (const o of options as { id?: unknown; label?: unknown }[]) {
    if (typeof o.id !== "string" || !OPTION_ID.test(o.id) || typeof o.label !== "string" || !LABEL.test(o.label)) return { kind: "bad" };
  }
  const ids = (options as { id: string }[]).map((o) => o.id);
  const freeText = b.free_text === true;
  if (freeText ? ids.length !== 0 : ids.length < 2) return { kind: "invalid" };
  if (new Set(ids).size !== ids.length) return { kind: "invalid" };
  const recommend = b.recommend === undefined ? null : b.recommend;
  if (recommend !== null && (typeof recommend !== "string" || !ids.includes(recommend))) return { kind: "invalid" };
  if (b.door !== "one-way" && b.door !== "two-way") return { kind: "bad" };
  const binds = b.binds as { issue?: unknown; pr?: unknown } | undefined;
  if (typeof binds?.issue !== "string" || !LINEAR_KEY.test(binds.issue)) return { kind: "bad" };
  if (binds.pr !== undefined && (typeof binds.pr !== "number" || !Number.isInteger(binds.pr) || binds.pr < 1)) return { kind: "bad" };
  const asker = (b.asker ?? []) as unknown;
  if (!Array.isArray(asker) || asker.length > 9 || !asker.every((h) => typeof h?.kind === "string" && typeof h?.name === "string")) return { kind: "bad" };
  const links = (b.context_links ?? []) as unknown;
  if (!Array.isArray(links) || links.length > 20 || !links.every((l) => typeof l === "string" && /^https:\/\/\S{1,2000}$/.test(l))) return { kind: "bad" };
  if (b.sign_url !== undefined && (typeof b.sign_url !== "string" || !SIGN_URL.test(b.sign_url))) return { kind: "bad" };
  if (b.digest !== undefined && b.digest !== "off" && b.digest !== "hourly" && b.digest !== "daily") return { kind: "bad" };
  let timeoutAt: string | null = null;
  if (b.timeout_hours !== undefined) {
    if (typeof b.timeout_hours !== "number" || !Number.isInteger(b.timeout_hours) || b.timeout_hours < 4 || b.timeout_hours > 720) return { kind: "bad" };
    if (b.door === "one-way" || recommend === null) return { kind: "invalid" };
    timeoutAt = new Date(Date.parse(createdAt) + b.timeout_hours * HOUR_MS).toISOString();
  }
  let session: { key: string; budget: number } | undefined;
  if (b.session !== undefined) {
    const s = b.session as { key?: unknown; budget?: unknown } | null;
    if (s === null || typeof s !== "object" || typeof s.key !== "string" || !LABEL.test(s.key)) return { kind: "bad" };
    const budget = s.budget === undefined ? 5 : s.budget;
    if (typeof budget !== "number" || !Number.isInteger(budget) || budget < 1 || budget > 20) return { kind: "bad" };
    session = { key: s.key, budget };
  }
  return {
    kind: "ok",
    ...(session !== undefined ? { session } : {}),
    rec: {
      schema: "ask@1",
      id,
      question: b.question,
      options: options as AskIdentity["options"],
      free_text: freeText,
      recommend,
      blocking: b.blocking === true,
      door: b.door,
      binds: binds as { issue: string },
      asker: [...(asker as unknown[]), by],
      context_links: links as string[],
      ...(typeof b.sign_url === "string" ? { sign_url: b.sign_url } : {}),
      state: "open",
      answer: null,
      created_at: createdAt,
      timeout_at: timeoutAt,
      duplicates: 0,
      session: session?.key ?? null,
    },
  };
}

export function asksGatewayAnswer(state: AsksGatewayState): (r: Recorded) => Answer {
  return (r) => {
    const { path, query } = pathAndQuery(r);
    const seg = path.split("/").filter((s) => s !== "");
    if (seg[0] !== "v1" || seg[1] !== "asks" || seg.length > 4) return problem(404, "not_found");
    if (r.authorization !== `Bearer ${state.token}`) return problem(401, "invalid_token");
    if (state.fail !== null) return problem(state.fail.status, state.fail.code);
    if (state.failNext !== null && state.failNext.count > 0) {
      state.failNext.count -= 1;
      return problem(state.failNext.status, state.failNext.code);
    }
    if (state.rateLimited) return problem(429, "rate_limited", { "retry-after": "60" });

    if (seg.length === 2 && r.method === "POST") {
      let body: Record<string, unknown>;
      try {
        body = JSON.parse(r.body) as Record<string, unknown>;
      } catch {
        return problem(400, "invalid_request");
      }
      state.seq += 1;
      const checked = record(body, ulid(state.seq), new Date(Date.UTC(2026, 0, 1) + state.seq * 1000).toISOString(), state.principal);
      if (checked.kind === "bad") return problem(400, "invalid_request");
      if (checked.kind === "invalid") return problem(422, "ask_invalid");
      const { rec, session } = checked;
      if (session !== undefined) {
        const open = state.asks.filter((a) => a.state === "open" && a.session === session.key);
        if (open.length >= session.budget) {
          return problem(409, "ask_budget_exceeded", undefined, {
            budget: session.budget,
            open: open.slice(0, 20).map((a) => ({ id: a.id, issue: a.binds.issue, question: a.question.slice(0, 120) })),
          });
        }
      }
      const key = identity(rec);
      const head = state.asks.find(
        (a) =>
          a.state === "open" &&
          identity(a) === key &&
          (a.blocking || !rec.blocking) &&
          (a.door === "one-way" || rec.door === "two-way"),
      );
      if (head !== undefined) {
        head.duplicates = (head.duplicates ?? 0) + 1;
        return ok(200, view(head));
      }
      state.asks.push(rec);
      return ok(201, view(rec));
    }
    if (seg.length === 2 && r.method === "GET") {
      const q = new URLSearchParams(query);
      const limitRaw = q.get("limit");
      const limit = limitRaw === null ? 50 : Number(limitRaw);
      if (!Number.isInteger(limit) || limit < 1 || limit > 100) return problem(400, "invalid_request");
      const issue = q.get("issue");
      const st = q.get("state");
      const blocking = q.get("blocking");
      const asks = state.asks.filter(
        (a) => (issue === null || a.binds.issue === issue) && (st === null || a.state === st) && (blocking === null || String(a.blocking) === blocking),
      );
      const from = Number(q.get("cursor") ?? "0");
      const next = asks.length > from + limit ? String(from + limit) : null;
      return ok(200, { asks: asks.slice(from, from + limit).map(view), next });
    }
    if (seg.length === 3 && seg[2] === "metrics" && r.method === "GET") {
      const q = new URLSearchParams(query);
      const raw = q.get("since");
      const nowMs = Date.parse(state.now);
      let sinceIso: string;
      if (raw === null) {
        sinceIso = new Date(nowMs - 7 * DAY_MS).toISOString();
      } else {
        const ms = Date.parse(raw);
        if (Number.isNaN(ms) || ms < nowMs - 90 * DAY_MS) return problem(400, "invalid_request");
        sinceIso = new Date(ms).toISOString();
      }
      const matching = state.asks.filter((a) => a.created_at >= sinceIso);
      return ok(200, metricsBody(matching.slice(0, 5000), sinceIso, matching.length > 5000));
    }
    const id = decodeURIComponent(seg[2] ?? "");
    if (!ULID.test(id)) return problem(400, "invalid_request");
    const ask = state.asks.find((a) => a.id === id);
    if (seg.length === 3 && r.method === "GET") return ask === undefined ? problem(404, "ask_not_found") : ok(200, view(ask));
    if (seg.length === 4 && seg[3] === "withdraw" && r.method === "POST") {
      if (ask === undefined) return problem(404, "ask_not_found");
      if (ask.door === "one-way" && state.principal.kind !== "user") return problem(403, "human_required");
      if (ask.state !== "open" && ask.state !== "held") return problem(409, "ask_not_open");
      ask.state = "withdrawn";
      return ok(200, view(ask));
    }
    return problem(405, "method_not_allowed");
  };
}

/** `asks` answers `/v1/asks/**`; every other request goes to `inner` (the gate-receipt routes). */
export function withAsks(state: AsksGatewayState, inner: (r: Recorded) => Answer | null): (r: Recorded) => Answer | null {
  const asks = asksGatewayAnswer(state);
  return (r) => (pathAndQuery(r).path.startsWith("/v1/asks") ? asks(r) : inner(r));
}

/** A seed record as the service stores it: free-text, open, blocking, two-way, bound to ABC-9, unless `over` says otherwise. */
export function wireAsk(over: { id: string; question?: string; blocking?: boolean; door?: "one-way" | "two-way"; state?: AskState; binds?: { issue: string; pr?: number } }): WireAsk {
  const rec = record(
    { question: over.question ?? `question ${over.id}?`, free_text: true, door: over.door ?? "two-way", blocking: over.blocking ?? true, binds: over.binds ?? { issue: "ABC-9" } },
    over.id,
    "2026-01-01T00:00:00.000Z",
    { kind: "user", name: "ana" },
  );
  if (rec.kind !== "ok") throw new Error(`fixture: wireAsk ${over.id} is not a valid create body`);
  return { ...rec.rec, state: over.state ?? "open" };
}
