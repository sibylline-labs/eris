/**
 * close-ui.ts — `eris loop close-ui [<ref>] [--dry-run]`: close detachable Rex TUI panes for
 * server-backed loop runtimes (`LoopRuntime.defaultHeadless === true`) without stopping their
 * underlying server sessions, without closing PTY-hosted loops (`claude`), and without touching
 * unrelated Rex sessions (such as TPM panes).
 *
 * Invariants:
 *  - only sessions indexed in `~/.eris/loop/rex/sessions/` whose runtime is registered with
 *    `defaultHeadless: true` are detachable; PTY-hosted `claude` loops and unknown runtimes are
 *    skipped in bulk mode (counted in `skipped_pty`) and refused (`loop-usage`, exit 2) when named
 *    explicitly by `<ref>`;
 *  - closing a detachable pane runs `rex block close` without `ctrl+c` (`interrupt: false`) and
 *    never calls `rt.stop()`, so the server-side session continues undisturbed;
 *  - on success, the Rex index record is removed and any `rex`/`multiplexer` coordinates on a
 *    bound local claim ledger entry are cleared (`clearClaimRex`), so Workbench's claim guard
 *    never mistakes the closed pane for a dead loop and `eris loop open <ref>` can re-attach on
 *    demand;
 *  - when a `rex block close` fails, the index record is kept for retry and `failed > 0` makes the
 *    verb exit 1 (`loop-launch-failed`) after printing the lines that did close;
 *  - with an empty Rex index in bulk mode, no `rex` process is spawned; `--dry-run` mutates nothing.
 */

import { clearClaimRex, RUNTIME } from "./claims";
import type { Run } from "./deps";
import { LoopFailure, usage } from "./failure";
import { loopOf } from "./names";
import { dropRexRecord, listRexRecords, rexBlockState, rexClose, type RexRecord } from "./rex";
import { findSession, sessionIdOf, sessionNameOf } from "./sessions";
import { sessionReceipt } from "./stop";

export interface CloseUiInput {
  readonly ref: string | undefined;
  readonly dryRun: boolean;
}

export interface CloseUiResult {
  readonly lines: ReadonlyArray<string>;
  readonly failed: number;
}

/** True only when `runtime` is a supplied server-backed runtime whose Rex pane is a detachable UI viewer. */
function isDetachableRuntime(run: Run, runtime: string): boolean {
  return run.runtimes.some(([name, rt]) => name === runtime && rt.defaultHeadless === true);
}

/** Close one detachable Rex pane (without Ctrl+C or runtime stop), drop its index record and clear claim `rex`. */
async function detachRecord(run: Run, rec: RexRecord, dryRun: boolean): Promise<string> {
  const prefix = dryRun ? "dry-run: close UI" : "closed UI";
  const line = `${sessionReceipt(prefix, rec.id, rec.name, run.legacyPrefixes)} · ${rec.rex.block_id}`;
  if (dryRun) return line;
  const state = await rexBlockState(run, rec.rex);
  if (state.kind !== "closed") await rexClose(run, rec.rex);
  dropRexRecord(run.home, rec.id);
  const l = loopOf(rec.name, run.legacyPrefixes);
  if (l !== null) clearClaimRex(run.ledger, l.issue, rec.id, run.warn);
  return line;
}

/** Close detachable loop TUI panes (one `<ref>`, or all indexed detachable loop panes when omitted). */
export async function closeUiLoops(run: Run, input: CloseUiInput): Promise<CloseUiResult> {
  const clean = input.ref?.trim() ?? "";
  if (clean !== "") {
    const s = await findSession(run, clean);
    const [id, name] = [sessionIdOf(s), sessionNameOf(s) || sessionIdOf(s)];
    const runtime = s.kind === "claude" ? RUNTIME : s.kind === "rex" ? s.rec.runtime : s.runtime;
    if (s.kind === "claude" || !isDetachableRuntime(run, runtime)) {
      usage(
        `cannot close UI for ${runtime} session ${id} (${name}): its session runs inside the terminal, not as a detached server`,
        `Leave its Rex window open, or run 'eris loop stop ${clean}' to stop the session.`,
      );
    }
    if (s.kind === "runtime" && s.rex === undefined) {
      return { lines: [sessionReceipt("already headless", id, name, run.legacyPrefixes)], failed: 0 };
    }
    const rec = s.kind === "rex" ? s.rec : s.rex!.rec;
    return { lines: [await detachRecord(run, rec, input.dryRun)], failed: 0 };
  }

  const records = listRexRecords(run.home);
  const lines: string[] = [];
  let [closed, skipped, failed] = [0, 0, 0];
  for (const rec of records) {
    if (!isDetachableRuntime(run, rec.runtime)) {
      skipped += 1;
      continue;
    }
    try {
      lines.push(await detachRecord(run, rec, input.dryRun));
      closed += 1;
    } catch (e) {
      failed += 1;
      run.warn(`eris loop: could not close UI for ${rec.id}: ${e instanceof LoopFailure ? e.failure.what : (e as Error).message}`);
    }
  }
  lines.push(`close-ui: closed=${closed} skipped_pty=${skipped} failed=${failed}`);
  return { lines, failed };
}
