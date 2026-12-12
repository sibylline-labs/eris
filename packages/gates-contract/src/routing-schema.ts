/**
 * routing-schema.ts — the doctrine `policy.routing` and `policy.review` Schemas, with their
 * explanations. The funnels that read them live in routing.ts; this module imports nothing from
 * doctrine.ts, so the base policy can compose these fields.
 */

import * as Schema from "effect/Schema";
import { explained, meant } from "./explain";

/** The three roles a session can run as. */
export const ACP_ROLES = ["tpm", "loop", "review"] as const;
export type AcpRole = (typeof ACP_ROLES)[number];

/** The runtimes a session can run on. */
export const ROUTING_RUNTIMES = ["claude", "opencode"] as const;
export type RoutingRuntime = (typeof ROUTING_RUNTIMES)[number];

/** Reasoning effort, weakest first. */
export const ROUTING_EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;
export type RoutingEffort = (typeof ROUTING_EFFORTS)[number];

/** The work profiles routing chooses between, lightest first. */
export const ROUTING_PROFILES = ["spine", "deep"] as const;
export type RoutingProfile = (typeof ROUTING_PROFILES)[number];

/** How a pull request is reviewed. `both` runs the two reviews; `none` runs no review. */
export const REVIEW_MECHANISMS = ["adversarial-review", "linear-review", "both", "none"] as const;
export type ReviewMechanism = (typeof REVIEW_MECHANISMS)[number];

/** The review an unset policy and a floor fall back to. */
export const DEFAULT_REVIEW_MECHANISM: ReviewMechanism = "adversarial-review";
/** The gate the adversarial review records under. */
export const ADVERSARIAL_REVIEW_GATE = "adversarial-review";

/** The longest model id a policy or override names (the Workbench catalogue caps ids at 256). */
export const ROUTING_MODEL_MAX = 256;
/** The longest override text the parser reads; anything after it is ignored. */
export const ROUTING_OVERRIDE_TEXT_MAX = 4096;

const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._:/@-]*$/;

const runtimeMeanings = meant({
  summary: "The coding agent a session runs on.",
  values: { claude: "Claude Code, through its ACP adapter.", opencode: "OpenCode, through `opencode acp`." },
});
const effortMeanings = meant({
  summary: "How long the model thinks before it acts.",
  values: { low: "Least thinking.", medium: "Some thinking.", high: "More thinking.", xhigh: "Much more thinking.", max: "The most the model allows." },
  rank: ["low", "medium", "high", "xhigh", "max"],
});
const mechanismMeanings = meant({
  summary: "How a pull request is reviewed before it merges.",
  values: {
    "adversarial-review": "An Eris review loop hunts for defects and records a review report.",
    "linear-review": "Linear Review runs on the pull request and its comment is the evidence.",
    both: "Both reviews run, and both must pass.",
    none: "No review runs (allowed only where no floor needs one).",
  },
  rank: ["none", "linear-review", "adversarial-review", "both"],
});

export const RoutingRuntimeSchema = Schema.Literals(ROUTING_RUNTIMES).annotate(runtimeMeanings);
export const RoutingEffortSchema = Schema.Literals(ROUTING_EFFORTS).annotate(effortMeanings);
export const ReviewMechanismSchema = Schema.Literals(REVIEW_MECHANISMS).annotate(mechanismMeanings);

const modelExplained = explained({
  summary: `The model id the runtime is asked for, as its catalogue names it (at most ${ROUTING_MODEL_MAX} characters).`,
  protects: "every session running on whatever model the runtime happens to default to.",
  raise: "Naming a stronger model costs more per session.",
  lower: "Naming a lighter model is faster and cheaper, with less depth.",
});
const RoutingModel = Schema.String.annotate(modelExplained).check(
  Schema.makeFilter((s) => s.length <= ROUTING_MODEL_MAX && MODEL_ID.test(s), { expected: `a model id of at most ${ROUTING_MODEL_MAX} characters` }),
);

const runtimeExplained = explained({
  summary: "The coding agent a session runs on: claude or opencode.",
  protects: "sessions landing on a runtime nobody chose.",
  raise: "Choosing a runtime pins every session of this kind to it.",
  lower: "Leaving it unset lets the front end use the first runtime that is signed in.",
});
const effortExplained = explained({
  summary: "The reasoning effort a session asks the model for.",
  protects: "hard work running with too little thinking, or easy work paying for too much.",
  raise: "More effort: slower and costlier sessions that think longer.",
  lower: "Less effort: faster, cheaper sessions that think less.",
});

const roleRoutingExplained = explained({
  summary: "Per-role runtime, model and effort, overriding the posture's routing defaults for that role.",
  protects: "a reviewer or a TPM running on the model meant for routine loops.",
  raise: "A role pinned to a stronger model or more effort costs more per session.",
  lower: "A role left unset inherits the posture's defaults.",
});
export const RoleRouting = Schema.Struct({
  runtime: Schema.optionalKey(RoutingRuntimeSchema.annotate(runtimeExplained)),
  model: Schema.optionalKey(RoutingModel),
  effort: Schema.optionalKey(RoutingEffortSchema.annotate(effortExplained)),
}).annotate(roleRoutingExplained);
export type RoleRouting = typeof RoleRouting.Type;

const rolesExplained = explained({
  summary: "Routing for each role by name: tpm, loop, review.",
  protects: "every role running on one setting that suits none of them.",
  raise: "Pinning more roles fixes more of each session's setup.",
  lower: "An unnamed role takes the posture's routing defaults.",
});
const RoutingRoles = Schema.Struct({
  tpm: Schema.optionalKey(RoleRouting),
  loop: Schema.optionalKey(RoleRouting),
  review: Schema.optionalKey(RoleRouting),
}).annotate(rolesExplained);

const routingExplained = explained({
  summary: "Which runtime, model and effort a session runs on under this posture, with per-role entries; an operator's override may pick among them but never lowers a floor.",
  protects: "sessions running on whatever a front end defaults to instead of what the posture intends.",
  raise: "Stronger models or more effort cost more per session.",
  lower: "Lighter defaults are faster and cheaper; the work profile and every floor still apply.",
});
/** `policy.routing`: the posture's runtime, model and effort defaults, and per-role entries. */
export const RoutingPolicy = Schema.Struct({
  runtime: Schema.optionalKey(RoutingRuntimeSchema.annotate(runtimeExplained)),
  model: Schema.optionalKey(RoutingModel),
  effort: Schema.optionalKey(RoutingEffortSchema.annotate(effortExplained)),
  roles: Schema.optionalKey(RoutingRoles),
}).annotate(routingExplained);
export type RoutingPolicy = typeof RoutingPolicy.Type;

const defaultMechanismExplained = explained({
  summary: "The review a pull request gets when no floor asks for more (default adversarial-review).",
  protects: "a change merging with a review nobody chose.",
  raise: "A stronger review (both) runs more checks before every merge.",
  lower: "A lighter review (none) merges two-way changes without a review; floors still apply.",
});
const oneWayMechanismExplained = explained({
  summary: "The review a one-way door gets (default: mechanism, raised to adversarial-review when that is none).",
  protects: "a change that is hard to undo merging on the lighter review meant for reversible work.",
  raise: "both: one-way doors run both reviews.",
  lower: "Never lower than one review: none is refused for a one-way door.",
});
const reviewExplained = explained({
  summary: "How pull requests are reviewed under this posture: the default mechanism and the one for one-way doors; signoff.raise still adds the gates it names.",
  protects: "the review a change gets depending on who asked for it rather than what the change is.",
  raise: "Stronger mechanisms run more reviews before a merge.",
  lower: "Lighter mechanisms merge sooner; a one-way door, a U2 or U3 change, or a raised surface still gets its review.",
});
const OneWayMechanism = ReviewMechanismSchema.annotate(oneWayMechanismExplained).check(
  Schema.makeFilter((m) => m !== "none", { expected: "a review for one-way doors: adversarial-review, linear-review or both, never none" }),
);
/** `policy.review`: the default review mechanism and the one for one-way doors. */
export const ReviewPolicy = Schema.Struct({
  mechanism: Schema.optionalKey(ReviewMechanismSchema.annotate(defaultMechanismExplained)),
  "one-way": Schema.optionalKey(OneWayMechanism),
}).annotate(reviewExplained);
export type ReviewPolicy = typeof ReviewPolicy.Type;

/** What `parseRoutingOverride` may return: every field in range, so a parsed sentence can never carry a value the policy Schema refuses. */
export const RoutingOverrideSchema = Schema.Struct({
  runtime: Schema.optionalKey(RoutingRuntimeSchema),
  model: Schema.optionalKey(RoutingModel),
  effort: Schema.optionalKey(RoutingEffortSchema),
  profile: Schema.optionalKey(Schema.Literals(ROUTING_PROFILES)),
  review: Schema.optionalKey(ReviewMechanismSchema),
  selfSignoff: Schema.optionalKey(Schema.Boolean),
  waive: Schema.optionalKey(Schema.Array(Schema.Literals(["revert-path", "zero-downtime", "e2e", "rollback-rehearsal"]))),
});
