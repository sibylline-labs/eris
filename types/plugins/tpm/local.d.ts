/**
 * local.ts — the standalone read adapter: what this machine can say without an eris login. Each repo
 * in scope (its origin, visibility, review rules, REVIEW.md, missing bootstrap parts and the review
 * mechanism doctrine routes it to), its open PRs through `gh`, and the local Workbench session records.
 *
 * Invariants:
 *  - reads only: git and gh are run with read verbs (`remote get-url`, `repo view`, `pr list`), each
 *    under a deadline, with no eris bearer in their environment;
 *  - a repo's mechanism is the one doctrine routes a routine (two-way) change to;
 *  - a repo with no hosted origin is `no-remote` and never asked of gh;
 *  - when gh is missing or fails, visibility reads `no-remote` (so no visibility-dependent check
 *    fires on a guess) and the `github` leg is reported skipped, never silently empty.
 */
import { resolveReviewMechanism } from "../../packages/gates-contract/src/index";
import { type Runner } from "../../src/cli/gateway";
import { type TpmPullRequest, type TpmRepo, type TpmSession, type TpmSkippedLeg } from "./contract";
export interface LocalDeps {
    readonly runner: Runner;
    readonly env: Readonly<Record<string, string | undefined>>;
    readonly home: string;
    /** Whether `eris socrates export-review --check` may run (it reads the signed-in org's Canon). */
    readonly signedIn: boolean;
    /** The audited project's name, forwarded as `--project` so an org with several Socrates projects still checks. */
    readonly socratesProject?: string;
}
export interface LocalRead {
    readonly repos: TpmRepo[];
    readonly prs: TpmPullRequest[];
    readonly sessions: TpmSession[];
    readonly skipped: TpmSkippedLeg[];
}
/** Facts about each repo path, its open PRs and this machine's Workbench sessions. */
export declare function readLocal(deps: LocalDeps, paths: readonly string[], policy: Parameters<typeof resolveReviewMechanism>[0]["policy"], nowMs: number): Promise<LocalRead>;
