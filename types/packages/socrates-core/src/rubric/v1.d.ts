/**
 * rubric@v1. A decision is load-bearing when reversing it forces a change
 * outside the code, PR or process that made it: another repository, a service
 * contract, a security boundary, a product promise, or a future plan that
 * cannot be written without knowing it.
 *
 * Published versions are frozen. Changing a question, an answer, a point value,
 * a feature or the threshold is a new version beside this one.
 */
export declare const RUBRIC_V1: {
    readonly version: "rubric@v1";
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
        };
        readonly owning_layer: {
            readonly kind: "gate";
            readonly prompt: "Does another layer already own this fact (a lockfile, CI config, wrangler config, a lint rule, the PRD)?";
            readonly answers: readonly ["no-other-owner", "owned-elsewhere"];
            readonly passes: readonly ["no-other-owner"];
            readonly route: "reject";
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
            readonly prompt: "Can the decision be reversed cheaply: a revert, a rename or a setting, with nothing outside its origin to change?";
            readonly answers: readonly ["one-way-door", "two-way-door"];
            readonly passes: readonly ["one-way-door"];
            readonly route: "reject";
        };
        readonly premise_basis: {
            readonly kind: "gate";
            readonly prompt: "Was the premise it rests on observed directly, or inferred?";
            readonly answers: readonly ["observed", "inferred"];
            readonly passes: readonly ["observed"];
            readonly route: "key-assumption";
        };
        readonly reversal_reach: {
            readonly kind: "soft";
            readonly prompt: "Reversing the decision forces a change where?";
            readonly answers: readonly ["within-origin", "other-repository", "service-contract", "security-boundary", "product-promise", "future-plan"];
            readonly points: {
                readonly "within-origin": 0;
                readonly "other-repository": 4;
                readonly "service-contract": 4;
                readonly "security-boundary": 4;
                readonly "product-promise": 4;
                readonly "future-plan": 4;
            };
        };
        readonly scope: {
            readonly kind: "soft";
            readonly prompt: "How far does the decision reach?";
            readonly answers: readonly ["one-module", "one-repository", "crosses-repositories"];
            readonly points: {
                readonly "one-module": -2;
                readonly "one-repository": 0;
                readonly "crosses-repositories": 1;
            };
        };
    };
    readonly features: {
        readonly matches_recorded_entry: {
            readonly description: "The statement strongly matches an entry already recorded (keyword overlap or Levenshtein similarity).";
            readonly points: 0;
            readonly detect: (s: string, { recorded }: import("./definition").FeatureContext) => boolean;
        };
        readonly practice_wording: {
            readonly description: "The statement describes a step people take: a sign-off, something done before code or a merge, its own commit, development work.";
            readonly points: 0;
            readonly detect: (s: string) => boolean;
        };
        readonly end_condition_wording: {
            readonly description: "The statement says temporary, until, for now or right now.";
            readonly points: -2;
            readonly detect: (s: string) => boolean;
        };
        readonly names_artifact: {
            readonly description: "The statement names a file, an environment variable, an identifier or a version number.";
            readonly points: -1;
            readonly detect: (s: string) => boolean;
        };
        readonly describes_mechanism: {
            readonly description: "The statement says what the code does (builds, renders, is offered when), not what must hold.";
            readonly points: -1;
            readonly detect: (s: string) => boolean;
        };
        readonly invariant_wording: {
            readonly description: "The statement says never, only, stays, or not X but Y.";
            readonly points: 1;
            readonly detect: (s: string) => boolean;
        };
        readonly multi_clause: {
            readonly description: "The statement is long or chains several clauses: a mechanism, then its consequence.";
            readonly points: -1;
            readonly detect: (s: string) => boolean;
        };
    };
};
export type RubricV1 = typeof RUBRIC_V1;
