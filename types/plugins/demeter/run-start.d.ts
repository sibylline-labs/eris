/**
 * run-start.ts: what a run start may carry, checked before anything is sent. `eris demeter run` and, through
 * `src/cli/gateway`, `eris loop launch --host demeter` hold a start to the same bounds.
 */
import type { DemeterModel, DemeterStartRunBody } from "./service";
/** The longest wall clock the service admits; a start that names none gets its 45 minutes. */
export declare const DEMETER_RUN_WALL_MAX_S = 14400;
/** What `--budget-usd` takes, in an error's words. */
export declare const BUDGET_EXPECTED = "--budget-usd as dollars above 0 and at most 100";
/** `--budget-usd` in micro-USD, or null when it is not an amount the service admits. */
export declare const budgetMicroUsd: (raw: string) => number | null;
/** `<provider>/<model>[#variant]` as the service takes a model, or null when it is not one. */
export declare function runModel(raw: string): DemeterModel | null;
/** Whether the service refuses `body` for its size: the prompt has a character cap, the request a byte cap. */
export declare const startTooLarge: (body: DemeterStartRunBody) => boolean;
/** The two caps, in an error's words. */
export declare const START_CAPS = "32768 characters or a 65536-byte request";
