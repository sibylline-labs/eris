/**
 * context.ts — what a prompt is answered under: the doctrine in force for the session's directory,
 * its work profiles, the registered surfaces the change crosses, and whether anyone is signed in.
 *
 * Invariants:
 *  - nothing here pulls: the org's tree is read as it was pulled, and the gateway is asked only when the
 *    org holds a floor or an override that may govern the session. Signed in means a login on this
 *    machine resolves;
 *  - the doctrine is the first of `--doctrine`, the org's pulled tree, `doctrine.md` at the repository
 *    root, the built-in defaults. One that exists and does not read is `acp-doctrine-invalid`, never
 *    skipped for the next;
 *  - a `.claude/surfaces.yml` that does not validate escalates: which surfaces a change crosses is then
 *    unknown.
 */
import * as Effect from "effect/Effect";
import { ErisError } from "@sibylline-labs/hera/cli";
import { type GateDoctrinePolicy, type GateProfile, type SurfacesFile } from "../../packages/gates-contract/src/index";
import { type GitCtx, type VerbContext } from "../../src/cli/gateway";
import type { AcpDefaults } from "./index";
export interface ContextInput {
    readonly ctx: VerbContext;
    readonly defaults: AcpDefaults;
    readonly git: GitCtx;
    readonly home: string;
    /** The session's directory. */
    readonly cwd: string;
    readonly doctrineFlag?: string | undefined;
    /** The issue the session works, once a prompt has named it. */
    readonly issue?: string | undefined;
}
export interface SessionContext {
    /** The posture's citation, or what stands in for one. */
    readonly doctrine: string;
    readonly policy: GateDoctrinePolicy | null;
    readonly profiles: Readonly<Record<string, GateProfile>>;
    /** The repository's registered surfaces; null when it registers none. */
    readonly surfaces: SurfacesFile | null;
    /** Why `.claude/surfaces.yml` could not be read, when it could not. */
    readonly surfacesProblem: string | null;
    /** Repository-relative paths that differ from the branch point, untracked files included. */
    readonly changed: ReadonlyArray<string>;
}
export interface LoginState {
    readonly signedIn: boolean;
    /** Configured gateway URL (`undefined` when unconfigured standalone default; `null` when config/org selection failed and must fail closed). */
    readonly gatewayUrl: string | null | undefined;
}
/** Resolve login state and the configured gateway URL for `cwd` (`resolveOrgBearer` when signed in, else `resolveUrl`; config/org-selection failures return `gatewayUrl: null` to fail closed). Reads local config/env only. */
export declare const resolveLogin: (env: Record<string, string | undefined>, home: string, cwd: string) => Effect.Effect<LoginState, never, never>;
/** Whether a login on this machine resolves for `cwd`. Reads the credentials file only. */
export declare const signedIn: (env: Record<string, string | undefined>, home: string, cwd: string) => Effect.Effect<boolean, never, never>;
/** The doctrine and profiles in force for a directory. */
export declare const loadDoctrine: (input: ContextInput, root: string) => Effect.Effect<{
    doctrine: string;
    policy: {
        readonly close?: {
            readonly [x: string]: "on" | "off" | "file-only";
        } | undefined;
        readonly tpm?: {
            readonly pulse_days?: number | undefined;
            readonly harmonize_days?: number | undefined;
            readonly harmonize_min_children?: number | undefined;
            readonly stale_wip_days?: number | undefined;
            readonly capture_days?: number | undefined;
            readonly exempt_labels?: readonly string[] | undefined;
            readonly child_stall_minutes?: number | undefined;
        } | undefined;
        readonly review?: {
            readonly mechanism?: "adversarial-review" | "linear-review" | "both" | "none" | undefined;
            readonly "one-way"?: "adversarial-review" | "linear-review" | "both" | "none" | undefined;
        } | undefined;
        readonly profile_default?: string | undefined;
        readonly escalate_on?: readonly ("U1" | "U2" | "U3" | "one-way-door" | "cross-repo-seam")[] | undefined;
        readonly gates?: {
            readonly [x: string]: "on" | "lite" | "once-at-end" | "off";
        } | undefined;
        readonly profile_gates?: {
            readonly [x: string]: {
                readonly [x: string]: "on" | "lite" | "once-at-end";
            };
        } | undefined;
        readonly signoff?: {
            readonly raise?: {
                readonly [x: string]: {
                    readonly merge?: readonly string[] | undefined;
                    readonly deploy?: readonly string[] | undefined;
                    readonly effect?: readonly string[] | undefined;
                };
            } | undefined;
            readonly "one-way"?: "human" | "self" | undefined;
            readonly waive?: unknown;
            readonly "two-way"?: "human" | "self" | undefined;
            readonly unlock?: "on" | "off" | undefined;
        } | undefined;
        readonly ceilings?: {
            readonly [x: string]: "R0" | "R1" | "R2";
        } | undefined;
        readonly lifts?: {
            readonly [x: string]: "R1" | "R2";
        } | undefined;
        readonly remediate?: {
            readonly on: readonly ("final-gates-fail" | "unlock-gate-fail")[];
            readonly loop?: string | undefined;
            readonly runtime?: {
                readonly default?: string | undefined;
                readonly escalate?: string | undefined;
            } | undefined;
            readonly max_rounds?: number | undefined;
            readonly scope?: "findings-only" | undefined;
        } | undefined;
        readonly routing?: {
            readonly runtime?: "claude" | "opencode" | undefined;
            readonly model?: string | undefined;
            readonly effort?: "low" | "medium" | "high" | "xhigh" | "max" | undefined;
            readonly roles?: {
                readonly tpm?: {
                    readonly runtime?: "claude" | "opencode" | undefined;
                    readonly model?: string | undefined;
                    readonly effort?: "low" | "medium" | "high" | "xhigh" | "max" | undefined;
                } | undefined;
                readonly loop?: {
                    readonly runtime?: "claude" | "opencode" | undefined;
                    readonly model?: string | undefined;
                    readonly effort?: "low" | "medium" | "high" | "xhigh" | "max" | undefined;
                } | undefined;
                readonly review?: {
                    readonly runtime?: "claude" | "opencode" | undefined;
                    readonly model?: string | undefined;
                    readonly effort?: "low" | "medium" | "high" | "xhigh" | "max" | undefined;
                } | undefined;
            } | undefined;
        } | undefined;
        readonly user_impact?: {
            readonly U0?: readonly ("revert-path" | "zero-downtime" | "e2e" | "rollback-rehearsal")[] | undefined;
            readonly U1?: readonly ("revert-path" | "zero-downtime" | "e2e" | "rollback-rehearsal")[] | undefined;
            readonly U2?: readonly ("revert-path" | "zero-downtime" | "e2e" | "rollback-rehearsal")[] | undefined;
            readonly U3?: readonly ("revert-path" | "zero-downtime" | "e2e" | "rollback-rehearsal")[] | undefined;
        } | undefined;
        readonly ask?: {
            readonly mode?: "active" | "paused" | undefined;
            readonly two_way_timeout?: string | undefined;
            readonly digest?: "off" | "hourly" | "daily" | undefined;
            readonly session_budget?: number | undefined;
        } | undefined;
    } | null;
    profiles: Readonly<Record<string, GateProfile>>;
}, ErisError, never>;
/** Everything a prompt in `input.cwd` is answered under. */
export declare const loadContext: (input: ContextInput) => Effect.Effect<{
    changed: string[];
    surfaces: SurfacesFile | null;
    surfacesProblem: string | null;
    doctrine: string;
    policy: {
        readonly close?: {
            readonly [x: string]: "on" | "off" | "file-only";
        } | undefined;
        readonly tpm?: {
            readonly pulse_days?: number | undefined;
            readonly harmonize_days?: number | undefined;
            readonly harmonize_min_children?: number | undefined;
            readonly stale_wip_days?: number | undefined;
            readonly capture_days?: number | undefined;
            readonly exempt_labels?: readonly string[] | undefined;
            readonly child_stall_minutes?: number | undefined;
        } | undefined;
        readonly review?: {
            readonly mechanism?: "adversarial-review" | "linear-review" | "both" | "none" | undefined;
            readonly "one-way"?: "adversarial-review" | "linear-review" | "both" | "none" | undefined;
        } | undefined;
        readonly profile_default?: string | undefined;
        readonly escalate_on?: readonly ("U1" | "U2" | "U3" | "one-way-door" | "cross-repo-seam")[] | undefined;
        readonly gates?: {
            readonly [x: string]: "on" | "lite" | "once-at-end" | "off";
        } | undefined;
        readonly profile_gates?: {
            readonly [x: string]: {
                readonly [x: string]: "on" | "lite" | "once-at-end";
            };
        } | undefined;
        readonly signoff?: {
            readonly raise?: {
                readonly [x: string]: {
                    readonly merge?: readonly string[] | undefined;
                    readonly deploy?: readonly string[] | undefined;
                    readonly effect?: readonly string[] | undefined;
                };
            } | undefined;
            readonly "one-way"?: "human" | "self" | undefined;
            readonly waive?: unknown;
            readonly "two-way"?: "human" | "self" | undefined;
            readonly unlock?: "on" | "off" | undefined;
        } | undefined;
        readonly ceilings?: {
            readonly [x: string]: "R0" | "R1" | "R2";
        } | undefined;
        readonly lifts?: {
            readonly [x: string]: "R1" | "R2";
        } | undefined;
        readonly remediate?: {
            readonly on: readonly ("final-gates-fail" | "unlock-gate-fail")[];
            readonly loop?: string | undefined;
            readonly runtime?: {
                readonly default?: string | undefined;
                readonly escalate?: string | undefined;
            } | undefined;
            readonly max_rounds?: number | undefined;
            readonly scope?: "findings-only" | undefined;
        } | undefined;
        readonly routing?: {
            readonly runtime?: "claude" | "opencode" | undefined;
            readonly model?: string | undefined;
            readonly effort?: "low" | "medium" | "high" | "xhigh" | "max" | undefined;
            readonly roles?: {
                readonly tpm?: {
                    readonly runtime?: "claude" | "opencode" | undefined;
                    readonly model?: string | undefined;
                    readonly effort?: "low" | "medium" | "high" | "xhigh" | "max" | undefined;
                } | undefined;
                readonly loop?: {
                    readonly runtime?: "claude" | "opencode" | undefined;
                    readonly model?: string | undefined;
                    readonly effort?: "low" | "medium" | "high" | "xhigh" | "max" | undefined;
                } | undefined;
                readonly review?: {
                    readonly runtime?: "claude" | "opencode" | undefined;
                    readonly model?: string | undefined;
                    readonly effort?: "low" | "medium" | "high" | "xhigh" | "max" | undefined;
                } | undefined;
            } | undefined;
        } | undefined;
        readonly user_impact?: {
            readonly U0?: readonly ("revert-path" | "zero-downtime" | "e2e" | "rollback-rehearsal")[] | undefined;
            readonly U1?: readonly ("revert-path" | "zero-downtime" | "e2e" | "rollback-rehearsal")[] | undefined;
            readonly U2?: readonly ("revert-path" | "zero-downtime" | "e2e" | "rollback-rehearsal")[] | undefined;
            readonly U3?: readonly ("revert-path" | "zero-downtime" | "e2e" | "rollback-rehearsal")[] | undefined;
        } | undefined;
        readonly ask?: {
            readonly mode?: "active" | "paused" | undefined;
            readonly two_way_timeout?: string | undefined;
            readonly digest?: "off" | "hourly" | "daily" | undefined;
            readonly session_budget?: number | undefined;
        } | undefined;
    } | null;
    profiles: Readonly<Record<string, GateProfile>>;
}, ErisError, never>;
/**
 * Why this work is escalated, or null. Crossing a registered surface holds the posture's
 * `one-way-door` trigger: a change nobody has classified is read as one-way, as a merge reads it.
 */
export declare function escalation(c: SessionContext, mentioned: ReadonlyArray<string>): string | null;
