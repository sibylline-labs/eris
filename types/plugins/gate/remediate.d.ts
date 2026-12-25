/**
 * remediate.ts — judging a doctrine remediation loop in `eris gate check`: pure state machine and
 * row grader live in `eris/gates-contract`, this module adds `gitSurfaceBar` (git diff check).
 */
import { type DatedReport, type Finding, handOffStands, independence, latestReport, REMEDIATE_GATE, type RemediateRow, remediateRow, remediationSpan, type RemediationState, type RemediationStateOptions, reportsOf, ReviewReportLike, ROUND_EVIDENCE, type Round, RoundRecord, roundOf, stateOf, type SurfaceBar, WIDER_PATH } from "../../packages/gates-contract/src/index";
import { type Git } from "./git";
export { type DatedReport, type Finding, handOffStands, independence, latestReport, REMEDIATE_GATE, type RemediateRow, remediateRow, remediationSpan, type RemediationState, type RemediationStateOptions, reportsOf, ReviewReportLike, ROUND_EVIDENCE, type Round, RoundRecord, roundOf, stateOf, type SurfaceBar, WIDER_PATH, };
export interface GitSurfaceBarOptions {
    /** Repo-relative surfaces registry path (default `.claude/surfaces.yml`). */
    readonly registry?: string | undefined;
}
/**
 * The conservative bar: any change to `.claude/surfaces.yml`, `gates.yaml`, `.gates/jwks.json`,
 * surface vocabularies, review/audit skill directories, or the configured `--registry` (and its
 * declared `class_taxonomy` / `review_skills` paths) between the span's ends needs a human,
 * whichever dimension it changes. A diff or registry read git cannot compute fails closed.
 */
export declare function gitSurfaceBar(g: Git, cwd: string, options?: GitSurfaceBarOptions): SurfaceBar;
