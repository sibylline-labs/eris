/**
 * tpm.ts — what `eris acp tpm` adds to a session: the repositories it coordinates, the initiatives the
 * operator named, which of the operator's words are for which child, and which child reports must reach
 * the operator.
 *
 * Invariants:
 *  - a clause that names an issue key routes that issue's child, never the TPM's own session;
 *  - a child report the worker marks as an error or a question is never answered quietly, and no child
 *    report is read as the operator's words;
 *  - every list here is bounded, so a folder of thousands of repositories cannot bloat a prompt.
 */
import * as Effect from "effect/Effect";
import { type RoutingOverride } from "../../packages/gates-contract/src/index";
import { type GitCtx } from "../../src/cli/gateway";
/** The most repositories a session lists or adds. */
export declare const REPOS_MAX = 30;
export interface WorkspaceRepo {
    readonly path: string;
    /** `owner/name` of its origin, when it has a hosted one. */
    readonly repository: string | null;
}
/** The `owner/name` of a checkout's origin, or null. */
export declare const originOf: (git: GitCtx, dir: string) => Effect.Effect<string | null, never, never>;
export interface Workspace {
    /** The repositories a TPM coordinates, with the `owner/name` a child's new worktree checks out. */
    readonly repos: ReadonlyArray<WorkspaceRepo>;
    /** The known checkouts outside the session's folder, for `additionalDirectories`. */
    readonly extra: ReadonlyArray<string>;
}
/** The session's folder (one repository, or a folder of them) and the worker's known checkouts. */
export declare const workspaceOf: (git: GitCtx, cwd: string, known: readonly string[]) => Effect.Effect<{
    repos: WorkspaceRepo[];
    extra: string[];
}, never, never>;
/** The initiatives the operator named or attached, by short key or URL slug, from the whole prompt. */
export declare function initiativeRefs(text: string): string[];
/** The projects the operator attached or linked, by the slug in their Linear URL, from the whole prompt. */
export declare function projectRefs(text: string): string[];
/** The issue the operator named, the first when several. A URL's path never reads as one. */
export declare function issueIn(text: string): string | undefined;
export interface ChildRouting {
    readonly issue: string;
    /** The operator's own clause for this child, to carry into its task word for word. */
    readonly words: string;
    readonly override: RoutingOverride;
    /** The catalogue id for `spawn_agent.model`, when the clause named a model the catalogue has. */
    readonly model: string | undefined;
}
export interface SplitWords {
    /** The clauses that name no issue: what routes the TPM's own session. */
    readonly own: string;
    readonly children: ReadonlyArray<ChildRouting>;
}
/** Split the operator's words into the TPM's own and each named child's. */
export declare function splitWords(text: string, models: ReadonlyArray<string>, current: string | undefined): SplitWords;
export interface ChildReport {
    readonly kind: "result" | "error" | "question";
    readonly name: string;
    /** The child's session id, which `message_agent` takes. */
    readonly id: string;
    /** A finished report with no text after its header: the child ended a turn (often waiting on a background job), it did not hand anything back. */
    readonly empty: boolean;
}
/** Every worker report in a prompt, in order: the worker sends the turns that ended together as one. Empty when the prompt is not a report. */
export declare function childReports(text: string): ReadonlyArray<ChildReport>;
/** Whether the worker wrote the prompt (a child's report, a change on a pull request), so the operator may not be looking. */
export declare const workerWrote: (text: string) => boolean;
/** A worker report of a child's turn, when the prompt is one: the operator did not write it. */
export declare const childReport: (text: string) => ChildReport | null;
/**
 * The audit checks (plugins/tpm/contract.ts ids) that need the operator after a child's report: a TPM turn
 * whose own text names one is never answered quietly, whatever marker the agent wrote.
 */
export declare const QUIET_BREAKERS: readonly ["container-complete-unclosed", "socrates-harmonize-owed", "stale-session"];
/** The check a turn's text names that must reach the operator, or null. */
export declare const breakerIn: (text: string) => string | null;
