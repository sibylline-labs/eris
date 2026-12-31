/**
 * cloud.ts — `eris loop launch --host demeter`: a loop on a Demeter cloud run (docs/LOOP.md#cloud-runs).
 * launch.ts claims, composes, binds and moves the issue exactly as for a loop here; this file is the place
 * it runs: which operands a run takes, the one start request, and what an unanswered start leaves behind.
 * Every request goes through the Demeter plugin's own client (`demeterRunsGateway`).
 *
 * This machine holds the claim, because no other eris can: the service knows nothing of claims, and the
 * sandbox may comment on an issue but not release one. cloud-verbs.ts releases it when the run is stopped
 * or has ended.
 *
 * An attempt, `~/.eris/loop/cloud/<ISSUE>-<slug>.json`, is written before its start is sent and removed
 * once a run answered it. Its id is both the claim id and the start's idempotency key.
 *
 * Invariants:
 *  - a start is sent once per launch. One whose answer is lost fails the launch, which releases the claim,
 *    and leaves its attempt: the next launch of that loop on that issue claims under the same id and sends
 *    the same key, so the service answers the run it started, if it did, and starts no second one;
 *  - a refusal removes the attempt it answered, unless an earlier send of it is still unanswered;
 *  - an operand a cloud run cannot honour is refused before any request, never dropped;
 *  - a run is read in the org it was started in, whatever org this directory acts as now.
 */
import * as Effect from "effect/Effect";
import type { ErisError } from "@sibylline-labs/hera/cli";
import { type DemeterModel, type DemeterRun, type DemeterRunsGateway } from "../../src/cli/gateway";
import { type Run } from "./deps";
import { type LoopBlock } from "./failure";
import { type LoopPointer } from "./pointers";
import { type Multiplexer } from "./rex";
import type { LoopRuntimeFlags } from "./runtime";
/** The one runtime a cloud run has. */
export declare const CLOUD_RUNTIME = "opencode";
export declare const hasEnded: (status: string) => boolean;
export declare const isWinding: (status: string) => boolean;
export declare const usd: (micro: number) => string;
/** A Demeter failure as this verb's own, its slug, fix and exit kept. */
export declare const blockOf: (e: ErisError) => LoopBlock;
export type Answer = {
    readonly ok: true;
    readonly run: DemeterRun;
} | {
    readonly ok: false;
    readonly error: ErisError;
};
export declare function answerOf(call: Effect.Effect<DemeterRun, ErisError>): Promise<Answer>;
export interface CloudApi {
    readonly api: DemeterRunsGateway;
    /** The org the bearer acts as; absent when the bearer names none. */
    readonly org: string | undefined;
}
/** The run calls on the bearer of the org `cwd` acts as. */
export declare function cloudApi(run: Run, cwd: string): Promise<CloudApi>;
/** `run` acting as the org the pointer's run was started in. */
export declare const inOrgOf: (run: Run, p: LoopPointer) => Run;
/** Whether `e` says the pointer's org holds no such run: the only answer that means a run is gone. */
export declare const isGone: (p: LoopPointer, e: ErisError) => boolean;
export declare const cloudPointers: (home: string) => ReadonlyArray<LoopPointer>;
/** The pointer's run as the service has it now. */
export declare function readRun(run: Run, p: LoopPointer): Promise<Answer>;
export interface CloudOperands {
    readonly cwd: string;
    readonly runtime: string | undefined;
    readonly runtimeFlags: LoopRuntimeFlags;
    readonly model: string | undefined;
    readonly budgetUsd: string | undefined;
    readonly multiplexer: Multiplexer;
    readonly rexSession: string | undefined;
    readonly callerSession: string | undefined;
}
/** What the run is started with, beside its prompt. */
export interface CloudPlan {
    readonly repo: string;
    /** `--model` as typed; "" for the service's default. */
    readonly model: string;
    readonly modelRef: DemeterModel | undefined;
    readonly budgetMicroUsd: number | undefined;
}
/** The launch's operands as a cloud run takes them, or a refusal; no request is made. */
export declare function planCloud(run: Run, o: CloudOperands): Promise<CloudPlan>;
/** Refuse while a cloud loop this machine launched on `issue` is at work, or may be (with `slug`, only that loop's). */
export declare function refuseLiveCloud(run: Run, issue: string, slug: string | undefined): Promise<void>;
export interface Attempt {
    /** The claim id, and what the start's idempotency key is made from. */
    readonly id: string;
    /** An earlier launch sent this start and never read its answer. */
    readonly repeat: boolean;
}
export declare const attemptsDir: (home: string) => string;
/**
 * The attempt this launch makes: the unanswered one of the same loop and issue, else a new one. `force`
 * never repeats. A record that is there and cannot be read refuses, since its run may be going under a key
 * nobody here knows.
 */
export declare function attemptFor(run: Run, issue: string, slug: string, force: boolean): Attempt;
/** Forget an answered attempt. */
export declare const settleAttempt: (run: Run, issue: string, slug: string) => void;
/** Start the run, once. Any failure throws, and launch.ts then releases the claim. */
export declare function startCloud(run: Run, input: {
    readonly plan: CloudPlan;
    readonly attempt: Attempt;
    readonly issue: string;
    readonly slug: string;
    readonly cwd: string;
    readonly prompt: string;
}): Promise<{
    readonly run: DemeterRun;
    readonly org: string | undefined;
}>;
/** What the launch says on stderr about the run it started. */
export declare const cloudNote: (r: DemeterRun, wakeOn: string) => string;
/** The header line that tells a loop it is in a cloud sandbox. */
export declare const cloudHostLine: (stacked: boolean) => string;
