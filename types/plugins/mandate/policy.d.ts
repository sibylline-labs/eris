/**
 * policy.ts — `eris mandate policy get|set`: read and update the org's mandate policy.
 *
 *   eris mandate policy get [--output json]
 *   eris mandate policy set (--file <path> | <field-flags>...) [--expected-version <n>] [--dry-run]
 *                           [--mandate <mnd_ handle>] [--session <id>] [--no-wait] [--no-open] [--timeout <dur>]
 *                           [--output json]
 *
 * Invariants:
 *  - Tightening (or non-widening) saves succeed directly on `PUT /v1/mandates/policy` for org admins.
 *  - Widening saves receive `403 policy_widening_requires_passkey` and hand off to a browser passkey
 *    ceremony (`POST /v1/mandates/requests` for `sr:us:mandate:org:configure?surface=mandate` ->
 *    `GET /v1/mandates/requests/:id/claim` -> single resend `PUT /v1/mandates/policy`), never bypassing approval.
 *  - Ambient `ERIS_MANDATE` is intentionally ignored; only an explicit `--mandate` flag is read
 *    (through `mandateFlagOnlyFromInput` in `handle.ts`) and kept `Redacted` until the single unwrap in `gateway.ts`.
 *  - `sign_url` is strictly validated against the expected `https:` origin and `/mandate/requests/`
 *    prefix (no userinfo, query, or fragment) before printing or launching a browser.
 *  - Never silently retries a mutation or drops `expected_version` on `409 policy_version_conflict`.
 *
 * Exit status: 0 done; 2 `mandate-usage` (nothing sent); 3 precondition/refusal; 124 approval wait timed out.
 */
import { type VerbContext } from "../../src/cli/gateway";
import { type MandateDeps, type MandateNow } from "./common";
import { type MandatePolicySaved, type MandatePolicyView, type MandateScope } from "./wire";
/** The single-use scope required by `PUT /v1/mandates/policy` when widening. */
export declare const MANDATE_CONFIGURE_SCOPE: MandateScope;
export interface MandatePolicyDeps extends MandateDeps {
    /** Clock in milliseconds since the epoch (tests). */
    now?: MandateNow;
    /** Poll interval in ms for passkey approval handoff (default 2000). */
    pollMs?: number;
    /** Custom sleep for deterministic poll tests. */
    sleep?: (ms: number) => Promise<void>;
    /** Expected `https:` origin for `sign_url` validation (tests; default https://dash.sibylline.group). */
    signUrlOrigin?: string;
    /** Override stderr TTY detection for auto-open browser tests. */
    isTTY?: () => boolean;
    /** Override platform detection for auto-open browser tests. */
    platform?: NodeJS.Platform;
    /** Intercept browser launch in tests. */
    openBrowser?: (url: string, env: Record<string, string>) => void | Promise<void>;
    /** Supply stdin content for `--file -` in tests. */
    stdinText?: () => string;
}
/** Text rendering for `eris mandate policy get`. */
export declare function policyGetLines(view: MandatePolicyView): string[];
/** Text rendering for `eris mandate policy set`. */
export declare function policySavedLines(saved: MandatePolicySaved): string[];
export declare function runMandatePolicy(args: string[], ctx: VerbContext, deps?: MandatePolicyDeps): Promise<number>;
