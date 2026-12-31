/**
 * login.ts — `eris login` and `eris logout`, loaded only when one dispatches
 * (the manifest is ./index.ts).
 *
 * `eris login` is an RFC 8628 device-authorization client. It starts a grant at
 * `<url>/v1/device/code`, shows the user code and the verification URI (and
 * opens a browser when it can), then polls `<url>/v1/device/token` until the
 * code is approved, denied or expired. The bearer it is handed goes into
 * `~/.eris/yaks.json`, the one file `eris yak` reads (./yak-identity.ts), with
 * the url beside it. The url comes from `resolveUrl`, the one resolver `eris
 * yak` also reads: `--url`, else `ERIS_YAKS_URL`, else the file's own `url`,
 * else `DEFAULT_YAKS_URL`, so there is always an endpoint (the parser refuses
 * an empty `--url`).
 *
 * The file holds one bearer per org (src/runtime/credentials.ts). A login to
 * the org already in the default slot, or a first login, fills the default
 * slot as it always has; a login to another org (the org inside the minted
 * `sib_<org>_…` bearer) is added beside it under `orgs`, and the default is
 * left alone. The file is read again after approval, just before the write,
 * so another login that finished while this one waited is merged, not lost.
 *
 * `eris logout` removes the token of the org this directory acts as (the
 * default unless `ERIS_ORG` or an `eris.yaml` `repo.org` selects another) and
 * keeps the default's url. It first asks the endpoint to revoke that token
 * (`DELETE /v1/org/tokens/self`, which revokes the bearer it is sent and takes no
 * id), then deletes it here whatever the answer. When the revoke is not
 * confirmed, the command warns that the token stays valid (`logout-not-revoked`).
 *
 * Invariants:
 *   - Neither the device code nor the bearer is ever written to stdout or
 *     stderr. The user code is the one value shown, and it is not a secret on
 *     its own.
 *   - Logout sends the stored bearer only to the url stored beside it (the built-in
 *     default when there is none), never to `ERIS_YAKS_URL`, and never sends or
 *     revokes `ERIS_YAKS_TOKEN`.
 *   - A grant that does not end approved writes nothing: the file is replaced
 *     once, after a token has been received, through `writeYaksFileConfig`
 *     (created 0600, renamed into place).
 *   - The poll interval only grows: `slow_down` raises it for every later poll
 *     (to the interval it carries, else by 5 s); a 429 waits out `retry-after`
 *     for one poll. The code's `expires_in` ends the loop locally even if the
 *     server never says `expired_token`.
 *   - Three error shapes are read: Hera's RFC 7807 problem+json (top-level
 *     `code` and `detail`; the gateway's 429 and 503), RFC 6749's
 *     `{error: "<code>"}` (every 400) and the legacy `{error: {code, message}}`. A 5xx or a dropped
 *     connection while polling is retried up to `MAX_TRANSIENT` times in a
 *     row, so a blip after the user approved does not throw the approval away.
 *   - Text from the server is shown only after control characters are
 *     stripped, so a response cannot drive the terminal.
 */

import { hostname as osHostname } from "node:os";
import { bearerUrlRefusal, browserEnv, httpAnswer, isOrgId, jsonOf, readArgs, readEnv, renderFailureBlock, renderWarnLines, tokenOrg, type VerbContext } from "../../src/cli/gateway";
import plugin from "./index";
import {
  addOrgLogin,
  DEFAULT_YAKS_URL,
  readYaksFileConfig,
  removeOrgLogin,
  resolveOrgSelection,
  resolveUrl,
  runBounded,
  writeYaksFileConfig,
  yaksConfigPath,
  yaksTokenSource,
} from "./yak-identity";
import type { OrgSlug } from "../../src/cli/plugin";
import { promises as fs } from "node:fs";
import * as Schema from "effect/Schema";
import { selectOrgConfig } from "../../src/cli/plugin";
import { request, type Failure } from "./yak-admin";

/** The `docs/ERRORS.md` slugs this module raises (`tests/errors-doc.test.ts`). */
export type LoginSlug =
  | "login-unreachable"
  | "login-refused"
  | "login-denied"
  | "login-expired"
  | "login-env-token-overrides"
  | "login-org-differs"
  | "login-org-mismatch"
  | "login-url-refused"
  | "logout-not-revoked";

const DEVICE_AUTHORIZATION_PATH = "/v1/device/code";
const DEVICE_TOKEN_PATH = "/v1/device/token";
const DEVICE_CODE_GRANT_TYPE = "urn:ietf:params:oauth:grant-type:device_code";
/** RFC 8628 §3.5: what `slow_down` adds when it carries no interval. */
const SLOW_DOWN_STEP_MS = 5_000;
/** Consecutive 5xx or dropped polls tolerated before giving up. */
const MAX_TRANSIENT = 3;
/** One request's whole exchange, headers and body. */
const REQUEST_TIMEOUT_MS = 15_000;
/** Revokes the bearer it is sent. The request names no token. */
const REVOKE_SELF_PATH = "/v1/org/tokens/self";
/** A logout waits this long for its revoke, then signs out locally. */
const REVOKE_TIMEOUT_MS = 5_000;
const REPLY_MAX_BYTES = 64 * 1024;
/** The gateway caps a device label at 128 characters. */
const MAX_LABEL = 128;

export const LOGIN_USAGE = `Usage: eris login [--url <url>] [--org <id>] [--no-browser]

Sign this machine in with a device code: approve the code shown here in your
browser, and the token is written to ~/.eris/yaks.json (mode 0600), where
'eris yak' reads it. ERIS_YAKS_TOKEN, when set, still wins over the file.

One machine can be signed in to several orgs. The token belongs to the org
you are signed in to in the browser when you approve. The first login, or a
login to the same org, is this machine's default org; a login to another org
is added beside it. A repo acts as another org when its eris.yaml names it
(repo: {org: <org id>}) or ERIS_ORG is set; 'eris whoami' shows which.

  --org <id>     the org you expect to land on (the id 'eris whoami' prints):
                 a login that ends in another org is refused and writes nothing
  --url <url>    the endpoint (default: $ERIS_YAKS_URL, then the url
                 already in ~/.eris/yaks.json, then ${DEFAULT_YAKS_URL})
  --no-browser   print the link without trying to open a browser
`;

const STAYS_VALID = "the token stays valid until it is revoked: 'eris tokens revoke <id>' does it (ids: 'eris tokens ls'; needs a sign-in), or Settings > API Tokens";

export const LOGOUT_USAGE = `Usage: eris logout

Revoke the token of the org this directory acts as (the default org, unless
ERIS_ORG or the repo's eris.yaml selects another) and remove it from
~/.eris/yaks.json, keeping the default org's url. The token is removed even when
the endpoint cannot be reached or refuses; it then stays valid, and logout says
so: revoke it with 'eris tokens revoke <id>' (ids: 'eris tokens ls') after
signing in again, or under Settings > API Tokens.
`;

const RevokeAck = Schema.Struct({ tokenId: Schema.String });

export interface LoginDeps {
  home?: string;
  /** The directory whose org selection applies; the process's cwd when absent. */
  cwd?: string;
  hostname?: () => string;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** Open `url` in a browser, best effort. The default does so only when
   *  stderr is a terminal. */
  openBrowser?: (url: string) => Promise<void>;
  /** Run after the token is written and the success line printed; its outcome never changes the exit. */
  afterLogin?: (ctx: VerbContext) => Promise<void>;
}

type Grant = {
  deviceCode: string;
  userCode: string;
  verificationUri: string;
  expiresInMs: number;
  intervalMs: number;
};

type Exchange = { kind: "response"; status: number; headers: Headers; body: unknown } | { kind: "unreachable"; reason: string };

/** Drop control and invisible Unicode format characters (including Bidi overrides), so text a server sent cannot drive or spoof the terminal. */
function printable(text: string): string {
  return text.replace(/[\u0000-\u001f\u007f-\u009f\p{Cf}]/gu, "");
}

/** Longest server `code` / `error` token shown in a refusal. */
const MAX_ERROR_CODE = 64;
/** Longest server `detail` a refusal shows; the rest is cut. */
const MAX_DETAIL = 200;
/** Longest user code shown during device login. */
const MAX_USER_CODE = 64;
/** Longest verification URI accepted from `/v1/device/code`. */
const MAX_VERIFICATION_URI = 2048;
/** Upper bounds on server-supplied poll timers so a hostile/misconfigured server cannot hang `eris login`. */
const MAX_EXPIRES_IN_S = 3600;
const MAX_POLL_INTERVAL_S = 60;
const MAX_BACKOFF_WAIT_S = 300;

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);
const CONTROL_RE = /[\u0000-\u001f\u007f-\u009f\p{Cf}]/u;
const CREDENTIAL_PREFIX_RE =
  /(?:sib|sibdc|mnd|mct|obl|ghp|gho|ghu|ghs|ghr|npm)_|github_pat_|sk-ant-|sk-proj-|sk_live_|sk_test_|lin_api_|xox[baprs]-|AKIA[0-9A-Z]{8}|sk-[A-Za-z0-9]{16}/i;
const SECRET_EXACT_MIN_LEN = 8;
const SECRET_WINDOW_LEN = 10;
const SECRET_TAIL_LEN = 43;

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

/** Extract secret body material from a live credential/device-code without capturing public prefixes (such as org ULID or user code). */
function extractSecretMaterials(secret: string): string[] {
  if (secret === "") return [];
  const out: string[] = [];
  const orgToken = /^(?:sib|mnd|obl)_[0-9A-HJKMNP-TV-Z]{26}_(.+)$/i.exec(secret);
  const deviceCode = orgToken === null ? /^sibdc_[^_]+_(.+)$/i.exec(secret) : null;
  if (orgToken !== null && orgToken[1] !== undefined && orgToken[1].length > 0) {
    out.push(orgToken[1]);
  } else if (deviceCode !== null && deviceCode[1] !== undefined && deviceCode[1].length > 0) {
    out.push(deviceCode[1]);
  } else {
    const prefixed = /^(?:mct|ghp|gho|ghu|ghs|ghr|npm|lin_api)_(.+)$/i.exec(secret);
    if (prefixed !== null && prefixed[1] !== undefined && prefixed[1].length > 0) out.push(prefixed[1]);
    else out.push(secret);
  }
  if (secret.length >= SECRET_TAIL_LEN) {
    const tail = secret.slice(-SECRET_TAIL_LEN);
    if (!out.includes(tail)) out.push(tail);
  }
  return out;
}

function containsSecretWindow(haystack: string, secret: string): boolean {
  if (secret.length < SECRET_EXACT_MIN_LEN) return false;
  if (secret.length < SECRET_WINDOW_LEN) return haystack.includes(secret);
  for (let i = 0; i <= secret.length - SECRET_WINDOW_LEN; i++) {
    if (haystack.includes(secret.slice(i, i + SECRET_WINDOW_LEN))) return true;
  }
  return false;
}

/** True when `text` (raw, control/format-stripped, percent-decoded, or alphanumeric-compacted case-insensitively) carries a credential prefix or echoes any live secret or 10-char window of its secret body. */
export function containsSecretEcho(text: string, liveSecrets: readonly string[]): boolean {
  if (text === "") return false;
  const decodedText = safePercentDecode(text);
  const clean = printable(text);
  const decodedClean = printable(decodedText);
  const forms = [text, clean, decodedText, decodedClean];
  for (const f of forms) {
    if (CREDENTIAL_PREFIX_RE.test(f)) return true;
  }
  const lowerForms = forms.map((f) => f.toLowerCase());
  const compactForms = lowerForms.map((f) => f.replace(/[^a-z0-9]/g, ""));
  for (const secret of liveSecrets) {
    if (secret.length === 0) continue;
    const secretLower = secret.toLowerCase();
    const secretCompact = secretLower.replace(/[^a-z0-9]/g, "");
    if (secret.length >= 4) {
      for (const f of lowerForms) {
        if (f.includes(secretLower)) return true;
      }
      if (secretCompact.length >= SECRET_EXACT_MIN_LEN) {
        for (const cf of compactForms) {
          if (cf.includes(secretCompact)) return true;
        }
      }
    }
    for (const mat of extractSecretMaterials(secret)) {
      const matLower = mat.toLowerCase();
      const matCompact = matLower.replace(/[^a-z0-9]/g, "");
      for (const f of lowerForms) {
        if (containsSecretWindow(f, matLower)) return true;
      }
      if (matCompact.length >= SECRET_EXACT_MIN_LEN) {
        for (const cf of compactForms) {
          if (containsSecretWindow(cf, matCompact)) return true;
        }
      }
    }
  }
  return false;
}

/** Check secret echoes BEFORE slicing, strip control characters, and cap length; returns null when empty or poisoned. */
function sanitizeLoginText(raw: string, maxLen: number, liveSecrets: readonly string[]): string | null {
  if (containsSecretEcho(raw, liveSecrets)) return null;
  const clean = printable(raw).trim();
  if (clean.length === 0) return null;
  return clean.slice(0, maxLen);
}

/** True when the raw URL authority segment carries `@` (catches empty userinfo like `https://@host` that WHATWG `URL` clears). */
function hasRawUserinfo(raw: string): boolean {
  const match = /^https?:[/\\]*/i.exec(raw);
  if (match === null) return false;
  const rest = raw.slice(match[0].length);
  const end = rest.search(/[/?#\\]/);
  const authority = end === -1 ? rest : rest.slice(0, end);
  return authority.includes("@");
}

/**
 * Parse and validate an RFC 8628 verification URI (`verification_uri` or `verification_uri_complete`):
 * permits `https:` (or `http:` on `localhost`, `127.0.0.1`, or `[::1]` only) with no control chars,
 * whitespace, backslashes, or embedded userinfo, while preserving query parameters.
 */
export function validateVerificationUri(raw: string): string | null {
  if (raw.length === 0 || raw.length > MAX_VERIFICATION_URI) return null;
  if (CONTROL_RE.test(raw) || /\s/.test(raw)) return null;
  if (raw.includes("\\") || !/^https?:\/\/[^/\\]/i.test(raw)) return null;
  if (hasRawUserinfo(raw)) return null;
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return null;
  }
  if (!(parsed.protocol === "https:" || (parsed.protocol === "http:" && LOOPBACK_HOSTS.has(parsed.hostname)))) {
    return null;
  }
  if (parsed.username !== "" || parsed.password !== "") return null;
  return parsed.href;
}

/**
 * The error code from any of the three shapes, control characters stripped, lengths bounded, and
 * any echo of live secrets refused: Hera's RFC 7807 problem+json (top-level `code`, with its
 * `detail`), RFC 6749's `{error: "<code>"}`, or the legacy `{error: {code, message}}`.
 */
function errorCode(status: number, body: unknown, liveSecrets: readonly string[] = []): string {
  const formatPair = (rawCode: string, rawDetail: unknown): string => {
    const safeCode = sanitizeLoginText(rawCode, MAX_ERROR_CODE, liveSecrets);
    if (safeCode === null) return `HTTP ${status}`;
    if (typeof rawDetail !== "string") return safeCode;
    if (
      containsSecretEcho(rawDetail, liveSecrets) ||
      containsSecretEcho(`${rawCode}${rawDetail}`, liveSecrets) ||
      containsSecretEcho(`${rawDetail}${rawCode}`, liveSecrets)
    ) {
      return `HTTP ${status}`;
    }
    const safeDetail = printable(rawDetail).trim().slice(0, MAX_DETAIL);
    return safeDetail.length > 0 ? `${safeCode}: ${safeDetail}` : safeCode;
  };
  if (typeof body === "object" && body !== null && !Array.isArray(body)) {
    const { code, detail, error } = body as Record<string, unknown>;
    if (typeof code === "string") return formatPair(code, detail);
    if (typeof error === "string") return sanitizeLoginText(error, MAX_ERROR_CODE, liveSecrets) ?? `HTTP ${status}`;
    if (typeof error === "object" && error !== null && !Array.isArray(error)) {
      const { code: legacy, message } = error as Record<string, unknown>;
      if (typeof legacy === "string") return formatPair(legacy, message);
    }
  }
  return `HTTP ${status}`;
}

/**
 * Post one device-flow form; no credential exists yet.
 *
 * @pragma:calls
 *   calls: srn:entrypoint:olympus-gateway/device
 */
async function post(url: string, form: Record<string, string>): Promise<Exchange> {
  const got = await httpAnswer({
    method: "POST",
    url,
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body: new URLSearchParams(form).toString(),
    timeoutMs: REQUEST_TIMEOUT_MS,
    maxBytes: REPLY_MAX_BYTES,
  });
  if (got.kind === "timeout") return { kind: "unreachable", reason: `no answer within ${REQUEST_TIMEOUT_MS / 1000}s` };
  if (got.kind === "unreachable") return { kind: "unreachable", reason: printable(got.message) };
  // A body that is not JSON reads as no body; the status still decides.
  return { kind: "response", status: got.status, headers: got.headers, body: jsonOf(got.text) ?? null };
}

function readGrant(body: unknown): Grant | null {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return null;
  const b = body as Record<string, unknown>;
  const { device_code, user_code, verification_uri, verification_uri_complete, expires_in, interval } = b;
  if (typeof device_code !== "string" || device_code.length === 0 || typeof user_code !== "string" || typeof verification_uri !== "string") return null;
  if (verification_uri_complete !== undefined && verification_uri_complete !== null && typeof verification_uri_complete !== "string") return null;
  if (typeof expires_in !== "number" || !Number.isFinite(expires_in) || !(expires_in > 0)) return null;
  const baseUri = validateVerificationUri(verification_uri);
  if (baseUri === null) return null;
  const rawUri = typeof verification_uri_complete === "string" ? verification_uri_complete : verification_uri;
  const verificationUri = validateVerificationUri(rawUri);
  if (verificationUri === null) return null;
  if (new URL(verificationUri).origin !== new URL(baseUri).origin) return null;
  if (containsSecretEcho(verificationUri, [device_code]) || containsSecretEcho(user_code, [device_code])) return null;
  const cleanUserCode = printable(user_code).trim();
  if (cleanUserCode.length === 0 || cleanUserCode.length > MAX_USER_CODE) return null;
  const boundedExpiresS = Math.min(expires_in, MAX_EXPIRES_IN_S);
  const boundedIntervalS = typeof interval === "number" && Number.isFinite(interval) && interval > 0 ? Math.min(interval, MAX_POLL_INTERVAL_S) : 5;
  return {
    deviceCode: device_code,
    userCode: cleanUserCode,
    verificationUri,
    expiresInMs: boundedExpiresS * 1000,
    intervalMs: boundedIntervalS * 1000,
  };
}

/** `<host> (eris)`, or `<host> (eris, claude-code)` under Claude Code: the
 *  name the minted token carries in the dashboard's token list. */
function deviceLabel(host: string, env: Record<string, string | undefined>): string {
  const short = host.split(".")[0] || "unknown-host";
  const harness = env.CLAUDECODE === "1" ? ", claude-code" : "";
  return `${short} (eris${harness})`.slice(0, MAX_LABEL);
}

const nonEmptyEnv = (env: Readonly<Record<string, string | undefined>>, key: string): boolean => (readEnv(env, key)?.trim() ?? "") !== "";

function canAutoOpenBrowser(env: Readonly<Record<string, string | undefined>>, platform: NodeJS.Platform): boolean {
  if (nonEmptyEnv(env, "SSH_CONNECTION") || nonEmptyEnv(env, "SSH_CLIENT") || nonEmptyEnv(env, "SSH_TTY")) return false;
  if (platform === "linux" && !nonEmptyEnv(env, "DISPLAY") && !nonEmptyEnv(env, "WAYLAND_DISPLAY")) return false;
  return true;
}

export interface OpenBrowserOptions {
  readonly isTTY?: boolean;
  readonly platform?: NodeJS.Platform;
  readonly run?: (cmd: string[], cwd: string, timeoutMs: number, opts?: { readonly env?: Readonly<Record<string, string>> }) => Promise<unknown>;
}

export async function defaultOpenBrowser(
  url: string,
  env: Readonly<Record<string, string | undefined>> = process.env,
  opts?: OpenBrowserOptions,
): Promise<void> {
  if (!(opts?.isTTY ?? process.stderr.isTTY)) return;
  const safeUrl = validateVerificationUri(url);
  if (safeUrl === null) return;
  const platform = opts?.platform ?? process.platform;
  if (!canAutoOpenBrowser(env, platform)) return;
  const cmd = platform === "darwin" ? ["open", safeUrl] : platform === "linux" ? ["xdg-open", safeUrl] : null;
  if (cmd !== null) {
    const runner = opts?.run ?? runBounded;
    await runner(cmd, process.cwd(), 5_000, { env: browserEnv(env) });
  }
}

function fail(ctx: VerbContext, slug: LoginSlug | OrgSlug | "yak-config-permissive" | "yak-config-malformed" | "yak-config-unwritable", what: string, fix: string): number {
  ctx.stderr.write(renderFailureBlock({ slug, what, fix }, ctx.erisDir));
  return 1;
}

export async function runLogin(args: string[], ctx: VerbContext, deps: LoginDeps = {}): Promise<number> {
  const a = readArgs(plugin.rows, "login", args, ctx, { help: LOGIN_USAGE });
  if (a === null) return 0;
  const home = deps.home ?? ctx.env.HOME ?? "";
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? ((ms: number) => Bun.sleep(ms));
  const openBrowser = deps.openBrowser ?? ((u: string) => defaultOpenBrowser(u, ctx.env));

  const file = await readYaksFileConfig(home);
  if ("reason" in file) return fail(ctx, file.slug, file.reason, `fix or remove ${yaksConfigPath(home)}, then run 'eris login' again`);

  const expectedOrg = a.flags["--org"];
  if (expectedOrg !== undefined && !isOrgId(expectedOrg)) {
    return fail(ctx, "org-selector-invalid", "--org is not an org id", "pass the id 'eris whoami' prints: 26 uppercase Crockford base32 characters");
  }
  const url = resolveUrl(file.value, ctx.env, a.flags["--url"]).value;
  const urlRefusal = bearerUrlRefusal(url);
  if (urlRefusal !== null) {
    return fail(
      ctx,
      "login-url-refused",
      urlRefusal,
      "pass an https --url (http only for localhost, 127.0.0.1 or [::1]), set ERIS_YAKS_URL, or fix the url in ~/.eris/yaks.json",
    );
  }
  const base = url.replace(/\/+$/, "");

  // --- start -------------------------------------------------------------------
  const started = await post(`${base}${DEVICE_AUTHORIZATION_PATH}`, { device: deviceLabel((deps.hostname ?? osHostname)(), ctx.env) });
  if (started.kind === "unreachable") {
    const reason = sanitizeLoginText(started.reason, MAX_DETAIL, []) ?? "connection error";
    return fail(ctx, "login-unreachable", `cannot reach ${printable(base)}: ${reason}`, "check the url and your connection, then run 'eris login' again");
  }
  const grant = started.status === 200 ? readGrant(started.body) : null;
  if (grant === null) {
    const why = started.status === 200 ? "a malformed device authorization response" : errorCode(started.status, started.body);
    return fail(ctx, "login-refused", `${printable(base)} refused to start a device login (${why})`, "check the url points at an endpoint with device login, then run 'eris login' again");
  }

  const opens = !a.flags["--no-browser"] && validateVerificationUri(grant.verificationUri) !== null;
  ctx.stderr.write(
    `To sign this machine in, open:\n\n  ${grant.verificationUri}\n\nand check it shows the code: ${grant.userCode}\n` +
      `Waiting for approval (the code expires in ${Math.round(grant.expiresInMs / 60_000)} min)...\n`,
  );
  if (opens) await openBrowser(grant.verificationUri).catch(() => undefined);

  // --- poll --------------------------------------------------------------------
  const deadline = now() + grant.expiresInMs;
  let interval = grant.intervalMs;
  let wait = interval;
  let transient = 0;
  for (;;) {
    const remaining = deadline - now();
    if (remaining <= 0) {
      return fail(ctx, "login-expired", "the device code expired before it was approved", "run 'eris login' again and approve the new code within its lifetime");
    }
    await sleep(Math.min(wait, remaining));
    wait = interval;
    if (now() >= deadline) {
      return fail(ctx, "login-expired", "the device code expired before it was approved", "run 'eris login' again and approve the new code within its lifetime");
    }
    const polled = await post(`${base}${DEVICE_TOKEN_PATH}`, { grant_type: DEVICE_CODE_GRANT_TYPE, device_code: grant.deviceCode });

    if (polled.kind === "unreachable" || polled.status >= 500) {
      if (++transient > MAX_TRANSIENT) {
        const why =
          polled.kind === "unreachable"
            ? (sanitizeLoginText(polled.reason, MAX_DETAIL, [grant.deviceCode]) ?? "connection error")
            : errorCode(polled.status, polled.body, [grant.deviceCode]);
        return fail(ctx, "login-unreachable", `lost ${printable(base)} while waiting for approval (${why})`, "run 'eris login' again");
      }
      continue;
    }
    transient = 0;

    if (polled.status === 429) {
      const retryAfter = Number(polled.headers.get("retry-after"));
      if (Number.isFinite(retryAfter) && retryAfter > 0) {
        const retryMs = Math.min(retryAfter, MAX_BACKOFF_WAIT_S) * 1000;
        if (retryMs > wait) wait = retryMs;
      }
      continue;
    }

    if (polled.status === 200) {
      const body = typeof polled.body === "object" && polled.body !== null && !Array.isArray(polled.body) ? (polled.body as Record<string, unknown>) : null;
      const token = body?.access_token;
      if (typeof token !== "string" || token === "" || String(body?.token_type).toLowerCase() !== "bearer") {
        return fail(ctx, "login-refused", "the endpoint approved the code but sent no bearer token", "run 'eris login' again");
      }
      const landed = tokenOrg(token);
      if (expectedOrg !== undefined && landed !== expectedOrg) {
        return fail(
          ctx,
          "login-org-mismatch",
          `this login is for ${landed === null ? "an org this CLI cannot read from the token" : `org ${landed}`}, not the expected org ${expectedOrg}; nothing was written`,
          "sign in to the expected workspace in the browser, then run 'eris login --org <id>' again",
        );
      }
      // Read again: another login may have written the file while this one waited for approval.
      const latest = await readYaksFileConfig(home);
      if ("reason" in latest) return fail(ctx, latest.slug, latest.reason, `fix or remove ${yaksConfigPath(home)}, then run 'eris login' again`);
      const added = addOrgLogin(latest.value, url, token);
      const written = await writeYaksFileConfig(added.config, home);
      if ("reason" in written) return fail(ctx, written.slug, written.reason, `make ${yaksConfigPath(home)} writable, then run 'eris login' again`);
      if (added.replaced) {
        ctx.stderr.write("replaced the token that was in the file; revoke it under Settings > API Tokens if nothing else uses it\n");
      }
      const selected = await resolveOrgSelection(ctx.env, deps.cwd ?? process.cwd(), home);
      if ("value" in selected && selected.value.org !== null && added.org !== null && selected.value.org !== added.org) {
        ctx.stderr.write(
          renderWarnLines(
            `this directory acts as org ${selected.value.org}, but the token just written is for org ${added.org}; sign in to org ${selected.value.org} in the browser and run 'eris login' again`,
            "login-org-differs",
          ),
        );
      }
      if (yaksTokenSource({}, ctx.env) === "env") {
        ctx.stderr.write(renderWarnLines("ERIS_YAKS_TOKEN is set and overrides the token just written; unset it to use this login", "login-env-token-overrides"));
      }
      const name = typeof body?.name === "string" ? (sanitizeLoginText(body.name, MAX_LABEL, [token, grant.deviceCode]) ?? "eris") : "eris";
      ctx.stdout.write(added.org === null ? `logged in: token "${name}" written to ${written.value}\n` : `logged in to org ${added.org}: token "${name}" written to ${written.value}\n`);
      await deps.afterLogin?.(ctx);
      return 0;
    }

    const code = errorCode(polled.status, polled.body, [grant.deviceCode]);
    if (code === "authorization_pending") continue;
    if (code === "slow_down") {
      const raised = typeof polled.body === "object" && polled.body !== null && !Array.isArray(polled.body) ? (polled.body as Record<string, unknown>).interval : undefined;
      const nextInterval = typeof raised === "number" && Number.isFinite(raised) && raised * 1000 > interval ? raised * 1000 : interval + SLOW_DOWN_STEP_MS;
      interval = Math.min(nextInterval, MAX_BACKOFF_WAIT_S * 1000);
      wait = interval;
      continue;
    }
    if (code === "access_denied") {
      return fail(ctx, "login-denied", "the sign-in was denied in the browser", "run 'eris login' again if that was not intended");
    }
    if (code === "expired_token") {
      return fail(ctx, "login-expired", "the device code expired before it was approved", "run 'eris login' again and approve the new code within its lifetime");
    }
    return fail(ctx, "login-refused", `the endpoint refused the device code (${code})`, "run 'eris login' again");
  }
}

/**
 * Ask the endpoint that issued `token` to revoke it. `null` when the token no longer works (revoked
 * now, or a 401 whose code says it was already dead), else why it still may.
 */
async function revokeStored(url: string, token: string): Promise<string | null> {
  let dead = false;
  const refuse = (status: number, code: string | undefined): Failure => {
    // The codes, not the bare status: a proxy's own 401 says nothing about the token.
    dead = status === 401 && (code === "revoked" || code === "invalid_token");
    return { slug: "logout-not-revoked", what: `the endpoint answered ${status}${code === undefined ? "" : ` ${code}`}`, fix: "" };
  };
  const got = await request({ url, token }, "DELETE", REVOKE_SELF_PATH, RevokeAck, { timeoutMs: REVOKE_TIMEOUT_MS }, undefined, refuse);
  return got.ok || dead ? null : got.failure.what;
}

export async function runLogout(args: string[], ctx: VerbContext, deps: Pick<LoginDeps, "home" | "cwd"> = {}): Promise<number> {
  const a = readArgs(plugin.rows, "logout", args, ctx, { help: LOGOUT_USAGE });
  if (a === null) return 0;
  const home = deps.home ?? ctx.env.HOME ?? "";
  const path = yaksConfigPath(home);

  const file = await readYaksFileConfig(home);
  if ("reason" in file) return fail(ctx, file.slug, file.reason, `fix or remove ${path}`);
  const selection = await resolveOrgSelection(ctx.env, deps.cwd ?? process.cwd(), home);
  if ("reason" in selection) return fail(ctx, selection.slug, selection.reason, selection.fix);
  const removal = removeOrgLogin(file.value, selection.value);
  const org = selection.value.org;
  // `{}`: the file's own sign-in, never the environment's token or url.
  const stored = selectOrgConfig(file.value, selection.value, {});
  let kept: string | null = "it was not sent to the endpoint";
  if (removal.removed && "value" in stored && stored.value.config.token !== undefined) {
    kept = await revokeStored(resolveUrl(stored.value.config, {}).value, stored.value.config.token);
  }
  const sayRevocation = () =>
    ctx.stderr.write(kept === null ? "the token was revoked: the endpoint no longer accepts it\n" : renderWarnLines(`could not confirm the token was revoked (${kept}); unless it was, ${STAYS_VALID}`, "logout-not-revoked"));

  if (!removal.removed) {
    ctx.stdout.write(org === null ? `not logged in: no token in ${path}\n` : `not logged in to org ${org}: no token for it in ${path}\n`);
  } else if (removal.config.token === file.value.token) {
    const written = await writeYaksFileConfig(removal.config, home);
    if ("reason" in written) return fail(ctx, written.slug, written.reason, `make ${path} writable, then run 'eris logout' again`);
    ctx.stdout.write(`logged out of org ${org}: removed its token from ${path}\n`);
    sayRevocation();
  } else {
    if (removal.config.url === undefined && removal.config.orgs === undefined) {
      try {
        await fs.rm(path, { force: true });
      } catch (err) {
        return fail(ctx, "yak-config-unwritable", `cannot remove ${path}: ${(err as NodeJS.ErrnoException).code ?? "error"}`, `remove ${path} by hand`);
      }
    } else {
      const written = await writeYaksFileConfig(removal.config, home);
      if ("reason" in written) return fail(ctx, written.slug, written.reason, `make ${path} writable, then run 'eris logout' again`);
    }
    ctx.stdout.write(`logged out: removed the token from ${path}\n`);
    sayRevocation();
  }
  if (yaksTokenSource({}, ctx.env) === "env") {
    ctx.stderr.write(renderWarnLines("ERIS_YAKS_TOKEN is still set, so 'eris yak' keeps authenticating with it", "login-env-token-overrides"));
  }
  return 0;
}
