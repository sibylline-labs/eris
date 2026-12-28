/**
 * brief.ts — what `eris acp` tells the agent ahead of the operator's words: the role, the doctrine and
 * profile in force, the stages to work through, and how to hand the evidence back.
 *
 * Invariants:
 *  - it names an MCP tool only when the session was handed that tool's server, and gives a fallback for
 *    one a host may not carry; there is no evidence-card tool on a `linear` server (observed live): evidence reaches
 *    Linear Reviews as the pull request's description, which `update_diff` writes;
 *  - it asks for gate receipts only when a login resolves; signed out, it says not to;
 *  - a one-way door is always left for a human to answer: the agent names it on an `eris-door:` line and
 *    stops, and eris asks the user (doors.ts);
 *  - a reviewer is told to change and post nothing: eris posts its findings (review.ts). It asks for a
 *    Linear Review once, through the session's `linear` server when there is one, since each run bills;
 *  - no role is told to wrap a Linear reference in backticks (it renders as dead code, not a chip);
 *  - a TPM is told to run `eris tpm audit` before it plans, to end a routine child report quietly and never
 *    one that needs the user, and to put a routine yes/no to the user as an `eris-choice:` line, which
 *    records nothing;
 *  - an empty finished report is never answered by steering the child: the TPM checks `list_agents` and
 *    stays quiet while it works.
 */
import { type ExecutionPolicy, type ReviewResolution, type SurfacesFile } from "../../packages/gates-contract/src/index";
import type { ReviewScope } from "./pull-request";
import { type Stage } from "./stages";
import { type ChildRouting, type WorkspaceRepo } from "./tpm";
export interface BriefInput {
    readonly exec: ExecutionPolicy;
    readonly doctrine: string;
    readonly stages: ReadonlyArray<Stage>;
    readonly surfaces: SurfacesFile | null;
    /** The MCP servers the host gave the session, by name. */
    readonly servers: ReadonlyArray<string>;
    readonly signedIn: boolean;
    /** The repositories a TPM coordinates; empty for the other roles. */
    readonly repos?: ReadonlyArray<WorkspaceRepo>;
    /** What a reviewer reviews and how; absent for the other roles. */
    readonly review?: ReviewBrief;
}
export interface ReviewBrief {
    readonly scope: ReviewScope;
    readonly resolution: ReviewResolution;
    /** The issue receipts go on, when the operator named one. */
    readonly issue: string | undefined;
}
/** What this prompt adds on top of the brief: initiatives to load and words for children. Empty when it adds nothing. */
export declare function turnNote(input: {
    readonly initiatives: ReadonlyArray<string>;
    readonly projects: ReadonlyArray<string>;
    readonly children: ReadonlyArray<ChildRouting>;
    readonly signedIn: boolean;
    readonly emptyFinish?: string;
}): string;
/** The brief as a prompt's first text block. */
export declare function brief(i: BriefInput): string;
