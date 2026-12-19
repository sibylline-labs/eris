/**
 * classify.ts — `eris socrates classify`, loaded only when `eris socrates
 * classify` dispatches (./submit.ts routes the group).
 *
 * Scores one candidate's enum answers locally with the current rubric and
 * prints the verdict. A rejection says which gate fired and why, and carries
 * one typed HAL override link for that gate in `meta._links.override`.
 *
 * Invariants:
 *   - Nothing leaves the machine: no request, no yak. The link's href is the
 *     endpoint's classify route, which takes the same request with the
 *     override added; following it locally is `--override <gate>=<reason>`.
 *   - The verdict is `scoreUnderPolicy`'s, a pure function of the answers, the
 *     statement's features and the policy, so the same input always prints the
 *     same output. The policy is the org's as `eris socrates submit` last
 *     cached it (for this rubric; else the rubric's defaults) merged with the
 *     repo's `eris.yaml` `socrates.policy` layer (./policy.ts). Reading the
 *     cache never fetches it.
 *   - The candidate is the contract's `SocratesCandidate`, the answers are the
 *     rubric's own enums (`answersSchema`), and each override is the
 *     contract's `SocratesOverride` (a one-line reason). Input that fails any
 *     of them is refused before scoring.
 *   - An override names a reject-routed gate the policy runs and that fires on
 *     these answers, at most once, and bypasses only that gate. A reroute (a practice, an
 *     inferred premise) is not a rejection and offers no override.
 *   - stdout is the verdict and nothing else; the JSON record is parsed
 *     through `ClassifyReport` before it is written.
 *   - A `prd` or `conflict` candidate is never scored: it files as one review
 *     issue, so its verdict is its kind once socrates-core's `issueEntryOf`
 *     accepts the statement, and it takes no answers and no overrides.
 *   - Every verdict carries `next`, the one step an agent takes after it
 *     (`nextStep`, exhaustive over the verdicts), so the published skills
 *     name no rubric logic of their own. The help states every question's
 *     prompt from the rubric itself, so an answer is never chosen blind.
 */
import { type VerbContext } from "../../src/cli/plugin";
import { type SocratesDeps } from "./client";
export declare const CLASSIFY_USAGE: string;
export declare function runClassify(args: string[], ctx: VerbContext, deps?: SocratesDeps): Promise<number>;
