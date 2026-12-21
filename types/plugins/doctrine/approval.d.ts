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
