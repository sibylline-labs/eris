/**
 * rubric@v5. rubric@v4's questions, answers, points, threshold and wording, except for:
 *  - `end_condition` takes a third answer, `formal-acceptance`, and it passes: a risk formally accepted,
 *    a waiver granted or a use ruled out, with the outside event that reopens it named ("accepted until
 *    the cutover", "not used until a licence ruling"). A shortcut that waits on a code change is still
 *    `has-end-condition`. The wording feature is v4's and fires whatever the answer, so "for now" and
 *    "until ABC-123" reject a statement answered `formal-acceptance`.
 *  - The practice wording fires on a sign-off only as a step people take. A sign-off that a gate, check
 *    or policy asks for, or that the statement says is not needed, is how the system behaves. Text in
 *    backticks is an identifier and is not read for practice wording.
 *  - "held by", "owned by", "enforced by" and "pinned by" fire only when what follows is a layer that
 *    holds facts (a gate, a rule, a kit, a lockfile, a schema), not on any noun ("held by the same member").
 *
 * The question ids are v4's, so a policy stored for v4 fits v5.
 *
 * Published versions are frozen. Changing a question, an answer, a point value, a feature or the
 * threshold is a new version beside this one. The patterns are this version's own.
 */
export declare const RUBRIC_V5: {
    readonly version: "rubric@v5";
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
            readonly prompt: "Does the decision carry an end condition (temporary, until X, right now)? Answer formal-acceptance only when it formally accepts a risk, grants a waiver or rules something out and names the outside event that reopens it (a cutover, an audit, a legal ruling); a shortcut that waits on a code change (a merge, a ticket, a refactor) is has-end-condition.";
            readonly answers: readonly ["none", "has-end-condition", "formal-acceptance"];
            readonly passes: readonly ["none", "formal-acceptance"];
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
            readonly description: "The statement names what already holds it: a lint or ast-grep rule id, @ts-expect-error or a type test, a test that asserts it, a layer that already owns or provides it, a Canon NFR row, reuse rather than redeclaring, or a gate, kit, types, lockfile or schema that own, hold, pin or enforce it.";
            readonly points: 0;
            readonly detect: (s: string) => boolean;
        };
        readonly practice_wording: {
            readonly description: "The statement describes a step people take: a sign-off a person gives (not one a gate asks for), something done before code or a merge, its own commit, development work.";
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
export type RubricV5 = typeof RUBRIC_V5;
