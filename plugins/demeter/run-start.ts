/**
 * run-start.ts: what a run start may carry, checked before anything is sent. `eris demeter run` and, through
 * `src/cli/gateway`, `eris loop launch --host demeter` hold a start to the same bounds.
 */

import { DEMETER_API_BODY_MAX_BYTES, DEMETER_PROMPT_MAX, DEMETER_RUN_BUDGET_MAX_USD } from "./contract";
import type { DemeterModel, DemeterStartRunBody } from "./service";

/** The longest wall clock the service admits; a start that names none gets its 45 minutes. */
export const DEMETER_RUN_WALL_MAX_S = 14_400;

/** What `--budget-usd` takes, in an error's words. */
export const BUDGET_EXPECTED = `--budget-usd as dollars above 0 and at most ${DEMETER_RUN_BUDGET_MAX_USD}`;

/** `--budget-usd` in micro-USD, or null when it is not an amount the service admits. */
export const budgetMicroUsd = (raw: string): number | null =>
  /^[0-9]{1,3}(\.[0-9]{1,6})?$/.test(raw) && Number(raw) > 0 && Number(raw) <= DEMETER_RUN_BUDGET_MAX_USD ? Math.round(Number(raw) * 1_000_000) : null;

/** `<provider>/<model>[#variant]` as the service takes a model, or null when it is not one. */
export function runModel(raw: string): DemeterModel | null {
  const m = /^([A-Za-z0-9._:-]{1,128})\/([A-Za-z0-9._:/-]{1,128})(?:#([A-Za-z0-9._:/-]{1,128}))?$/.exec(raw);
  return m === null ? null : { providerID: m[1]!, id: m[2]!, ...(m[3] === undefined ? {} : { variant: m[3] }) };
}

/** Whether the service refuses `body` for its size: the prompt has a character cap, the request a byte cap. */
export const startTooLarge = (body: DemeterStartRunBody): boolean => body.prompt.length > DEMETER_PROMPT_MAX || Buffer.byteLength(JSON.stringify(body)) > DEMETER_API_BODY_MAX_BYTES;

/** The two caps, in an error's words. */
export const START_CAPS = `${DEMETER_PROMPT_MAX} characters or a ${DEMETER_API_BODY_MAX_BYTES}-byte request`;
