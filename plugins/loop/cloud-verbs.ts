/**
 * cloud-verbs.ts — tending a loop on a Demeter cloud run (docs/LOOP.md#cloud-runs): `status`, `open`, `stop`
 * and `reap` for a pointer whose host is `demeter`. route.ts sends such a ref here.
 *
 * Invariants:
 *  - a run counts as finished only when the service says so. No answer, a status this build does not know,
 *    or "no such run" from an org the pointer does not name each change nothing;
 *  - the claim is this machine's own: it is released only when the ledger binds it to that very run, and a
 *    pointer whose claim could not be released is kept, so the next reap tries again;
 *  - `stop` releases once the service says the run is stopping or ended, never because a cancel was sent.
 */

import { randomBytes } from "node:crypto";
import { selfArgv, sanitizeDisplay } from "../../src/cli/gateway";
import { heldClaim, readClaimIn, releaseClaim } from "./claims";
import { type Answer, answerOf, blockOf, cloudApi, cloudPointers, hasEnded, inOrgOf, isGone, isWinding, readRun, usd } from "./cloud";
import { childEnv, endpoint, type Run } from "./deps";
import { block, launchFailed, LoopFailure, stop, usage } from "./failure";
import { HOST_DEMETER } from "./host";
import { sessionName, TPM_SLUG } from "./names";
import { existingDir, type Opened } from "./open";
import { dropPointer, type LoopPointer, writePointer } from "./pointers";
import { claimedAt, ledgerFiles, ORPHAN_RESERVATION_MS } from "./reap";
import { openRexWindow, resolveMultiplexer, REX_SESSION_DEFAULT, rexBlockState, rexClose, type RexHost, rexOpenInApp, rexUnsetNames } from "./rex";
import { refuseOpenPrs, sessionReceipt, STOP_RELEASE_BODY } from "./stop";
import { stopIssue } from "./transitions";

/** The run's record, or the verb's refusal: nothing was changed. */
async function mustRead(run: Run, p: LoopPointer): Promise<Extract<Answer, { ok: true }>["run"]> {
  const r = await readRun(run, p);
  if (r.ok) return r.run;
  if (isGone(p, r.error)) return notHeld(p);
  const f = blockOf(r.error);
  return stop({ ...f, what: `${f.what}. Nothing was changed, and whether the loop on ${p.issue} still runs is unknown` });
}

const notHeld = (p: LoopPointer): never =>
  stop(block("loop-session-not-found", `Demeter no longer holds cloud run ${p.session_id}, the loop on ${p.issue}`, `'eris loop reap --host ${HOST_DEMETER}' releases its claim and forgets it here.`, 2));

/** This machine's claim on the pointer's issue, when it is bound to the pointer's run. */
const claimOf = (run: Run, p: LoopPointer) => {
  const held = heldClaim(run.ledger, p.issue);
  return held !== null && held.record.session_id === p.session_id ? held.record : null;
};

/** The status text: the run's own record, and the claim this machine holds for it. */
export async function cloudStatus(run: Run, p: LoopPointer, alsoHere: ReadonlyArray<string>): Promise<string> {
  const r = await mustRead(run, p);
  const claim = claimOf(run, p);
  const ended = hasEnded(r.status);
  const summary = (r.summary ?? "").split("\n").map(sanitizeDisplay).join("\n").trim();
  const lines = [
    `${p.session_id} · ${p.name} · ${sanitizeDisplay(r.status)}`,
    `host: ${HOST_DEMETER}`,
    `cockpit: ${p.rex !== undefined ? "rex" : "headless"}`,
    ...(ended && claim !== null ? ["needs: 'eris loop reap' to release its claim"] : []),
    ...(claim !== null ? [`claim: ${claim.claim_id.slice(0, 8)} · ${claim.issue} · session ${p.session_id} · since ${claim.claimed_at || "unknown"}`] : []),
    ...(alsoHere.length > 0 ? [`also here: ${alsoHere.join(", ")}`] : []),
    `spent: ${usd(r.spent_micro_usd)}/${usd(r.budget_micro_usd)}`,
    ...(r.error_code !== null ? [`error: ${sanitizeDisplay(r.error_code)}`] : []),
    ...(r.pr_url != null ? [`pr: ${sanitizeDisplay(r.pr_url)}`] : []),
    ...(summary !== "" ? ["", "last message:", summary] : []),
  ];
  return `${lines.join("\n")}\n`;
}

/** Statuses the service attaches nobody to; a failed run is kept a day for a look. */
const UNATTACHABLE: ReadonlySet<string> = new Set(["queued", "forking", "granting", "budget_exceeded", "cancelled", "settling", "succeeded"]);

/** Show the run in this machine's Rex app: its live window, else a new one running `eris demeter attach`. */
export async function cloudOpen(run: Run, p: LoopPointer, app: string | undefined): Promise<Opened> {
  const { status } = await mustRead(run, p);
  if (UNATTACHABLE.has(status)) {
    usage(`cloud run ${p.session_id} is ${status}, and only a running or failed one can be opened`, isWinding(status) ? `Read it with 'eris loop status ${p.session_id}'.` : "It is still starting: open it again in a minute.");
  }
  const opened = { session: p.session_id, name: p.name, host: HOST_DEMETER };
  if (p.rex !== undefined && (await rexBlockState(run, p.rex)).kind === "live") {
    await rexOpenInApp(run, p.rex, app);
    return { ...opened, rex: p.rex };
  }
  let host: RexHost;
  try {
    host = (await resolveMultiplexer(run, "rex"))!;
  } catch (e) {
    if (e instanceof LoopFailure) return stop({ ...e.failure, fix: `${e.failure.fix} Without Rex, 'eris demeter attach ${p.session_id}' opens the run in this terminal.` });
    throw e;
  }
  const env = { ...childEnv(run.env, run.scrub), ...(p.org === undefined ? {} : { ERIS_ORG: p.org }) };
  const rex = await openRexWindow(run, {
    host,
    sessionLabel: REX_SESSION_DEFAULT,
    windowLabel: `${p.loop}-${p.issue}`,
    cwd: existingDir(p.cwd, run.cwd),
    argv: [...selfArgv(), "demeter", "attach", p.session_id],
    env,
    unset: rexUnsetNames(run.env, run.scrub, env),
    idempotencyKey: `eris-loop-open:${HOST_DEMETER}:${p.session_id}:${randomBytes(6).toString("hex")}`,
  });
  writePointer(run, { ...p, rex });
  await rexOpenInApp(run, rex, app);
  return { ...opened, rex };
}

/** Release this machine's claim for the pointer's run, when it holds one; false when the release failed. */
async function release(run: Run, p: LoopPointer, outcome: "handed_back" | "aborted", body: string): Promise<boolean> {
  const claim = claimOf(run, p);
  if (claim === null) return true;
  const at = inOrgOf(run, p);
  return releaseClaim(await endpoint(at, p.cwd), { ledger: run.ledger, issue: p.issue, claimId: claim.claim_id, outcome, body, warn: run.warn });
}

/** Cancel the run, then release the claim, move the issue and forget the run, as `stop` does for a loop here. */
export async function cloudStop(run: Run, p: LoopPointer, force: boolean): Promise<string> {
  const at = inOrgOf(run, p);
  if (p.loop === TPM_SLUG && !force) await refuseOpenPrs(at, p.issue);
  const { api } = await cloudApi(at, p.cwd);
  const r = await answerOf(api.cancelRun(p.session_id));
  if (!r.ok) {
    if (isGone(p, r.error)) return notHeld(p);
    const f = blockOf(r.error);
    return stop({ ...f, what: `${f.what}. The claim is kept, and the run may still be working`, fix: `${f.fix} Then run the stop again: cancelling a run twice is safe.` });
  }
  if (!isWinding(r.run.status)) return launchFailed(`Demeter answered the cancel, but cloud run ${p.session_id} is still ${sanitizeDisplay(r.run.status)}; the claim is kept`);
  const held = claimOf(run, p) !== null;
  const released = await release(run, p, "aborted", STOP_RELEASE_BODY);
  if (held) await stopIssue(await endpoint(at, p.cwd), p.issue, run.warn);
  if (p.rex !== undefined) {
    try {
      if ((await rexBlockState(run, p.rex)).kind === "live") await rexClose(run, p.rex);
    } catch (e) {
      run.warn(`eris loop: could not close Rex block ${p.rex.block_id}: ${(e as Error).message}`);
    }
  }
  if (released) dropPointer(run.home, p.session_id);
  return `${sessionReceipt("stopped", p.session_id, p.name, run.legacyPrefixes)} · on ${HOST_DEMETER}`;
}

// ---------------------------------------------------------------------------------------------- reap

export interface CloudReaped {
  readonly lines: ReadonlyArray<string>;
  /** Whether every cloud loop was asked about and tidied: false leaves at least one as it was. */
  readonly complete: boolean;
}

/**
 * Release the claim of each cloud run that has ended, and forget it; then release each reservation whose
 * start never bound a run. A claim is this machine's, so a bare `reap` does this too, and makes no request
 * when no cloud loop was launched here.
 */
export async function reapCloud(run: Run, dryRun: boolean): Promise<CloudReaped> {
  const lines: string[] = [];
  let complete = true;
  const known = cloudPointers(run.home);
  const ledger = ledgerFiles(run).flatMap(({ dir, issue }) => {
    const record = readClaimIn(dir, issue);
    return record?.host === HOST_DEMETER ? [{ dir, issue, record }] : [];
  });
  // A claim whose pointer could not be written is still asked about, in the org this directory acts as.
  const unpointed = ledger.flatMap(({ issue, record: c }): LoopPointer[] =>
    c.session_id === null || c.session_id === "" || known.some((p) => p.session_id === c.session_id)
      ? []
      : [{ issue, loop: c.loop, name: sessionName(c.loop, issue), runtime: c.runtime, model: "", session_id: c.session_id, host: HOST_DEMETER, cwd: run.cwd, created_at: c.claimed_at }],
  );
  for (const p of [...known, ...unpointed]) {
    let r: Answer;
    try {
      r = await readRun(run, p);
    } catch (e) {
      if (!(e instanceof LoopFailure)) throw e;
      run.warn(`eris loop: cloud run ${p.session_id} on ${p.issue} was not asked about, so it and its claim are kept: ${e.failure.what}`);
      complete = false;
      continue;
    }
    if (!r.ok && !isGone(p, r.error)) {
      run.warn(`eris loop: whether cloud run ${p.session_id} on ${p.issue} still works is unknown, so it and its claim are kept: ${r.error.what}`);
      complete = false;
      continue;
    }
    if (r.ok && !hasEnded(r.run.status)) continue;
    const word = r.ok ? r.run.status : "gone";
    const claim = claimOf(run, p);
    const what = `${p.issue} → loop ${p.loop} · ${p.session_id}: its cloud run is ${word}`;
    if (dryRun) {
      lines.push(`dry-run: ${claim !== null ? `release claim ${claim.claim_id.slice(0, 8)} and ` : ""}forget ${what}`);
      continue;
    }
    if (!(await release(run, p, word === "succeeded" ? "handed_back" : "aborted", `eris loop reap released this claim: its cloud run ${p.session_id} is ${word}.`))) {
      complete = false;
      continue;
    }
    dropPointer(run.home, p.session_id);
    lines.push(`${claim !== null ? `released claim ${claim.claim_id.slice(0, 8)} and ` : ""}forgot ${what}`);
  }
  for (const { dir, issue, record } of ledger) {
    if (record.session_id !== null && record.session_id !== "") continue;
    const short = record.claim_id.slice(0, 8);
    const at = claimedAt(dir, issue, record.claimed_at);
    if (at === null || run.now() - at < ORPHAN_RESERVATION_MS) continue;
    const why = "its cloud start never bound a run";
    if (dryRun) {
      lines.push(`dry-run: release claim ${short} on ${issue} (${why})`);
      continue;
    }
    if (await releaseClaim(await endpoint(run), { ledger: run.ledger, issue, claimId: record.claim_id, outcome: "aborted", body: `eris loop reap released this claim: ${why}.`, warn: run.warn })) {
      lines.push(`released claim ${short} on ${issue} (${why})`);
    } else complete = false;
  }
  return { lines: lines.map((l) => `${HOST_DEMETER}: ${l}`), complete };
}

/** A cloud run ends for good: there is no session to continue. */
export const cloudResume = (p: LoopPointer): never =>
  usage(`the loop on ${p.issue} is cloud run ${p.session_id}, which cannot be resumed`, `Launch it again: eris loop launch ${p.loop} ${p.issue} --cwd ${p.cwd} --host ${HOST_DEMETER}.`);
