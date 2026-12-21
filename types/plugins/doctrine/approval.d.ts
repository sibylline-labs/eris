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
import type * as Redacted from "effect/Redacted";
import { type MandateScope, type VerbContext } from "../../src/cli/gateway";
import type { PullDeps } from "./pull";
/** The single-use scope required by `PUT /v1/gates/policy` and `PUT /v1/gates/settings` on widenings. */
export declare const GATES_CONFIGURE_SCOPE: MandateScope;
/** A doctrine failure, including exit 124 when a passkey approval wait times out. */
export interface ApprovalFailure {
    readonly slug: string;
    readonly what: string;
    readonly fix: string;
    readonly docs: string;
    readonly exit: 1 | 2 | 3 | 124;
}
export type GatesApprovalOutcome = {
    readonly kind: "approved";
    readonly mandateHandle: Redacted.Redacted<string>;
} | {
    readonly kind: "fallback";
} | {
    readonly kind: "failed";
    readonly failure: ApprovalFailure;
};
export interface ObtainGatesApprovalInput {
    readonly ctx: VerbContext;
    readonly bearer: {
        readonly url: string;
        readonly token: string;
    };
    readonly deps: PullDeps;
    readonly summary: string;
    readonly fallbackSummary: string;
    readonly ttlSeconds?: number | undefined;
}
/**
 * Request, wait for, and claim a one-use `org:configure?surface=gates` passkey approval handle.
 * Returns `approved` with the handle kept `Redacted` in memory, `fallback` when the request
 * endpoint is unavailable so the caller can show manual approval guidance, or `failed`.
 */
export declare function obtainGatesApproval(input: ObtainGatesApprovalInput): Promise<GatesApprovalOutcome>;
