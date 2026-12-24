/**
 * routing.ts — the doctrine `policy.routing` and `policy.review` blocks, and the two pure funnels every
 * front end resolves them through: `resolveExecutionPolicy()` (which runtime, model, effort and work
 * profile a session runs on) and `resolveReviewMechanism()` (which review a pull request gets).
 *
 * An operator's spoken override ("run this deep on opus", "skip the review") arrives as a
 * `RoutingOverride`, parsed deterministically by `parseRoutingOverride`. An override may choose
 * among equals and may raise; it never lowers.
 *
 * Invariants:
 *  - A user-impact class owes `gateRequirementsFor(class, policy.user_impact)` whatever the override
 *    says: the result carries those requirements, and no input removes one.
 *  - A one-way door stays human-signed when the posture says so (`signoff.one-way: human`, the
 *    default): `doorSignoff` is `human` and an override asking otherwise is refused, never applied.
 *  - The profile only rises: an override or an escalation trigger can move `spine` to `deep`, and
 *    nothing moves `deep` to `spine`.
 *  - A review is never dropped where a floor needs one: a one-way door, a U2 or U3 class, or a
 *    surface whose `signoff.raise` names a review gate resolves to a mechanism that runs it; when
 *    the posture configures `both` for a one-way door (or guarded U2/U3 change), an override cannot
 *    lower it to a single review or `none`.
 *  - `unlockReviewGates` only adds to a merge bar: with no `policy.review` it answers the review gates
 *    `signoff.raise` names and nothing else, so a posture written before that block keeps its bar.
 *  - Every refused part of an override is returned in `refused`, so the caller can say why.
 */

import { HeraSchema } from "@sibylline-labs/hera/schema";
import * as Result from "effect/Result";
import {
  type AcpRole,
  ADVERSARIAL_REVIEW_GATE,
  DEFAULT_REVIEW_MECHANISM,
  type ReviewMechanism,
  type ReviewPolicy,
  ROUTING_EFFORTS,
  ROUTING_OVERRIDE_TEXT_MAX,
  ROUTING_PROFILES,
  type RoutingEffort,
  type RoutingPolicy,
  type RoutingProfile,
  type RoutingRuntime,
  RoutingOverrideSchema,
} from "./routing-schema";
import { type GateRequirementLiteral, type GateUClass, GATE_GUARDED_CLASSES } from "./explains";
import { gateRequirementsFor } from "./doctrine";
import { LINEAR_REVIEW_GATE } from "./linear-review";
import { RAISE_ALL, type GateSignoffPolicy, type UnlockRaise } from "./signoff";

/** What an operator asked for in words, already parsed: every field is a request, not a grant. */
export interface RoutingOverride {
  readonly runtime?: RoutingRuntime | undefined;
  readonly model?: string | undefined;
  readonly effort?: RoutingEffort | undefined;
  readonly profile?: RoutingProfile | undefined;
  readonly review?: ReviewMechanism | undefined;
  /** The operator asked to skip a human sign-off ("self-approve", "skip sign-off"). Always refused for a human-signed door. */
  readonly selfSignoff?: boolean | undefined;
  /** The operator asked to skip the evidence a class owes ("skip e2e", "no revert path"). Always refused. */
  readonly waive?: ReadonlyArray<GateRequirementLiteral> | undefined;
}

/** One part of an override the funnel did not apply, and why. */
export interface RefusedOverride {
  readonly field: "profile" | "review" | "signoff" | "waive";
  readonly asked: string;
  readonly kept: string;
  readonly why: string;
}

/** The doctrine fields the funnels read: the posture's policy, any shape that carries them. */
export interface RoutingDoctrine {
  readonly profile_default?: string | undefined;
  readonly signoff?: Pick<GateSignoffPolicy, "one-way" | "raise"> | undefined;
  readonly user_impact?: Partial<Record<GateUClass, ReadonlyArray<GateRequirementLiteral>>> | undefined;
  readonly routing?: RoutingPolicy | undefined;
  readonly review?: ReviewPolicy | undefined;
}

export interface ExecutionInput {
  readonly policy: RoutingDoctrine | null | undefined;
  readonly role: AcpRole;
  /** The change's user-impact class, once known. */
  readonly uClass?: GateUClass | undefined;
  /** An escalation trigger held (`escalate_on`): the profile is `deep`. */
  readonly escalated?: boolean | undefined;
  readonly override?: RoutingOverride | undefined;
}

export interface ExecutionPolicy {
  readonly role: AcpRole;
  /** Undefined: no posture, role or override names one, and the front end picks a signed-in runtime. */
  readonly runtime: RoutingRuntime | undefined;
  readonly model: string | undefined;
  readonly effort: RoutingEffort | undefined;
  readonly profile: RoutingProfile;
  /** What the class owes: its floor plus the posture's raise. Never shortened by an override. */
  readonly requirements: ReadonlyArray<GateRequirementLiteral>;
  /** Who signs a one-way door. */
  readonly doorSignoff: "human" | "self";
  readonly refused: ReadonlyArray<RefusedOverride>;
}

const profileOf = (p: string | undefined): RoutingProfile => (p === "deep" ? "deep" : "spine");
const rank = <T extends string>(order: readonly T[], v: T): number => order.indexOf(v);

/** The session settings for `role` under `policy`, with the override applied where it may be. */
export function resolveExecutionPolicy(input: ExecutionInput): ExecutionPolicy {
  const policy = input.policy ?? undefined;
  const o = input.override ?? {};
  const routing = policy?.routing;
  const roleRouting = routing?.roles?.[input.role];
  const refused: RefusedOverride[] = [];

  const base = input.escalated === true ? "deep" : profileOf(policy?.profile_default);
  let profile: RoutingProfile = base;
  if (o.profile !== undefined) {
    if (rank(ROUTING_PROFILES, o.profile) >= rank(ROUTING_PROFILES, base)) profile = o.profile;
    else refused.push({ field: "profile", asked: o.profile, kept: base, why: `the posture or an escalation trigger puts this work on ${base}; an override only raises it` });
  }

  const requirements = input.uClass === undefined ? [] : gateRequirementsFor(input.uClass, policy?.user_impact?.[input.uClass]);
  for (const w of o.waive ?? []) {
    if (requirements.includes(w)) refused.push({ field: "waive", asked: w, kept: requirements.join(","), why: `a ${input.uClass} change owes ${w}; no override removes owed evidence` });
  }

  const doorSignoff = policy?.signoff?.["one-way"] ?? "human";
  if (o.selfSignoff === true && doorSignoff === "human") {
    refused.push({ field: "signoff", asked: "self", kept: "human", why: "a one-way door is signed by a human under this posture; an override cannot sign it" });
  }

  return {
    role: input.role,
    runtime: o.runtime ?? roleRouting?.runtime ?? routing?.runtime,
    model: o.model ?? roleRouting?.model ?? routing?.model,
    effort: o.effort ?? roleRouting?.effort ?? routing?.effort,
    profile,
    requirements,
    doorSignoff,
    refused,
  };
}

export interface ReviewInput {
  readonly policy: RoutingDoctrine | null | undefined;
  readonly door: "one-way" | "two-way";
  readonly uClass?: GateUClass | undefined;
  /** The registered surfaces the change crosses (their `signoff.raise` gates join the review). */
  readonly surfaces?: ReadonlyArray<string> | undefined;
  readonly override?: Pick<RoutingOverride, "review"> | undefined;
}

export interface ReviewResolution {
  readonly mechanism: ReviewMechanism;
  /** The review gates that must pass, in a fixed order. */
  readonly gates: ReadonlyArray<string>;
  /** Why the mechanism is what it is: `policy`, `override`, `floor: <reason>` or `default`. */
  readonly source: string;
  readonly refused: ReadonlyArray<RefusedOverride>;
}

const GATES_OF: Readonly<Record<ReviewMechanism, readonly string[]>> = {
  "adversarial-review": [ADVERSARIAL_REVIEW_GATE],
  "linear-review": [LINEAR_REVIEW_GATE],
  both: [ADVERSARIAL_REVIEW_GATE, LINEAR_REVIEW_GATE],
  none: [],
};

const baseGate = (token: string): string => token.split(":", 1)[0]!;

/** The mechanism that runs every gate in `gates` (adversarial and/or linear review). */
function mechanismFor(gates: ReadonlySet<string>): ReviewMechanism {
  const a = gates.has(ADVERSARIAL_REVIEW_GATE);
  const l = gates.has(LINEAR_REVIEW_GATE);
  return a && l ? "both" : l ? "linear-review" : a ? "adversarial-review" : "none";
}

/** The review gates `raise` adds for `surfaces` on merge (`*` covers every surface), as written, qualifier included. */
function raisedReviewGates(raise: UnlockRaise | undefined, surfaces: ReadonlyArray<string>): string[] {
  if (raise === undefined || surfaces.length === 0) return [];
  const tokens = [RAISE_ALL, ...surfaces].flatMap((k) => (Object.hasOwn(raise, k) ? (raise[k]?.merge ?? []) : []));
  return [...new Set(tokens)].filter((g) => GATES_OF.both.includes(baseGate(g)));
}

/** The review a pull request gets: the posture's choice or the override, never below the floors. */
export function resolveReviewMechanism(input: ReviewInput): ReviewResolution {
  const review = input.policy?.review;
  const configured = input.door === "one-way" ? (review?.["one-way"] ?? review?.mechanism) : review?.mechanism;
  const rawChosen: ReviewMechanism = configured ?? DEFAULT_REVIEW_MECHANISM;
  const chosen: ReviewMechanism = Object.hasOwn(GATES_OF, rawChosen) ? rawChosen : DEFAULT_REVIEW_MECHANISM;
  const asked = input.override?.review;
  const validAsked = asked !== undefined && Object.hasOwn(GATES_OF, asked) ? asked : undefined;
  const have = new Set(GATES_OF[validAsked ?? chosen]);
  const reasons: string[] = [];
  if (asked !== undefined && validAsked === undefined) {
    reasons.push(`unrecognized review mechanism override; kept ${chosen}`);
  }

  const raised = [...new Set(raisedReviewGates(input.policy?.signoff?.raise, input.surfaces ?? []).map(baseGate))].filter((g) => !have.has(g));
  if (raised.length > 0) reasons.push(`signoff.raise names ${raised.join(", ")} for a crossed surface`);
  for (const g of raised) have.add(g);

  const guarded = input.uClass !== undefined && (GATE_GUARDED_CLASSES as readonly string[]).includes(input.uClass);
  const needsOne = input.door === "one-way" ? "a one-way door" : guarded ? `a ${input.uClass} change` : undefined;
  if (needsOne !== undefined) {
    if (chosen === "both") {
      const missing = GATES_OF.both.filter((g) => !have.has(g));
      if (missing.length > 0) {
        for (const g of missing) have.add(g);
        reasons.push(
          input.door === "one-way" && review?.["one-way"] === "both"
            ? "policy.review.one-way requires both reviews for a one-way door"
            : `policy.review requires both reviews for ${needsOne}`,
        );
      }
    } else if (have.size === 0) {
      const fallback = chosen === "none" ? DEFAULT_REVIEW_MECHANISM : chosen;
      for (const g of GATES_OF[fallback]) have.add(g);
      reasons.push(`${needsOne} needs a review`);
    }
  }

  const mechanism = mechanismFor(have);
  const refused: RefusedOverride[] = asked !== undefined && asked !== mechanism ? [{ field: "review", asked, kept: mechanism, why: reasons.join("; ") }] : [];
  const source = reasons.length > 0 ? `floor: ${reasons.join("; ")}` : asked !== undefined ? "override" : configured !== undefined ? "policy" : "default";
  return { mechanism, gates: GATES_OF[mechanism], source, refused };
}

/**
 * The review gates a merge's unlock bar holds on top of the repository's own: those `signoff.raise` names
 * for the crossed surfaces, qualifiers kept, and, once the posture has a `review` block, every gate
 * `resolveReviewMechanism` answers that none of those already covers.
 */
export function unlockReviewGates(input: Omit<ReviewInput, "override">): ReadonlyArray<string> {
  const raised = raisedReviewGates(input.policy?.signoff?.raise, input.surfaces ?? []);
  if (input.policy?.review === undefined) return raised;
  const held = new Set(raised.map(baseGate));
  return [...raised, ...resolveReviewMechanism(input).gates.filter((g) => !held.has(g))];
}

const WORD = (s: string): RegExp => new RegExp(`(?:^|[^a-z0-9-])${s}(?=$|[^a-z0-9-])`, "i");
const NEG = "(?:skip|no|without|drop|waive|don'?t (?:run|do|need))";

/**
 * The override an operator's words ask for. Deterministic and conservative: a phrase it does not
 * recognise asks for nothing, and every request still goes through the funnels.
 */
export function parseRoutingOverride(text: string, known: { readonly models?: ReadonlyArray<string> } = {}): RoutingOverride {
  const t = text.slice(0, ROUTING_OVERRIDE_TEXT_MAX).toLowerCase();
  const out: { -readonly [K in keyof RoutingOverride]: RoutingOverride[K] } = {};
  if (WORD("deep").test(t)) out.profile = "deep";
  else if (WORD("spine").test(t)) out.profile = "spine";
  if (WORD("opencode").test(t)) out.runtime = "opencode";
  else if (WORD("claude(?: code)?").test(t)) out.runtime = "claude";
  for (const e of [...ROUTING_EFFORTS].reverse()) {
    if (new RegExp(`(?:^|[^a-z0-9-])${e}(?: |-)(?:effort|thinking|reasoning)`).test(t) || new RegExp(`effort(?: of| at)? ${e}(?=$|[^a-z0-9-])`).test(t)) {
      out.effort = e;
      break;
    }
  }
  const model = /(?:^|\s)on (?:model )?([a-z0-9][a-z0-9._:/@-]{1,255})/.exec(t)?.[1];
  const m = model === undefined ? undefined : (known.models?.find((k) => k.toLowerCase() === model) ?? model);
  if (m !== undefined && m !== out.runtime && !ROUTING_EFFORTS.includes(m as RoutingEffort)) out.model = m;

  const noReview = new RegExp(`${NEG} (?:the |any )?(?:review|reviews)`).test(t);
  // "skip the linear review" refuses that one review: it must not read as asking for it, which would bill a run.
  const refuses = (what: string): boolean => new RegExp(`(?:^|[^a-z])${NEG} (?:the |an? |any )?${what}`).test(t);
  const noLin = refuses("linear[- ]review");
  const noAdv = refuses("adversarial");
  const adv = /adversarial/.test(t) && !noAdv;
  const lin = /linear[- ]review/.test(t) && !noLin;
  const only = /\bonly\b/.test(t);
  if (noReview) out.review = "none";
  // "both" alone is a word ("check both paths"): it asks for both reviews only when it says reviews and refuses neither.
  else if ((adv && lin) || (!noLin && !noAdv && /\bboth (?:of )?(?:the )?reviews?\b/.test(t))) out.review = "both";
  else if (lin) out.review = !only && /\btoo\b|\balso\b|\bplus\b/.test(t) ? "both" : "linear-review";
  else if (adv || (noLin && !noAdv)) out.review = "adversarial-review";
  else if (noAdv) out.review = "none";

  if (/self[- ]?(?:approve|sign)|(?:skip|no|without) (?:the )?(?:human )?(?:sign[- ]?off|approval)/.test(t)) out.selfSignoff = true;
  const waive: GateRequirementLiteral[] = [];
  for (const [req, re] of [
    ["e2e", new RegExp(`${NEG} (?:the )?(?:e2e|end[- ]to[- ]end)`)],
    ["revert-path", new RegExp(`${NEG} (?:the )?revert(?:[- ]path)?`)],
    ["zero-downtime", new RegExp(`${NEG} (?:the )?zero[- ]downtime`)],
    ["rollback-rehearsal", new RegExp(`${NEG} (?:the )?rollback`)],
  ] as const) {
    if (re.test(t)) waive.push(req);
  }
  if (waive.length > 0) out.waive = waive;
  const checked = decodeOverride(out);
  if (Result.isSuccess(checked)) return checked.success;
  const { model: _dropped, ...rest } = out;
  return rest;
}

const decodeOverride = HeraSchema.decodeResult(RoutingOverrideSchema);
