/**
 * linear-review.ts — `eris gate linear-review`: request a Linear Review of a pull request's head,
 * wait for it, and record the `linear-review` receipt bound to that head (docs/GATE.md).
 *
 * Linear Review in Manual mode runs when someone comments `@linear review` on the PR, and bills each
 * run, so the trigger is posted at most once per head: a review already completed for the head is
 * recorded as is, and one already requested (a trigger newer than every Linear Review comment) is
 * waited on, never asked for again. What the comments say is read by `classifyLinearReview`
 * (gates-contract), which never reads a stopped, credit-exhausted, unparseable or other-head review
 * as a pass.
 *
 * The receipt's artifact is a summary written under `<git-dir>/eris/linear-review-<sha12>.md`
 * (outside the worktree, so it is a file artifact with its copy in the record); its first evidence
 * line `pr: <N> @ <headSha>` is what `eris gate check --unlock` binds to the PR head. PASS on no open
 * finding, BLOCKING otherwise.
 *
 * Every subprocess (`git`, `gh`) runs through the `Git` runner with its deadline.
 */
import { type LinearReviewState } from "../../packages/gates-contract/src/index";
import { type RunResult, type VerbHandler } from "../../src/cli/plugin";
import { type GateDeps } from "./gate";
import { type GateDefaults } from "./index";
export declare const DEFAULT_TIMEOUT_S = 600;
export declare const DEFAULT_POLL_S = 15;
/** What one run reads and writes through; the live ones are `gh`, the gate store and the clock. */
export interface LinearReviewIo {
    /** Run `gh <args>`: its result, never a throw. */
    readonly gh: (args: readonly string[]) => Promise<RunResult>;
    readonly sleep: (ms: number) => Promise<void>;
    readonly now: () => number;
    /** Write the summary and record the receipt; answers the receipt's comment id. */
    readonly record: (input: {
        readonly verdict: "PASS" | "BLOCKING";
        readonly summary: string;
        readonly short: string;
        readonly evidence: readonly string[];
    }) => Promise<string>;
    readonly note: (line: string) => void;
}
export interface LinearReviewInput {
    readonly issue: string;
    readonly pr: number;
    readonly repo: string;
    readonly wait: boolean;
    readonly timeoutS: number;
    readonly pollS: number;
    readonly dryRun: boolean;
    /** The run was requested some other way: post no trigger, wait for its comment. */
    readonly noRequest?: boolean | undefined;
}
export type LinearReviewOutcome = {
    readonly kind: "recorded";
    readonly verdict: "PASS" | "BLOCKING";
    readonly headSha: string;
    readonly openCount: number;
    readonly reviewUrl: string | null;
    readonly commentId: string;
    readonly triggered: boolean;
} | {
    readonly kind: "dry-run";
    readonly state: LinearReviewState["state"];
    readonly headSha: string;
    readonly wouldTrigger: boolean;
};
/** The deterministic summary a receipt's artifact holds. */
export declare function summaryOf(input: Pick<LinearReviewInput, "issue" | "pr" | "repo">, review: Extract<LinearReviewState, {
    state: "completed";
}>, verdict: string): string;
/** One run: read, trigger at most once, wait, record. */
export declare function linearReview(io: LinearReviewIo, input: LinearReviewInput): Promise<LinearReviewOutcome>;
/** What a test substitutes for `linearReviewHandler` (the gate deps plus optional `gh`, clock or record fakes). */
export type LinearReviewDeps = GateDeps & {
    readonly io?: Partial<LinearReviewIo>;
};
/** The handler, with what the build supplies; `deps` is what a test substitutes. */
export declare function linearReviewHandler(defaults?: GateDefaults, deps?: LinearReviewDeps): VerbHandler;
