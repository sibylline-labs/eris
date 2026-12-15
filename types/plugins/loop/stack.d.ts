/**
 * stack.ts — `eris loop launch --stack-on <PR>`: resolve the open pull request a loop stacks on, in the
 * target repo, so the loop branches from its head and opens its own PR against that head.
 *
 * Invariants:
 *  - the PR is read with `gh pr view` in `--cwd` through `runChild` (deadline, scrubbed env), before
 *    the live check and the claim, so every refusal claims and spawns nothing;
 *  - only an open, same-repository PR is stacked on: a merged or closed one has no head to build on,
 *    and a fork's head is not on origin;
 *  - every refusal is `loop-stack-on-unresolved` (exit 2), save a malformed operand (`loop-usage`).
 */
import { type Run } from "./deps";
/** The PR a loop stacks on. */
export interface StackOn {
    readonly pr: number;
    readonly head: string;
    readonly base: string;
    readonly url: string;
}
/** `--stack-on`'s PR number: `123` or `#123`; anything else is `loop-usage`. */
export declare function normaliseStackOn(raw: string | undefined): number | undefined;
/** The open PR `pr` names in `cwd`'s repo, or a `loop-stack-on-unresolved` refusal. */
export declare function resolveStackOn(run: Run, pr: number, cwd: string): Promise<StackOn>;
/** The header line that tells a loop how to stack its branch and PR. */
export declare const stackLine: (s: StackOn) => string;
