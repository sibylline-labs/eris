/**
 * rubric@v3. The same questions, answers, points and threshold as rubric@v2.
 *
 * What changed from v2: an agent's answers are self-reported, and an agent that reuses one answer
 * set across candidates answers every gate as passing. v2's owning-layer wording fired only on
 * "<holder> owns|holds|pins|enforces" and "held|owned|pinned by", so a statement that cited its
 * owner any other way reached review. v3 fires on the ways an owner is actually cited:
 *  - a named lint or ast-grep rule id, with "rule", a delimiter, in parentheses, or before "lint rule";
 *  - `@ts-expect-error`, a `.test-d.ts` file, `expectTypeOf`, or a type-level test that pins it;
 *  - a test as the subject that asserts the fact, or the fact asserted or covered by a test;
 *  - a layer that already owns, provides or handles it;
 *  - a Canon NFR register row, unless the statement deviates from it;
 *  - reuse "rather than / instead of" redeclaring or reimplementing.
 * A dependency pick ("uses @scope/pkg for …") fires the reversibility gate, whose prompt already
 * calls a dependency or vendor pick setting-level.
 *
 * The prompts are v2's, word for word. Reworded prompts that named types, tests, SDK primitives and
 * Canon moved a model's answers on decisions an operator accepted more than on the ones it rejected,
 * so the gain here is the features alone, and a replay compares v2 and v3 answer for answer.
 *
 * Published versions are frozen. Changing a question, an answer, a point value, a feature or the
 * threshold is a new version beside this one. The patterns are this version's own.
 */
export declare const RUBRIC_V3: {
    readonly version: "rubric@v3";
    readonly threshold: number;
    readonly questions: {
        readonly already_recorded: {
            readonly kind: "gate";
            readonly prompt: "Is this fact already recorded as an entry in the living docs?";
            readonly answers: readonly ["new", "already-recorded"];
            readonly passes: readonly ["new"];
            readonly route: "reject";
            readonly firedBy: readonly ["matches_recorded_entry"];
        };
        readonly end_condition: {
            readonly kind: "gate";
            readonly prompt: "Does the decision carry an end condition (temporary, until X, right now)?";
            readonly answers: readonly ["none", "has-end-condition"];
            readonly passes: readonly ["none"];
            readonly route: "reject";
            readonly firedBy: readonly ["end_condition_wording"];
        };
        readonly owning_layer: {
            readonly kind: "gate";
            readonly prompt: "Does another layer already own this fact (a lockfile, CI config, wrangler config, a lint rule, the PRD)?";
            readonly answers: readonly ["no-other-owner", "owned-elsewhere"];
            readonly passes: readonly ["no-other-owner"];
            readonly route: "reject";
            readonly firedBy: readonly ["owned_elsewhere_wording"];
        };
        readonly practice: {
            readonly kind: "gate";
            readonly prompt: "Is it about how people work (a process, a review step, an operational habit), not what the system is?";
            readonly answers: readonly ["what-the-system-is", "how-people-work"];
            readonly passes: readonly ["what-the-system-is"];
            readonly route: "practice";
            readonly firedBy: readonly ["practice_wording"];
        };
        readonly reversibility: {
            readonly kind: "gate";
            readonly prompt: "Is it only a setting-level choice: one edit to a flag or variable value, a dependency or model version, a vendor pick, a style token or a name reverses it, and no other code, contract or plan has to change with it?";
            readonly answers: readonly ["more-than-a-setting", "setting-level"];
            readonly passes: readonly ["more-than-a-setting"];
            readonly route: "reject";
            readonly firedBy: readonly ["flag_value_wording", "dependency_pick_wording"];
        };
        readonly premise_basis: {
            readonly kind: "gate";
            readonly prompt: "Was the premise it rests on observed directly, or inferred?";
            readonly answers: readonly ["observed", "inferred"];
            readonly passes: readonly ["observed"];
            readonly route: "key-assumption";
        };
        readonly consequence: {
            readonly kind: "soft";
            readonly prompt: "If later work contradicted this decision without knowing it, what would break?";
            readonly answers: readonly ["nothing-beyond-this-change", "a-rule-this-codebase-relies-on", "another-repository", "a-service-contract", "a-security-boundary", "a-product-promise", "a-future-plan"];
            readonly points: {
                readonly "nothing-beyond-this-change": 0;
                readonly "a-rule-this-codebase-relies-on": 3;
                readonly "another-repository": 3;
                readonly "a-service-contract": 3;
                readonly "a-security-boundary": 3;
                readonly "a-product-promise": 3;
                readonly "a-future-plan": 3;
            };
        };
    };
    readonly features: {
        readonly matches_recorded_entry: {
            readonly description: "The statement strongly matches an entry already recorded (keyword overlap or Levenshtein similarity).";
            readonly points: 0;
            readonly detect: (s: string, { recorded }: import("./definition").FeatureContext) => boolean;
        };
        readonly end_condition_wording: {
            readonly description: "The statement says temporary, until, for now or right now.";
            readonly points: 0;
            readonly detect: (s: string) => boolean;
        };
        readonly owned_elsewhere_wording: {
            readonly description: "The statement names what already holds it: a lint or ast-grep rule id, @ts-expect-error or a type test, a test that asserts it, a layer that already owns or provides it, a Canon NFR row, reuse rather than redeclaring, or a gate, kit or types that own, hold, pin or enforce it.";
            readonly points: 0;
            readonly detect: (s: string) => boolean;
        };
        readonly practice_wording: {
            readonly description: "The statement describes a step people take: a sign-off, something done before code or a merge, its own commit, development work.";
            readonly points: 0;
            readonly detect: (s: string) => boolean;
        };
        readonly flag_value_wording: {
            readonly description: "The statement compares an environment variable to a literal flag value (true, false, on, off, enabled, disabled).";
            readonly points: 0;
            readonly detect: (s: string) => boolean;
        };
        readonly dependency_pick_wording: {
            readonly description: "The statement picks a scoped package (uses, depends on, adopts or relies on @scope/pkg), not as a named boundary: a dependency choice.";
            readonly points: 0;
            readonly detect: (s: string) => boolean;
        };
    };
};
export type RubricV3 = typeof RUBRIC_V3;
