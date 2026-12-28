/**
 * stop.ts — `eris loop stop`: stop a loop session, release its claim and move its issue back to Todo.
 *
 * A tpm loop is refused first (`loop-tpm-open-prs`, exit 3, nothing stopped) while its project still has
 * open pull requests nobody else will land (open-prs.ts), unless `--force`. What that check could not
 * read warns and never holds up the stop: an operator offline must still be able to stop a broken TPM.
 * No other loop, and no forced stop, makes a request for it.
 *
 * Order: the runtime stop (a failure stops here, nothing released) → when the ledger's claim for the
 * issue is bound to this very session, release it (`aborted`; a failed release warns, the gateway's
 * expiry clears it) and move the issue to Todo while it is In Progress → the receipt. A session that
 * holds no claim (an unclaimed loop, another session's claim, none) touches neither: the claim and the
 * issue's status belong to whoever holds the claim. The session is a legacy Claude job, a Rex-hosted
 * session, or a supplied runtime's (sessions.ts); the owning runtime stops it (sending Ctrl+C and
 * closing the Rex block when hosted in Rex).
 *
 * Receipt: `stopped <ISSUE> → loop <slug> · <id>` for a loop session, else `stopped <name|id> · <id>`.
 */

import { heldClaim, releaseClaim } from "./claims";
import { stopClaude } from "./claude";
import { endpoint, type Run, runtimeEnv } from "./deps";
import { block, LoopFailure, stop, usage } from "./failure";
import { loopOf } from "./names";
import { openTpmPrs, TRAIN_READY } from "./open-prs";
import { dropRexRecord, rexClose } from "./rex";
import { findSession, sessionIdOf, sessionNameOf } from "./sessions";
import { stopIssue } from "./transitions";

export const STOP_RELEASE_BODY = "eris loop: stopped by the operator.";

/** `<verb> <ISSUE> → loop <slug> · <id>` for a loop session, else `<verb> <name|id> · <id>`. */
export function sessionReceipt(verb: string, id: string, name: string, legacyPrefixes: ReadonlyArray<string>): string {
  const l = loopOf(name, legacyPrefixes);
  return l !== null ? `${verb} ${l.issue} → loop ${l.slug} · ${id}` : `${verb} ${name.trim() || id} · ${id}`;
}

/** The loop that manages a project's issues and lands their pull requests. */
const TPM_SLUG = "tpm";

/** Refuse to stop the tpm loop on `issue` while pull requests it manages are open and not handed on. */
async function refuseOpenPrs(run: Run, issue: string): Promise<void> {
  const { open, unread } = await openTpmPrs(run, issue);
  if (unread.length > 0) run.warn(`eris loop: could not check every open PR of the tpm loop on ${issue}${open.length === 0 ? ", so stopping it without that check" : ""}: ${unread.join("; ")}`);
  if (open.length === 0) return;
  stop(
    block(
      "loop-tpm-open-prs",
      `the tpm loop on ${issue} still has ${open.length} open PR${open.length === 1 ? "" : "s"} not labelled ${TRAIN_READY}: ${open.join(", ")}`,
      `Merge, close, label (${TRAIN_READY}) or convert each to a draft, then re-run; or pass --force to stop the loop and leave them open.`,
      3,
    ),
  );
}

/** Stop the session `ref` names; the receipt line. `force` skips the tpm loop's open-PR check. */
export async function stopLoop(run: Run, ref: string | undefined, opts: { readonly force?: boolean } = {}): Promise<string> {
  const clean = ref?.trim() ?? "";
  if (clean === "") usage("stop requires <session id|name|ISSUE>");
  const s = await findSession(run, clean);
  const [id, name] = [sessionIdOf(s), sessionNameOf(s)];
  const l = loopOf(name, run.legacyPrefixes);
  if (l?.slug === TPM_SLUG && opts.force !== true) await refuseOpenPrs(run, l.issue);
  if (s.kind === "claude") {
    await stopClaude(run, s.job);
  } else if (s.kind === "rex") {
    await rexClose(run, s.rec.rex, { interrupt: true });
    dropRexRecord(run.home, s.rec.id);
  } else {
    await s.rt.stop(runtimeEnv(run), s.session);
    if (s.rex !== undefined) {
      try {
        await rexClose(run, s.rex.rec.rex, { interrupt: true });
      } catch (e) {
        run.warn(`eris loop: could not close Rex block ${s.rex.rec.rex.block_id}: ${e instanceof LoopFailure ? e.failure.what : (e as Error).message}`);
      }
      dropRexRecord(run.home, s.rex.rec.id);
    }
  }
  const held = l === null ? null : heldClaim(run.ledger, l.issue);
  if (l !== null && held !== null && held.record.session_id === id) {
    const ep = await endpoint(run);
    await releaseClaim(ep, { ledger: run.ledger, issue: l.issue, claimId: held.record.claim_id, outcome: "aborted", body: STOP_RELEASE_BODY, warn: run.warn });
    await stopIssue(ep, l.issue, run.warn);
  }
  return sessionReceipt("stopped", id, name || id, run.legacyPrefixes);
}
