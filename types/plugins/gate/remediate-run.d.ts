/**
 * remediate-run.ts — `eris gate remediate`'s planner and runner: read the active posture and the issue's
 * receipts, plan the next round over the pure state machine in `eris/gates-contract`, launch one bounded
 * loop session, and record the launch, or the hand-off once `max_rounds` is reached.
 *
 * Invariants:
 *  - The bound is enforced in `planRound`, before anything spawns.
 *  - The per-issue lock is held across plan, launch and record, so two concurrent calls launch one round.
 *  - A failed launch records nothing.
 *  - The loop launcher belongs to another plugin, so the build passes it in (plugins/index.ts).
 */
import * as Effect from "effect/Effect";
import { ErisError } from "@sibylline-labs/hera/cli";
import { type DatedReport, type Finding, type GateActor, type GateEffectiveRemediate, type RemediateTrigger, type RemediationState, type ReviewReportLike } from "../../packages/gates-contract/src/index";
import { type GitCtx, type VerbContext } from "../../src/cli/gateway";
import { type GateDeps } from "./gate";
import type { GateDefaults } from "./index";
import type { LaunchRound } from "./subcommands";
export declare const CONTEXT_MAX_CHARS = 1024;
/** The open findings a round fixes: `open` at `blocking` or `major`. */
export declare function openFindings(report: ReviewReportLike): Finding[];
export type RoundPlan = {
    readonly kind: "off";
    readonly why: string;
} | {
    readonly kind: "nothing";
    readonly why: string;
} | {
    readonly kind: "invalid";
    readonly why: string;
} | {
    readonly kind: "pending";
    readonly n: number;
    readonly max: number;
    readonly session: string;
} | {
    readonly kind: "handed-off";
    readonly max: number;
    readonly comment: string;
} | {
    readonly kind: "exhausted";
    readonly max: number;
    readonly report: DatedReport;
} | {
    readonly kind: "launch";
    readonly n: number;
    readonly max: number;
    readonly runtime: string;
    /** Set when an unset `runtime.default` fell back to `claude` because this build lacks that runtime. */
    readonly fallbackFrom?: string;
    readonly report: DatedReport;
    readonly findings: readonly Finding[];
};
export interface PlanRoundOptions {
    /** Runtimes this build can launch; absent leaves `eff.runtime.default` unchanged. */
    readonly runtimes?: ReadonlyArray<string> | undefined;
    /** Whether the active posture explicitly set `remediate.runtime.default`. Defaults to true (fail closed). */
    readonly runtimeDefaultExplicit?: boolean | undefined;
}
/** What `gate remediate` does next (pure): the bound is enforced here, before anything spawns. */
export declare function planRound(eff: GateEffectiveRemediate | undefined, state: RemediationState, trigger: RemediateTrigger, options?: PlanRoundOptions): RoundPlan;
/** At most `MAX_EXCLUDED` actors in the brief, so the findings always fit; the full list is in the report receipts. */
export declare const MAX_EXCLUDED = 6;
/** The one-line brief (≤1024 chars): finding ids and locations only, never the reviewer's prose. */
export declare function briefLine(input: {
    readonly issue: string;
    readonly n: number;
    readonly max: number;
    readonly scope: string;
    readonly head: string;
    readonly report: string;
    readonly findings: readonly Finding[];
    readonly excluded: readonly string[];
}): string;
export interface RemediateInput {
    readonly issue: string;
    readonly trigger: RemediateTrigger;
    /** The doctrine file; absent when none is named or pulled (no doctrine: remediation is off). */
    readonly doctrine?: string | undefined;
    readonly cwd: string;
    readonly git: GitCtx;
    readonly home: string;
    readonly actor: string;
    readonly actorInfo?: GateActor | undefined;
    readonly now: Date;
    readonly ctx: VerbContext;
    readonly gateDefaults: GateDefaults;
    readonly gateDeps?: GateDeps | undefined;
    /** Launches the round's session. */
    readonly launch: LaunchRound;
    /** Runtimes this build can launch; absent leaves `remediate.runtime.default` unchanged. */
    readonly runtimes?: ReadonlyArray<string> | undefined;
    /** Retry backoff schedule (ms) when releasing the issue lock contends with `reclaimLock` (default `LOCK_RELEASE_DELAYS_MS`). */
    readonly lockReleaseDelaysMs?: ReadonlyArray<number> | undefined;
}
export type RemediateOutcome = {
    readonly kind: "off" | "nothing";
    readonly why: string;
} | {
    readonly kind: "pending";
    readonly n: number;
    readonly max: number;
    readonly session: string;
} | {
    readonly kind: "launched";
    readonly n: number;
    readonly max: number;
    readonly session: string;
    readonly comment: string;
    readonly runtime: string;
    /** Set when an unset `runtime.default` fell back to `claude` because this build lacks that runtime. */
    readonly fallbackFrom?: string;
} | {
    readonly kind: "hand-off";
    readonly max: number;
    readonly comment: string;
    readonly recorded: boolean;
    readonly mandateRequired?: boolean | undefined;
};
/** A lock older than this is a dead caller's: taken over, never waited on. */
export declare const LOCK_STALE_MS: number;
/** Bounded exponential backoff (ms) when releasing the issue lock contends with `reclaimLock` (~2.6 s across 11 attempts). */
export declare const LOCK_RELEASE_DELAYS_MS: ReadonlyArray<number>;
/** Runs one remediation step for `input.issue`, holding the per-issue clone lock across plan, launch, and record. */
export declare const remediateGate: (input: RemediateInput) => Effect.Effect<RemediateOutcome, ErisError, never>;
