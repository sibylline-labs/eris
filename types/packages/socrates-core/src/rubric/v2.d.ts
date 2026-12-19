/**
 * rubric@v2. The same load-bearing bar as rubric@v1: reversing the decision
 * forces a change outside the code, PR or process that made it, or later work
 * relies on it as a rule.
 *
 * What changed from v1, against the classifier corpus's operator labels:
 *  - `reversibility` asks only whether the decision is a setting-level choice,
 *    and fires on a flag compared to a literal value. v1 asked whether it could
 *    be reversed cheaply, which reads almost any code decision as a two-way door.
 *  - `owning_layer` and `end_condition` fire on their wording as well as on the
 *    answer: a statement that names the gate, lint or types holding it, or says
 *    temporary or until.
 *  - The soft score is one question, what later work would break by
 *    contradicting the decision. v1's reach, scope and wording penalties scored
 *    operator accepts as low as rejects.
 *
 * Published versions are frozen. Changing a question, an answer, a point value,
 * a feature or the threshold is a new version beside this one. The patterns are
 * this version's own, so an edit to another version never moves this one.
 */
export declare const RUBRIC_V2: {
    readonly version: "rubric@v2";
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
            readonly firedBy: readonly ["flag_value_wording"];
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
            readonly description: "The statement names what holds it instead: a gate, lint, check, kit or types that owns, holds, pins or enforces it, or another tool whose job it is.";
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
    };
};
export type RubricV2 = typeof RUBRIC_V2;
