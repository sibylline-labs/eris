/**
 * client.ts — the client every eris verb that reaches the hosted gates API goes through
 * (docs/dev/GATES-CLIENT.md). It takes the `eris login` url and bearer the caller resolved, sends one
 * request per call, and hands back a decoded reply or a slugged `ContractFailure`. It never reads a
 * file or the environment, prints, or exits.
 *
 * Invariants:
 *   - The bearer goes only to `https:`, or `http:` on localhost, 127.0.0.1 or [::1]: `gatesEndpoint`
 *     refuses any other URL (`login-url-refused`) before an endpoint, and so a request, exists.
 *   - One attempt per request, with a deadline over the whole exchange and a cap on the reply; no
 *     retry hides a failure from the caller.
 *   - A reply body is `unknown` until its Schema decodes it. A body that does not decode, a reply
 *     over the cap, or a status the route does not answer with is `gate-contract-mismatch`.
 *   - A policy bundle is trusted only when `computeGatesBundleSha` over the decoded values equals the
 *     `bundle_sha` the server named.
 *   - No failure carries the bearer.
 */

import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import { HeraHttp, RateLimitedError } from "@sibylline-labs/hera/http";
import { bundleChanges, computeGatesBundleSha, decodeOrgBundleStrict, GATES_POLICY_CONTRACT_VERSION, GATES_SETTINGS_VERSION_UNSUPPORTED, GatesBundleSha, type GatesOrgBundle, GatesPolicyWireReply, GatesResolveReply, GatesSettings, GatesSettingsWireReply, openGatesSettings } from "./bundle";
import { GATES_BUNDLE_VERSION_UNSUPPORTED, openGatesOrgBundle } from "./bundle-versions";
import { decodeResult } from "./decode";
import {
  LINEAR_PATH,
  type LinearClaim,
  LinearClaimHolder,
  LinearClaimReply,
  LinearCommentReply,
  LinearIssueReply,
  LinearReleaseReply,
  TRANSITION_STATE_TYPES,
  YAK_ULID_RE,
  YAK_UUID_RE,
  YakClusterReply,
  YakObservationReply,
} from "./linear";
import { type ContractFailure, fail, type Outcome, succeed } from "./failure";
import { canonicalAssetUrl, GATES_ASSET_HOST, parseTimestampMs, safeCommentId } from "./receipt";
import { isValidTargetRepo } from "./review-report";
export { GATES_ASSET_HOST };

export const POLICY_PATH = "/v1/gates/policy";
export const SETTINGS_PATH = "/v1/gates/settings";
/** The policy that governs one issue and repo: `?issue=&repo=`. */
export const POLICY_RESOLVE_PATH = "/v1/gates/policy/resolve";
export const RECEIPTS_PATH = "/v1/gates/receipts";
export const DOCTRINE_COMMENTS_PATH = "/v1/gates/doctrine-comments";
export const ASSETS_PATH = "/v1/gates/assets";
export const ARTIFACTS_PATH = "/v1/gates/artifacts";
export const ASKS_PATH = "/v1/asks";

/** The contract version each receipt-route reply carries: receipts v1, assets v1.1, artifacts v1.2. */
export const GATES_RECEIPTS_CONTRACT_VERSION = "gates-contract/v1";
export const GATES_ASSETS_CONTRACT_VERSION = "gates-contract/v1.1";
export const GATES_ARTIFACTS_CONTRACT_VERSION = "gates-contract/v1.2";

/** The request header naming the bundle this machine pulled, and the reply headers that judge it. */
export const X_ERIS_POLICY_SHA = "x-eris-policy-sha";
export const X_GATES_POLICY_SHA = "x-gates-policy-sha";
export const X_GATES_POLICY_STALE = "x-gates-policy-stale";

const TIMEOUT_MS = 20_000;
/** Receipt listings can take longer than the default exchange deadline on issues with many receipts, so they get a wider bounded timeout. */
const LIST_TIMEOUT_MS = 60_000;
const POLICY_REPLY_MAX_BYTES = 1024 * 1024;
/** The server reads at most 500 comments; a listing of receipts with inline evidence stays well under this. */
const LIST_MAX_BYTES = 8 * 1024 * 1024;
const RECORD_REPLY_MAX_BYTES = 64 * 1024;
/** An upload or digest moves up to 25 MiB through the store's asset storage. */
const ASSET_TIMEOUT_MS = 120_000;
const ASSET_REPLY_MAX_BYTES = 64 * 1024;
/** A stored copy is at most 1 MiB decoded (the server's cap), so its base64 reply stays under this. */
const ARTIFACT_REPLY_MAX_BYTES = 4 * 1024 * 1024;
/** One asks page is up to 100 asks, each as large as a create body may be (64 KiB). */
const ASKS_REPLY_MAX_BYTES = 8 * 1024 * 1024;
const SHA256_HEX = /^[0-9a-f]{64}$/;

/** Where the gates API is and the bearer it takes; made only by `gatesEndpoint`. */
export interface GatesEndpoint {
  readonly base: string;
  readonly token: string;
  readonly fetch: typeof globalThis.fetch;
  readonly timeoutMs: number;
  /** Sent as `x-eris-policy-sha` on the receipt routes; absent for an org not yet pulled. */
  readonly policySha?: string | undefined;
  readonly onStale?: ((liveSha: string | null) => void) | undefined;
  /** Whether `onStale` has fired: it fires once per endpoint, however many receipt calls run. */
  readonly stale: { told: boolean };
}

export interface GatesEndpointOptions {
  /** The fetch every request goes through (a test's loopback server); the global fetch when absent. */
  readonly fetch?: typeof globalThis.fetch;
  readonly timeoutMs?: number;
  /** The pulled bundle's sha, sent as `x-eris-policy-sha` on the receipt routes. */
  readonly policySha?: string | undefined;
  /** Told once when a receipt reply carries `x-gates-policy-stale: soft|hard`, with the live sha when the reply names one. */
  readonly onStale?: ((liveSha: string | null) => void) | undefined;
}

/** The `docs/ERRORS.md` slugs the client returns (`tests/errors-doc.test.ts`). */
export type GatesClientSlug =
  | "login-url-refused"
  | "eris-login-required"
  | "gate-store-forbidden"
  | "gate-store-unreachable"
  | "gate-contract-mismatch"
  | "doctrine-out-of-date"
  | "doctrine-push-refused"
  | "doctrine-push-needs-approval"
  | "doctrine-push-stale"
  | "doctrine-push-invalid"
  | "linear-issue-not-found"
  | "linear-issue-claimed"
  | "linear-state-not-found"
  | "linear-rate-limited"
  | "yak-unresolved"
  | "asks-store-forbidden"
  | "asks-store-unreachable"
  | "asks-contract-mismatch"
  | "asks-rate-limited"
  | "mandate-agent-root"
  | "mandate-widened"
  | "mandate-out-of-path"
  | "mandate-expired"
  | "mandate-not-covered"
  | "mandate-exhausted"
  | "mandate-unknown-mandate"
  | "mandate-revoked"
  | "mandate-org-mismatch"
  | "mandate-session-required"
  | "mandate-act-unsupported"
  | "mandate-handle-in-receipt"
  | "mandate-client-supplied"
  | "mandate-unavailable"
  | "gate-skip-prose-retired";

const failure = (slug: GatesClientSlug, what: string, fix: string): ContractFailure => ({ slug, what, fix, docs: `docs/ERRORS.md#${slug}`, exit: 3 });

/** The hosts an `http:` URL may name (`URL.hostname` lowercases and brackets IPv6, and folds `127.1` into `127.0.0.1`). */
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);
const URL_CONTROL_RE = /[\u0000-\u001f\u007f-\u009f]/;

/** True when the raw URL authority segment carries `@` (catches empty userinfo like `https:@host`, `https://@host`, `https:///@host`, `https:/@host`, or `https:\\@host` that WHATWG `URL` clears). */
function hasRawUserinfo(raw: string): boolean {
  const trimmed = raw.trim();
  const match = /^https?:[/\\]*/i.exec(trimmed);
  if (match === null) return false;
  const rest = trimmed.slice(match[0].length);
  const end = rest.search(/[/?#\\]/);
  const authority = end === -1 ? rest : rest.slice(0, end);
  return authority.includes("@");
}

/** The endpoint for `url` and `token`, or `login-url-refused` when the URL would carry the bearer in cleartext or carries userinfo, query, fragment, or control characters. */
// lift-candidate: bearer-origin-check — https, or http on a loopback host only
export function gatesEndpoint(url: string, token: string, opts: GatesEndpointOptions = {}): Outcome<GatesEndpoint> {
  const refuse = (what: string) =>
    fail(failure("login-url-refused", what, "Set ERIS_YAKS_URL to the gateway's https URL (http only for localhost, 127.0.0.1 or [::1]), or run eris login again."));
  if (URL_CONTROL_RE.test(url)) return refuse("the eris login URL contains control characters, so the token is not sent");
  if (url !== url.trim()) return refuse("the eris login URL has leading or trailing whitespace, so the token is not sent");
  let parsed: URL | null;
  try {
    parsed = new URL(url);
  } catch {
    parsed = null;
  }
  if (parsed === null) return refuse("the eris login URL is not an absolute URL, so the token is not sent");
  if (!(parsed.protocol === "https:" || (parsed.protocol === "http:" && LOOPBACK_HOSTS.has(parsed.hostname)))) {
    return refuse(
      parsed.protocol === "http:"
        ? "the eris login URL is plain http on a non-loopback host, so the token is not sent in cleartext"
        : `the eris login URL's scheme is ${parsed.protocol}; the token goes only to https, or http on localhost, 127.0.0.1 or [::1]`,
    );
  }
  if (parsed.username !== "" || parsed.password !== "" || hasRawUserinfo(url)) {
    return refuse("the eris login URL carries embedded userinfo, so the token is not sent");
  }
  if (url.includes("\\") || !/^https?:\/\/[^/\\]/i.test(url)) {
    return refuse("the eris login URL must start with https:// (or http:// on loopback) with no backslashes, so the token is not sent");
  }
  if (parsed.search !== "" || url.includes("?")) {
    return refuse("the eris login URL carries a query string, so the token is not sent");
  }
  if (parsed.hash !== "" || url.includes("#")) {
    return refuse("the eris login URL carries a fragment, so the token is not sent");
  }
  return succeed({
    base: `${parsed.origin}${parsed.pathname.replace(/\/+$/, "")}`,
    token,
    fetch: opts.fetch ?? globalThis.fetch,
    timeoutMs: opts.timeoutMs ?? TIMEOUT_MS,
    policySha: opts.policySha,
    onStale: opts.onStale,
    stale: { told: false },
  });
}

const unreachable = (what: string) => failure("gate-store-unreachable", what, "Re-run once the gateway answers; ERIS_YAKS_URL (or yaks.json's url) names the host when it is not the default.");
const mismatch = (what: string) => failure("gate-contract-mismatch", what, "Update eris ('eris update'); if it persists, the gateway and this client disagree on the gates contract.");
/** The policy `scopes` may govern could not be resolved, so no policy is read: never the org default. */
export const scopeUnresolved = (scopes: readonly string[], why: string, fix: string, exit: ContractFailure["exit"] = 3): ContractFailure => ({
  slug: "doctrine-scope-unresolved",
  what: `the org's policy holds ${scopes.slice(0, 5).join(", ")}${scopes.length > 5 ? ` and ${scopes.length - 5} more` : ""}, which may govern here, and ${why}`,
  fix,
  docs: "docs/ERRORS.md#doctrine-scope-unresolved",
  exit,
});
const loginRequired = (what: string) => failure("eris-login-required", what, "Run 'eris login' once on this machine (or set ERIS_YAKS_TOKEN to a sib_ service token), then re-run.");

const MANDATE_SECRET_LEN = 43;

/** Closed allow-list of gates/mandate/gateway HTTP error codes accepted in diagnostics on all requests, so upstream error bodies can never reflect bearers (`sib_`, `mnd_`, `mct_`) or any slice of them. */
const KNOWN_GATEWAY_CODES = new Set<string>([
  "policy_widening_requires_passkey",
  "policy_version_conflict",
  "policy_invalid",
  GATES_SETTINGS_VERSION_UNSUPPORTED,
  GATES_BUNDLE_VERSION_UNSUPPORTED,
  "prose_authority_retired",
  "doctrine_out_of_date",
  "forensic_retention_off",
  "admin_required",
  "retention_invalid",
  "linear_disconnected",
  "org_not_found",
  "invalid_token",
  "invalid_session",
  "unauthorized",
  "unauthenticated",
  "forbidden",
  "entitlement_required",
  "entitlement_lapsed",
  "signer_required",
  "insufficient_scope",
  "scope_denied",
  "origin_denied",
  "admin_required",
  "not_found",
  "asset_not_found",
  "artifact_not_found",
  "issue_not_found",
  "issue_already_claimed",
  "state_not_found",
  "method_not_allowed",
  "conflict",
  "unprocessable",
  "unprocessable_entity",
  "rate_limited",
  "rate_limiter_unavailable",
  "invalid_request",
  "bad_request",
  "payload_too_large",
  "accounts_unavailable",
  "linear_unavailable",
  "gates_unavailable",
  "asks_unavailable",
  "unavailable",
  "internal",
  "internal_error",
  "service_unavailable",
  "bad_gateway",
  "gateway_timeout",
  "gates_store_unavailable",
  "claim_conflict",
  "receipt_invalid",
]);

/** Whether `text` contains the submitted `mnd_` handle, its 43-character secret suffix, or any reflected 10-char secret window (raw, percent-decoded, control-stripped, or compacted). */
function containsMandateSecret(text: string, handle: MandateHandle): boolean {
  if (text.includes(handle)) return true;
  const secret = handle.slice(-MANDATE_SECRET_LEN);
  if (secret.length === MANDATE_SECRET_LEN && text.includes(secret)) return true;
  return textReflectsToken(text, handle);
}

/** The allow-listed problem+json `code` of a refusal (or router envelope `error.code`), else `http_<status>`; never reflects an upstream-chosen bearer or slice of `ep.token` / `mnd_` / `mct_`. */
function problemCode(body: unknown, status: number): string {
  if (body !== null && typeof body === "object" && !Array.isArray(body)) {
    const b = body as { code?: unknown; error?: unknown };
    const errObj = b.error !== null && typeof b.error === "object" && !Array.isArray(b.error) ? (b.error as { code?: unknown }) : undefined;
    for (const code of [b.code, errObj?.code]) {
      if (typeof code !== "string") continue;
      if (KNOWN_GATEWAY_CODES.has(code) || MANDATE_REFUSALS.has(code) || isMandateStoreCode(code)) {
        return code;
      }
    }
  }
  return `http_${status}`;
}

/** `Retry-After` as milliseconds: delta-seconds or an HTTP date; null when absent or unreadable. */
function retryAfterMs(header: string | null): number | null {
  if (header === null) return null;
  const t = header.trim();
  if (/^\d+$/.test(t)) return Number(t) * 1000;
  const at = Date.parse(t);
  return Number.isNaN(at) ? null : Math.max(0, at - Date.now());
}

const SIB_TOKEN_ORG_RE = /^sib_([0-9A-HJKMNP-TV-Z]{26})_[A-Za-z0-9_-]{43}$/;

/** The public 26-character org ULID prefix of a `sib_` bearer, or null for any other token shape (never returns the secret). */
function tokenOrgPrefix(token: string): string | null {
  const match = SIB_TOKEN_ORG_RE.exec(token);
  return match === null ? null : (match[1] as string);
}

/** What the gateway answered: its status, its body parsed as JSON (or undefined), its headers, the URL asked, and the bearer's public org id prefix. */
interface Answer {
  readonly url: string;
  readonly status: number;
  readonly body: unknown;
  readonly code: string;
  readonly headers: Headers;
  readonly org: string | null;
}

interface Exchange {
  readonly method: "GET" | "POST" | "PUT";
  readonly path: string;
  readonly what: string;
  readonly maxBytes: number;
  readonly timeoutMs?: number;
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: string | Uint8Array;
  /** Who is unreachable when the exchange fails: the gates store (default) or the asks API. */
  readonly unreachable?: (what: string) => ContractFailure;
}

/**
 * One request, its reply read under the cap and parsed; redirects are never followed on any method
 * (`redirect: "manual"`), and a timeout, network error or oversize reply is a failure.
 *
 * @pragma:calls
 *   calls: srn:entrypoint:olympus-gateway/gates
 *   gated_by: srn:contract:olympus/object/token
 */
async function exchange(ep: GatesEndpoint, x: Exchange): Promise<Outcome<Answer>> {
  const url = `${ep.base}${x.path}`;
  const diagUrl = url.split("?")[0]!;
  const down = x.unreachable ?? unreachable;
  const timeoutMs = x.timeoutMs ?? ep.timeoutMs;
  // HeraHttp's failure for a non-2xx carries the status and body but no headers, so the reply is kept here.
  let reply: Response | undefined;
  const send = ep.fetch;
  const kept = (async (input: Parameters<typeof send>[0], init?: Parameters<typeof send>[1]) => (reply = await send(input, init))) as typeof globalThis.fetch;
  const sent = await Effect.runPromise(
    Effect.result(
      HeraHttp.request({
        method: x.method,
        url,
        headers: { authorization: `Bearer ${ep.token}`, accept: "application/json, application/problem+json", ...x.headers },
        body: x.body,
        timeoutMs,
        maxBytes: x.maxBytes,
        redirect: "manual",
        fetch: kept,
      }),
    ),
  );
  let status: number;
  let text: string;
  if (sent._tag === "Success") ({ status, text } = sent.success);
  else if (RateLimitedError.is(sent.failure)) [status, text] = [429, sent.failure.body ?? ""];
  else if (sent.failure.reason === "PayloadTooLarge") return fail(mismatch(`${diagUrl} answered ${x.what} with a reply over the ${x.maxBytes}-byte cap`));
  else if ((sent.failure.reason === "HttpStatusError" || sent.failure.reason === "RedirectRefused") && sent.failure.status !== undefined) [status, text] = [sent.failure.status, sent.failure.body ?? ""];
  else return fail(down(`cannot reach ${diagUrl} for ${x.what} (${sent.failure.reason === "Timeout" ? `no answer within ${timeoutMs / 1000}s` : "a network error"})`));
  const headers = reply?.headers ?? new Headers();
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    body = undefined;
  }
  return succeed({ url: diagUrl, status, body, code: problemCode(body, status), headers, org: tokenOrgPrefix(ep.token) });
}

/** A 2xx body decoded through `schema` (keys it does not name are dropped), else `gate-contract-mismatch`. */
function decoded<S extends Schema.Top>(a: Answer, what: string, schema: S, contract = "the gates contract", wrong = mismatch): Outcome<S["Type"]> {
  const d = decodeResult(schema, a.body);
  return d._tag === "Success" ? succeed(d.success) : fail(wrong(`${a.url} answered ${what} with a body ${contract} does not describe (${d.failure.message})`));
}

/** The gates store's refusal for a non-2xx answer: login, entitlement, outage, rate limit, else a contract mismatch. */
function storeRefusal(a: Answer, what: string, opts: { receipt?: boolean; issue?: boolean } = {}): ContractFailure {
  const { status, code } = a;
  if (status === 401) return loginRequired(`the gateway rejected the stored login token (${code})`);
  if (status === 402 || status === 403) {
    return failure("gate-store-forbidden", `the gateway refused the token for ${what} (${code})`, "Sign in with an account whose org has Gates ('eris login'), or ask the org admin to grant it.");
  }
  if (status === 429 && opts.receipt === true) {
    const ms = retryAfterMs(a.headers.get("retry-after"));
    return {
      ...failure("linear-rate-limited", `the gate receipt store rate-limited ${what} (HTTP 429)`, ms !== null ? `Wait ${Math.ceil(ms / 1000)}s and re-run.` : "Wait a minute and re-run."),
      retryAfterMs: ms,
    };
  }
  if (opts.issue === true && status === 404 && code === "issue_not_found") {
    const who = a.org !== null ? `org ${a.org}` : "your org";
    return failure(
      "linear-issue-not-found",
      `the tracker has no such issue visible to ${who}`,
      "Check the issue key (e.g. ABC-123) and that it is not archived. If this repo's issues live in another org, set repo.tracker_org in eris.yaml (or ERIS_ORG=<org id>).",
    );
  }
  if (opts.receipt === true && status === 409 && code === "doctrine_out_of_date") {
    return failure(
      "doctrine-out-of-date",
      "the gateway refused the receipt: this machine's copy of the org's policy is not the live one, and the org requires it (staleness: hard)",
      "Run 'eris doctrine pull', then re-run the command. Nothing was recorded.",
    );
  }
  if (opts.receipt === true && status === 409 && (code === "linear_disconnected" || code === "org_not_found")) return unreachable(`the gateway has no tracker connection for your org (${code})`);
  if (status >= 500) return unreachable(`the gateway failed ${what} (HTTP ${status}, ${code})`);
  return mismatch(`the gateway refused ${what} (HTTP ${status}, ${code})`);
}

const ok2xx = (a: Answer): boolean => a.status >= 200 && a.status <= 299;

/** One GET of `path`, its 2xx body decoded through `schema`; every other outcome mapped to its slug. */
async function getJson<S extends Schema.Top>(ep: GatesEndpoint, path: string, what: string, schema: S, maxBytes: number): Promise<Outcome<S["Type"]>> {
  const a = await exchange(ep, { method: "GET", path, what, maxBytes });
  if (!a.ok) return a;
  return ok2xx(a.value) ? decoded(a.value, what, schema) : fail(storeRefusal(a.value, what));
}

/** The org policy read, opened: a bundle ahead of this build is refused naming the version and the eris that reads it. */
async function getPolicy(ep: GatesEndpoint): Promise<Outcome<{ readonly bundle: GatesOrgBundle; readonly bundle_sha: GatesBundleSha }>> {
  const what = "the org policy read";
  const reply = await getJson(ep, POLICY_PATH, what, GatesPolicyWireReply, POLICY_REPLY_MAX_BYTES);
  if (!reply.ok) return reply;
  const opened = openGatesOrgBundle(reply.value.bundle, reply.value.bundle_version);
  if (opened._tag === "current") return succeed({ bundle: opened.bundle, bundle_sha: reply.value.bundle_sha });
  if (opened._tag === "ahead") {
    const min = reply.value.min_eris;
    return fail(
      failure(
        "gate-contract-mismatch",
        `the org's Gates policy bundle needs bundle version ${opened.needs}, and this eris reads up to ${opened.supports}${min === undefined ? "" : ` (eris ${min} or later reads version ${opened.needs})`}`,
        min === undefined ? "No eris release reads this bundle yet: ask the org admin to remove the newer field, or wait for a release that reads it." : `Update eris to ${min} or later ('eris update').`,
      ),
    );
  }
  return fail(mismatch(`the gateway answered ${what} with a bundle the gates contract does not describe`));
}

/** The org settings read, opened: settings ahead of this build are refused naming the version and the eris that reads it. */
async function getSettings(ep: GatesEndpoint): Promise<Outcome<{ readonly settings: GatesSettings; readonly bundle_sha: GatesBundleSha }>> {
  const what = "the org settings read";
  const reply = await getJson(ep, SETTINGS_PATH, what, GatesSettingsWireReply, POLICY_REPLY_MAX_BYTES);
  if (!reply.ok) return reply;
  const opened = openGatesSettings(reply.value.settings, reply.value.settings_version);
  if (opened._tag === "current") return succeed({ settings: opened.settings, bundle_sha: reply.value.bundle_sha });
  if (opened._tag === "ahead") {
    const min = reply.value.min_eris;
    return fail(
      failure(
        "gate-contract-mismatch",
        `the org's Gates settings need settings version ${opened.needs}, and this eris reads up to ${opened.supports}${min === undefined ? "" : ` (eris ${min} or later reads version ${opened.needs})`}`,
        min === undefined ? "No eris release reads these settings yet: ask the org admin to unset the newer setting, or wait for a release that reads it." : `Update eris to ${min} or later ('eris update').`,
      ),
    );
  }
  return fail(mismatch(`the gateway answered ${what} with settings the gates contract does not describe`));
}

/** The org's policy bundle and settings, as one sha-verified pair. */
export interface PulledPolicy {
  readonly bundle: GatesOrgBundle;
  readonly settings: GatesSettings;
  readonly bundle_sha: GatesBundleSha;
}

/**
 * The org's policy bundle and settings (`GET /v1/gates/policy` and `/settings`). The two reads are one
 * bundle only when both name the same `bundle_sha`: a save landing between them is read once more,
 * then refused (`gate-store-unreachable`). The pair's recomputed sha must equal the server's
 * (`gate-contract-mismatch`), so a bundle is never trusted on the server's word.
 */
export async function fetchOrgPolicy(ep: GatesEndpoint): Promise<Outcome<PulledPolicy>> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const [policy, settings] = await Promise.all([
      getPolicy(ep),
      getSettings(ep),
    ]);
    if (!policy.ok) return policy;
    if (!settings.ok) return settings;
    if (policy.value.bundle_sha !== settings.value.bundle_sha) {
      if (attempt === 0) continue;
      return fail(unreachable(`the org's policy changed while it was read (${policy.value.bundle_sha} then ${settings.value.bundle_sha}); re-run 'eris doctrine pull'`));
    }
    const sha = await computeGatesBundleSha(policy.value.bundle, settings.value.settings);
    if (sha !== policy.value.bundle_sha) return fail(mismatch(`the gateway named bundle ${policy.value.bundle_sha}, but its policy and settings hash to ${sha}`));
    return succeed({ bundle: policy.value.bundle, settings: settings.value.settings, bundle_sha: sha });
  }
  return fail(unreachable("the org's policy could not be read as one bundle"));
}

/** Where work runs: the issue or Linear project it is for, and the checkout's `owner/name`. */
export interface GatesWorkplace {
  readonly issue?: string | undefined;
  /** The Linear project's UUID. */
  readonly project?: string | undefined;
  readonly repo?: string | undefined;
}

/**
 * The parts of `bundle` that may govern work at `at` in place of the org default: `mandated`, then
 * override keys. An issue's project and teams are Linear's to say, so with an issue named every
 * `linear:` key may; any `srn:` (or unrecognized) scope key cannot be resolved locally and always
 * governs so 404 fallback fails closed. Empty: the org default governs.
 */
export function governingScopes(bundle: GatesOrgBundle, at: GatesWorkplace): string[] {
  const mine = new Set([...(at.repo === undefined ? [] : [`repo:${at.repo.toLowerCase()}`]), ...(at.project === undefined ? [] : [`linear:project:${at.project.toLowerCase()}`])]);
  return [
    ...(Object.keys(bundle.mandated ?? {}).length > 0 ? ["mandated"] : []),
    ...Object.keys(bundle.overrides ?? {}).filter((key) => {
      const lower = key.toLowerCase();
      if (lower.startsWith("repo:")) return mine.has(lower);
      if (lower.startsWith("linear:")) return mine.has(lower) || at.issue !== undefined || (at.project !== undefined && !lower.startsWith("linear:project:"));
      return true;
    }),
  ];
}

/** The policy that governs one change, and how the server chose it (null: a server that resolves no scopes). */
export interface ResolvedPolicy extends PulledPolicy {
  readonly resolution: GatesResolveReply["resolution"] | null;
}

/**
 * The policy for `issue` in `repo` (`GET /v1/gates/policy/resolve`) and the org's settings, as one version:
 * the server applies the winning scope's override and the org's floor, so this client needs neither's rules.
 * `bundle_sha` names the whole org policy, which a resolved bundle does not hash to; the bundle is decoded
 * strictly instead, so a key this client cannot enforce is refused, never dropped.
 *
 * A server without the route answers 404 `not_found` and is read through `fetchOrgPolicy`: the org default
 * when nothing scoped may govern `at`, else `doctrine-scope-unresolved` naming what may.
 */
export async function fetchResolvedPolicy(ep: GatesEndpoint, at: { readonly issue?: string | undefined; readonly repo?: string | undefined }): Promise<Outcome<ResolvedPolicy>> {
  if (at.issue !== undefined && !validLinearIssueKey(at.issue)) return fail(invalidIssueKey());
  if (at.repo !== undefined && (typeof at.repo !== "string" || !isValidTargetRepo(at.repo) || textReflectsToken(at.repo, ep.token))) {
    return fail(mismatch("invalid repository slug (expected <owner>/<repo>)"));
  }
  const what = "the policy resolution";
  const query = new URLSearchParams();
  if (at.issue !== undefined) query.set("issue", at.issue);
  if (at.repo !== undefined) query.set("repo", at.repo);
  for (let attempt = 0; attempt < 2; attempt++) {
    const [answer, settings] = await Promise.all([
      exchange(ep, { method: "GET", path: `${POLICY_RESOLVE_PATH}?${query}`, what, maxBytes: POLICY_REPLY_MAX_BYTES }),
      getSettings(ep),
    ]);
    if (!answer.ok) return answer;
    if (answer.value.status === 404 && answer.value.code === "not_found") {
      const org = await fetchOrgPolicy(ep);
      if (!org.ok) return org;
      const scopes = governingScopes(org.value.bundle, at);
      return scopes.length === 0 ? succeed({ ...org.value, resolution: null }) : fail(scopeUnresolved(scopes, "this gateway does not resolve scoped policy", "Re-run once the gateway serves GET /v1/gates/policy/resolve; the org default is not used in its place."));
    }
    if (!ok2xx(answer.value)) return fail(storeRefusal(answer.value, what, { receipt: true, issue: true }));
    if (!settings.ok) return settings;
    const reply = decoded(answer.value, what, GatesResolveReply);
    if (!reply.ok) return reply;
    if (reply.value.bundle_sha !== settings.value.bundle_sha) {
      if (attempt === 0) continue;
      return fail(unreachable(`the org's policy changed while it was read (${reply.value.bundle_sha} then ${settings.value.bundle_sha}); re-run the command`));
    }
    const bundle = decodeOrgBundleStrict(reply.value.bundle);
    if (!bundle.ok) {
      const keys = bundle.unsupportedKeys.length > 0 ? ` (${bundle.unsupportedKeys.join(", ")})` : "";
      return fail(mismatch(`the gateway resolved a policy this eris cannot enforce${keys}`));
    }
    return succeed({ bundle: bundle.bundle, settings: settings.value.settings, bundle_sha: reply.value.bundle_sha, resolution: reply.value.resolution });
  }
  return fail(unreachable("the org's policy could not be read as one version"));
}

// --- the policy save and the doctrine-comment routes ----------------------------------------------

const POLICY_SAVE_REPLY_MAX_BYTES = 64 * 1024;

const PolicySaveReply = Schema.Struct({
  contract: Schema.Literal(GATES_POLICY_CONTRACT_VERSION),
  version: Schema.Number.check(Schema.makeFilter((n) => Number.isSafeInteger(n) && n > 0, { expected: "a positive integer" })),
  bundle_sha: GatesBundleSha,
  saved_at: Schema.String,
  widened: Schema.optionalKey(Schema.Boolean),
  reasons: Schema.optionalKey(Schema.Array(Schema.String)),
  auth_mode: Schema.optionalKey(Schema.String),
});

/** The version a policy save made, how the gateway judged it, and the parts of the base it changed. */
export interface SavedPolicy {
  readonly version: number;
  readonly bundle_sha: GatesBundleSha;
  readonly saved_at: string;
  /** Whether the save loosened the policy; null when the gateway did not say. */
  readonly widened: boolean | null;
  /** Why the gateway judged the save a widening, one phrase each. */
  readonly reasons: readonly string[];
  /** What authorised the save (`cli`, `portal_admin`, `mandate_passkey`, `seed`); null when the gateway did not say. */
  readonly auth_mode: string | null;
  /** `bundleChanges(base, bundle)`: the parts of the base the save changed. */
  readonly changed: readonly string[];
}

declare const MandateHandleBrand: unique symbol;
/** A passkey approval handle, `mnd_<orgUlid>_<43 base64url>`: a bearer capability, never printed or logged. */
export type MandateHandle = string & { readonly [MandateHandleBrand]: true };

const MANDATE_HANDLE = /^mnd_[0-9A-HJKMNP-TV-Z]{26}_[A-Za-z0-9_-]{43}$/;

/** `raw` as a `MandateHandle` when it has the handle's shape, else null. Never echoes `raw`. */
export function parseMandateHandle(raw: string): MandateHandle | null {
  return typeof raw === "string" && MANDATE_HANDLE.test(raw) ? (raw as MandateHandle) : null;
}

/** The dash page that mints a policy-save approval. */
export const GATES_APPROVE_URL = "https://dash.sibylline.group/gates/approve";

/** The mandate service's refusals of a presented handle, as gates relays them (at 401, 403 or 404). */
const MANDATE_REFUSALS = new Set(["agent_root", "widened", "mandate_out_of_path", "expired", "not_covered", "exhausted", "revoked", "unknown_mandate"]);
const isMandateRefusal = (a: Answer): boolean => a.status >= 400 && a.status <= 499 && (MANDATE_REFUSALS.has(a.code) || a.code.startsWith("mandate_"));

/** What a refused save names: the part saved, the command that saves it, and how to recover from a stale or invalid body. */
interface SaveTarget {
  readonly noun: string;
  readonly cmd: string;
  readonly stale: string;
  readonly invalid: string;
  readonly discard?: string;
}

const POLICY_TARGET: SaveTarget = {
  noun: "policy",
  cmd: "eris doctrine push",
  stale: "Copy your edited files out of ~/.eris/doctrine/<orgId>/, run 'eris doctrine pull --force', re-apply them, then 'eris doctrine push'.",
  invalid: "Fix the edited files ('eris doctrine check --file <doctrine.md>' names doctrine problems), then 'eris doctrine push' again (or run 'eris doctrine pull --force' to discard local edits).",
  discard: " To discard the local edits and restore the shared tree, run 'eris doctrine pull --force'.",
};

const SETTINGS_TARGET: SaveTarget = {
  noun: "settings",
  cmd: "eris doctrine settings set",
  stale: "Run 'eris doctrine settings show' to read the live settings, then re-run 'eris doctrine settings set'.",
  invalid: "Check the key and value ('eris doctrine settings --help' lists them), then re-run 'eris doctrine settings set'.",
};

/** The refusal of a save, one slug per class; never names the bearer, the handle or the body. `sent`: an approval rode in the body. */
function pushRefusal(a: Answer, sent: boolean, t: SaveTarget = POLICY_TARGET): ContractFailure | null {
  const { status, code } = a;
  const again = `rerun with ERIS_GATES_APPROVAL=<handle> ${t.cmd} (the approval lasts 5 minutes and covers one save)`;
  if (code === GATES_SETTINGS_VERSION_UNSUPPORTED) {
    return failure(
      "doctrine-push-refused",
      `the gateway refused the ${t.noun} save: the org's stored settings are newer than the gateway reads (HTTP ${status}, ${code})`,
      "The gateway is running an older build than the settings the org stored. Retry once it is updated, or save the settings again from 'eris doctrine settings set'.",
    );
  }
  if (code === GATES_BUNDLE_VERSION_UNSUPPORTED) {
    return failure(
      "doctrine-push-refused",
      `the gateway refused the ${t.noun} save: the org's stored policy bundle is newer than the gateway reads (HTTP ${status}, ${code})`,
      "The gateway is running an older build than the policy bundle the org stored. Retry once it is updated, or push the policy again from 'eris doctrine push'.",
    );
  }
  if (status === 403 && code === "policy_widening_requires_passkey") {
    return failure(
      "doctrine-push-needs-approval",
      `this save loosens the org's ${t.noun}, and the org's Mandate requires a passkey approval for that (HTTP 403, ${code})`,
      (sent ? `The approval did not cover this save; approve again at ${GATES_APPROVE_URL}, then ${again}.` : `Open ${GATES_APPROVE_URL}, approve with your passkey, then ${again}.`) + (t.discard ?? ""),
    );
  }
  if (sent && isMandateRefusal(a)) {
    return failure(
      "doctrine-push-needs-approval",
      `the org's Mandate refused the approval sent with this save (HTTP ${status}, ${code}): it has expired, been used or revoked, or does not cover this save`,
      `That approval cannot be used; approve again at ${GATES_APPROVE_URL}, then ${again}.${t.discard ?? ""}`,
    );
  }
  if (status === 403 || status === 405) {
    return failure(
      "doctrine-push-refused",
      `the gateway does not take ${t.noun} saves on this bearer (HTTP ${status}, ${code})`,
      `Sign in as an org admin with 'eris login', then rerun; service tokens and members cannot save the org's ${t.noun}. Or change it in the org's Gates settings${t.noun === "policy" ? ", then run 'eris doctrine pull --force'" : ""}.`,
    );
  }
  if (status === 409) {
    return failure(
      "doctrine-push-stale",
      `the org's ${t.noun} changed while it was saved (HTTP 409, ${code})`,
      `${t.stale}${sent ? ` Your approval may have been used; approve again at ${GATES_APPROVE_URL}.` : ""}`,
    );
  }
  if (status === 400 || status === 413 || status === 422) {
    return failure(
      "doctrine-push-invalid",
      `the gateway refused the ${t.noun} (HTTP ${status}, ${code}): it is not valid, is over its size cap, or holds a credential`,
      t.invalid,
    );
  }
  return null;
}

/** A passkey approval handle, plain (`MandateHandle`) or `Redacted`, unwrapped only inside this client. */
export type ApprovalMandateHandle = MandateHandle | Redacted.Redacted<MandateHandle> | Redacted.Redacted<string>;

/** Unwrap and shape-check an optional mandate handle for a write request body, without echoing it. */
function unwrapApprovalHandle(handle: ApprovalMandateHandle | undefined, context = "returned for the save"): Outcome<MandateHandle | undefined> {
  if (handle === undefined) return succeed(undefined);
  const raw = Redacted.isRedacted(handle) ? Redacted.value(handle) : handle;
  const parsed = parseMandateHandle(raw);
  return parsed === null
    ? fail(mismatch(`the mandate approval handle ${context} is not a mnd_<org>_<secret> handle`))
    : succeed(parsed);
}

/** What a policy save sends beside the bundle: the base it was edited on, and an approval when the operator has one. */
export interface PolicySave {
  /** The live bundle the edits were made on; `changed` is taken against it. */
  readonly base: GatesOrgBundle;
  /** Sent as the body's `mandate_handle`; the gateway spends it only on a save it would otherwise refuse as a widening. */
  readonly mandateHandle?: ApprovalMandateHandle | undefined;
}

/**
 * Save `bundle` as the org's policy (`PUT /v1/gates/policy`, `{ bundle, mandate_handle? }`). Sent once and
 * never retried: a retry is the caller's decision, after it reads the live policy again.
 */
export async function putOrgPolicy(ep: GatesEndpoint, bundle: GatesOrgBundle, save: PolicySave): Promise<Outcome<SavedPolicy>> {
  const what = "the org policy save";
  const resolvedHandle = unwrapApprovalHandle(save.mandateHandle);
  if (!resolvedHandle.ok) return resolvedHandle;
  const sent = resolvedHandle.value !== undefined;
  const body = JSON.stringify(sent ? { bundle, mandate_handle: resolvedHandle.value } : { bundle });
  const a = await exchange(ep, { method: "PUT", path: POLICY_PATH, what, maxBytes: POLICY_SAVE_REPLY_MAX_BYTES, headers: { "content-type": "application/json" }, body });
  if (!a.ok) return a;
  if (!ok2xx(a.value)) return fail(pushRefusal(a.value, sent) ?? (a.value.status === 401 || a.value.status >= 500 ? storeRefusal(a.value, what) : mismatch(`the gateway refused ${what} (HTTP ${a.value.status}, ${a.value.code})`)));
  const d = decoded(a.value, what, PolicySaveReply);
  if (!d.ok) return d;
  if (resolvedHandle.value !== undefined && (containsMandateSecret(JSON.stringify(d.value), resolvedHandle.value) || containsMandateSecret(JSON.stringify(a.value.body), resolvedHandle.value))) {
    return fail(mismatch(`${a.value.url} answered ${what} with a body that echoed the approval handle`));
  }
  return succeed({
    version: d.value.version,
    bundle_sha: d.value.bundle_sha,
    saved_at: d.value.saved_at,
    widened: d.value.widened ?? null,
    reasons: d.value.reasons ?? [],
    auth_mode: d.value.auth_mode ?? null,
    changed: bundleChanges(save.base, bundle),
  });
}

// --- the settings save and the policy history -----------------------------------------------------

export const POLICY_HISTORY_PATH = "/v1/gates/policy/history";
const HISTORY_REPLY_MAX_BYTES = 8 * 1024 * 1024;

const HistoryVersion = Schema.Struct({
  version: Schema.Number.check(Schema.makeFilter((n) => Number.isSafeInteger(n) && n > 0, { expected: "a positive integer" })),
  bundle_sha: GatesBundleSha,
  saved_at: Schema.String,
  widened: Schema.optionalKey(Schema.NullOr(Schema.Boolean)),
  reasons: Schema.optionalKey(Schema.Array(Schema.String)),
  auth_mode: Schema.optionalKey(Schema.NullOr(Schema.String)),
  settings: GatesSettings,
});
const HistoryReply = Schema.Struct({ contract: Schema.Literal(GATES_POLICY_CONTRACT_VERSION), versions: Schema.Array(HistoryVersion) });

/** One stored policy version: who saved it (`auth_mode`), whether it loosened the policy, and the settings it held. */
export interface PolicyVersion {
  readonly version: number;
  readonly bundle_sha: GatesBundleSha;
  readonly saved_at: string;
  readonly widened: boolean | null;
  readonly reasons: readonly string[];
  readonly auth_mode: string | null;
  readonly settings: GatesSettings;
}

/** Every stored policy version, oldest first (`GET /v1/gates/policy/history`). */
export async function fetchPolicyHistory(ep: GatesEndpoint): Promise<Outcome<readonly PolicyVersion[]>> {
  const r = await getJson(ep, POLICY_HISTORY_PATH, "the policy history read", HistoryReply, HISTORY_REPLY_MAX_BYTES);
  if (!r.ok) return r;
  return succeed(r.value.versions.map((v) => ({ version: v.version, bundle_sha: v.bundle_sha, saved_at: v.saved_at, widened: v.widened ?? null, reasons: v.reasons ?? [], auth_mode: v.auth_mode ?? null, settings: v.settings })));
}

// --- the org-level reads and the retention window ------------------------------------------------

export const GATES_USAGE_PATH = "/v1/gates/usage";
export const GATES_RETENTION_PATH = "/v1/gates/retention";
export const GATES_ARCHIVE_PATH = "/v1/gates/archive";
export const GATES_RECENT_RECEIPTS_PATH = "/v1/gates/receipts/recent";
export const GATES_ATTESTATIONS_PATH = "/v1/gates/attestations";
export const GATES_RECORDS_PATH = "/v1/gates/records";
export const GATES_DOCTRINE_PATH = "/v1/gates/doctrine";
export const GATES_REVIEWS_PATH = "/v1/gates/reviews";
export const LINEAR_TEAMS_PATH = "/v1/linear/teams";
export const LINEAR_PROJECTS_PATH = "/v1/linear/projects";

/** The forensic retention windows, in the order the gateway lists them. */
export const FORENSIC_RETENTION = ["off", "1y", "3y", "7y"] as const;
export type ForensicRetention = (typeof FORENSIC_RETENTION)[number];

/** The most any one of these reads may answer. The archive carries every receipt's stored text, so its page is the largest. */
const ORG_READ_MAX_BYTES = 16 * 1024 * 1024;

const GatesObject = Schema.Record(Schema.String, Schema.Unknown);
const RetentionReply = Schema.Struct({ window: Schema.Literals(FORENSIC_RETENTION), updated_at: Schema.NullOr(Schema.String) });
const UsageReply = Schema.Struct({
  period: Schema.Unknown,
  calls: Schema.Number,
  included_calls: Schema.Number,
  seats: Schema.Number,
  spend_cap_calls: Schema.NullOr(Schema.Number),
});

/** The org's forensic retention window, and when it was last set (null while it never was). */
export type GatesRetention = typeof RetentionReply.Type;
/** The org's Gates calls this month against what its seats include and its cap. */
export type GatesUsage = typeof UsageReply.Type;

/**
 * One GET of an org-level Gates or tracker route whose body the verbs pass through: a JSON object, else
 * `gate-contract-mismatch`. `refusals` names a gateway answer a verb explains better than the generic
 * refusal, keyed `<status> <code>`.
 */
export async function readGatesObject(ep: GatesEndpoint, path: string, what: string, refusals: Readonly<Record<string, ContractFailure>> = {}): Promise<Outcome<Readonly<Record<string, unknown>>>> {
  const a = await exchange(ep, { method: "GET", path, what, maxBytes: ORG_READ_MAX_BYTES });
  if (!a.ok) return a;
  if (ok2xx(a.value)) return decoded(a.value, what, GatesObject);
  return fail(refusals[`${a.value.status} ${a.value.code}`] ?? storeRefusal(a.value, what));
}

/** `GET /v1/gates/retention`. */
export async function fetchGatesRetention(ep: GatesEndpoint): Promise<Outcome<GatesRetention>> {
  const what = "the retention window read";
  const a = await exchange(ep, { method: "GET", path: GATES_RETENTION_PATH, what, maxBytes: ORG_READ_MAX_BYTES });
  if (!a.ok) return a;
  return ok2xx(a.value) ? decoded(a.value, what, RetentionReply) : fail(storeRefusal(a.value, what));
}

/** `GET /v1/gates/usage`. */
export async function fetchGatesUsage(ep: GatesEndpoint): Promise<Outcome<GatesUsage>> {
  const what = "the usage read";
  const a = await exchange(ep, { method: "GET", path: GATES_USAGE_PATH, what, maxBytes: ORG_READ_MAX_BYTES });
  if (!a.ok) return a;
  return ok2xx(a.value) ? decoded(a.value, what, UsageReply) : fail(storeRefusal(a.value, what));
}

/** `PUT /v1/gates/retention` (`{ window }`), sent once and never retried; the gateway answers only an org admin. */
export async function putGatesRetention(ep: GatesEndpoint, window: ForensicRetention): Promise<Outcome<GatesRetention>> {
  const what = "the retention window save";
  const a = await exchange(ep, { method: "PUT", path: GATES_RETENTION_PATH, what, maxBytes: ORG_READ_MAX_BYTES, headers: { "content-type": "application/json" }, body: JSON.stringify({ window }) });
  if (!a.ok) return a;
  return ok2xx(a.value) ? decoded(a.value, what, RetentionReply) : fail(storeRefusal(a.value, what));
}

/** What a settings save sends beside the settings: the version it was edited on, and an approval when the operator has one. */
export interface SettingsSave {
  /** The stored version the edit was made on; the gateway refuses the save (409) when a newer one exists. */
  readonly expectedVersion: number;
  readonly mandateHandle?: ApprovalMandateHandle | undefined;
}

/** The version a settings save made, and how the gateway judged it. */
export interface SavedSettings {
  readonly version: number;
  readonly bundle_sha: GatesBundleSha;
  readonly saved_at: string;
  readonly widened: boolean | null;
  readonly reasons: readonly string[];
  readonly auth_mode: string | null;
}

/**
 * Save `settings` as the org's settings (`PUT /v1/gates/settings`, `{ settings, expected_version, mandate_handle? }`).
 * Sent once and never retried.
 */
export async function putOrgSettings(ep: GatesEndpoint, settings: GatesSettings, save: SettingsSave): Promise<Outcome<SavedSettings>> {
  const what = "the org settings save";
  const resolvedHandle = unwrapApprovalHandle(save.mandateHandle);
  if (!resolvedHandle.ok) return resolvedHandle;
  const sent = resolvedHandle.value !== undefined;
  const body = JSON.stringify({ settings, expected_version: save.expectedVersion, ...(sent ? { mandate_handle: resolvedHandle.value } : {}) });
  const a = await exchange(ep, { method: "PUT", path: SETTINGS_PATH, what, maxBytes: POLICY_SAVE_REPLY_MAX_BYTES, headers: { "content-type": "application/json" }, body });
  if (!a.ok) return a;
  if (!ok2xx(a.value)) return fail(pushRefusal(a.value, sent, SETTINGS_TARGET) ?? (a.value.status === 401 || a.value.status >= 500 ? storeRefusal(a.value, what) : mismatch(`the gateway refused ${what} (HTTP ${a.value.status}, ${a.value.code})`)));
  const d = decoded(a.value, what, PolicySaveReply);
  if (!d.ok) return d;
  if (resolvedHandle.value !== undefined && (containsMandateSecret(JSON.stringify(d.value), resolvedHandle.value) || containsMandateSecret(JSON.stringify(a.value.body), resolvedHandle.value))) {
    return fail(mismatch(`${a.value.url} answered ${what} with a body that echoed the approval handle`));
  }
  return succeed({ version: d.value.version, bundle_sha: d.value.bundle_sha, saved_at: d.value.saved_at, widened: d.value.widened ?? null, reasons: d.value.reasons ?? [], auth_mode: d.value.auth_mode ?? null });
}

/** The doctrine-comment routes' contract version (the receipts' `gates-contract/v1`). */
const DOCTRINE_CONTRACT_VERSION = GATES_RECEIPTS_CONTRACT_VERSION;
const DOCTRINE_REPLY_MAX_BYTES = 1024 * 1024;

const OpenIssuesReply = Schema.Struct({ issues: Schema.Array(Schema.String), contract_version: Schema.Literal(DOCTRINE_CONTRACT_VERSION) });
const DoctrineCommentReply = Schema.Struct({
  id: Schema.String,
  issue: Schema.String,
  body: Schema.String,
  createdAt: Schema.String,
  coalesced: Schema.Boolean,
  contract_version: Schema.Literal(DOCTRINE_CONTRACT_VERSION),
});

/** A gzip+base64 copy of a posture section, as the doctrine-comment route stores it. */
export interface PostureSnapshot {
  readonly sha256: string;
  readonly encoding: "gzip+base64";
  readonly content: string;
  readonly bytes: number;
}

/** What `postDoctrineComment` sends: a new comment, or an update of `replaceCommentId` in place. */
export interface DoctrineCommentWrite {
  readonly issue: string;
  readonly commentId: string;
  readonly replaceCommentId?: string | undefined;
  readonly body: string;
  readonly fromSnapshot: PostureSnapshot;
  readonly toSnapshot: PostureSnapshot;
}

export interface DoctrineCommentWritten {
  readonly id: string;
  readonly issue: string;
  readonly body: string;
  readonly createdAt: string;
  readonly coalesced: boolean;
}

/** The open issues among `candidates`, else every open issue holding a gate receipt (`GET /v1/gates/doctrine-comments`). */
export async function listOpenIssues(ep: GatesEndpoint, candidates?: ReadonlyArray<string>): Promise<Outcome<ReadonlyArray<string>>> {
  if (candidates !== undefined && candidates.some((c) => !validLinearIssueKey(c))) return fail(invalidIssueKey());
  const what = "the open issues listing";
  const qs = candidates !== undefined && candidates.length > 0 ? `?candidates=${encodeURIComponent(candidates.join(","))}` : "";
  const a = await exchange(ep, { method: "GET", path: `${DOCTRINE_COMMENTS_PATH}${qs}`, what, maxBytes: DOCTRINE_REPLY_MAX_BYTES });
  if (!a.ok) return a;
  if (!ok2xx(a.value)) return fail(storeRefusal(a.value, what, { receipt: true }));
  const d = decoded(a.value, what, OpenIssuesReply);
  if (!d.ok) return d;
  if (d.value.issues.some((issue) => !validLinearIssueKey(issue))) {
    return fail(mismatch(`${a.value.url} answered ${what} with an invalid issue key`));
  }
  return succeed(d.value.issues);
}

/** Post one doctrine-change comment, or coalesce into `replaceCommentId` (`POST /v1/gates/doctrine-comments`). One attempt: a retry reuses the same comment id. */
export async function postDoctrineComment(ep: GatesEndpoint, write: DoctrineCommentWrite): Promise<Outcome<DoctrineCommentWritten>> {
  if (!validLinearIssueKey(write.issue)) return fail(invalidIssueKey());
  const what = "the doctrine comment write";
  const body = JSON.stringify({
    issue: write.issue,
    comment_id: write.commentId,
    ...(write.replaceCommentId !== undefined ? { replace_comment_id: write.replaceCommentId } : {}),
    body: write.body,
    from_snapshot: write.fromSnapshot,
    to_snapshot: write.toSnapshot,
  });
  const a = await exchange(ep, { method: "POST", path: DOCTRINE_COMMENTS_PATH, what, maxBytes: DOCTRINE_REPLY_MAX_BYTES, headers: { "content-type": "application/json" }, body });
  if (!a.ok) return a;
  if (!ok2xx(a.value)) return fail(storeRefusal(a.value, what, { receipt: true, issue: true }));
  const d = decoded(a.value, what, DoctrineCommentReply);
  if (!d.ok) return d;
  if (d.value.issue !== write.issue) return fail(mismatch(`${a.value.url} answered ${what} for a different issue`));
  return succeed({ id: d.value.id, issue: d.value.issue, body: d.value.body, createdAt: d.value.createdAt, coalesced: d.value.coalesced });
}

// --- the receipt routes ---------------------------------------------------------------------------

const ReceiptListing = Schema.Struct({
  issue: Schema.String,
  receipts: Schema.Array(
    Schema.Struct({
      comment_id: Schema.String,
      created_at: Schema.String,
      marker_version: Schema.Literals(["v1", "v2"]),
      payload: Schema.Unknown,
      source: Schema.optionalKey(Schema.Literals(["olympus", "marker"])),
      record_sha256: Schema.optionalKey(Schema.NullOr(Schema.String)),
    }),
  ),
  invalid: Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0)),
  mandate_active: Schema.optionalKey(Schema.Boolean),
  prose_cutover_at: Schema.optionalKey(Schema.NullOr(Schema.String)),
  contract_version: Schema.Literal(GATES_RECEIPTS_CONTRACT_VERSION),
});

const RecordReply = Schema.Struct({
  comment_id: Schema.String,
  issue: Schema.String,
  gate: Schema.String,
  created_at: Schema.String,
  // Validated against `SHA256_HEX` in `appendReceipt` after secret-echo detection so a reflected secret is never quoted on decode.
  record_sha256: Schema.optionalKey(Schema.String),
  comment_posted: Schema.optionalKey(Schema.Boolean),
  contract_version: Schema.Literal(GATES_RECEIPTS_CONTRACT_VERSION),
});

const Sha256Hex = Schema.String.check(
  Schema.isPattern(SHA256_HEX, { expected: "a 64-character lowercase hex sha256" }),
);
const NonNegativeInt = Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0));
const UploadReply = Schema.Struct({ assetUrl: Schema.String, sha256: Sha256Hex, bytes: NonNegativeInt, contract_version: Schema.Literal(GATES_ASSETS_CONTRACT_VERSION) });
const DigestReply = Schema.Struct({ sha256: Sha256Hex, bytes: NonNegativeInt, contentType: Schema.String, contract_version: Schema.Literal(GATES_ASSETS_CONTRACT_VERSION) });
const ArtifactReply = Schema.Struct({
  sha256: Sha256Hex,
  encoding: Schema.Literal("gzip+base64"),
  content: Schema.String,
  bytes: NonNegativeInt,
  contract_version: Schema.Literal(GATES_ARTIFACTS_CONTRACT_VERSION),
});

/** One stored record on an issue: the comment it was published as, when, its marker version, and its payload undecoded. */
export interface ListedReceipt {
  readonly id: string;
  /** The server's timestamp: the only clock receipts are ordered by. */
  readonly createdAt: string;
  readonly version: "v1" | "v2";
  readonly payload: unknown;
}

export interface ReceiptListingRead {
  readonly receipts: ReadonlyArray<ListedReceipt>;
  /** Records the store itself could not read as a marker. */
  readonly invalid: number;
  /** Whether the org has Mandate active, when reported by the gateway. */
  readonly mandateActive?: boolean | undefined;
  /** The org's cutover off prose skip authority (ISO UTC), when the gateway names one: an unstamped skip created at or after it grants nothing. */
  readonly proseCutoverAt?: string | undefined;
  /** Server UTC time parsed from the HTTP `Date` response header (ISO-8601 UTC), `""` when present but malformed, or omitted when no `Date` header was sent. */
  readonly serverTime?: string | undefined;
}

const HTTP_DAYS: Readonly<Record<string, number>> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

const HTTP_MONTHS: Readonly<Record<string, number>> = {
  Jan: 0,
  Feb: 1,
  Mar: 2,
  Apr: 3,
  May: 4,
  Jun: 5,
  Jul: 6,
  Aug: 7,
  Sep: 8,
  Oct: 9,
  Nov: 10,
  Dec: 11,
};

const IMF_FIXDATE_RE = /^(Mon|Tue|Wed|Thu|Fri|Sat|Sun), (\d{2}) (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) (\d{4}) (\d{2}):(\d{2}):(\d{2}) GMT$/;

/** Strictly parse an HTTP `Date` header (RFC 7231 IMF-fixdate) into an ISO-8601 UTC timestamp, or null when malformed, weekday-mismatched, or calendar-invalid. */
function parseHttpDate(raw: string): string | null {
  const m = IMF_FIXDATE_RE.exec(raw.trim());
  if (m === null) return null;
  const weekday = Object.hasOwn(HTTP_DAYS, m[1]!) ? HTTP_DAYS[m[1]!] : undefined;
  const day = Number(m[2]);
  const month = Object.hasOwn(HTTP_MONTHS, m[3]!) ? HTTP_MONTHS[m[3]!] : undefined;
  const year = Number(m[4]);
  const hour = Number(m[5]);
  const minute = Number(m[6]);
  const second = Number(m[7]);
  if (weekday === undefined || month === undefined || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) return null;
  const ms = Date.UTC(year, month, day, hour, minute, second);
  const d = new Date(ms);
  if (d.getUTCFullYear() !== year || d.getUTCMonth() !== month || d.getUTCDate() !== day || d.getUTCDay() !== weekday) return null;
  return d.toISOString();
}

/** The headers a receipt route sends: the bearer's, plus the pulled bundle's sha when there is one. */
const receiptHeaders = (ep: GatesEndpoint): Record<string, string> => (ep.policySha !== undefined ? { [X_ERIS_POLICY_SHA]: ep.policySha } : {});

/** Tell the caller, once per endpoint, that a receipt reply marked this machine's policy stale. */
function noteStale(ep: GatesEndpoint, headers: Headers): void {
  const stale = headers.get(X_GATES_POLICY_STALE);
  if (ep.stale.told || ep.onStale === undefined || (stale !== "soft" && stale !== "hard")) return;
  ep.stale.told = true;
  const live = headers.get(X_GATES_POLICY_SHA);
  ep.onStale(live !== null && /^[0-9a-f]{12}$/.test(live) ? live : null);
}

/** Every receipt record on `issue` (`GET /v1/gates/receipts?issue=`), payloads undecoded: `decodePayload` reads each. */
export async function listReceipts(ep: GatesEndpoint, issue: string): Promise<Outcome<ReceiptListingRead>> {
  if (!validLinearIssueKey(issue)) return fail(invalidIssueKey());
  const what = "the receipt listing";
  const a = await exchange(ep, { method: "GET", path: `${RECEIPTS_PATH}?issue=${encodeURIComponent(issue)}`, what, maxBytes: LIST_MAX_BYTES, timeoutMs: LIST_TIMEOUT_MS, headers: receiptHeaders(ep) });
  if (!a.ok) return a;
  if (!ok2xx(a.value)) return fail(storeRefusal(a.value, what, { receipt: true, issue: true }));
  noteStale(ep, a.value.headers);
  const d = decoded(a.value, what, ReceiptListing);
  if (!d.ok) return d;
  if (d.value.issue !== issue) return fail(mismatch(`${a.value.url} answered ${what} for a different issue`));
  const cutover = d.value.prose_cutover_at;
  // An instant that does not parse would turn the cutover rule off silently: refuse the listing instead.
  if (typeof cutover === "string" && parseTimestampMs(cutover) === null) return fail(mismatch(`${a.value.url} answered ${what} with a prose_cutover_at that is not a timestamp`));
  // Receipts are ordered and judged by the store's time; one that does not parse would sort and judge wrongly.
  const undated = d.value.receipts.find((r) => parseTimestampMs(r.created_at) === null);
  if (undated !== undefined) return fail(mismatch(`${a.value.url} answered ${what} with a receipt whose created_at is not a timestamp (${safeCommentId(undated.comment_id)})`));
  const rawDate = a.value.headers.get("date");
  const serverTime = rawDate === null ? undefined : (parseHttpDate(rawDate) ?? "");
  return succeed({
    receipts: d.value.receipts.map((r) => ({ id: r.comment_id, createdAt: r.created_at, version: r.marker_version, payload: r.payload })),
    invalid: d.value.invalid,
    ...(d.value.mandate_active !== undefined ? { mandateActive: d.value.mandate_active } : {}),
    ...(typeof cutover === "string" ? { proseCutoverAt: cutover } : {}),
    ...(serverTime !== undefined ? { serverTime } : {}),
  });
}

/**
 * The codes the gates store answers a receipt carrying `mandate_handle` with, at their HTTP statuses.
 * Each `what` is fixed text: no refusal echoes the handle.
 */
export const MANDATE_STORE_CODES = {
  agent_root: { status: 403, slug: "mandate-agent-root", what: "a root mandate needs a member's passkey; an agent cannot mint one" },
  widened: { status: 403, slug: "mandate-widened", what: "the child mandate is not inside its parent" },
  mandate_out_of_path: { status: 403, slug: "mandate-out-of-path", what: "the mandate is bound to another session" },
  expired: { status: 403, slug: "mandate-expired", what: "the mandate has expired" },
  not_covered: { status: 403, slug: "mandate-not-covered", what: "no scope on the mandate covers this gate act" },
  exhausted: { status: 403, slug: "mandate-exhausted", what: "the mandate has no uses left" },
  unknown_mandate: { status: 404, slug: "mandate-unknown-mandate", what: "no mandate matches the handle" },
  revoked: { status: 401, slug: "mandate-revoked", what: "the mandate was revoked" },
  org_mismatch: { status: 401, slug: "mandate-org-mismatch", what: "the handle belongs to another org than this login" },
  mandate_session_required: { status: 422, slug: "mandate-session-required", what: "a mandate is presented from a session: --actor must be session:<id>" },
  mandate_act_unsupported: { status: 422, slug: "mandate-act-unsupported", what: "the store stamps a mandate only on a skip, a door sign-off, a lowered impact class, a surface lock lift (surface:unlock) or a review-report endorsement (review:endorse)" },
  handle_in_receipt: { status: 422, slug: "mandate-handle-in-receipt", what: "the receipt or its prose carries a mandate handle" },
  mandate_client_supplied: { status: 422, slug: "mandate-client-supplied", what: "the receipt carries its own mandate stamp; only the store writes one" },
  mandate_unavailable: { status: 503, slug: "mandate-unavailable", what: "the mandate service is unavailable, so nothing was stamped or stored" },
} as const satisfies Record<string, { readonly status: number; readonly slug: GatesClientSlug; readonly what: string }>;
export type MandateStoreCode = keyof typeof MANDATE_STORE_CODES;

export const isMandateStoreCode = (code: string): code is MandateStoreCode => Object.hasOwn(MANDATE_STORE_CODES, code);

/** The `mandate-*` failure slug for one store refusal code. */
export function mandateRefusalSlug(code: MandateStoreCode): (typeof MANDATE_STORE_CODES)[MandateStoreCode]["slug"] {
  return MANDATE_STORE_CODES[code].slug;
}

/** A refused mandate use on a receipt write (exit 3): nothing was stored. */
export function mandateRefused(code: MandateStoreCode): ContractFailure {
  const entry = MANDATE_STORE_CODES[code];
  return failure(
    entry.slug,
    `the gate receipt store refused the mandate (${code}): ${entry.what}; no receipt was stored`,
    code === "mandate_unavailable"
      ? "Re-run once the mandate service answers; the same comment id spends no second use."
      : "Ask the mandate's holder for a handle that covers this act from this session, or, before the org's prose cutover, record with --authorized.",
  );
}

/** The store refused a skip on prose authority (exit 3): past the org's cutover only a mandate grants one. */
const proseRetired = (): ContractFailure =>
  failure(
    "gate-skip-prose-retired",
    "the gate receipt store refused the skip: prose authority (an --authorized text or a doctrine: grant) is retired on this org since its cutover; nothing was stored",
    "Skip with a mandate that covers this gate and issue: --mandate <handle> or ERIS_MANDATE.",
  );

/** What `appendReceipt` sends: the caller's comment id (the gateway dedupes a retried write on it), the receipt, its prose, an optional redacted mandate handle, and whether to skip posting a Linear comment. */
export interface ReceiptAppend {
  readonly commentId: string;
  readonly issue: string;
  readonly receipt: unknown;
  readonly prose: string;
  /** A validated `mnd_` handle for the store to spend one use of and stamp the record `gate-receipt@v3` with; unwrapped only here into the JSON request body. */
  readonly mandateHandle?: Redacted.Redacted<MandateHandle> | undefined;
  /** When true, request that the store record the receipt without posting a Linear comment (omitted from the wire body when false or undefined). */
  readonly noComment?: boolean | undefined;
}

export interface AppendedReceipt {
  readonly id: string;
  readonly createdAt: string;
  /** The sha256 the store keyed the record under, when the reply names it. */
  readonly recordSha256?: string;
  /** Whether the store posted a Linear receipt comment, when the reply reports it (`false` when stored with `no_comment: true`). */
  readonly commentPosted?: boolean;
}

/** Store one receipt and publish its comment (`POST /v1/gates/receipts`). One attempt: a retry is the caller's, with the same comment id. */
export async function appendReceipt(ep: GatesEndpoint, append: ReceiptAppend): Promise<Outcome<AppendedReceipt>> {
  if (!validLinearIssueKey(append.issue)) return fail(invalidIssueKey());
  const what = "the receipt write";
  const resolvedHandle = unwrapApprovalHandle(append.mandateHandle, "for the receipt write");
  if (!resolvedHandle.ok) return resolvedHandle;
  const submittedHandle = resolvedHandle.value;
  const body = JSON.stringify({
    comment_id: append.commentId,
    issue: append.issue,
    receipt: append.receipt,
    prose: append.prose,
    ...(submittedHandle !== undefined ? { mandate_handle: submittedHandle } : {}),
    ...(append.noComment === true ? { no_comment: true } : {}),
  });
  const a = await exchange(ep, {
    method: "POST",
    path: RECEIPTS_PATH,
    what,
    maxBytes: RECORD_REPLY_MAX_BYTES,
    headers: { ...receiptHeaders(ep), "content-type": "application/json" },
    body,
  });
  if (!a.ok) return a;
  if (!ok2xx(a.value)) {
    if (submittedHandle !== undefined && isMandateStoreCode(a.value.code) && MANDATE_STORE_CODES[a.value.code].status === a.value.status) {
      return fail(mandateRefused(a.value.code));
    }
    if (a.value.status === 422 && a.value.code === "prose_authority_retired") return fail(proseRetired());
    return fail(storeRefusal(a.value, what, { receipt: true, issue: true }));
  }
  noteStale(ep, a.value.headers);
  const d = decoded(a.value, what, RecordReply);
  if (!d.ok) return d;
  if (d.value.issue !== append.issue) return fail(mismatch(`${a.value.url} answered ${what} for a different issue`));
  if (parseTimestampMs(d.value.created_at) === null) return fail(mismatch(`${a.value.url} answered ${what} with a created_at that is not a timestamp`));
  const rawBody = JSON.stringify(a.value.body);
  if (submittedHandle !== undefined && containsMandateSecret(rawBody, submittedHandle)) {
    return fail(mismatch(`${a.value.url} answered ${what} with a body that echoed the mandate handle`));
  }
  if (textReflectsToken(rawBody, ep.token)) {
    return fail(mismatch(`${a.value.url} answered ${what} with a body that echoed a credential`));
  }
  if (d.value.record_sha256 !== undefined && !SHA256_HEX.test(d.value.record_sha256)) {
    return fail(mismatch(`${a.value.url} answered ${what} with a record_sha256 that is not 64 lowercase hex`));
  }
  return succeed({
    id: d.value.comment_id,
    createdAt: d.value.created_at,
    ...(d.value.record_sha256 !== undefined ? { recordSha256: d.value.record_sha256 } : {}),
    ...(d.value.comment_posted !== undefined ? { commentPosted: d.value.comment_posted } : {}),
  });
}

export interface AssetUpload {
  readonly name: string;
  readonly contentType: string;
  readonly bytes: Uint8Array;
}

export interface StoredAsset {
  readonly assetUrl: string;
  readonly sha256: string;
  readonly bytes: number;
}

const ANSI_ESCAPE_RE = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\u009b[0-?]*[ -/]*[@-~]/g;
const CLIENT_BEARER_RE =
  /(?:sib|sibdc|mnd|mct|obl|ghp|gho|ghu|ghs|ghr|npm)_|github_pat_|sk-ant-|sk-proj-|sk_live_|sk_test_|lin_api_|xox[baprs]-|AKIA[0-9A-Z]{8}|sk-[A-Za-z0-9]{16}/i;
const CLIENT_LABEL_MAX = 128;
const ASSET_FILENAME_MAX = 255;
const MEDIA_TYPE_RE = /^[a-z0-9!#$&^_.+-]{1,64}\/[a-z0-9!#$&^_.+-]{1,64}$/i;

/** Decode valid `%XX` byte sequences without throwing on malformed `%`, up to 2 passes (catches double-encoding). */
function safePercentDecode(text: string): string {
  let cur = text;
  for (let pass = 0; pass < 2; pass++) {
    if (!cur.includes("%")) break;
    const next = cur.replace(/(?:%[0-9A-Fa-f]{2})+/g, (seq) => {
      try {
        return decodeURIComponent(seq);
      } catch {
        return seq.replace(/%([0-9A-Fa-f]{2})/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));
      }
    });
    if (next === cur) break;
    cur = next;
  }
  return cur;
}

/** True when `text` (raw, format/control-stripped, percent-decoded, or separator-stripped case-insensitively) carries a credential prefix or reflects `token` (or any 10-char secret window of it). */
function textReflectsToken(text: string, token: string): boolean {
  const decodedText = safePercentDecode(text);
  const forms = [
    text,
    decodedText,
    text.replace(/[\p{Cc}\p{Cf}]+/gu, ""),
    decodedText.replace(/[\p{Cc}\p{Cf}]+/gu, ""),
  ];
  for (const f of forms) {
    if (CLIENT_BEARER_RE.test(f)) return true;
  }
  if (token === "") return false;
  const tokenLower = token.toLowerCase();
  const compactToken = tokenLower.replace(/[^a-z0-9]/g, "");
  const compactForms = forms.map((f) => f.toLowerCase().replace(/[^a-z0-9]/g, ""));
  if (token.length >= TOKEN_EXACT_MIN_LEN) {
    for (const f of forms) {
      if (f.toLowerCase().includes(tokenLower)) return true;
    }
    if (compactToken.length >= TOKEN_EXACT_MIN_LEN) {
      for (const cf of compactForms) {
        if (cf.includes(compactToken)) return true;
      }
    }
  }
  for (const secret of endpointTokenSecrets(token)) {
    const secretLower = secret.toLowerCase();
    const secretCompact = secretLower.replace(/[^a-z0-9]/g, "");
    for (const f of forms) {
      if (containsSecretWindow(f.toLowerCase(), secretLower)) return true;
    }
    if (secretCompact.length >= TOKEN_EXACT_MIN_LEN) {
      for (const cf of compactForms) {
        if (containsSecretWindow(cf, secretCompact)) return true;
      }
    }
  }
  return false;
}

/** Single-line, bounded display label for `ContractFailure.what`: checks secrets before slicing, strips ANSI/control/format chars, and collapses whitespace. */
function safeClientLabel(raw: string, fallback: string, token = ""): string {
  const stripped = raw.replace(ANSI_ESCAPE_RE, "").replace(/[\r\n\t\p{Cc}\p{Cf}]+/gu, " ").replace(/\s+/g, " ").trim();
  if (stripped === "") return fallback;
  if (textReflectsToken(raw, token) || textReflectsToken(stripped, token)) return fallback;
  return stripped.slice(0, CLIENT_LABEL_MAX);
}

/** Normalize a validated filename into a printable ASCII HTTP header value (`x-filename`), preserving pure ASCII names verbatim while preventing `Headers.set` TypeErrors on Unicode filenames (such as macOS U+202F screenshot names). */
function headerFilename(name: string): string {
  return name
    .replace(/[\s\u00a0\u202f]+/g, " ")
    .replace(/[^\x20-\x7e]/g, (ch) => encodeURIComponent(ch))
    .slice(0, ASSET_FILENAME_MAX);
}

/** Upload one media file (`POST /v1/gates/assets`, raw bytes). Never retried: the store keeps every upload as a new asset. */
export async function uploadAsset(ep: GatesEndpoint, file: AssetUpload): Promise<Outcome<StoredAsset>> {
  if (URL_CONTROL_RE.test(file.name) || /[\p{Cc}\p{Cf}]/u.test(file.name) || file.name.trim() === "" || file.name.length > ASSET_FILENAME_MAX) {
    return fail(mismatch("invalid asset filename (must be a non-empty single-line name up to 255 characters)"));
  }
  if (!MEDIA_TYPE_RE.test(file.contentType)) {
    return fail(mismatch("invalid asset content-type (must be a media type such as image/png)"));
  }
  const label = safeClientLabel(file.name, "asset", ep.token);
  const what = `the upload of ${label}`;
  const a = await exchange(ep, {
    method: "POST",
    path: ASSETS_PATH,
    what,
    maxBytes: ASSET_REPLY_MAX_BYTES,
    timeoutMs: ASSET_TIMEOUT_MS,
    headers: { "content-type": file.contentType, "x-filename": headerFilename(file.name) },
    body: file.bytes,
  });
  if (!a.ok) return a;
  if (!ok2xx(a.value)) return fail(storeRefusal(a.value, what, { receipt: true }));
  const d = decoded(a.value, what, UploadReply);
  if (!d.ok) return d;
  const canonicalUrl = canonicalAssetUrl(d.value.assetUrl);
  if (canonicalUrl === null) return fail(mismatch(`the store returned an asset URL for ${label} outside ${GATES_ASSET_HOST}`));
  return succeed({ assetUrl: canonicalUrl, sha256: d.value.sha256, bytes: d.value.bytes });
}

/** A stored asset's digest, or `Gone` when the store holds no asset at the URL. */
export type AssetDigest =
  | { readonly _tag: "Digest"; readonly sha256: string; readonly bytes: number; readonly contentType: string }
  | { readonly _tag: "Gone"; readonly why: string };

/** The digest of the asset stored at `assetUrl` (`GET /v1/gates/assets/digest?url=`); 404 `asset_not_found` is `Gone`. */
export async function assetDigest(ep: GatesEndpoint, assetUrl: string): Promise<Outcome<AssetDigest>> {
  const canonicalUrl = canonicalAssetUrl(assetUrl);
  if (canonicalUrl === null) return fail(mismatch(`invalid asset URL (must be an https URL on ${GATES_ASSET_HOST})`));
  const what = "the asset digest read";
  const a = await exchange(ep, { method: "GET", path: `${ASSETS_PATH}/digest?url=${encodeURIComponent(canonicalUrl)}`, what, maxBytes: ASSET_REPLY_MAX_BYTES, timeoutMs: ASSET_TIMEOUT_MS });
  if (!a.ok) return a;
  if (a.value.status === 404 && a.value.code === "asset_not_found") return succeed({ _tag: "Gone", why: "the store holds no asset at its URL (asset_not_found)" });
  if (!ok2xx(a.value)) return fail(storeRefusal(a.value, what, { receipt: true }));
  const d = decoded(a.value, what, DigestReply);
  return d.ok ? succeed({ _tag: "Digest", sha256: d.value.sha256, bytes: d.value.bytes, contentType: d.value.contentType }) : d;
}

/** An artifact copy the store holds under its sha256, or `NotStored`. */
export type StoredCopyRead =
  | { readonly _tag: "Stored"; readonly copy: { readonly sha256: string; readonly encoding: "gzip+base64"; readonly content: string; readonly bytes: number } }
  | { readonly _tag: "NotStored"; readonly why: string };

/** The artifact copy stored under `sha256` (`GET /v1/gates/artifacts/<sha256>`); 404 `artifact_not_found` is `NotStored`. */
export async function artifactCopy(ep: GatesEndpoint, sha256: string): Promise<Outcome<StoredCopyRead>> {
  if (!SHA256_HEX.test(sha256)) return succeed({ _tag: "NotStored", why: "the receipt's sha256 is not 64 lowercase hex" });
  const what = "the artifact copy read";
  const a = await exchange(ep, { method: "GET", path: `${ARTIFACTS_PATH}/${sha256}`, what, maxBytes: ARTIFACT_REPLY_MAX_BYTES });
  if (!a.ok) return a;
  if (a.value.status === 404 && a.value.code === "artifact_not_found") return succeed({ _tag: "NotStored", why: "the store holds no copy under its sha256 (artifact_not_found)" });
  if (!ok2xx(a.value)) return fail(storeRefusal(a.value, what, { receipt: true }));
  const d = decoded(a.value, what, ArtifactReply);
  if (!d.ok) return d;
  if (d.value.sha256 !== sha256) return fail(mismatch(`the store answered the artifact copy for ${sha256.slice(0, 12)} with ${d.value.sha256.slice(0, 12)}'s`));
  return succeed({ _tag: "Stored", copy: { sha256: d.value.sha256, encoding: d.value.encoding, content: d.value.content, bytes: d.value.bytes } });
}

// --- the asks route --------------------------------------------------------------------------------

/** The most rows one asks page holds; a listing follows `next` past it. */
export const ASKS_LIST_MAX = 100;
/** The most pages one listing walks before it is refused, so a listing that never ends cannot hold the caller. */
export const ASKS_MAX_PAGES = 100;

export const ASK_DOORS = ["one-way", "two-way"] as const;
export const ASK_STATES = ["open", "answered", "expired", "withdrawn", "held"] as const;

/** The fields of an `ask@1` record the gate verbs read; the rest of the record is not decoded. */
export const AskRow = Schema.Struct({
  id: Schema.String,
  question: Schema.String,
  door: Schema.Literals(ASK_DOORS),
  blocking: Schema.Boolean,
  state: Schema.Literals(ASK_STATES),
  binds: Schema.Struct({
    issue: Schema.String,
    pr: Schema.optionalKey(Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(1))),
    repo: Schema.optionalKey(Schema.String),
  }),
});
export type AskRow = typeof AskRow.Type;

/** `next` is required: a reply without it cannot say whether it is the whole listing. */
const AskListing = Schema.Struct({ asks: Schema.Array(AskRow), next: Schema.NullOr(Schema.NonEmptyString) });

/** A listing filter; an absent member does not filter. */
export interface AskQuery {
  readonly issue?: string | undefined;
  readonly state?: (typeof ASK_STATES)[number] | undefined;
  readonly blocking?: boolean | undefined;
  /** Only asks whose `binds.pr` is this number; asks bound to no PR are left out. */
  readonly pr?: number | undefined;
  /** The page size; every page is read whatever it is. */
  readonly limit?: number | undefined;
}

const asksUnreachable = (what: string) =>
  failure("asks-store-unreachable", what, "Re-run once the asks API answers. A create that timed out may still have landed: list the issue's asks before asking again.");
const asksMismatch = (what: string) => failure("asks-contract-mismatch", what, "Update eris ('eris update'); if it persists, the asks API and this client disagree on the ask@1 contract.");

/**
 * Every ask matching `q` (`GET /v1/asks?issue=&state=&blocking=&pr=&limit=&cursor=`), following `next`
 * until it is null. Any page that fails, fails the whole read.
 */
export async function listAsks(ep: GatesEndpoint, q: AskQuery): Promise<Outcome<ReadonlyArray<AskRow>>> {
  if (q.issue !== undefined && !validLinearIssueKey(q.issue)) {
    return fail(asksMismatch("invalid issue key (expected an uppercase key such as ABC-123)"));
  }
  if (q.state !== undefined && (typeof q.state !== "string" || !(ASK_STATES as readonly string[]).includes(q.state))) {
    return fail(asksMismatch(`invalid ask state (expected one of: ${ASK_STATES.join(", ")})`));
  }
  if (q.limit !== undefined && (typeof q.limit !== "number" || !Number.isSafeInteger(q.limit) || q.limit < 1 || q.limit > ASKS_LIST_MAX)) {
    return fail(asksMismatch(`invalid ask limit (expected an integer between 1 and ${ASKS_LIST_MAX})`));
  }
  if (q.pr !== undefined && (typeof q.pr !== "number" || !Number.isSafeInteger(q.pr) || q.pr < 1)) {
    return fail(asksMismatch("invalid pull request number (expected a positive integer)"));
  }
  const what = "the asks listing";
  const params = new URLSearchParams();
  if (q.issue !== undefined) params.set("issue", q.issue);
  if (q.state !== undefined) params.set("state", q.state);
  if (q.blocking !== undefined) params.set("blocking", String(q.blocking));
  if (q.pr !== undefined) params.set("pr", String(q.pr));
  if (q.limit !== undefined) params.set("limit", String(q.limit));
  const rows: AskRow[] = [];
  const seen = new Set<string>();
  for (let page = 0; page < ASKS_MAX_PAGES; page += 1) {
    const read = await askPage(ep, params, what);
    if (!read.ok) return read;
    rows.push(...read.value.asks);
    const { next } = read.value;
    if (next === null) return succeed(rows);
    if (seen.has(next)) return fail(asksMismatch(`${what} repeated a page cursor`));
    seen.add(next);
    params.set("cursor", next);
  }
  return fail(asksMismatch(`${what} did not end within ${ASKS_MAX_PAGES} pages`));
}

/**
 * One page of the listing.
 *
 * @pragma:calls
 *   calls: srn:entrypoint:olympus-gateway/asks
 *   gated_by: srn:contract:olympus/object/token
 */
async function askPage(ep: GatesEndpoint, params: URLSearchParams, what: string): Promise<Outcome<typeof AskListing.Type>> {
  const qs = params.toString();
  const a = await exchange(ep, { method: "GET", path: qs === "" ? ASKS_PATH : `${ASKS_PATH}?${qs}`, what, maxBytes: ASKS_REPLY_MAX_BYTES, unreachable: asksUnreachable });
  if (!a.ok) return a.failure.slug === "gate-contract-mismatch" ? fail(asksMismatch(a.failure.what)) : a;
  const { status, code } = a.value;
  if (status === 401) return fail(loginRequired(`the asks API rejected the stored login token (${code})`));
  if (status === 402 || status === 403) {
    return fail(failure("asks-store-forbidden", `the asks API refused the token (${code})`, "Sign in with an account whose org may raise asks ('eris login'), or ask the org admin to grant it."));
  }
  if (status === 429) {
    const ms = retryAfterMs(a.value.headers.get("retry-after"));
    return fail({
      ...failure("asks-rate-limited", "the asks API rate-limited the call (HTTP 429)", ms !== null ? `Wait ${Math.ceil(ms / 1000)}s and re-run.` : "Wait a minute and re-run."),
      retryAfterMs: ms,
    });
  }
  if (status >= 500) return fail(asksUnreachable(`the asks API failed ${what} (HTTP ${status}, ${code})`));
  if (!ok2xx(a.value)) return fail(asksMismatch(`the asks API refused ${what} (HTTP ${status}, ${code})`));
  const d = decoded(a.value, what, AskListing, "ask@1", asksMismatch);
  if (!d.ok) return d;
  if (d.value.asks.some((row) => !validLinearIssueKey(row.binds.issue))) {
    return fail(asksMismatch(`${a.value.url} answered ${what} with an invalid issue key`));
  }
  return succeed(d.value);
}

// --- the /v1/linear routes and the yak lookup -------------------------------------------------------

/** A reply is one issue, claim or comment: well under this. */
const LINEAR_REPLY_MAX_BYTES = 1024 * 1024;
const YAKS_REPLY_MAX_BYTES = 256 * 1024;

/** An issue as a loop reads it: its key, state and parent. */
export interface LinearIssueState {
  readonly identifier: string;
  readonly state: { readonly name: string; readonly type: string };
  readonly parent: { readonly identifier: string; readonly state: { readonly name: string; readonly type: string } } | null;
}

/** What `claimIssue` sends: a reserve (no `sessionId`), or the same `claimId` with one to bind it. */
export interface LinearClaimRequest {
  readonly claimId: string;
  readonly loop: string;
  readonly runtime: string;
  readonly sessionId?: string | undefined;
}

export interface ClaimedIssue {
  readonly claim: LinearClaim;
  readonly delegateStatus: string;
  /** The org's live policy sha, when the gateway sends it. */
  readonly bundleSha?: string;
}

export interface LinearReleaseRequest {
  readonly claimId: string;
  readonly outcome: "handed_back" | "aborted";
  /** The hand-back (or the abort reason); absent, the gateway writes its own line. */
  readonly body?: string | undefined;
}

export interface ReleasedClaim {
  readonly released: boolean;
  readonly reason?: string;
}

export interface LinearStateTarget {
  readonly type: (typeof TRANSITION_STATE_TYPES)[number];
  readonly name?: string | undefined;
}

const LINEAR_ISSUE_KEY_RE = /^[A-Z0-9]{1,16}-[1-9][0-9]{0,8}$/;

/** Bounded uppercase Linear issue key (`ABC-123`, `4U-12`): at least one letter, no whitespace, slashes, or control characters. */
function validLinearIssueKey(key: string): boolean {
  return typeof key === "string" && LINEAR_ISSUE_KEY_RE.test(key) && /[A-Z]/.test(key);
}

const invalidIssueKey = (): ContractFailure =>
  failure(
    "gate-contract-mismatch",
    "invalid issue key (expected an uppercase key such as ABC-123)",
    "Pass a valid uppercase Linear issue key (e.g. ABC-123) with no whitespace or control characters.",
  );

/**
 * One issue's route under the Linear API.
 *
 * @pragma:calls
 *   calls: srn:entrypoint:olympus-gateway/linear
 *   gated_by: srn:contract:olympus/object/token
 */
const issuePath = (key: string) => `${LINEAR_PATH}/issues/${encodeURIComponent(key)}`;

/** One `/v1/linear` POST: JSON body, never a followed redirect. */
function linearPost(ep: GatesEndpoint, path: string, what: string, body: Record<string, unknown>): Promise<Outcome<Answer>> {
  return exchange(ep, { method: "POST", path, what, maxBytes: LINEAR_REPLY_MAX_BYTES, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
}

const linearRefusal = (a: Answer, what: string): ContractFailure => storeRefusal(a, what, { receipt: true, issue: true });

const issueState = (i: (typeof LinearIssueReply.Type)["issue"]): LinearIssueState => ({
  identifier: i.identifier,
  state: { name: i.state.name, type: i.state.type },
  parent: i.parent === undefined || i.parent === null ? null : { identifier: i.parent.identifier, state: { name: i.parent.state.name, type: i.parent.state.type } },
});

/** The issue's state and its parent's (`GET /v1/linear/issues/{key}`). */
export async function getIssue(ep: GatesEndpoint, key: string): Promise<Outcome<LinearIssueState>> {
  if (!validLinearIssueKey(key)) return fail(invalidIssueKey());
  const what = `the read of ${key}`;
  const a = await exchange(ep, { method: "GET", path: issuePath(key), what, maxBytes: LINEAR_REPLY_MAX_BYTES });
  if (!a.ok) return a;
  if (!ok2xx(a.value)) return fail(linearRefusal(a.value, what));
  const d = decoded(a.value, what, LinearIssueReply, "linear-contract/v1");
  return d.ok ? succeed(issueState(d.value.issue)) : d;
}

const TOKEN_WINDOW_LEN = 10;
const TOKEN_EXACT_MIN_LEN = 8;
const STRIP_HOLDER_SEP = /[._:-]/g;

/** Extract the secret material from `token` (after `<prefix>_<org>_` or known single-prefix tokens, else `token` itself). */
function endpointTokenSecrets(token: string): string[] {
  if (token === "") return [];
  const out: string[] = [];
  const orgSecret = /^(?:sib|mnd|obl)_[0-9A-HJKMNP-TV-Z]{26}_(.+)$/i.exec(token);
  if (orgSecret !== null && orgSecret[1] !== undefined && orgSecret[1].length > 0) {
    out.push(orgSecret[1]);
  } else {
    const prefixed = /^(?:mct|ghp|gho|ghu|ghs|ghr|npm|lin_api)_(.+)$/i.exec(token);
    if (prefixed !== null && prefixed[1] !== undefined && prefixed[1].length > 0) out.push(prefixed[1]);
    else out.push(token);
  }
  if (token.length >= MANDATE_SECRET_LEN) {
    const tail43 = token.slice(-MANDATE_SECRET_LEN);
    if (!out.includes(tail43)) out.push(tail43);
  }
  return out;
}

/** Whether `haystack` reflects any 10-char sliding window of `secret` (or exact match when `secret` is 8..9 chars). */
function containsSecretWindow(haystack: string, secret: string): boolean {
  if (secret.length < TOKEN_EXACT_MIN_LEN) return false;
  if (secret.length < TOKEN_WINDOW_LEN) return haystack.includes(secret);
  for (let i = 0; i <= secret.length - TOKEN_WINDOW_LEN; i++) {
    if (haystack.includes(secret.slice(i, i + TOKEN_WINDOW_LEN))) return true;
  }
  return false;
}

/** Whether any validated claim-holder field (individually, separator-stripped, or concatenated in any field order) reflects `token` or any 10-char window of its secret body. */
function holderReflectsBearer(holder: typeof LinearClaimHolder.Type, token: string): boolean {
  if (token === "") return false;
  const fields = [holder.loop, holder.runtime, ...(holder.session_id !== null ? [holder.session_id] : [])];
  const stripped = fields.map((f) => f.replace(STRIP_HOLDER_SEP, ""));
  const [a = "", b = "", c = ""] = stripped;
  const haystacks = [
    ...fields,
    ...stripped,
    `${a}${b}${c}`,
    `${a}${c}${b}`,
    `${b}${a}${c}`,
    `${b}${c}${a}`,
    `${c}${a}${b}`,
    `${c}${b}${a}`,
  ];
  if (token.length >= TOKEN_EXACT_MIN_LEN) {
    const cleanToken = token.replace(STRIP_HOLDER_SEP, "");
    for (const h of haystacks) {
      if (h.includes(token) || (cleanToken.length >= TOKEN_EXACT_MIN_LEN && h.includes(cleanToken))) return true;
    }
  }
  const secrets: string[] = [];
  for (const s of endpointTokenSecrets(token)) {
    secrets.push(s);
    const clean = s.replace(STRIP_HOLDER_SEP, "");
    if (clean !== s && clean.length >= TOKEN_EXACT_MIN_LEN) secrets.push(clean);
  }
  for (const secret of secrets) {
    for (const h of haystacks) {
      if (containsSecretWindow(h, secret)) return true;
    }
  }
  return false;
}

/** The 409's `fields.holder`, or null when the body carries none this client can read. */
function claimHolder(body: unknown): typeof LinearClaimHolder.Type | null {
  if (body === null || typeof body !== "object" || Array.isArray(body)) return null;
  const fields = Object.hasOwn(body, "fields") ? (body as { fields?: unknown }).fields : undefined;
  if (fields === null || typeof fields !== "object" || Array.isArray(fields)) return null;
  const holder = Object.hasOwn(fields, "holder") ? (fields as { holder?: unknown }).holder : undefined;
  const d = decodeResult(LinearClaimHolder, holder);
  return d._tag === "Success" ? d.success : null;
}

/**
 * Reserve `key` for a loop, or bind (refresh) the caller's reservation to a session
 * (`POST /v1/linear/issues/{key}/claim`). Another `claimId`'s live claim is `linear-issue-claimed`,
 * naming the holder when its fields decode cleanly and reflect no bearer. One attempt.
 */
export async function claimIssue(ep: GatesEndpoint, key: string, req: LinearClaimRequest): Promise<Outcome<ClaimedIssue>> {
  if (!validLinearIssueKey(key)) return fail(invalidIssueKey());
  const what = `the claim of ${key}`;
  const a = await linearPost(ep, `${issuePath(key)}/claim`, what, {
    claim_id: req.claimId,
    loop: req.loop,
    runtime: req.runtime,
    ...(req.sessionId !== undefined ? { session_id: req.sessionId } : {}),
  });
  if (!a.ok) return a;
  if (a.value.status === 409 && a.value.code === "issue_already_claimed") {
    const h = claimHolder(a.value.body);
    if (h !== null && !holderReflectsBearer(h, ep.token)) {
      return fail(
        failure(
          "linear-issue-claimed",
          `${key} is claimed by loop ${h.loop} (runtime ${h.runtime}, session ${h.session_id ?? "none bound"}) since ${h.claimed_at}, until ${h.expires_at}`,
          "Message that loop or wait for its hand-back; nothing was claimed or spawned.",
        ),
      );
    }
    return fail(
      failure(
        "linear-issue-claimed",
        `${key} is already claimed by another loop (holder details omitted)`,
        "Message that loop or wait for its hand-back; nothing was claimed or spawned.",
      ),
    );
  }
  if (!ok2xx(a.value)) return fail(linearRefusal(a.value, what));
  const d = decoded(a.value, what, LinearClaimReply, "linear-contract/v1");
  if (!d.ok) return d;
  return succeed({ claim: d.value.claim, delegateStatus: d.value.delegate_status, ...(d.value.bundle_sha !== undefined ? { bundleSha: d.value.bundle_sha } : {}) });
}

/** Release `claimId`'s claim on `key` (`POST .../release`); a stale id answers `released: false` with its reason. One attempt. */
export async function releaseIssue(ep: GatesEndpoint, key: string, req: LinearReleaseRequest): Promise<Outcome<ReleasedClaim>> {
  if (!validLinearIssueKey(key)) return fail(invalidIssueKey());
  const what = `the release of ${key}`;
  const a = await linearPost(ep, `${issuePath(key)}/release`, what, { claim_id: req.claimId, outcome: req.outcome, ...(req.body !== undefined ? { body: req.body } : {}) });
  if (!a.ok) return a;
  if (!ok2xx(a.value)) return fail(linearRefusal(a.value, what));
  const d = decoded(a.value, what, LinearReleaseReply, "linear-contract/v1");
  return d.ok ? succeed({ released: d.value.released, ...(d.value.reason !== undefined ? { reason: d.value.reason } : {}) }) : d;
}

/** Post one comment on `key` as the org's app (`POST .../comments`). One attempt. */
export async function commentIssue(ep: GatesEndpoint, key: string, body: string): Promise<Outcome<{ readonly id: string }>> {
  if (!validLinearIssueKey(key)) return fail(invalidIssueKey());
  const what = `the comment on ${key}`;
  const a = await linearPost(ep, `${issuePath(key)}/comments`, what, { body });
  if (!a.ok) return a;
  if (!ok2xx(a.value)) return fail(linearRefusal(a.value, what));
  const d = decoded(a.value, what, LinearCommentReply, "linear-contract/v1");
  return d.ok ? succeed({ id: d.value.comment.id }) : d;
}

/** Move `key` to a state of `to.type` (named `to.name` when given) (`POST .../transition`). A team with no such state is `linear-state-not-found`. */
export async function transitionIssue(ep: GatesEndpoint, key: string, to: LinearStateTarget): Promise<Outcome<LinearIssueState>> {
  if (!validLinearIssueKey(key)) return fail(invalidIssueKey());
  if (!(TRANSITION_STATE_TYPES as readonly string[]).includes(to.type)) {
    return fail(mismatch(`invalid transition state type (expected one of: ${TRANSITION_STATE_TYPES.join(", ")})`));
  }
  const what = `the state update of ${key}`;
  const a = await linearPost(ep, `${issuePath(key)}/transition`, what, { state_type: to.type, ...(to.name !== undefined ? { state: to.name } : {}) });
  if (!a.ok) return a;
  if (a.value.status === 404 && a.value.code === "state_not_found") {
    const stateLabel = to.name !== undefined ? safeClientLabel(to.name, to.type, ep.token) : to.type;
    return fail(failure("linear-state-not-found", `${key}'s team has no ${stateLabel} state (${to.type})`, "Add the state to the team's workflow, or move the issue by hand."));
  }
  if (!ok2xx(a.value)) return fail(linearRefusal(a.value, what));
  const d = decoded(a.value, what, LinearIssueReply, "linear-contract/v1");
  return d.ok ? succeed(issueState(d.value.issue)) : d;
}

const yakUnresolved = (what: string, fix: string): ContractFailure => ({ ...failure("yak-unresolved", what, fix), exit: 2 });
const YAK_CLUSTER_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

/** Bounded single path segment for a server-returned yak `cluster_id`: never `.` or `..`, no slashes, query/fragment/percent delimiters, whitespace, control characters, or bearer echo. */
function validYakClusterId(cluster: string, token: string): boolean {
  return cluster !== "." && cluster !== ".." && YAK_CLUSTER_ID_RE.test(cluster) && !textReflectsToken(cluster, token);
}

/**
 * The issue key yak `id` was filed under, on the same host and bearer: `GET /<v>/yaks/observations/<id>`
 * names its cluster, and `GET /<v>/yaks/clusters/<cluster>` its current issue (a ULID reads `/v1`, a
 * UUID `/v0`). A redirect is never followed. Both `id`, `cluster_id`, and the returned issue key are
 * validated fail-closed before follow-up requests or returning to the caller.
 *
 * @pragma:calls
 *   calls: srn:entrypoint:olympus-gateway/yak
 *   gated_by: srn:contract:olympus/object/token
 */
export async function resolveYakIssue(ep: GatesEndpoint, id: string): Promise<Outcome<string>> {
  const isUlid = YAK_ULID_RE.test(id);
  const isUuid = !isUlid && YAK_UUID_RE.test(id);
  if (!isUlid && !isUuid) {
    return fail(
      failure(
        "gate-contract-mismatch",
        "invalid yak id (expected a 26-character ULID or 36-character UUID)",
        "Pass a valid yak ULID or UUID with no whitespace or control characters.",
      ),
    );
  }
  const prefix = isUlid ? "/v1/yaks" : "/v0/yaks";
  const get = async <S extends Schema.Top>(path: string, what: string, missing: string, schema: S): Promise<Outcome<S["Type"]>> => {
    const a = await exchange(ep, { method: "GET", path, what, maxBytes: YAKS_REPLY_MAX_BYTES });
    if (!a.ok) return a;
    if (a.value.status === 404) return fail(yakUnresolved(missing, "Pass the issue key, or check the yak id against its 'recorded:' receipt."));
    if (!ok2xx(a.value)) return fail(storeRefusal(a.value, what));
    return decoded(a.value, what, schema);
  };
  const obs = await get(`${prefix}/observations/${encodeURIComponent(id)}`, `the lookup of yak ${id}`, `yak ${id} was not found`, YakObservationReply);
  if (!obs.ok) return obs;
  const cluster = obs.value.cluster_id ?? "";
  if (cluster === "") return fail(yakUnresolved(`yak ${id} has no cluster yet`, "Re-run once the yak is clustered, or pass the issue key."));
  if (!validYakClusterId(cluster, ep.token)) return fail(mismatch(`the gateway answered the lookup of yak ${id} with an invalid cluster_id`));
  const c = await get(`${prefix}/clusters/${encodeURIComponent(cluster)}`, `the lookup of yak ${id}'s cluster`, `yak ${id}'s cluster was not found`, YakClusterReply);
  if (!c.ok) return c;
  const key = c.value.current_issue_identifier ?? "";
  if (key === "") return fail(yakUnresolved(`yak ${id} has no tracker issue yet`, "File an issue for the yak or wait for one to be filed, then pass its key."));
  const normalizedKey = key.trim().toUpperCase();
  if (!validLinearIssueKey(normalizedKey)) return fail(mismatch(`the gateway answered the lookup of yak ${id}'s cluster with an invalid issue key`));
  return succeed(normalizedKey);
}
