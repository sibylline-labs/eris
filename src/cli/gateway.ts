/**
 * gateway.ts — the handler SDK: what a plugin's handler code shares when it calls the gateway on the
 * `eris login` bearer. It carries the plugin SDK (src/cli/plugin.ts) and adds the login credential as
 * an Effect, the `HeraCli` run ctx, argv helpers bound to a plugin's rows, the diagnostics, the
 * subprocess runner and a few git reads.
 *
 * Invariants:
 *  - Only handler modules import this. It loads `@sibylline-labs/hera`, so a manifest
 *    (`<plugin>/index.ts`), which is read at shell start, imports src/cli/plugin instead
 *    (`plugin-manifest-lazy-handlers`).
 *  - A bearer is resolved by `resolveOrgBearer` alone: the org this directory acts as, its own URL,
 *    `https:` or loopback `http:` only. No failure falls back to another org's bearer.
 *  - `heraCtx` is the one run ctx: `isJson` always follows the global `--output`.
 *  - `httpAnswer` never follows a redirect: a 307 would send the request again, body included, to
 *    whatever host the reply names.
 */

import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import { decodeResult, ErisError, fn, type HeraCliCtxInput, HeraHttp, RateLimitedError } from "@sibylline-labs/hera/cli";
import type { ContractFailure } from "eris/gates-contract";
import type { DemeterAdapterShape } from "../../plugins/demeter/service";
import type { MandateClaimInput, MandateClaimOutcome, MandateRequestInput, MandateRequestOpened } from "../../plugins/mandate/service";
import type { MandateRequestContext, MandateScope } from "../../plugins/mandate/wire";
import { bearerUrlRefusal } from "../runtime/credentials";
import { identity, isCompiled } from "../runtime/home";
import type { Runner, RunResult } from "../runtime/process";
import { usageLine } from "./args";
import { type ArgSinks, groupArgs, type OrgSelection, type OrgSurface, readArgs, readEnv, type ReadOptions, RESOLVER_OWN_HEADING_SLUGS, resolveOrgBearer, type Row, tokenOrg, type VerbContext } from "./plugin";

export * from "./plugin";
export {
  claimActiveText,
  clearWorkbenchSessions,
  findWorker,
  heldLoopClaim,
  matchWorkbenchSessions,
  openWorkbenchSession,
  pruneWorkbenchSessions,
  readWorkbenchSessions,
  removeWorkbenchSession,
  rexBlockAlive,
  SESSION_IDLE_MS,
  sessionsDir,
  touchWorkbenchSession,
  WORKER_BIN,
  workerCheckout,
  type Exec,
  type HeldLoopClaim,
  type WorkbenchSession,
} from "../runtime/workbench-sessions";

export { info, ok, warn } from "../runtime/logging";
export { BUILD_ID, isCompiled, VERSION } from "../runtime/home";
export { checkForUpdate, DOCTOR_TIMEOUT_MS, updateTarget, type UpdateStatus } from "./update-check";
export { childEnv, nodeRunner, spawnDetached } from "../runtime/process";
export type { Runner } from "../runtime/process";
export { eachLine, openDuplex, type Duplex, type Line } from "../runtime/duplex";
export { lintSkills } from "../runtime/skills-lint";
export { missingBootstrap } from "../runtime/repo-bootstrap";
export { acquireDirLock, type DirLock, releaseDirLock } from "../../ts/lib/dir-lock";

type Env = Readonly<Record<string, string | undefined>>;

// --- argv ----------------------------------------------------------------------------------------

type Rows = Readonly<Record<string, Row>>;

/** The direct subs of group `G` in rows `R`. */
export type SubIn<R extends Rows, G extends string> = {
  [K in keyof R & string]: K extends `${G} ${infer S}` ? (S extends `${string} ${string}` ? never : S) : never;
}[keyof R & string];

/** A group's first word: none, help, one of its subs, or anything else. */
export type BoundGroupArgs<R extends Rows, G extends string> =
  | { readonly kind: "bare" }
  | { readonly kind: "help" }
  | { readonly kind: "sub"; readonly sub: SubIn<R, G>; readonly rest: string[] }
  | { readonly kind: "unknown"; readonly sub: string };

/** The argv helpers over one plugin's rows, typed from their literal declarations. */
export function bindRows<const R extends Rows>(rows: R) {
  return {
    readVerbArgs: <P extends keyof R & string>(path: P, argv: readonly string[], io: ArgSinks, opts: ReadOptions = {}) => readArgs(rows, path, argv, io, opts),
    usageLine: (path: keyof R & string): string => usageLine(path, rows[path]!),
    groupArgs: <G extends keyof R & string>(group: G, argv: readonly string[]) => groupArgs(rows, group as never, argv) as BoundGroupArgs<R, G>,
  };
}

/** `HeraCli.verb(...).run`'s ctx for `ctx`, rooted at `cwd`. */
export function heraCtx(ctx: VerbContext, cwd: string = process.cwd()): HeraCliCtxInput {
  return {
    cwd,
    env: ctx.env,
    stdout: (t: string) => void ctx.stdout.write(t),
    stderr: (t: string) => void ctx.stderr.write(t),
    isJson: ctx.format === "json",
    erisHome: ctx.erisDir,
    docsBase: identity().docsBase,
  };
}

/** A contract client's outcome as an Effect: its value, or its failure under the same slug, text and exit. */
export function fromOutcome<A>(o: { readonly ok: true; readonly value: A } | { readonly ok: false; readonly failure: ContractFailure }): Effect.Effect<A, ErisError> {
  if (o.ok) return Effect.succeed(o.value);
  const { slug, what, fix, docs, exit } = o.failure;
  const fields = { what, fix, docs };
  if (exit === 1) return Effect.fail(ErisError.operational(slug, fields));
  return Effect.fail(exit === 2 ? ErisError.usage(slug, fields) : ErisError.precondition(slug, fields));
}

// --- mandate root request bridge -----------------------------------------------------------------

export type { MandateClaimInput, MandateClaimOutcome, MandateRequestContext, MandateRequestInput, MandateRequestOpened, MandateScope };

/** The mandate root-request and claim calls shared across plugins through the handler SDK. */
export interface MandateRequestGateway {
  readonly requestRoot: (input: MandateRequestInput) => Effect.Effect<MandateRequestOpened, ErisError>;
  readonly claim: (input: MandateClaimInput) => Effect.Effect<MandateClaimOutcome, ErisError>;
}

/**
 * Live mandate root-request and claim client over `plugins/mandate/gateway.ts`, loaded lazily so
 * plugins outside `plugins/mandate/` share its bearer confinement, echo checks and error mapping
 * without importing across plugin boundaries. Refuses any non-https, non-loopback `baseUrl`
 * (`login-url-refused`) before a bearer can leave the process.
 */
export const mandateRequestGateway = fn("Mandate.requestGateway")(function* (opts: {
  readonly baseUrl: string;
  readonly token: string;
  readonly fetch?: typeof globalThis.fetch | undefined;
}): Effect.fn.Return<MandateRequestGateway, ErisError> {
  const originProblem = bearerOriginProblem(opts.baseUrl, "the mandate gateway URL");
  if (originProblem !== null) {
    return yield* loginUrlRefused(originProblem);
  }
  const [{ gatewayMandateShape }, { toErisError }] = yield* Effect.promise(() =>
    Promise.all([import("../../plugins/mandate/gateway"), import("../../plugins/mandate/contract")]),
  );
  const shape = gatewayMandateShape({ baseUrl: opts.baseUrl, auth: loginBearer(opts.token), fetch: opts.fetch });
  return {
    requestRoot: (input) => Effect.mapError(shape.requestRoot(input), toErisError),
    claim: (input) => Effect.mapError(shape.claim(input), toErisError),
  };
});

// --- cloud runs ------------------------------------------------------------------------------------

export type { DemeterRun } from "../../plugins/demeter/contract";
export type { DemeterModel, DemeterStartRunBody } from "../../plugins/demeter/service";

/** Demeter's run calls and the bounds of a start, for a plugin that starts and tends runs. */
export type DemeterRunsGateway = Pick<DemeterAdapterShape, "startRun" | "getRun" | "cancelRun">;

/** The bounds of a run start (`plugins/demeter/run-start.ts`), read before any request or credential. */
export const demeterRunRules = () => import("../../plugins/demeter/run-start");

/** The live run calls of `plugins/demeter/gateway.ts`, loaded lazily: one client, with its bearer confinement and error mapping, for every plugin. */
export const demeterRunsGateway = fn("Demeter.runsGateway")(function* (opts: {
  readonly baseUrl: string;
  readonly token: string;
  readonly fetch?: typeof globalThis.fetch | undefined;
}): Effect.fn.Return<DemeterRunsGateway> {
  const { gatewayShape } = yield* Effect.promise(() => import("../../plugins/demeter/gateway"));
  return gatewayShape({ baseUrl: opts.baseUrl, auth: loginBearer(opts.token), fetch: opts.fetch });
});

const REX_BARE_ID = /^[A-Za-z0-9-]{1,64}$/;
const HAS_BEARER_PREFIX = /(?:mnd|mct)_/i;

function rexCandidate(raw: string | undefined, prefix: "block" | "session"): string | undefined {
  const trimmed = raw?.trim() ?? "";
  if (trimmed === "") return undefined;
  if (trimmed.startsWith(`${prefix}:`)) return trimmed;
  return REX_BARE_ID.test(trimmed) ? `${prefix}:${trimmed}` : undefined;
}

function sessionCandidate(raw: string | undefined): string | undefined {
  const trimmed = raw?.trim() ?? "";
  if (trimmed === "") return undefined;
  return trimmed.startsWith("session:") ? trimmed : `session:${trimmed}`;
}

/**
 * Build a validated bearer-free `MandateRequestContext` from a pending change summary and the
 * caller's session/Rex environment (`CLAUDE_CODE_SESSION_ID` / `OPENCODE_SESSION_ID`, `REX_BLOCK` /
 * `REX_SESSION`). Control characters and bearer prefixes are stripped or replaced with
 * `fallbackSummary`; invalid optional fields are omitted rather than failing the request.
 */
export const buildMandateRequestContext = fn("Mandate.requestContext")(function* (input: {
  readonly summary: string;
  readonly fallbackSummary: string;
  readonly env: Env;
}): Effect.fn.Return<MandateRequestContext | undefined> {
  const wire = yield* Effect.promise(() => import("../../plugins/mandate/wire"));
  const clean = (text: string) => text.replace(/[\u0000-\u001F\u007F-\u009F]+/g, " ").replace(/\s+/g, " ").trim();
  const primary = clean(input.summary);
  const chosen = primary === "" || HAS_BEARER_PREFIX.test(primary) ? clean(input.fallbackSummary) : primary;
  const bounded =
    chosen.length <= wire.MANDATE_REQUEST_CONTEXT_SUMMARY_MAX
      ? chosen
      : `${chosen.slice(0, wire.MANDATE_REQUEST_CONTEXT_SUMMARY_MAX - 1).replace(/[\uD800-\uDBFF]$/, "")}…`;
  const summaryRes = decodeResult(wire.MandateRequestContextSummary, bounded);

  const claudeCandidate = sessionCandidate(readEnv(input.env, "CLAUDE_CODE_SESSION_ID"));
  const opencodeCandidate = sessionCandidate(readEnv(input.env, "OPENCODE_SESSION_ID"));
  const claudeRes = claudeCandidate !== undefined ? decodeResult(wire.MandateRequestContextSession, claudeCandidate) : null;
  const sessionRes =
    claudeRes !== null && claudeRes._tag === "Success"
      ? claudeRes
      : opencodeCandidate !== undefined
        ? decodeResult(wire.MandateRequestContextSession, opencodeCandidate)
        : null;

  const blockCandidate = rexCandidate(readEnv(input.env, "REX_BLOCK"), "block");
  const sessionRexCandidate = rexCandidate(readEnv(input.env, "REX_SESSION"), "session");
  const blockRes = blockCandidate !== undefined ? decodeResult(wire.MandateRexTarget, blockCandidate) : null;
  const rexRes = blockRes !== null && blockRes._tag === "Success" ? blockRes : sessionRexCandidate !== undefined ? decodeResult(wire.MandateRexTarget, sessionRexCandidate) : null;

  const ctxObj = {
    ...(summaryRes._tag === "Success" ? { summary: summaryRes.success } : {}),
    ...(sessionRes !== null && sessionRes._tag === "Success" ? { session: sessionRes.success } : {}),
    ...(rexRes !== null && rexRes._tag === "Success" ? { rex_target: rexRes.success } : {}),
  };
  if (Object.keys(ctxObj).length === 0) return undefined;
  const decoded = decodeResult(wire.MandateRequestContext, ctxObj);
  return decoded._tag === "Success" ? decoded.success : undefined;
});

const UNIT_MS = { s: 1000, m: 60_000, h: 3_600_000 } as const;

/** `90s`, `30m`, `2h` as milliseconds; anything else is null. */
export function parseDuration(raw: string): number | null {
  const m = /^([1-9][0-9]*)(s|m|h)$/.exec(raw);
  return m === null ? null : Number(m[1]) * UNIT_MS[m[2] as keyof typeof UNIT_MS];
}

// --- the login bearer ----------------------------------------------------------------------------

/** The credential a gateway call presents: the `eris login` token, or the service token from the environment. */
export const LoginBearer = Schema.TaggedStruct("LoginBearer", { token: Schema.Redacted(Schema.String) });
export type LoginBearer = typeof LoginBearer.Type;

export const loginBearer = (token: string): LoginBearer => LoginBearer.make({ token: Redacted.make(token) });

/** The `authorization` header for a credential: the one place the login token is unwrapped. */
export function authorization(auth: LoginBearer): string {
  // ast-grep-ignore: mandate-handle-confined
  return `Bearer ${Redacted.value(auth.token)}`;
}

/** No login, an unreadable credentials file, or a token the gateway rejected (401). */
export function loginRequired(what: string): ErisError {
  return ErisError.precondition("eris-login-required", {
    what,
    fix: "Run 'eris login' once on this machine (or set ERIS_YAKS_TOKEN to a sib_ service token), then re-run.",
    docs: "docs/ERRORS.md#eris-login-required",
  });
}

export interface LoginCredential {
  readonly token: string;
  readonly url: string;
  /** The org the bearer acts as; `null` when the bearer carries no org id. */
  readonly org: string | null;
  /** Whether that org is the machine's default. */
  readonly isDefault: boolean;
  readonly selection: OrgSelection;
}

/** The bearer and host for the org `cwd` acts as, or the resolver's own refusal. */
export const loginCredential = fn("Login.credential")(function* (
  env: Env,
  home: string,
  cwd: string = process.cwd(),
  opts?: { readonly surface?: OrgSurface },
) {
  const bearer = yield* Effect.promise(() => resolveOrgBearer({ home, env: { ...env }, cwd, ...(opts?.surface === undefined ? {} : { surface: opts.surface }) }));
  if ("reason" in bearer) {
    if (RESOLVER_OWN_HEADING_SLUGS.has(bearer.slug)) {
      return yield* ErisError.precondition(bearer.slug, { what: bearer.reason, fix: bearer.fix, docs: `docs/ERRORS.md#${bearer.slug}` });
    }
    return yield* loginRequired(bearer.reason);
  }
  const { token, url, org, isDefault, selection } = bearer.value;
  return { token, url, org, isDefault, selection } satisfies LoginCredential;
});

/**
 * A layer built on the login credential, read when the verb's layer is built: a verb decodes and
 * refuses its arguments before any credential is read.
 */
export function loginLayer<A>(
  env: Env,
  home: string,
  build: (login: LoginCredential) => Layer.Layer<A>,
  cwd: string = process.cwd(),
  opts?: { readonly surface?: OrgSurface },
): Layer.Layer<A, ErisError> {
  return Layer.unwrap(Effect.map(loginCredential(env, home, cwd, opts), build));
}

/** `rate-limited (retry after 30s)`, whole seconds rounded up; no window is invented when the server named none. */
export function rateLimitedText(r: { readonly retryAfterMs: number | null }): string {
  return r.retryAfterMs === null ? "rate-limited (no usable Retry-After)" : `rate-limited (retry after ${Math.ceil(r.retryAfterMs / 1000)}s)`;
}

/** Why a bearer may not go to `url` (named `label` in the text), or null when it may: `https:`, or `http:` on a loopback host, with no userinfo, query, fragment, or control characters. */
export function bearerOriginProblem(url: string, label: string): string | null {
  return bearerUrlRefusal(url, label);
}

/** Precondition refusal for a URL rejected by `bearerOriginProblem` / `bearerUrlRefusal` (exit 3). */
export function loginUrlRefused(what: string): ErisError {
  return ErisError.precondition("login-url-refused", {
    what,
    fix: "Set ERIS_YAKS_URL to the gateway's https URL (http only for localhost, 127.0.0.1 or [::1]), or run 'eris login' again.",
    docs: "docs/ERRORS.md#login-url-refused",
  });
}

// --- HTTP ----------------------------------------------------------------------------------------

export interface HttpAsk {
  readonly method: "GET" | "POST" | "PUT" | "DELETE";
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body?: string | undefined;
  /** The whole exchange: connect, headers and body. */
  readonly timeoutMs: number;
  readonly maxBytes: number;
  /** The fetch under the request: a test's; the global one when absent. */
  readonly fetch?: typeof globalThis.fetch | undefined;
}

/** A reply of any status, or why there was none. `truncated`: the body passed `maxBytes` and `text` is its start. */
export type HttpAnswer =
  | { readonly kind: "answer"; readonly status: number; readonly statusText: string; readonly headers: Headers; readonly text: string; readonly truncated: boolean }
  | { readonly kind: "timeout" }
  | { readonly kind: "unreachable"; readonly message: string };

/** One request through `HeraHttp`, for a caller that maps refusals itself: every status is an answer. Never throws. */
export async function httpAnswer(ask: HttpAsk): Promise<HttpAnswer> {
  const send = ask.fetch ?? globalThis.fetch;
  // HeraHttp's failure for a non-2xx carries the status and body but no headers, so the reply is kept here.
  let reply: Response | undefined;
  const kept = (async (input: Parameters<typeof send>[0], init?: Parameters<typeof send>[1]) => (reply = await send(input, init))) as typeof globalThis.fetch;
  const answer = (status: number, text: string, truncated: boolean): HttpAnswer => ({ kind: "answer", status, statusText: reply?.statusText ?? "", headers: reply?.headers ?? new Headers(), text, truncated });
  const { method, url, headers, body, timeoutMs, maxBytes } = ask;
  const sent = await Effect.runPromise(Effect.result(HeraHttp.request({ method, url, headers, body, timeoutMs, maxBytes, onMaxBytes: "truncate", redirect: "error", fetch: kept })));
  if (sent._tag === "Success") return answer(sent.success.status, sent.success.text, sent.success.truncated);
  const failed = sent.failure;
  if (RateLimitedError.is(failed)) return answer(429, failed.body ?? "", false);
  if (failed.reason === "HttpStatusError" && failed.status !== undefined) return answer(failed.status, failed.body ?? "", false);
  const cause = failed.cause instanceof Error ? failed.cause : undefined;
  if (failed.reason === "Timeout" || cause?.name === "AbortError" || cause?.name === "TimeoutError") return { kind: "timeout" };
  return { kind: "unreachable", message: cause?.message ?? failed.message };
}

/** `text` as JSON, or undefined when it is not. */
export function jsonOf(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

// --- check runs ----------------------------------------------------------------------------------

export * from "./checks-contract";
export { type CheckFinding, type CheckResult, type CheckRunDeps, type NoteCheck, sendCheckRun, withCheckRun } from "./check-run";

// --- this program --------------------------------------------------------------------------------

/** What `env` holds that can spend or approve something: a mandate handle, a policy approval, a bus lease. */
const CAPABILITY_ENV = new Set(["ERIS_MANDATE", "ERIS_GATES_APPROVAL", "ERIS_BUS_LEASE"]);

/** `env` without a capability its holder alone may spend: what a process that outlives or serves another session gets. */
export function withoutCapabilities(env: Env): Record<string, string | undefined> {
  return Object.fromEntries(Object.entries(env).filter(([k]) => !CAPABILITY_ENV.has(k.toUpperCase())));
}

/** `env` without any eris, gateway, or opencode bearer/secret: what a program with credentials of its own (git, gh, opencode) runs with. */
export function withoutBearers(env: Env): Record<string, string | undefined> {
  return Object.fromEntries(
    Object.entries(withoutCapabilities(env)).filter(
      ([k]) =>
        !/^(?:ERIS|OLYMPUS)_.*(?:TOKEN|SECRET|KEY|PASSWORD|PASS|BEARER|CREDENTIAL|LEASE|APPROVAL|MANDATE)$/i.test(k) &&
        !/^OPENCODE_.*(?:PASSWORD|TOKEN|SECRET|KEY)$/i.test(k),
    ),
  );
}

const BROWSER_ENV_EXACT = new Set([
  "HOME",
  "USER",
  "PATH",
  "LANG",
  "DISPLAY",
  "WAYLAND_DISPLAY",
  "DBUS_SESSION_BUS_ADDRESS",
  "BROWSER",
  "TMPDIR",
  "XDG_RUNTIME_DIR",
  "XDG_CONFIG_HOME",
  "XDG_CACHE_HOME",
  "XDG_DATA_HOME",
  "XDG_STATE_HOME",
  "XDG_DATA_DIRS",
  "XDG_CONFIG_DIRS",
  "XDG_SESSION_TYPE",
  "XDG_CURRENT_DESKTOP",
  "XDG_SESSION_CLASS",
  "XDG_SEAT",
  "XDG_VTNR",
]);

/** Minimal allowlisted env for launching a desktop browser (`open` / `xdg-open`): never inherits tokens or secrets. */
export function browserEnv(env: Env): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined) continue;
    if (BROWSER_ENV_EXACT.has(k) || k.startsWith("LC_")) out[k] = v;
  }
  return out;
}

/** The org an env bearer names, never the bearer: null when `ERIS_YAKS_TOKEN` is unset, empty or names none. */
export function envTokenOrg(env: Env): string | null {
  // ast-grep-ignore: yaks-token-single-resolver
  const token = env.ERIS_YAKS_TOKEN;
  return token === undefined || token === "" ? null : tokenOrg(token);
}

/** The argv that starts this eris again, before its verb: the binary, or this bun on the same entry with no env file or config. */
export function selfArgv(): string[] {
  return isCompiled ? [process.execPath] : [process.execPath, "--no-env-file", "--config=/dev/null", Bun.main];
}

/** The file this eris runs from: the binary when compiled, else the entry script. */
export function selfExe(): string {
  return isCompiled ? process.execPath : Bun.main;
}

// --- git -----------------------------------------------------------------------------------------

export interface GitCtx {
  readonly runner: Runner;
  readonly env: Env;
}

const GIT_TIMEOUT_MS = 600_000;
const captured = (b: Buffer): string => b.toString("utf8").replace(/\n+$/, "");

/** `git -C <dir> …`, or plain `git …` for an empty dir. */
export function runGit(g: GitCtx, dir: string, args: readonly string[]): Promise<RunResult> {
  return g.runner.run(dir !== "" ? ["git", "-C", dir, ...args] : ["git", ...args], { timeoutMs: GIT_TIMEOUT_MS, env: { ...g.env } });
}

/** The enclosing checkout's top level, or null. */
export const repoRoot = fn("Git.repoRoot")(function* (g: GitCtx, dir: string = ".") {
  const r = yield* Effect.promise(() => runGit(g, dir, ["rev-parse", "--show-toplevel"]));
  return r.kind === "ok" ? captured(r.stdout) : null;
});

/** `git status --porcelain`'s lines, untracked files included; null when git failed. */
export const statusPorcelain = fn("Git.statusPorcelain")(function* (g: GitCtx, dir: string) {
  const r = yield* Effect.promise(() => runGit(g, dir, ["-c", "core.quotePath=false", "status", "--porcelain", "--untracked-files=all"]));
  if (r.kind !== "ok") return null;
  const out = captured(r.stdout);
  return out === "" ? [] : out.split("\n");
});

/**
 * `owner/name` from a hosted remote URL (https, ssh://, scp-like `[user@]host:`), or null. The path
 * must be exactly `owner/name`, or end `/git/owner/name` (a git proxy); a local path has no owner.
 */
export function remoteSlug(url: string): string | null {
  const u = url.trim();
  const path = /^(?:https?|ssh|git):\/\/[^/]+\/(.+)$/.exec(u)?.[1] ?? /^(?:[^/@\s]+@)?[^/:\s]+:([^/].*)$/.exec(u)?.[1];
  if (path === undefined) return null;
  const parts = path
    .replace(/\/+$/, "")
    .replace(/\.git$/, "")
    .split("/")
    .filter((p) => p !== "");
  if (parts.length !== 2 && !(parts.length > 2 && parts[parts.length - 3] === "git")) return null;
  const slug = parts.slice(-2).join("/");
  return /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(slug) ? slug : null;
}
