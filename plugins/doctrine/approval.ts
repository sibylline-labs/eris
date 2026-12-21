/**
 * approval.ts — automatic passkey approval handoff for `eris doctrine push` and
 * `eris doctrine settings set` when a widening save receives `403 policy_widening_requires_passkey`
 * with `ERIS_GATES_APPROVAL` unset.
 *
 * Opens a single-use, non-delegable `sr:us:mandate:org:configure?surface=gates` root request via
 * `POST /v1/mandates/requests` with bearer-free context (`summary`, `session`, `rex_target`),
 * verifies `sign_url` pins the expected `https:` origin before printing it to stderr (launching a
 * detached browser on a local desktop TTY unless `--no-open`), polls
 * `GET /v1/mandates/requests/:id/claim` with the `Redacted` `mct_` claim token in its header under
 * a client-capped deadline, and returns the claimed `Redacted` `mnd_` handle in memory for a
 * single resend PUT.
 *
 * Invariants:
 *  - Neither the `mct_` claim token nor the `mnd_` handle is ever unwrapped, printed, serialized,
 *    persisted, or placed in a URL here (`mandate-handle-confined`, `mandate-handle-unprinted`).
 *  - `sign_url` must parse as a valid `https:` URL matching `expectedOrigin` (default
 *    `new URL(GATES_APPROVE_URL).origin`), with no userinfo, query, or fragment and a
 *    `/mandate/requests/` pathname, before it is printed or passed to a browser launcher.
 *  - Poll wait time is bounded client-side by `startedAtMs + ttlSeconds * 1000` (with `ttlSeconds`
 *    validated in `60..3600`) regardless of a server's `expires_at`.
 *  - A claim failure is never retried (only `pending` is polled).
 *  - Only an unavailable/unsupported request endpoint (`mandate-store-unreachable`,
 *    `mandate-unavailable`) falls back to the manual `doctrine-push-needs-approval` refusal;
 *    auth, entitlement, rate-limit, origin, and contract errors fail closed.
 *  - Browser launch runs detached (`stdio: "ignore"`, `detached: true`, `unref`) with a minimal
 *    allowlisted `browserEnv(ctx.env)` and skips SSH and headless Linux sessions.
 */

import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import type * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";
import { type ErisError, fn } from "@sibylline-labs/hera/cli";
import { GATES_APPROVAL_TTL_DEFAULT_S, GATES_APPROVAL_TTL_MAX_S, GATES_APPROVAL_TTL_MIN_S, GATES_APPROVE_URL } from "eris/gates-contract";
import {
  browserEnv,
  buildMandateRequestContext,
  mandateRequestGateway,
  type MandateScope,
  readEnv,
  spawnDetached,
  type VerbContext,
} from "../../src/cli/gateway";
import type { PullDeps } from "./pull";

/** The single-use scope required by `PUT /v1/gates/policy` and `PUT /v1/gates/settings` on widenings. */
export const GATES_CONFIGURE_SCOPE = "sr:us:mandate:org:configure?surface=gates" as MandateScope;

const DEFAULT_POLL_MS = 2_000;
const DEFAULT_SIGN_URL_ORIGIN = new URL(GATES_APPROVE_URL).origin;
/** Request-opening failures that mean `/v1/mandates/requests` is unavailable/unsupported and may fall back to manual guidance. */
const REQUEST_FALLBACK_SLUGS = new Set(["mandate-store-unreachable", "mandate-unavailable"]);

/** A doctrine failure, including exit 124 when a passkey approval wait times out. */
export interface ApprovalFailure {
  readonly slug: string;
  readonly what: string;
  readonly fix: string;
  readonly docs: string;
  readonly exit: 1 | 2 | 3 | 124;
}

export type GatesApprovalOutcome =
  | { readonly kind: "approved"; readonly mandateHandle: Redacted.Redacted<string> }
  | { readonly kind: "fallback" }
  | { readonly kind: "failed"; readonly failure: ApprovalFailure };

export interface ObtainGatesApprovalInput {
  readonly ctx: VerbContext;
  readonly bearer: { readonly url: string; readonly token: string };
  readonly deps: PullDeps;
  readonly summary: string;
  readonly fallbackSummary: string;
  readonly ttlSeconds?: number | undefined;
}

function erisToApprovalFailure(err: ErisError): ApprovalFailure {
  const exit = err.exitCode === 2 ? 2 : err.exitCode === 124 ? 124 : err.exitCode === 1 ? 1 : 3;
  return {
    slug: err.slug,
    what: err.what,
    fix: err.fix ?? "Re-run the command once the issue is resolved.",
    docs: err.docs ?? `docs/ERRORS.md#${err.slug}`,
    exit,
  };
}

function validateSignUrl(signUrl: string, expectedOrigin: string): boolean {
  let parsed: URL;
  let expected: URL;
  try {
    parsed = new URL(signUrl);
    expected = new URL(expectedOrigin);
  } catch {
    return false;
  }
  return (
    parsed.protocol === "https:" &&
    expected.protocol === "https:" &&
    parsed.origin === expected.origin &&
    parsed.username === "" &&
    parsed.password === "" &&
    parsed.search === "" &&
    parsed.hash === "" &&
    parsed.pathname.startsWith("/mandate/requests/")
  );
}

function browserCommand(url: string, platform: NodeJS.Platform): readonly string[] | null {
  if (platform === "darwin") return ["open", url];
  if (platform === "linux") return ["xdg-open", url];
  return null;
}

const nonEmptyEnv = (env: VerbContext["env"], key: string): boolean => (readEnv(env, key)?.trim() ?? "") !== "";

function canAutoOpenBrowser(env: VerbContext["env"], platform: NodeJS.Platform): boolean {
  if (nonEmptyEnv(env, "SSH_CONNECTION") || nonEmptyEnv(env, "SSH_CLIENT") || nonEmptyEnv(env, "SSH_TTY")) return false;
  if (platform === "linux" && !nonEmptyEnv(env, "DISPLAY") && !nonEmptyEnv(env, "WAYLAND_DISPLAY")) return false;
  return true;
}

const openApprovalBrowser = fn("Doctrine.openApprovalBrowser")(function* (
  url: string,
  ctx: VerbContext,
  deps: PullDeps,
): Effect.fn.Return<void> {
  if (deps.noOpen === true) return;
  const tty = deps.isTTY !== undefined ? deps.isTTY() : Boolean(process.stderr.isTTY);
  if (!tty) return;
  const platform = deps.platform ?? process.platform;
  if (!canAutoOpenBrowser(ctx.env, platform)) return;
  const env = browserEnv(ctx.env);
  if (deps.openBrowser !== undefined) {
    yield* Effect.promise(() => Promise.resolve().then(() => deps.openBrowser!(url, env)).catch(() => undefined));
    return;
  }
  const cmd = browserCommand(url, platform);
  if (cmd === null) return;
  spawnDetached(cmd, { env });
});

const obtainGatesApprovalEffect = fn("Doctrine.obtainGatesApproval")(function* (
  input: ObtainGatesApprovalInput,
): Effect.fn.Return<GatesApprovalOutcome> {
  const { ctx, bearer, deps } = input;
  const nowMs = () => (deps.now ?? (() => new Date()))().getTime();
  const pollMs = deps.pollMs ?? DEFAULT_POLL_MS;
  const ttlS = input.ttlSeconds ?? GATES_APPROVAL_TTL_DEFAULT_S;
  if (!Number.isSafeInteger(ttlS) || ttlS < GATES_APPROVAL_TTL_MIN_S || ttlS > GATES_APPROVAL_TTL_MAX_S) {
    return {
      kind: "failed",
      failure: {
        slug: "mandate-contract-mismatch",
        what: `passkey approval TTL must be an integer between ${GATES_APPROVAL_TTL_MIN_S} and ${GATES_APPROVAL_TTL_MAX_S} seconds`,
        fix: `Set approval_ttl_seconds to an integer between ${GATES_APPROVAL_TTL_MIN_S} and ${GATES_APPROVAL_TTL_MAX_S} (or 'unset'), then re-run.`,
        docs: "docs/ERRORS.md#mandate-contract-mismatch",
        exit: 3,
      },
    } as const;
  }

  const gw = yield* Effect.result(mandateRequestGateway({ baseUrl: bearer.url, token: bearer.token, fetch: deps.fetch }));
  if (Result.isFailure(gw)) {
    return { kind: "failed", failure: erisToApprovalFailure(gw.failure) } as const;
  }
  const api = gw.success;
  const context = yield* buildMandateRequestContext({ summary: input.summary, fallbackSummary: input.fallbackSummary, env: ctx.env });

  const startedAtMs = nowMs();
  const clientDeadlineMs = startedAtMs + ttlS * 1000;
  const exp = Math.floor(startedAtMs / 1000) + ttlS;
  const opened = yield* Effect.result(
    api.requestRoot({
      terms: { exp, max_depth: 0, max_uses: 1, scopes: [GATES_CONFIGURE_SCOPE] },
      ttlSeconds: ttlS,
      ...(context !== undefined ? { context } : {}),
    }),
  );
  if (Result.isFailure(opened)) {
    // Only fall back to manual guidance when `/v1/mandates/requests` is unavailable/unsupported; auth, entitlement, rate-limit and contract failures fail closed.
    if (REQUEST_FALLBACK_SLUGS.has(opened.failure.slug)) {
      return { kind: "fallback" } as const;
    }
    return { kind: "failed", failure: erisToApprovalFailure(opened.failure) } as const;
  }

  const req = opened.success;
  const expectedOrigin = deps.signUrlOrigin ?? DEFAULT_SIGN_URL_ORIGIN;
  if (!validateSignUrl(req.signUrl, expectedOrigin)) {
    return {
      kind: "failed",
      failure: {
        slug: "mandate-contract-mismatch",
        what: `the mandate API returned a sign_url outside ${expectedOrigin}/mandate/requests/ (or with userinfo, query, or fragment), so it was neither printed nor opened`,
        fix: "Update eris ('eris update'); if it persists, the service and this client disagree on mandate-contract/v1.",
        docs: "docs/ERRORS.md#mandate-contract-mismatch",
        exit: 3,
      },
    } as const;
  }

  ctx.stderr.write(`Passkey approval required. Open to sign:\n  ${req.signUrl}\nWaiting for approval...\n`);
  yield* openApprovalBrowser(req.signUrl, ctx, deps);

  for (;;) {
    const claimed = yield* Effect.result(api.claim({ requestId: req.requestId, claimToken: req.claimToken }));
    if (Result.isFailure(claimed)) {
      return { kind: "failed", failure: erisToApprovalFailure(claimed.failure) } as const;
    }
    if (claimed.success._tag === "minted") {
      return { kind: "approved", mandateHandle: claimed.success.mandateHandle } as const;
    }
    const deadlineMs = Math.min(clientDeadlineMs, req.expiresAt * 1000, claimed.success.expiresAt * 1000);
    const remaining = deadlineMs - nowMs();
    if (remaining <= 0) {
      return {
        kind: "failed",
        failure: {
          slug: "mandate-request-timeout",
          what: `passkey approval request ${req.requestId} expired before it was signed`,
          fix: "Re-run the command and approve the sign URL before it expires, or pass ERIS_GATES_APPROVAL=<handle>.",
          docs: "docs/ERRORS.md#mandate-request-timeout",
          exit: 124,
        },
      } as const;
    }
    const waitMs = Math.min(pollMs, remaining);
    if (deps.sleep !== undefined) yield* Effect.promise(() => deps.sleep!(waitMs));
    else yield* Effect.sleep(Duration.millis(waitMs));
  }
});

/**
 * Request, wait for, and claim a one-use `org:configure?surface=gates` passkey approval handle.
 * Returns `approved` with the handle kept `Redacted` in memory, `fallback` when the request
 * endpoint is unavailable so the caller can show manual approval guidance, or `failed`.
 */
export function obtainGatesApproval(input: ObtainGatesApprovalInput): Promise<GatesApprovalOutcome> {
  return Effect.runPromise(obtainGatesApprovalEffect(input));
}
