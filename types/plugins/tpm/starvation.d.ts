/**
 * starvation.ts — preventive controls left to starve, over the snapshot's issue rows. Each finding is
 * `starvation-<shape>` in the execution family:
 *
 *   blocker-cleared       a Backlog / Todo / Blocked issue whose `blocks` blockers are all terminal
 *   tail-idle             an In Progress parent >= 75 % done with an unblocked child idle past `idle_hours`
 *   deferral-untriggered  a deferred preventive control with no `revisit:` line
 *   deferral-expired      a deferred preventive control whose revisit issue is terminal or whose date passed
 *   close-guard           a Triage / deferred preventive control inside a `--closing-project`
 *   triage-unabsorbed     a Triage preventive control a later wave (>= `wave_min` issues) carved past
 *   priority-floor        an open shipping preventive control below P2 (priority 0, 3 or 4); Socrates review issues never count
 *
 * and one catalogued check beside them:
 *
 *   triage-inbox-nonzero  any open issue still in a Triage state (C20), whatever its title or labels
 *
 * Invariants:
 *  - a blocker or revisit key absent from the snapshot is listed as unresolved, never guessed terminal;
 *  - a preventive control is recognised from its title and label names only, never its description;
 *  - deferred is the state name Deprioritised / Deferred, or the milestone `v-next backlog`.
 */
import type { TpmIssue } from "./contract";
import { type CheckResult, type TpmThresholds } from "./shared";
export declare const isPreventive: (i: TpmIssue) => boolean;
export declare const isDeferred: (i: TpmIssue) => boolean;
/** C14, C15, C16 then C20 over `issues`, in that order; a repeated key keeps its first position and its last row. */
export declare function starvationChecks(issues: readonly TpmIssue[], nowMs: number, t: TpmThresholds): CheckResult;
