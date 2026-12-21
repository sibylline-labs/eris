/**
 * approval.ts — automatic passkey approval handoff for `eris doctrine push` and
 * `eris doctrine settings set` when a widening save receives `403 policy_widening_requires_passkey`
 * with `ERIS_GATES_APPROVAL` unset.
 *
 * Opens a single-use, non-delegable `sr:us:mandate:org:configure?surface=gates` root request via
 * `POST /v1/mandates/requests` with bearer-free context (`summary`, `session`, `rex_target`),
 * prints `sign_url` to stderr (launching a browser on a TTY unless `--no-open`), polls
 * `GET /v1/mandates/requests/:id/claim` with the `Redacted` `mct_` claim token in its header,
 * and returns the claimed `Redacted` `mnd_` handle in memory for a single resend PUT.
 *
 * Invariants:
 *  - Neither the `mct_` claim token nor the `mnd_` handle is ever unwrapped, printed, serialized,
 *    persisted, or placed in a URL here (`mandate-handle-confined`, `mandate-handle-unprinted`).
 *  - A claim failure is never retried (only `pending` is polled).
 *  - A failure opening the request falls back to the manual `doctrine-push-needs-approval` refusal,
 *    except `mandate-contract-mismatch` (including an echoed bearer), which fails closed.
 *  - Browser launch runs best-effort with `withoutBearers(ctx.env)` and a 5 s deadline.
 */

import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import type * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";
import { type ErisError, fn } from "@sibylline-labs/hera/cli";
import { GATES_APPROVAL_TTL_DEFAULT_S } from "eris/gates-contract";
import {
  buildMandateRequestContext,
  mandateRequestGateway,
  type MandateScope,
  runCommand,
  type VerbContext,
  withoutBearers,
} from "../../src/cli/gateway";
import type { PullDeps } from "./pull";

/** The single-use scope required by `PUT /v1/gates/policy` and `PUT /v1/gates/settings` on widenings. */
export const GATES_CONFIGURE_SCOPE = "sr:us:mandate:org:configure?surface=gates" as MandateScope;

const DEFAULT_POLL_MS = 2_000;
const BROWSER_OPEN_TIMEOUT_MS = 5_000;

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

function browserCommand(url: string): readonly string[] | null {
  if (process.platform === "darwin") return ["open", url];
  if (process.platform === "linux") return ["xdg-open", url];
  return null;
}

const openApprovalBrowser = fn("Doctrine.openApprovalBrowser")(function* (
  url: string,
  ctx: VerbContext,
  deps: PullDeps,
): Effect.fn.Return<void> {
  if (deps.noOpen === true) return;
  const tty = deps.isTTY !== undefined ? deps.isTTY() : Boolean(process.stderr.isTTY);
  if (!tty) return;
  if (deps.openBrowser !== undefined) {
    yield* Effect.promise(() => deps.openBrowser!(url).catch(() => undefined));
    return;
  }
  const cmd = browserCommand(url);
  if (cmd === null) return;
  yield* Effect.promise(() => runCommand(cmd, { env: withoutBearers(ctx.env), timeoutMs: BROWSER_OPEN_TIMEOUT_MS }).catch(() => undefined));
});

const obtainGatesApprovalEffect = fn("Doctrine.obtainGatesApproval")(function* (
  input: ObtainGatesApprovalInput,
): Effect.fn.Return<GatesApprovalOutcome> {
  const { ctx, bearer, deps } = input;
  const nowMs = () => (deps.now ?? (() => new Date()))().getTime();
  const pollMs = deps.pollMs ?? DEFAULT_POLL_MS;
  const ttlS = input.ttlSeconds ?? GATES_APPROVAL_TTL_DEFAULT_S;

  const [api, context] = yield* Effect.all([
    mandateRequestGateway({ baseUrl: bearer.url, token: bearer.token, fetch: deps.fetch }),
    buildMandateRequestContext({ summary: input.summary, fallbackSummary: input.fallbackSummary, env: ctx.env }),
  ]);

  const exp = Math.floor(nowMs() / 1000) + ttlS;
  const opened = yield* Effect.result(
    api.requestRoot({
      terms: { exp, max_depth: 0, max_uses: 1, scopes: [GATES_CONFIGURE_SCOPE] },
      ttlSeconds: ttlS,
      ...(context !== undefined ? { context } : {}),
    }),
  );
  if (Result.isFailure(opened)) {
    // Fail closed on echoed bearers or wire corruption; otherwise fall back to manual ERIS_GATES_APPROVAL guidance.
    if (opened.failure.slug === "mandate-contract-mismatch") {
      return { kind: "failed", failure: erisToApprovalFailure(opened.failure) } as const;
    }
    return { kind: "fallback" } as const;
  }

  const req = opened.success;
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
    const deadlineMs = Math.min(req.expiresAt, claimed.success.expiresAt) * 1000;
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
