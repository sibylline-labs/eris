/**
 * rubric@v4. rubric@v3's questions, prompts, answers, points, threshold and owning-layer and
 * dependency-pick wording, word for word, so a replay compares v3 and v4 answer for answer.
 *
 * What changed from v3:
 *  - The end-condition wording fires on "until" only when it ends the decision itself: a person or
 *    team acts ("until we migrate", "until a reviewer decides"), a marker ("until then", "until GA",
 *    "until further notice"), a ticket key or version, the next major, release or phase, or a change
 *    that lands, ships or is migrated. A causal "until" on runtime state ("fails a check until its
 *    members carry pragmas", "stays until each source re-pushes") is how the system behaves, and
 *    no longer fires.
 *  - The flag-value wording does not fire on a conditional clause that opens its sentence ("While
 *    BILLING_ENABLED is on, ..."): the statement is the rule that holds under the flag, not the
 *    flag's value. A mid-sentence "only when X is exactly true" still fires.
 *  - `owning_layer` applies only to an observed premise. An inferred premise goes to the
 *    key-assumption gate whoever owns it, so an honest owned-elsewhere answer about another
 *    repository's code no longer rejects a key assumption before it can be rerouted.
 *  - `premise_basis` reroutes to Key Assumptions only when contradicting the claim would break
 *    something (`consequence` other than nothing-beyond-this-change); otherwise it is scored, and
 *    scores below the threshold. The practice gate is unchanged: practices are written directly.
 *
 * Published versions are frozen. Changing a question, an answer, a point value, a feature or the
 * threshold is a new version beside this one. The patterns are this version's own.
 */
export declare const RUBRIC_V4: {
    readonly version: "rubric@v4";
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
            readonly appliesWhen: {
                readonly premise_basis: readonly ["observed"];
            };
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
            readonly appliesWhen: {
                readonly consequence: readonly ["a-rule-this-codebase-relies-on", "another-repository", "a-service-contract", "a-security-boundary", "a-product-promise", "a-future-plan"];
            };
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
            readonly description: "The statement says temporary, for now or right now, or ends the decision \"until\" a person acts, a ticket, a version, a release or a change lands.";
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
            readonly description: "The statement compares an environment variable to a literal flag value (true, false, on, off, enabled, disabled), other than in a clause that opens its sentence with while, when, if or as long as.";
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
export type RubricV4 = typeof RUBRIC_V4;
