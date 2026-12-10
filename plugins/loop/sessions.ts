/**
 * sessions.ts — a `<ref>` resolved over every runtime a run has: the built-in Claude Code jobs
 * (claude.ts), the Rex session index (rex.ts) and each supplied runtime's `find` (runtime.ts,
 * docs/LOOP.md#distribution-seams).
 *
 * Invariants:
 *  - the Claude jobs resolve in their own tiers (`matchJobs`); a supplied runtime's matches and
 *    Rex sessions join them, so an issue key names a loop whichever runtime or multiplexer runs it;
 *  - a supplied runtime session with a matching Rex index record resolves as ONE `{kind: "runtime",
 *    ..., rex}` entry (never duplicated into a second `{kind: "rex"}` entry); a ref naming its Rex
 *    `block_id` resolves back to that runtime session too;
 *  - `findSession` (stop, resume): more than one match across all runtimes is
 *    `loop-session-ambiguous`, none is `loop-session-not-found`;
 *  - with an empty Rex index no verb runs `rex`.
 */

import { RUNTIME } from "./claims";
import { type ClaudeJob, matchJobs, sessionAmbiguous, sessionNotFound, trimmed } from "./claude";
import { type Run, runtimeEnv } from "./deps";
import { listRexRecords, matchRexRecords, type RexBlockState, rexBlockState, type RexCoords, type RexRecord, rexStateWord } from "./rex";
import type { LoopRuntime, LoopRuntimeSession } from "./runtime";

/** A Rex terminal attached to a supplied runtime's session. */
export interface RexAttachment {
  readonly rec: RexRecord;
  readonly state: RexBlockState;
}

/** A session a ref named: a legacy Claude job, a Rex-hosted session, or a supplied runtime's session (optionally attached in Rex). */
export type LoopSession =
  | { readonly kind: "claude"; readonly job: ClaudeJob }
  | { readonly kind: "rex"; readonly rec: RexRecord; readonly state: RexBlockState }
  | { readonly kind: "runtime"; readonly runtime: string; readonly rt: LoopRuntime; readonly session: LoopRuntimeSession; readonly rex?: RexAttachment };

export const sessionIdOf = (s: LoopSession): string => (s.kind === "claude" ? s.job.id : s.kind === "rex" ? s.rec.id : s.session.id);
export const sessionNameOf = (s: LoopSession): string => (s.kind === "claude" ? trimmed(s.job.state.name) : s.kind === "rex" ? s.rec.name.trim() : s.session.name.trim());
export const sessionStateOf = (s: LoopSession): string =>
  s.kind === "claude" ? s.job.state.state || "unknown" : s.kind === "rex" ? rexStateWord(s.state) : s.session.state || "unknown";
export const isWorking = (s: LoopSession): boolean =>
  s.kind === "claude"
    ? s.job.state.state === "working"
    : s.kind === "rex"
      ? s.state.kind === "live" && s.state.program !== "done" && s.state.program !== "idle"
      : s.rt.working(s.session);
export const rexCoordsOf = (s: LoopSession): RexCoords | undefined => (s.kind === "rex" ? s.rec.rex : s.kind === "runtime" ? s.rex?.rec.rex : undefined);

/** Every session `ref` names: the Claude jobs' first matching tier, each runtime's matches, and Rex sessions (deduplicated with supplied runtimes). */
export async function matchSessions(run: Run, ref: string): Promise<ReadonlyArray<LoopSession>> {
  const out: LoopSession[] = matchJobs(run.home, ref, run.legacyPrefixes).map((job) => ({ kind: "claude", job }));
  const clean = ref.trim();
  if (clean === "") return out;
  const rexAll = listRexRecords(run.home);
  const seenRuntime = new Set<string>();
  for (const [runtime, rt] of run.runtimes) {
    for (const session of await rt.find(runtimeEnv(run), clean)) {
      const rec = rexAll.find((r) => r.id === session.id && r.runtime === runtime);
      const rex = rec === undefined ? undefined : { rec, state: await rexBlockState(run, rec.rex) };
      seenRuntime.add(`${runtime}:${session.id}`);
      out.push({ kind: "runtime", runtime, rt, session, ...(rex !== undefined ? { rex } : {}) });
    }
  }
  if (rexAll.length === 0) return out;
  for (const rec of matchRexRecords(run.home, clean, run.legacyPrefixes, rexAll)) {
    if (rec.runtime !== RUNTIME) {
      const key = `${rec.runtime}:${rec.id}`;
      if (seenRuntime.has(key)) continue;
      const rt = run.runtimes.find(([n]) => n === rec.runtime)?.[1];
      const state = await rexBlockState(run, rec.rex);
      if (rt !== undefined) {
        const found = (await rt.find(runtimeEnv(run), rec.id)).find((s) => s.id === rec.id);
        if (found !== undefined) {
          seenRuntime.add(key);
          out.push({ kind: "runtime", runtime: rec.runtime, rt, session: found, rex: { rec, state } });
          continue;
        }
      }
      out.push({ kind: "rex", rec, state });
      continue;
    }
    out.push({ kind: "rex", rec, state: await rexBlockState(run, rec.rex) });
  }
  return out;
}

/** No session matched `ref`. */
export const notFound = (run: Run, ref: string): never =>
  sessionNotFound(
    ref,
    run.home,
    run.runtimes.map(([n]) => n),
  );

/** The one session `ref` names; several is `loop-session-ambiguous`, none `loop-session-not-found`. */
export async function findSession(run: Run, ref: string): Promise<LoopSession> {
  const matches = await matchSessions(run, ref);
  if (matches.length > 1) sessionAmbiguous(ref, matches.map(sessionIdOf));
  return matches[0] ?? notFound(run, ref);
}
