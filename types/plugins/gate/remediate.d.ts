/**
 * remediate.ts — judging a doctrine remediation loop in `eris gate check`: pure state machine and
 * row grader live in `eris/gates-contract`, this module adds `gitSurfaceBar` (git diff check).
 */
import { type DatedReport, type Finding, handOffStands, independence, latestReport, REMEDIATE_GATE, type RemediateRow, remediateRow, remediationSpan, type RemediationState, reportsOf, ReviewReportLike, ROUND_EVIDENCE, type Round, RoundRecord, roundOf, stateOf, type SurfaceBar, WIDER_PATH } from "../../packages/gates-contract/src/index";
import { type Git } from "./git";
export { type DatedReport, type Finding, handOffStands, independence, latestReport, REMEDIATE_GATE, type RemediateRow, remediateRow, remediationSpan, type RemediationState, reportsOf, ReviewReportLike, ROUND_EVIDENCE, type Round, RoundRecord, roundOf, stateOf, type SurfaceBar, WIDER_PATH, };
/**
 * The conservative bar: any change to `.claude/surfaces.yml` or a review skill directory between
 * the span's ends needs a human, whichever dimension it changes. A diff git cannot compute (an
 * invalid or unknown sha) is wider too: it fails closed.
 */
export declare function gitSurfaceBar(g: Git, cwd: string): SurfaceBar;
