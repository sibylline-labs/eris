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

import { join } from "node:path";
import {
  activePosture,
  ADVERSARIAL_REVIEW_GATE,
  BUNDLE_DOCTRINE_FILE,
  effectiveRemediate,
  fetchOrgPolicy,
  GATE_REMEDIATE_DEFAULTS,
  listReceipts,
  readDoctrineFile,
  stateOf,
} from "eris/gates-contract";
import { endpoint, type Run, treeOf } from "./deps";
import { block, stop, unwrap } from "./failure";

/** Stop with `gate-review-round-cap` when `slug` is the review loop and `issue` has used its rounds. */
export async function refuseReviewCap(run: Run, input: { readonly slug: string; readonly issue: string; readonly cwd: string }): Promise<void> {
  const { slug, issue, cwd } = input;
  if (slug !== ADVERSARIAL_REVIEW_GATE) return;
  const ep = await endpoint(run, cwd);
  const listing = unwrap(await listReceipts(ep, issue));
  const state = stateOf(issue, listing.receipts, { proseCutoverAt: listing.proseCutoverAt, requireMandate: listing.mandateActive === true });
  const unread = [...(state.invalidTimestamps ?? []), ...(state.invalidRounds ?? [])];
  const rounds = state.reviews;
  if (listing.invalid !== 0 || unread.length > 0 || rounds === undefined) {
    return stop({
      slug: "gate-contract-mismatch",
      what: `${issue}: ${unread.length > 0 ? `receipt comment(s) ${unread.join(", ")} do` : "a comment carries a gate-receipt marker that does"} not decode; refusing to count its review rounds`,
      fix: `Inspect the malformed gate-receipt comment(s) on ${issue}, then re-run.`,
      docs: "docs/ERRORS.md#gate-contract-mismatch",
      exit: 3,
    });
  }
  // Every cap is at least 1, so an issue with no blocking review needs no doctrine read.
  if (rounds.blocking.length === 0) return;
  // The hosted policy's sha, so a cap the org has since changed is pulled before it is read.
  const live = unwrap(await fetchOrgPolicy(ep));
  const tree = await treeOf(run.defaults, run, { cwd, claimSha: live.bundle_sha, issue });
  const doc = readDoctrineFile(join(tree.dir, BUNDLE_DOCTRINE_FILE));
  const posture = doc.ok && doc.value !== null && doc.value.problems.length === 0 ? activePosture(doc.value) : undefined;
  const cap = effectiveRemediate(posture?.policy)?.max_rounds ?? GATE_REMEDIATE_DEFAULTS.max_rounds;
  const held = rounds.blocking.length;
  if (held < cap) return;
  stop(
    block(
      "gate-review-round-cap",
      `${issue} holds ${held} BLOCKING ${ADVERSARIAL_REVIEW_GATE} receipt(s)${rounds.clearedBy !== undefined ? ` since a human cleared it (${rounds.clearedBy})` : ""}, and max_rounds is ${cap}; nothing was claimed or launched`,
      `Another round will not settle it: a human reads the findings (receipts ${rounds.blocking.join(", ")}) and redesigns or splits the change.\n` +
        `To allow more rounds, the human clears the count: 'eris gate record remediate --issue ${issue} --verdict PASS --artifact <note>' with their door:signoff mandate for door=remediate in --mandate (docs/LOOP.md#review-rounds).`,
      3,
    ),
  );
}
