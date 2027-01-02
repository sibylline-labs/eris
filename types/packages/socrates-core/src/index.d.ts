export { applyOps, canonicalizeLinear, demotedEntryMd, DOC_TITLE_MAX_LENGTH, ENTRY_HANDLE_ID, ensureDoc, entryTitleLine, findEntry, foldedEntryMd, LINE_BREAK, parseDocTitle, parseEntryTitleLine, parseTitle, writeDoc, type ApplyResult, type DocParent, type DocTitle, type EnsureResult, type EntryIdentity, type FetchedDoc, type HeldEntry, type LinearDocPort, type OpReceipt, type Refusal, type SkippedOp, type SurgeryOp, type Title, type VerifiedBody, type WriteDocOptions, type WriteResult, } from "./doc-surgery";
export * from "./consult-view";
export * from "./entry-id";
export * from "./issue-entry";
export * from "./match";
export * from "./render";
export * from "./review-export";
export * from "./rubric/definition";
export * from "./rubric/policy";
export { RUBRIC_V1, type RubricV1 } from "./rubric/v1";
export { RUBRIC_V2, type RubricV2 } from "./rubric/v2";
export { RUBRIC_V3, type RubricV3 } from "./rubric/v3";
export { RUBRIC_V4, type RubricV4 } from "./rubric/v4";
export { RUBRIC_V5, type RubricV5 } from "./rubric/v5";
import type { RubricVersion } from "./rubric/definition";
/** Every published rubric, by version: what a server reclassifies a stamped submission with. */
export declare const RUBRICS: {
    readonly "rubric@v1": {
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
                readonly detect: (s: string, { recorded }: import(".").FeatureContext) => boolean;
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
    readonly "rubric@v2": {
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
                readonly detect: (s: string, { recorded }: import(".").FeatureContext) => boolean;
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
    readonly "rubric@v3": {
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
                readonly detect: (s: string, { recorded }: import(".").FeatureContext) => boolean;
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
    readonly "rubric@v4": {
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
                readonly detect: (s: string, { recorded }: import(".").FeatureContext) => boolean;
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
    readonly "rubric@v5": {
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
                readonly detect: (s: string, { recorded }: import(".").FeatureContext) => boolean;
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
};
/**
 * The rubric a new classification is stamped with. A version is published in `RUBRICS` first: a server
 * refuses a stamp whose version it does not know, so this moves only to a version the server scores.
 */
export declare const CURRENT_RUBRIC: {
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
            readonly detect: (s: string, { recorded }: import(".").FeatureContext) => boolean;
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
export type PublishedRubricVersion = keyof typeof RUBRICS;
/** The rubric a submission was stamped with, or undefined for a version this build does not know. */
export declare function rubricFor(version: RubricVersion): (typeof RUBRICS)[PublishedRubricVersion] | undefined;
