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
import { type AcpRole, type ReviewMechanism, type ReviewPolicy, type RoutingEffort, type RoutingPolicy, type RoutingProfile, type RoutingRuntime } from "./routing-schema";
import { type GateRequirementLiteral, type GateUClass } from "./explains";
import { type GateSignoffPolicy } from "./signoff";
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
/** The session settings for `role` under `policy`, with the override applied where it may be. */
export declare function resolveExecutionPolicy(input: ExecutionInput): ExecutionPolicy;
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
/** The review a pull request gets: the posture's choice or the override, never below the floors. */
export declare function resolveReviewMechanism(input: ReviewInput): ReviewResolution;
/**
 * The review gates a merge's unlock bar holds on top of the repository's own: those `signoff.raise` names
 * for the crossed surfaces, qualifiers kept, and, once the posture has a `review` block, every gate
 * `resolveReviewMechanism` answers that none of those already covers.
 */
export declare function unlockReviewGates(input: Omit<ReviewInput, "override">): ReadonlyArray<string>;
/**
 * The override an operator's words ask for. Deterministic and conservative: a phrase it does not
 * recognise asks for nothing, and every request still goes through the funnels.
 */
export declare function parseRoutingOverride(text: string, known?: {
    readonly models?: ReadonlyArray<string>;
}): RoutingOverride;
