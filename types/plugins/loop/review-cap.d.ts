/**
 * review-cap.ts — the bound on `eris loop launch adversarial-review`: an issue that already holds
 * `max_rounds` `BLOCKING` reviews since a human last cleared it gets no further one.
 *
 * Invariants:
 *  - it runs before the launch takes a slot, claims or spawns, and neither `--force` nor `--unclaimed` skips it;
 *  - the cap is the governing posture's `remediate.max_rounds`; a posture with no `remediate` block, or a
 *    doctrine that does not read, falls back to the built-in default, never to no cap;
 *  - the posture is read from the org's hosted policy as it stands, pulled when this machine's copy is older;
 *  - receipts that cannot be listed or decoded refuse the launch: an unread round is never an absent one.
 */
import { type Run } from "./deps";
/** Stop with `gate-review-round-cap` when `slug` is the review loop and `issue` has used its rounds. */
export declare function refuseReviewCap(run: Run, input: {
    readonly slug: string;
    readonly issue: string;
    readonly cwd: string;
}): Promise<void>;
