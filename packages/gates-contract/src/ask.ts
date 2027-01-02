/**
 * ask.ts — the doctrine `policy.ask` contract: whether a loop may ask the operator, how long a
 * two-way ask waits, how non-blocking asks are rolled up, and how many one session may hold open.
 * Apart from `policy.ts` so `GateDoctrinePolicy` (doctrine.ts) can carry it without an import cycle.
 */

import * as Schema from "effect/Schema";
import { explained, meant } from "./explain";

/**
 * Ask volume controls: how long a two-way ask waits before the doctrine answers it with its
 * recommendation, how a non-blocking ask is rolled up, and how many asks one session may hold
 * open. An absent block means no timeout and the default budget, never a default-on timeout.
 */
export const ASK_TIMEOUT_FLOOR_HOURS = 4;
export const ASK_TIMEOUT_MAX_HOURS = 720;
export const SESSION_BUDGET_DEFAULT = 5;
export const SESSION_BUDGET_MAX = 20;

export const ASK_DIGESTS = ["off", "hourly", "daily"] as const;
const askDigestMeanings = meant({
  summary: "How non-blocking asks are rolled up for the operator.",
  values: {
    off: "Each non-blocking ask is shown on its own.",
    hourly: "Non-blocking asks are rolled into one hourly digest.",
    daily: "Non-blocking asks are rolled into one daily digest.",
  },
});
export const AskDigest = Schema.Literals(ASK_DIGESTS).annotate(askDigestMeanings);
export type AskDigest = typeof AskDigest.Type;

const HOURS = /^[1-9][0-9]*h$/;

/** `"none"` is null, `"<n>h"` with n within the bounds is n, anything else is undefined. */
export function twoWayTimeoutHours(value: string): number | null | undefined {
  if (value === "none") return null;
  if (!HOURS.test(value)) return undefined;
  const hours = Number(value.slice(0, -1));
  return hours >= ASK_TIMEOUT_FLOOR_HOURS && hours <= ASK_TIMEOUT_MAX_HOURS ? hours : undefined;
}

const twoWayTimeoutExplained = explained({
  summary: `How long a two-way ask with a recommendation waits before it is answered with that recommendation: none (default), or <n>h from ${ASK_TIMEOUT_FLOOR_HOURS} to ${ASK_TIMEOUT_MAX_HOURS}. A one-way ask never times out.`,
  protects: "a decision that is not irreversible stalling a build while nobody answers.",
  raise: "No timeout, or a longer one: a two-way ask waits for a human longer.",
  lower: "A shorter timeout: the recommendation is taken sooner, with less human review.",
});
const TwoWayTimeout = Schema.String.annotate(twoWayTimeoutExplained).check(
  Schema.makeFilter((v) => twoWayTimeoutHours(v) !== undefined, {
    expected: `none, or <n>h with n from ${ASK_TIMEOUT_FLOOR_HOURS} to ${ASK_TIMEOUT_MAX_HOURS} (a two-way ask is never answered by timeout sooner than ${ASK_TIMEOUT_FLOOR_HOURS}h)`,
  }),
);

const askDigestExplained = explained({
  summary: "How non-blocking asks are rolled up for the operator: off (default), hourly, daily.",
  protects: "a stream of non-blocking asks burying the ones that block.",
  raise: "Rolling asks up into a digest: fewer interruptions, answers come later.",
  lower: "No digest: every non-blocking ask is shown as it arrives.",
});
const sessionBudgetExplained = explained({
  summary: `Open asks one session may hold before a new ask is refused (default ${SESSION_BUDGET_DEFAULT}, at most ${SESSION_BUDGET_MAX}).`,
  protects: "one session flooding the operator with open questions.",
  raise: "A smaller budget: a session must wait for answers before it asks more.",
  lower: "A larger budget: a session may hold more questions open at once.",
  stricter: "less",
});
const SessionBudget = Schema.Number.annotate(sessionBudgetExplained).check(
  Schema.makeFilter((n) => Number.isInteger(n) && n >= 1 && n <= SESSION_BUDGET_MAX, { expected: `an integer from 1 to ${SESSION_BUDGET_MAX}` }),
);

export const ASK_MODES = ["active", "paused"] as const;
const askModeMeanings = meant({
  summary: "Whether a loop may put its questions to the operator as asks.",
  values: {
    active: "A loop puts its questions to the operator with `eris ask`.",
    paused: "A loop creates no ask and waits on none; it hands its questions back instead.",
  },
});
export const AskMode = Schema.Literals(ASK_MODES).annotate(askModeMeanings);
export type AskMode = typeof AskMode.Type;

const askModeExplained = explained({
  summary: "Whether a loop may put its questions to the operator as asks: active (default), paused.",
  protects: "a loop waiting on a question nobody is there to answer.",
  raise: "active: questions reach a human as asks while the work is under way.",
  lower: "paused: a loop settles what it can and hands the rest back when it ends.",
});

const askPolicyExplained = explained({
  summary: "Ask controls: the mode, the two-way timeout, the digest cadence and the per-session budget.",
  protects: "asks stalling a build, or flooding the operator.",
  raise: "Tighter limits: fewer open asks and slower timeouts, more waiting for a human.",
  lower: "Looser limits: more asks open at once, recommendations taken sooner.",
});
export const AskPolicy = Schema.Struct({
  mode: Schema.optionalKey(AskMode.annotate(askModeExplained)),
  two_way_timeout: Schema.optionalKey(TwoWayTimeout),
  digest: Schema.optionalKey(AskDigest.annotate(askDigestExplained)),
  session_budget: Schema.optionalKey(SessionBudget),
}).annotate(askPolicyExplained);
export type AskPolicy = typeof AskPolicy.Type;
