/**
 * reap.ts — `eris loop reap [--dry-run] [--worktrees-only] [--repo <abs>]...`: stop finished loop
 * sessions (legacy Claude jobs and Rex-hosted windows), release their claims and orphaned reservations,
 * then remove finished worktrees (reap-worktrees.ts). The last stdout line is the `reap:` summary.
 *
 * Invariants:
 *  - only a background loop session (`eris-loop-<slug>-<issue>`, or a build's legacy prefix) in
 *    `done` or `blocked` is stopped; for Rex sessions, only an exited/closed block or a live block
 *    reporting `done`/`idle` with no claim bound to it is closed and dropped; a working one is kept
 *    and its cwd protects its worktree, and a session that is not a loop's is never touched;
 *  - a tpm loop is done or idle whenever it waits for its next wake, so one that is still there is never
 *    stopped, its claim is never released and its cwd protects its worktree; only one that is gone (an
 *    exited or closed Rex block, a job no longer listed) is tidied like any other loop. The claim step
 *    knows it by the ledger's `loop`, which a renamed session keeps;
 *  - `--worktrees-only` stops, closes, drops, releases and prunes nothing but worktrees, and every loop
 *    session it leaves running, finished or not, protects its cwd;
 *  - a Claude loop in a live Rex block is also an interactive `claude agents` row: the Rex block decides;
 *  - a legacy session-bound claim is released only when `claude agents` was read and its session is
 *    done, blocked or absent; a Rex-hosted Claude claim (`record.rex` / `multiplexer: "rex"`) is
 *    released only when its Rex block is `exited` or `closed` (never on `live` or `unknown`);
 *    an unbound reservation is released once its ledger `claimed_at` is `ORPHAN_RESERVATION_MS` old;
 *  - every ledger directory is walked (the primary, then a build's legacy ones) and each file is its
 *    own record, so a stale legacy record beside a fresh primary one is reaped on its own merits;
 *  - a registered Linear Workbench session's checkout (its record's directory and the one the worker's
 *    `sessions checkout` names), a live interactive Claude session's cwd, an unarchived OpenCode
 *    session's directory (busy, suspended, or updated within `OPENCODE_SESSION_IDLE_MS`), and every
 *    still-held claim in the ledger (matching a worktree's relative path, branch or `<gitdir>/eris/<KEY>`)
 *    each protect their worktree like a working loop's, and expired Workbench records are pruned (workbench.ts);
 *  - a `--repo` that is not an absolute directory refuses (`loop-usage`) before any child runs;
 *  - `--dry-run` runs no stop, close, release, remove or prune: it prints and counts what it would do.
 */

import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import type { GatesEndpoint } from "eris/gates-contract";
import { heldClaim, readClaimIn, recordPath, releaseClaim, RUNTIME } from "./claims";
import { type AgentRow, claudeAgents, jobsDir, trimmed } from "./claude";
import { endpoint, type Run, runChild, which } from "./deps";
import { LoopFailure } from "./failure";
import { pruneWorkbenchSessions } from "../../src/cli/gateway";
import { checkCwd, loopOf, TPM_SLUG } from "./names";
import { workbenchCheckouts } from "./workbench";
import { busyProcessCwds, discoverRepoRoots, openCodeSessionCwds, realpathOr, reapWorktrees } from "./reap-worktrees";
import { dropRexRecord, listRexRecords, type RexBlockState, rexBlockState, rexClose, type RexRecord, rexStateWord } from "./rex";
import { COMMAND_BUDGET_MS, inFlightCalls } from "./status";

/** A reservation older than this whose launch never bound a session is orphaned. */
export const ORPHAN_RESERVATION_MS = 15 * 60 * 1000;
const REAPED_AGENT_STATES: ReadonlySet<string> = new Set(["done", "blocked"]);
/** What a finished loop's program reports in Rex. */
export const REAPED_REX_PROGRAMS: ReadonlySet<string> = new Set(["done", "idle"]);

/** What a reap may do: `dryRun` changes nothing, `worktreesOnly` leaves every session and claim alone. */
export interface ReapMode {
  readonly dryRun: boolean;
  readonly worktreesOnly: boolean;
}

interface SessionReap {
  stopped: number;
  failed: number;
  kept_working: number;
  stalled: number;
  readonly working_cwds: string[];
  rows: ReadonlyArray<AgentRow>;
  /** False when `claude agents --json` could not be read: no row then proves nothing. */
  listed: boolean;
  /** Observed Rex block state per indexed session id, reused by `reapClaims`. */
  readonly rexStates: Map<string, RexBlockState>;
}

/** The line for a tpm loop reap leaves waiting, and how to end it. */
const keptTpm = (what: string, name: string, state: string, issue: string): string => `kept ${what} (${name}, ${state}): a tpm loop waits between wakes; end it with 'eris loop stop ${issue}'`;

async function reapRexSessions(run: Run, records: ReadonlyArray<RexRecord>, mode: ReapMode, out: string[], n: SessionReap): Promise<void> {
  for (const rec of records) {
    const l = loopOf(rec.name, run.legacyPrefixes);
    if (l === null) continue;
    const state = await rexBlockState(run, rec.rex);
    n.rexStates.set(rec.id, state);
    if (state.kind === "unknown") {
      if (rec.cwd !== "") n.working_cwds.push(realpathOr(rec.cwd));
      continue;
    }
    const held = heldClaim(run.ledger, l.issue);
    const claimBound = held !== null && held.record.session_id === rec.id;
    const idle = state.kind === "live" && state.program !== null && REAPED_REX_PROGRAMS.has(state.program);
    const word = rexStateWord(state);
    if (state.kind === "live" && (!idle || claimBound || l.slug === TPM_SLUG || mode.worktreesOnly)) {
      n.kept_working += 1;
      if (rec.cwd !== "") n.working_cwds.push(realpathOr(rec.cwd));
      if (idle && l.slug === TPM_SLUG && !mode.worktreesOnly) out.push(keptTpm(`Rex session ${rec.id}`, rec.name, word, l.issue));
      continue;
    }
    if (mode.worktreesOnly) continue;
    if (mode.dryRun) {
      out.push(`dry-run: stop Rex session ${rec.id} (${rec.name}, ${word})`);
      n.stopped += 1;
      continue;
    }
    try {
      if (state.kind !== "closed") await rexClose(run, rec.rex);
      dropRexRecord(run.home, rec.id);
      out.push(`stopped Rex session ${rec.id} (${rec.name}, ${word})`);
      n.stopped += 1;
    } catch (e) {
      n.failed += 1;
      run.warn(`eris loop: could not stop Rex session ${rec.id}: ${(e instanceof LoopFailure ? e.failure.what : (e as Error).message).slice(0, 200)}`);
    }
  }
}

async function reapSessions(run: Run, rexRecords: ReadonlyArray<RexRecord>, mode: ReapMode, out: string[]): Promise<SessionReap> {
  const n: SessionReap = { stopped: 0, failed: 0, kept_working: 0, stalled: 0, working_cwds: [], rows: [], listed: false, rexStates: new Map() };
  const claude = which("claude", run.env);
  const agents = await claudeAgents(run);
  if (rexRecords.length > 0) await reapRexSessions(run, rexRecords, mode, out, n);
  if (agents.listed && claude !== null) {
    n.rows = agents.rows;
    n.listed = true;
    const budgetM = COMMAND_BUDGET_MS / 60_000;
    for (const row of agents.rows) {
      const [sid, name, state, kind, cwd] = [trimmed(row.id), trimmed(row.name), trimmed(row.state), trimmed(row.kind) || "background", trimmed(row.cwd)];
      if (kind === "interactive" && n.rexStates.get(trimmed(row.sessionId))?.kind === "live") continue;
      if (state === "working" || kind === "interactive") {
        n.kept_working += 1;
        if (cwd !== "") n.working_cwds.push(realpathOr(cwd));
        if (state === "working" && sid !== "") {
          const stalled = inFlightCalls(join(jobsDir(run.home), sid), run.now()).find((c) => c.stalled);
          if (stalled !== undefined) {
            n.stalled += 1;
            out.push(`stalled session ${sid} (${name || "(unnamed)"}): ${stalled.kind} running ${Math.floor(stalled.elapsedS / 60)}m (exceeds ${budgetM}m budget): ${stalled.label}`);
          }
        }
        continue;
      }
      const l = loopOf(name, run.legacyPrefixes);
      if (kind !== "background" || sid === "" || !REAPED_AGENT_STATES.has(state) || l === null) continue;
      if (l.slug === TPM_SLUG || mode.worktreesOnly) {
        n.kept_working += 1;
        if (cwd !== "") n.working_cwds.push(realpathOr(cwd));
        if (!mode.worktreesOnly) out.push(keptTpm(`session ${sid}`, name, state, l.issue));
        continue;
      }
      if (mode.dryRun) {
        out.push(`dry-run: stop session ${sid} (${name}, ${state})`);
        n.stopped += 1;
        continue;
      }
      const stop = await runChild(run, [claude, "stop", sid]);
      if (stop.kind === "exited" && stop.code === 0) {
        out.push(`stopped session ${sid} (${name}, ${state})`);
        n.stopped += 1;
      } else {
        n.failed += 1;
        run.warn(`eris loop: could not stop session ${sid}: ${(stop.kind === "exited" ? stop.stderr.trim() : stop.why).slice(0, 200)}`);
      }
    }
  }
  return n;
}

/** The `claude agents` row for a ledger session id: its id or its full `sessionId`. */
const agentRowFor = (session: string, rows: ReadonlyArray<AgentRow>): AgentRow | undefined => rows.find((row) => session === row.id || session === (row.sessionId ?? ""));

/** When the ledger says the claim was taken: its `claimed_at`, else the file's mtime. */
export function claimedAt(dir: string, issue: string, raw: string): number | null {
  const at = Date.parse(raw);
  if (!Number.isNaN(at)) return at;
  try {
    return statSync(recordPath(dir, issue)).mtimeMs;
  } catch {
    return null;
  }
}

/** Each ledger file, directory by directory (primary first), each its own record. */
export function ledgerFiles(run: Run): ReadonlyArray<{ readonly dir: string; readonly issue: string }> {
  return run.ledger.dirs.flatMap((dir) => {
    try {
      return readdirSync(dir)
        .filter((f) => f.endsWith(".json") && !f.startsWith("."))
        .sort()
        .map((f) => ({ dir, issue: f.slice(0, -".json".length) }));
    } catch {
      return [];
    }
  });
}

/** Every valid claimed issue (upper-case) currently held across the ledger directories. */
function allClaimedIssues(run: Run): ReadonlySet<string> {
  const issues = new Set<string>();
  for (const { dir, issue } of ledgerFiles(run)) {
    const record = readClaimIn(dir, issue);
    if (record !== null) issues.add(record.issue.toUpperCase());
  }
  return issues;
}

async function reapClaims(
  run: Run,
  sess: SessionReap,
  dryRun: boolean,
  out: string[],
): Promise<{ readonly released: number; readonly failed: number; readonly activeIssues: ReadonlySet<string> }> {
  let [released, failed] = [0, 0];
  const activeIssues = new Set<string>();
  let ep: GatesEndpoint | undefined;
  for (const { dir, issue } of ledgerFiles(run)) {
    const record = readClaimIn(dir, issue);
    if (record === null) continue;
    if (record.runtime !== RUNTIME) {
      activeIssues.add(record.issue.toUpperCase());
      continue;
    }
    let why: string;
    if (record.session_id === null || record.session_id === "") {
      const at = claimedAt(dir, issue, record.claimed_at);
      if (at === null || run.now() - at < ORPHAN_RESERVATION_MS) {
        activeIssues.add(record.issue.toUpperCase());
        continue;
      }
      why = "its launch never bound a session";
    } else if (record.rex !== undefined || record.multiplexer === "rex") {
      const state = sess.rexStates.get(record.session_id) ?? (record.rex !== undefined ? await rexBlockState(run, record.rex) : undefined);
      if (state === undefined || (state.kind !== "exited" && state.kind !== "closed")) {
        activeIssues.add(record.issue.toUpperCase());
        continue;
      }
      why = `its Rex session ${record.session_id} is ${rexStateWord(state)}`;
    } else {
      if (!sess.listed) {
        activeIssues.add(record.issue.toUpperCase());
        continue;
      }
      const row = agentRowFor(record.session_id, sess.rows);
      const state = trimmed(row?.state);
      if (row !== undefined && (!REAPED_AGENT_STATES.has(state) || record.loop === TPM_SLUG)) {
        activeIssues.add(record.issue.toUpperCase());
        continue;
      }
      why = `its session ${record.session_id} is ${state || "gone"}`;
    }
    const short = record.claim_id.slice(0, 8);
    if (dryRun) {
      out.push(`dry-run: release claim ${short} on ${issue} (${why})`);
      released += 1;
      continue;
    }
    ep ??= await endpoint(run);
    if (await releaseClaim(ep, { ledger: run.ledger, issue, claimId: record.claim_id, outcome: "aborted", body: `eris loop reap released this claim: ${why}.`, warn: run.warn })) {
      out.push(`released claim ${short} on ${issue} (${why})`);
      released += 1;
    } else {
      activeIssues.add(record.issue.toUpperCase());
      failed += 1;
    }
  }
  return { released, failed, activeIssues };
}

/** Reap sessions, claims and worktrees; the stdout lines, the `reap:` summary last. */
export async function reapLoops(run: Run, opts: ReapMode & { readonly repos: ReadonlyArray<string> }): Promise<ReadonlyArray<string>> {
  const repos = opts.repos.map((raw) => checkCwd(raw, run.home));
  const out: string[] = [];
  const rexRecords = listRexRecords(run.home);
  const sess = await reapSessions(run, rexRecords, opts, out);
  const claims = opts.worktreesOnly ? { released: 0, failed: 0, activeIssues: allClaimedIssues(run) } : await reapClaims(run, sess, opts.dryRun, out);
  const [claimsReleased, claimsFailed] = [claims.released, claims.failed];
  if (!opts.dryRun && !opts.worktreesOnly) pruneWorkbenchSessions(run.home, run.now());
  const workbench = await workbenchCheckouts(run);
  const opencode = openCodeSessionCwds(run);
  const roots = discoverRepoRoots(run, repos, sess.rows, [...rexRecords.map((r) => r.cwd), ...workbench]);
  const busy = await busyProcessCwds(run);
  const w = await reapWorktrees(run, {
    roots,
    busy,
    working: [...sess.working_cwds, ...workbench.map(realpathOr), ...opencode],
    claimedIssues: claims.activeIssues,
    dryRun: opts.dryRun,
    out,
  });
  out.push(
    `reap: sessions stopped=${sess.stopped} failed=${sess.failed} kept_working=${sess.kept_working}` +
      ` · worktrees removed=${w.removed} failed=${w.failed} pruned_missing=${w.pruned_missing} kept_dirty=${w.kept_dirty} kept_open_pr=${w.kept_open_pr}` +
      ` kept_busy=${w.kept_busy} kept_working_loop=${w.kept_working_loop} kept_unmerged=${w.kept_unmerged}` +
      ` · claims released=${claimsReleased} failed=${claimsFailed}${sess.stalled > 0 ? ` · stalled=${sess.stalled}` : ""}`,
  );
  return out;
}
