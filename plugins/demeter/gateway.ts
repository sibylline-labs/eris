/**
 * The live `DemeterAdapter`: the gateway's `/v1/demeter` rows over HeraHttp, signed in with
 * the `eris login` bearer, plus the label catalog on `/v1/yaks/discovery`.
 *
 * Invariants:
 *  - Redirects are never followed (`redirect: "error"`): the bearer reaches only the login's host.
 *  - One attempt per call.
 *  - Only a 2xx that decodes is a success.
 *  - The attach password is wrapped `Redacted` as it is decoded and never reaches a message.
 *  - A connector's secret is unwrapped into the create, replace or rotate body and nowhere else.
 */

import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";
import type * as Schema from "effect/Schema";
import { type ErisError, HeraHttp, RateLimitedError } from "@sibylline-labs/hera/cli";
import { authorization, bearerOriginProblem, loginUrlRefused, type LoginBearer } from "../../src/cli/gateway";
import {
  DemeterAttachReply,
  DemeterConnector,
  DemeterConnectorList,
  DemeterConnectorSource,
  DemeterConnectorTest,
  DemeterConnectorView,
  DemeterGithubView,
  DemeterInstallStart,
  DemeterRun,
  DemeterRunPage,
  DemeterSettings,
  DemeterTemplate,
  DemeterTemplateList,
  DemeterTriggerDeleted,
  DemeterTriggerList,
  DemeterTriggerRecord,
  LinearLabelCatalog,
  SERVER_CODE,
  demeterConnectorBusy,
  demeterContractMismatch,
  demeterEntitlementLapsed,
  demeterForbidden,
  demeterLabelLookup,
  demeterLoginRequired,
  demeterRateLimited,
  demeterRefused,
  demeterUnreachable,
  demeterVersionConflict,
} from "./contract";
import { DemeterAdapter, type DemeterAdapterShape } from "./service";

/**
 * The runs and connectors API.
 *
 * @pragma:calls
 *   calls: srn:entrypoint:olympus-gateway/demeter
 *   gated_by: srn:contract:olympus/object/token
 */
export const DEMETER_PATH = "/v1/demeter";
/**
 * The one Linear label catalog the `eris login` bearer reaches; the yak product's route, on the same host.
 *
 * @pragma:calls
 *   calls: srn:entrypoint:olympus-gateway/yak
 *   gated_by: srn:contract:olympus/object/token
 */
const LABEL_CATALOG_PATH = "/v1/yaks/discovery";
const TIMEOUT_MS = 30_000;
const REPLY_MAX_BYTES = 1024 * 1024;

export interface GatewayDemeterOptions {
  readonly baseUrl: string;
  readonly auth: LoginBearer;
  readonly fetch?: typeof globalThis.fetch | undefined;
}

type HttpFailure = RateLimitedError | Exclude<Parameters<typeof ErisError.fromHttpError>[0], RateLimitedError>;

/** The problem+json `code`, else the router's `error.code`, when it has a code's shape; else `http_<status>`. */
function serverCode(body: string | undefined, status: number): string {
  const parsed = Result.try(() => JSON.parse(body ?? "") as { code?: unknown; error?: { code?: unknown } | null } | null);
  if (Result.isSuccess(parsed)) {
    for (const code of [parsed.success?.code, parsed.success?.error?.code]) {
      if (typeof code === "string" && SERVER_CODE.test(code)) return code;
    }
  }
  return `http_${status}`;
}

function mapFailure(op: string, err: HttpFailure): ErisError {
  if (RateLimitedError.is(err)) return demeterRateLimited(op, err.retryAfterSeconds == null ? null : err.retryAfterSeconds * 1000);
  if (err.reason === "Timeout" || err.reason === "NetworkError" || err.reason === "RedirectRefused") return demeterUnreachable(`cannot reach the Demeter API for ${op} (${err.reason})`);
  if (err.reason !== "HttpStatusError") return demeterContractMismatch(`the Demeter API answered ${op} with an unexpected body (${err.reason})`);
  const status = err.status ?? 0;
  const code = serverCode(err.body, status);
  if (status === 401) return demeterLoginRequired(code);
  if (status === 402) return demeterEntitlementLapsed(op, code);
  if (status === 403) return demeterForbidden(op, code);
  if (status === 412) return demeterVersionConflict(op, code);
  if (code === "connector_busy") return demeterConnectorBusy(op);
  if (status >= 500) return demeterUnreachable(`the Demeter API failed ${op} (HTTP ${status}, ${code})`);
  if (status >= 400) return demeterRefused(op, status, code);
  return demeterContractMismatch(`the Demeter API answered ${op} with HTTP ${status}`);
}

/** A label lookup is a read of another product: its refusals never name Demeter's entitlement or a write. */
function mapLookupFailure(err: HttpFailure): ErisError {
  if (RateLimitedError.is(err) || err.reason !== "HttpStatusError") {
    return RateLimitedError.is(err) ? mapFailure("label lookup", err) : demeterLabelLookup(err.reason);
  }
  const status = err.status ?? 0;
  const code = serverCode(err.body, status);
  return status === 401 ? demeterLoginRequired(code) : demeterLabelLookup(`HTTP ${status}, ${code}`);
}

/** A connector secret as the one member of a request body that carries it. */
const secretBody = (secret: Redacted.Redacted<string>): { readonly secret: string } => ({
  // The org's own API key, not a mandate handle: its one unwrap, into the body that seals it.
  // ast-grep-ignore: mandate-handle-confined
  secret: Redacted.value(secret),
});

/**
 * The adapter's methods; the trigger and template routes are an org admin's.
 *
 * @pragma:calls
 *   calls: srn:entrypoint:olympus-gateway/demeter-admin
 *   gated_by: srn:contract:olympus/object/token
 */
export function gatewayShape(opts: GatewayDemeterOptions): DemeterAdapterShape {
  const originProblem = bearerOriginProblem(opts.baseUrl, "the Demeter gateway URL");
  if (originProblem !== null) {
    const refused = Effect.fail(loginUrlRefused(originProblem));
    return {
      getSettings: () => refused,
      putSettings: () => refused,
      github: () => refused,
      githubInstallStart: () => refused,
      githubInstallExchange: () => refused,
      githubSetRepos: () => refused,
      githubUnbind: () => refused,
      listTemplates: () => refused,
      warmTemplate: () => refused,
      refreshTemplate: () => refused,
      listTriggers: () => refused,
      labelCatalog: () => refused,
      createTrigger: () => refused,
      replaceTrigger: () => refused,
      deleteTrigger: () => refused,
      listConnectors: () => refused,
      getConnector: () => refused,
      readConnector: () => refused,
      createConnector: () => refused,
      replaceConnector: () => refused,
      rotateConnectorSecret: () => refused,
      testConnector: () => refused,
      deleteConnector: () => refused,
      startRun: () => refused,
      listRuns: () => refused,
      getRun: () => refused,
      cancelRun: () => refused,
      attachRun: () => refused,
    };
  }
  const origin = opts.baseUrl.replace(/\/+$/, "");
  const base = `${origin}${DEMETER_PATH}`;
  const common = {
    headers: { authorization: authorization(opts.auth), accept: "application/json, application/problem+json" },
    timeoutMs: TIMEOUT_MS,
    maxBytes: REPLY_MAX_BYTES,
    redirect: "error",
    fetch: opts.fetch,
  } as const;
  const send = <A>(op: string, call: Effect.Effect<{ readonly data: A }, HttpFailure>): Effect.Effect<A, ErisError> =>
    Effect.mapBoth(call, { onFailure: (e) => mapFailure(op, e), onSuccess: (r) => r.data });
  const get = <S extends Schema.Top>(op: string, path: string, schema: S) => send(op, HeraHttp.get(`${base}${path}`, { ...common, schema }));
  const post = <S extends Schema.Top>(op: string, path: string, schema: S, body: object = {}) =>
    send(op, HeraHttp.post(`${base}${path}`, { ...common, body: { ...body }, schema }));
  /** A replace; with `version`, of that version of the record only. */
  const put = <S extends Schema.Top>(op: string, path: string, schema: S, body: object, version?: string | number) =>
    send(op, HeraHttp.put(`${base}${path}`, { ...common, headers: { ...common.headers, ...(version === undefined ? {} : { "if-match": `"${version}"` }) }, body: { ...body }, schema }));
  const id = encodeURIComponent;

  return {
    getSettings: () => get("settings get", "/settings", DemeterSettings),
    putSettings: (settings) => put("settings set", "/settings", DemeterSettings, settings),
    github: () => get("connect-github status", "/github", DemeterGithubView),
    githubInstallStart: (mode) => post("connect-github start", "/github/install/start", DemeterInstallStart, mode === undefined ? {} : { mode }),
    githubInstallExchange: (body) => post("connect-github exchange", "/github/install/exchange", DemeterGithubView, body),
    githubSetRepos: (repos) => post("connect-github repos", "/github/repos", DemeterGithubView, { repos }),
    githubUnbind: (installationId) =>
      post("connect-github unbind", "/github/installation/unbind", DemeterGithubView, installationId === undefined ? {} : { installation_id: installationId }),
    listTemplates: () => get("templates list", "/templates", DemeterTemplateList),
    warmTemplate: (repo) => post("templates warm", "/templates/warm", DemeterTemplate, { repo }),
    refreshTemplate: (repo) => post("templates refresh", "/templates/refresh", DemeterTemplate, { repo }),
    listTriggers: () => get("triggers list", "/triggers", DemeterTriggerList),
    labelCatalog: (teamId) =>
      HeraHttp.get(`${origin}${LABEL_CATALOG_PATH}${teamId === undefined ? "" : `?team_id=${id(teamId)}`}`, { ...common, schema: LinearLabelCatalog }).pipe(
        Effect.mapBoth({ onFailure: mapLookupFailure, onSuccess: (r) => r.data }),
      ),
    createTrigger: (spec) => post("triggers create", "/triggers", DemeterTriggerRecord, spec),
    replaceTrigger: (triggerId, spec, version) => put("triggers replace", `/triggers/${id(triggerId)}`, DemeterTriggerRecord, spec, version),
    deleteTrigger: (triggerId) => send("triggers delete", HeraHttp.delete(`${base}/triggers/${id(triggerId)}`, { ...common, schema: DemeterTriggerDeleted })),
    listConnectors: () => get("connectors list", "/connectors", DemeterConnectorList),
    getConnector: (slug) => get("connectors get", `/connectors/${id(slug)}`, DemeterConnectorView),
    readConnector: (slug) => get("connectors get", `/connectors/${id(slug)}`, DemeterConnectorSource),
    createConnector: (spec, secret) => post("connectors create", "/connectors", DemeterConnector, secret === null ? spec : { ...spec, ...secretBody(secret) }),
    replaceConnector: (slug, version, spec, secret) =>
      put("connectors update", `/connectors/${id(slug)}`, DemeterConnector, secret === null ? spec : { ...spec, ...secretBody(secret) }, version),
    rotateConnectorSecret: (slug, secret) => put("connectors rotate-secret", `/connectors/${id(slug)}/secret`, DemeterConnector, secretBody(secret)),
    testConnector: (slug, repo) => post("connectors test", `/connectors/${id(slug)}/test`, DemeterConnectorTest, repo === undefined ? {} : { repo }),
    deleteConnector: (slug) => send("connectors delete", HeraHttp.delete(`${base}/connectors/${id(slug)}`, { ...common, schema: DemeterTriggerDeleted })),
    startRun: (body) => post("run", "/runs", DemeterRun, body),
    listRuns: (query) => {
      const qs = new URLSearchParams();
      if (query.status !== undefined) qs.set("status", query.status);
      if (query.limit !== undefined) qs.set("limit", String(query.limit));
      if (query.cursor !== undefined) qs.set("cursor", query.cursor);
      const q = qs.toString();
      return get("runs", q === "" ? "/runs" : `/runs?${q}`, DemeterRunPage);
    },
    getRun: (runId) => get("get", `/runs/${id(runId)}`, DemeterRun),
    cancelRun: (runId) => post("cancel", `/runs/${id(runId)}/cancel`, DemeterRun),
    attachRun: (runId) =>
      Effect.map(post("attach", `/runs/${id(runId)}/attach`, DemeterAttachReply), (reply) => ({
        password: Redacted.make(reply.token),
        expiresAt: reply.expires_at,
        serverUrl: `${base}/runs/${id(runId)}/opencode`,
      })),
  };
}

/**
 * The live adapter, the GitHub connection routes included.
 *
 * @pragma:calls
 *   calls: srn:entrypoint:olympus-gateway/demeter-github
 *   gated_by: srn:contract:olympus/object/token
 */
export function gatewayDemeter(opts: GatewayDemeterOptions): Layer.Layer<DemeterAdapter> {
  return Layer.succeed(DemeterAdapter, gatewayShape(opts));
}
