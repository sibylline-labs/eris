/**
 * gateway.ts — the live `AsksAdapter`: the asks API at the
 * `eris login` host, over HeraHttp, signed in with the `eris login` bearer.
 *
 *   POST /v1/asks                 AskCreate → 201 <ask>
 *   GET  /v1/asks/<id>            → 200 <ask> | 404 ask_not_found
 *   GET  /v1/asks?issue=&state=&blocking=&limit=&cursor=
 *                                 → 200 { asks: [<ask>], next }
 *   POST /v1/asks/<id>/withdraw   {note?} → 200 <ask> | 409 ask_not_open | 403 human_required
 *
 * A single ask
 * is served bare (with a `notice` this client ignores), a listing as `{ asks, next }`, read page by page
 * until `next` is null.
 *
 * Every reply is decoded against `ask@1` (contract.ts); a body it does not
 * describe is `asks-contract-mismatch`. Refusals map to one precondition slug
 * each (exit 3): 401 → eris-login-required; 402/403 → asks-store-forbidden;
 * 403 human_required → ask-human-required; 404 → ask-not-found; 409 → ask-closed; timeout, network, 5xx →
 * asks-store-unreachable; any other status → asks-contract-mismatch. A 429
 * stays a typed `RateLimitedError` until the consumer's edge. Nothing here
 * retries.
 */

import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { ErisError, HeraHttp, RateLimitedError, decodeResult } from "@sibylline-labs/hera/cli";
import { bearerOriginProblem, loginUrlRefused } from "../../src/cli/gateway";
import {
  ASKS_LIST_MAX,
  ASKS_MAX_PAGES,
  Ask,
  AskMetrics,
  BudgetOpenAsk,
  askBudgetExceeded,
  askClosed,
  askHumanRequired,
  askNotFound,
  asksContractMismatch,
  asksForbidden,
  asksUnreachable,
  authorization,
  loginRequired,
  type AskCreate,
  type AskQuery,
  type AsksAuth,
  type AsksError,
} from "./contract";
import { AsksAdapter, type AsksAdapterShape } from "./service";

export const ASKS_PATH = "/v1/asks";
const TIMEOUT_MS = 20_000;
const REPLY_MAX_BYTES = 1024 * 1024;
/** A page is up to `ASKS_LIST_MAX` asks, each as large as a create body may be (64 KiB). */
const LIST_REPLY_MAX_BYTES = 8 * 1024 * 1024;

export interface GatewayAsksOptions {
  readonly baseUrl: string;
  readonly auth: AsksAuth;
  readonly fetch?: typeof globalThis.fetch | undefined;
}

/** `next` is required: a reply without it cannot say whether it is the whole listing. */
const ManyAsks = Schema.Struct({ asks: Schema.Array(Ask), next: Schema.NullOr(Schema.NonEmptyString) });
const BudgetProblem = Schema.Struct({
  fields: Schema.Struct({
    budget: Schema.Number,
    open: Schema.Array(BudgetOpenAsk),
  }),
});

type HttpFailure = RateLimitedError | Exclude<Parameters<typeof ErisError.fromHttpError>[0], RateLimitedError>;

const PROBLEM_CODE = /^[a-z][a-z0-9_]{0,63}$/;
const BEARER_CODE_PREFIX = /^(?:sib|mnd|mct|obl|ghp|gho|ghu|ghs|ghr|npm|lin_api)_/;

/** The problem+json `code`, else the router envelope's `error.code`, when it is a safe snake_case code with no bearer prefix; else `http_<status>`. */
function problemCode(body: string | undefined, status: number): string {
  const parsed = Result.try(() => JSON.parse(body ?? "") as unknown);
  if (Result.isSuccess(parsed) && typeof parsed.success === "object" && parsed.success !== null && !Array.isArray(parsed.success)) {
    const obj = parsed.success as { code?: unknown; error?: unknown };
    const errObj = typeof obj.error === "object" && obj.error !== null && !Array.isArray(obj.error) ? (obj.error as { code?: unknown }) : undefined;
    for (const code of [obj.code, errObj?.code]) {
      if (typeof code === "string" && PROBLEM_CODE.test(code) && !BEARER_CODE_PREFIX.test(code)) return code;
    }
  }
  return `http_${status}`;
}

function decodeBudgetProblem(body: string | undefined): ErisError | null {
  const parsed = Result.try(() => JSON.parse(body ?? ""));
  if (Result.isFailure(parsed)) return null;
  const decoded = decodeResult(BudgetProblem, parsed.success);
  return decoded._tag === "Success" ? askBudgetExceeded(decoded.success.fields.budget, decoded.success.fields.open) : null;
}

function mapFailure(id: string, what: string, err: HttpFailure): AsksError {
  if (RateLimitedError.is(err)) return err;
  if (err.reason === "Timeout" || err.reason === "NetworkError" || err.reason === "RedirectRefused") return asksUnreachable(`cannot reach ${err.url} for ${what} (${err.reason})`);
  if (err.reason !== "HttpStatusError") return asksContractMismatch(`${err.url} answered ${what} with a body ask@1 does not describe (${err.reason})`);
  const status = err.status ?? 0;
  const code = problemCode(err.body, status);
  if (status === 401) return loginRequired(`the asks API rejected the stored login token (${code})`);
  if (status === 403 && code === "human_required" && id !== "") return askHumanRequired(id);
  if (status === 402 || status === 403) return asksForbidden(code);
  if (status === 404 && id !== "") return askNotFound(id);
  if (status === 409 && code === "ask_budget_exceeded") {
    return decodeBudgetProblem(err.body) ?? asksContractMismatch(`the asks API refused ${what} (HTTP 409, ${code})`);
  }
  if (status === 409 && id !== "") return askClosed(id, null);
  if (status >= 500) return asksUnreachable(`the asks API failed ${what} (HTTP ${status}, ${code})`);
  return asksContractMismatch(`the asks API refused ${what} (HTTP ${status}, ${code})`);
}

/**
 * The adapter over the asks routes.
 *
 * @pragma:calls
 *   calls: srn:entrypoint:olympus-gateway/asks
 *   gated_by: srn:contract:olympus/object/token
 */
function gatewayShape(opts: GatewayAsksOptions): AsksAdapterShape {
  const originProblem = bearerOriginProblem(opts.baseUrl, "the asks gateway URL");
  if (originProblem !== null) {
    const refused = Effect.fail(loginUrlRefused(originProblem));
    return {
      create: () => refused,
      get: () => refused,
      list: () => refused,
      withdraw: () => refused,
      metrics: () => refused,
    };
  }
  const base = `${opts.baseUrl.replace(/\/+$/, "")}${ASKS_PATH}`;
  const headers = { authorization: authorization(opts.auth), accept: "application/json, application/problem+json" };
  const common = { redirect: "error" as const, headers, timeoutMs: TIMEOUT_MS, maxBytes: REPLY_MAX_BYTES, fetch: opts.fetch };
  const one = (id: string, what: string, eff: Effect.Effect<{ readonly data: Ask }, HttpFailure>) =>
    Effect.mapBoth(eff, { onFailure: (e) => mapFailure(id, what, e), onSuccess: (r) => r.data });

  return {
    create: (ask: AskCreate) => one("", "the ask create", HeraHttp.post(base, { ...common, body: ask, schema: Ask })),
    get: (id) => one(id, `the read of ask ${id}`, HeraHttp.get(`${base}/${encodeURIComponent(id)}`, { ...common, schema: Ask })),
    list: (q: AskQuery) =>
      Effect.gen(function* () {
        const params = new URLSearchParams();
        if (q.issue !== undefined) params.set("issue", q.issue);
        if (q.state !== undefined) params.set("state", q.state);
        if (q.blocking !== undefined) params.set("blocking", String(q.blocking));
        params.set("limit", String(ASKS_LIST_MAX));
        const rows: Ask[] = [];
        const seen = new Set<string>();
        for (let page = 0; page < ASKS_MAX_PAGES; page += 1) {
          const { data } = yield* Effect.mapError(HeraHttp.get(`${base}?${params.toString()}`, { ...common, maxBytes: LIST_REPLY_MAX_BYTES, schema: ManyAsks }), (e) =>
            mapFailure("", "the asks listing", e),
          );
          rows.push(...data.asks);
          if (data.next === null) return rows;
          if (seen.has(data.next)) return yield* Effect.fail(asksContractMismatch("the asks listing repeated a page cursor"));
          seen.add(data.next);
          params.set("cursor", data.next);
        }
        return yield* Effect.fail(asksContractMismatch(`the asks listing did not end within ${ASKS_MAX_PAGES} pages`));
      }),
    withdraw: (id, note) =>
      one(id, `the withdraw of ask ${id}`, HeraHttp.post(`${base}/${encodeURIComponent(id)}/withdraw`, { ...common, body: note === undefined ? {} : { note }, schema: Ask })),
    metrics: (since: string) => {
      const qs = new URLSearchParams({ since }).toString();
      return Effect.mapBoth(HeraHttp.get(`${base}/metrics?${qs}`, { ...common, schema: AskMetrics }), {
        onFailure: (e) => mapFailure("", "the asks metrics", e),
        onSuccess: (r) => r.data,
      });
    },
  };
}

/** The live layer over the asks API. */
export function gatewayAsks(opts: GatewayAsksOptions): Layer.Layer<AsksAdapter> {
  return Layer.succeed(AsksAdapter, gatewayShape(opts));
}
