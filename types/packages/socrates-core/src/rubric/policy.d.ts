/**
 * Scoring under a rubric policy, and the stricter-only repo layer over it.
 *
 * The rubric definition is ours and versioned; an org policy turns each question on or off, weights
 * each soft question and sets the threshold; a repo's `eris.yaml` layer can only make that policy
 * stricter. eris scores a candidate locally with these functions and the server scores the stamp a
 * submit carries with the same ones, so both answer the same verdict for the same inputs.
 *
 * Invariants:
 *   - Under `defaultPolicy(rubric)`, `scoreUnderPolicy` is `score`.
 *   - `mergeRepoPolicy` never loosens: a merged policy runs every gate the org policy runs, with a
 *     threshold at least the org's and auto-resolve off when either layer has it off. A layer that
 *     would loosen is refused, never clamped.
 */
import type { RubricDefinition, Verdict } from "./definition";
/** One question's setting: whether it runs, and a soft question's weight (a gate's is 0). */
export interface PolicyGate {
    readonly enabled: boolean;
    readonly weight: number;
}
/** What scoring and the merge read of an org policy; the rest of the policy passes through. */
export interface ScoringPolicy {
    readonly gates: Readonly<Record<string, PolicyGate>>;
    readonly threshold: number;
    readonly auto_resolve: boolean;
}
/** A repo's stricter-only layer: turn a hard gate on, raise the threshold, pin auto-resolve off. */
export interface RepoPolicy {
    readonly gates?: Readonly<Record<string, {
        readonly enabled: true;
    }>>;
    readonly threshold?: number;
    readonly auto_resolve?: false;
}
/**
 * The effective policy with no org policy stored. Every question is on; a gate's weight is 0 (it
 * routes, it never scores) and a soft question's is its highest answer's points. Verbosity is
 * load-bearing entries; escalation allows evidence, which is on by default; auto-resolve is off until
 * an org opts in; resolve reports nothing until an org picks a mode.
 */
export declare function defaultPolicy(rubric: RubricDefinition): {
    readonly gates: Readonly<Record<string, PolicyGate>>;
    readonly threshold: number;
    readonly verbosity: "load_bearing";
    readonly escalation: "evidence";
    readonly auto_resolve: false;
    readonly reporting: "none";
};
/** The gates `policy` turns off. */
export declare function disabledGates(rubric: RubricDefinition, policy: ScoringPolicy): string[];
/**
 * `score` under a policy: a disabled gate does not run; a soft question counts
 * `points × weight / max points` (0 when disabled), so its default weight, its max points, counts it
 * as the rubric does; features keep their points; the policy's threshold decides.
 */
export declare function scoreUnderPolicy(rubric: RubricDefinition, policy: ScoringPolicy, answers: Readonly<Record<string, string>>, features: Readonly<Record<string, boolean>>, bypass: readonly string[]): Verdict<RubricDefinition>;
/** The merged policy, or why the repo layer cannot be merged into `org`. */
export type MergedPolicy<P extends ScoringPolicy> = {
    readonly ok: true;
    readonly policy: P;
} | {
    readonly ok: false;
    readonly problems: readonly string[];
};
/**
 * Merge a repo's stricter-only layer into the org policy for `rubric`. A named question must be a
 * gate of the rubric (a soft question's setting cannot be made stricter, only different), and a
 * threshold must be at least the org's: anything else is refused with one problem per key.
 */
export declare function mergeRepoPolicy<P extends ScoringPolicy>(rubric: RubricDefinition, org: P, repo: RepoPolicy): MergedPolicy<P>;
