/**
 * pull-request.ts — the pull request an `eris acp review` session reviews: the one the operator named, else
 * the current branch's, read through `gh`, and the door its changed paths put it on.
 *
 * Invariants:
 *  - a door reads two-way only when every changed path was read and none can raise it. An unreadable or
 *    incomplete list, a surfaces file that does not validate or that the pull request edits, and a pull
 *    request of another repository all read one-way: which surfaces it crosses is then unknown;
 *  - a pull request is named by its repository, number and 40-hex head, never by "the latest".
 */
import * as Effect from "effect/Effect";
import { type GitCtx, type Runner } from "../../src/cli/gateway";
import type { SessionContext } from "./context";
/** A pull request as the operator named it: `repo` is absent for a bare number. */
export interface PullRef {
    readonly repo: string | undefined;
    readonly number: number;
}
export interface PullRequest {
    readonly repo: string;
    readonly number: number;
    readonly url: string;
    readonly headSha: string;
    readonly open: boolean;
}
/** What a review is routed by: the pull request (null when none was found), its door, and what put it there. */
export interface ReviewScope {
    readonly pr: PullRequest | null;
    readonly door: "one-way" | "two-way";
    /** The registered surfaces it crosses, with the changed paths in each. */
    readonly surfaces: ReadonlyArray<{
        readonly name: string;
        readonly files: ReadonlyArray<string>;
    }>;
    /** The changed paths, for the lines a comment may sit on. */
    readonly files: ReadonlyArray<string>;
    readonly why: string;
}
/** The pull request a prompt names, by URL first, then by number. */
export declare function pullRefIn(text: string): PullRef | null;
export interface PullInput {
    readonly runner: Runner;
    readonly env: Readonly<Record<string, string | undefined>>;
    readonly git: GitCtx;
    readonly cwd: string;
}
/** The door `files` puts a review on, under the checkout's registered surfaces. */
export declare function doorOf(c: Pick<SessionContext, "surfaces" | "surfacesProblem">, files: ReadonlyArray<string> | null, sameRepo: boolean): Omit<ReviewScope, "pr">;
/** The review scope of `ref`, or of the current branch's pull request; with none, of the branch itself. */
export declare const reviewScope: (i: PullInput, ref: PullRef | undefined, c: SessionContext) => Effect.Effect<{
    surfaces: ReadonlyArray<{
        readonly name: string;
        readonly files: ReadonlyArray<string>;
    }>;
    door: "one-way" | "two-way";
    why: string;
    files: ReadonlyArray<string>;
    pr: null;
} | {
    surfaces: ReadonlyArray<{
        readonly name: string;
        readonly files: ReadonlyArray<string>;
    }>;
    door: "one-way" | "two-way";
    why: string;
    files: ReadonlyArray<string>;
    pr: {
        repo: string;
        number: number;
        url: string;
        headSha: string;
        open: boolean;
    };
}, never, never>;
