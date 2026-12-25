/**
 * answers.ts — the entry-title, rubric-answer and gate-override checks
 * `eris socrates classify`, `submit` and `resolve` share.
 *
 * Invariants:
 *   - Every entry title is one line of 1–80 characters with no unbackticked
 *     autolinkable dotted token (`parseTitle`); a `prd`
 *     title also fits within 80 characters after `'PRD authored: '`.
 *   - The answers are the rubric's own enums (`answersSchema`); each override
 *     is the contract's `SocratesOverride` (a one-line reason).
 *   - An override names a reject-routed gate that fires on these answers and
 *     that the policy runs, at most once. A gate the policy turns off never
 *     fires, so there is nothing to override.
 */
import { type Answers, CURRENT_RUBRIC, type Features, type ScoringPolicy, type Title } from "../../packages/socrates-core/src/index";
import type { VerbContext } from "../../src/cli/plugin";
import { type Issue } from "./decode";
import { type SocratesCandidate, SocratesOverride } from "./socrates-contract.v1";
export type Rubric = typeof CURRENT_RUBRIC;
export type Override = typeof SocratesOverride.Type;
export declare const ANSWER_FIX = "pass one --answer <question>=<answer> per rubric question; run 'eris socrates classify --help' for the answers";
export declare const OVERRIDE_FIX = "use --override <gate>=<one-line reason>";
export declare function issues(found: readonly Issue[], root: string): string;
/** `<key>=<value>` pairs into a record; a pair without `=`, or a repeated key, is refused. */
export declare function pairs(ctx: VerbContext, flag: string, words: readonly string[], slug: "socrates-answers-invalid" | "socrates-override-invalid", fix: string): Record<string, string>;
export declare function answersOf(ctx: VerbContext, rubric: Rubric, raw: unknown): Answers<Rubric>;
/** Each override is a one-line reason on a reject-routed gate the policy runs and that fires here, once. */
export declare function overridesOf(ctx: VerbContext, rubric: Rubric, policy: ScoringPolicy, raw: unknown, answers: Answers<Rubric>, features: Features<Rubric>): readonly Override[];
export declare const PRD_TITLE_MAX_LENGTH: number;
/** Validate an entry title against the living-doc / review-issue rule (`parseTitle`). */
export declare function checkEntryTitle(ctx: VerbContext, raw: string, slug: "socrates-candidate-invalid" | "socrates-amend-invalid", prefix?: string): Title;
/** A decision or practice statement renders as one line of its living-doc entry, so a line break would file a review issue that later refuses at resolve time. */
export declare function checkEntryStatement(ctx: VerbContext, raw: string, slug: "socrates-candidate-invalid" | "socrates-amend-invalid", prefix?: string): void;
/** Refuse a multi-line `decision` or `practice` statement; `prd` and `conflict` statements parse their own multi-line grammars. */
export declare function checkCandidateStatement(ctx: VerbContext, candidate: Pick<SocratesCandidate, "kind" | "statement">): void;
/** Validate a candidate's entry title (and `'PRD authored: <title>' <= 80`, no brackets/angle-brackets, no unmatched backticks, and no odd trailing backslash for `--kind prd`) before scoring or sending. */
export declare function checkCandidateTitle<T extends Pick<SocratesCandidate, "kind" | "title">>(ctx: VerbContext, candidate: T): T & {
    readonly title: Title;
};
