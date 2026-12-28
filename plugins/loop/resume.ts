/**
 * resume.ts — `eris loop resume`: continue a loop session with a prompt, holding its claim again.
 *
 * Claim rules, for a session named `eris-loop-<slug>-<issue>` (or a build's legacy prefix):
 *  - the ledger's claim for the issue is bound to this very session → re-bind that claim id to the
 *    resumed session;
 *  - otherwise reserve a fresh claim before resuming and bind it after; another holder is
 *    `linear-issue-claimed` (exit 3) and nothing resumes; `--unclaimed`, or a slug the build marks
 *    claimless, skips the reserve;
 *  - a fresh reservation whose resume fails is released (`aborted`);
 *  - the continuation prompt carries the claim and hand-back lines, so the session's hand-back
 *    releases the claim it now holds.
 *
 * The session is a legacy Claude job, a Rex-hosted session, or a supplied runtime's (sessions.ts):
 *  - a live Rex-hosted session receives the continuation via `rex send` + `rex send-key enter`; an exited or
 *    closed Rex-hosted Claude session opens a new Rex window (`claude --resume <id> <prompt>`),
 *    rewrites its Rex index record, and re-binds the claim with the new coordinates;
 *  - a legacy Claude job or supplied runtime resumes through its own runtime (re-attaching in Rex
 *    if its Rex window exited);
 *  - `--all` resumes every failed loop session (legacy, Rex, supplied runtimes) whose issue is
 *    open; every issue is read before anything is resumed.
 */

import { randomBytes } from "node:crypto";
import { statSync } from "node:fs";
import type { GatesEndpoint } from "eris/gates-contract";
import { bindClaim, clearClaimRex, heldClaim, releaseClaim, reserveClaim, type RexCoords, RUNTIME } from "./claims";
import { claudeOnPath, listJobs, refuseWorking, resumeClaude, trimmed, wakeSettings } from "./claude";
import { childEnv, endpoint, type Run, runtimeEnv } from "./deps";
import { launchFailed, LoopFailure, unwrap, usage } from "./failure";
import { HAND_BACK_MAX, loopOf, normaliseResumePrompt } from "./names";
import { continuationPrompt } from "./prompt";
import {
  dropRexRecord,
  listRexRecords,
  openRexWindow,
  probeRex,
  resolveMultiplexer,
  REX_SESSION_DEFAULT,
  rexBlockState,
  rexClose,
  rexStateWord,
  rexSubmit,
  rexUnsetNames,
  writeRexRecord,
} from "./rex";
import { findSession, type LoopSession, sessionIdOf, sessionNameOf } from "./sessions";
import { sessionReceipt } from "./stop";
import { isClosed } from "./transitions";

export interface ResumeInput {
  readonly ref: string | undefined;
  readonly all: boolean;
  readonly prompt: string | undefined;
  readonly unclaimed: boolean;
}

interface Held {
  readonly issue: string;
  readonly claimId: string;
  readonly slug: string;
  /** Reserved by this resume (released if the resume fails), not re-bound from the ledger. */
  readonly fresh: boolean;
}

function unclaimedFix(e: unknown): never {
  if (e instanceof LoopFailure && e.failure.slug !== "linear-issue-claimed" && e.failure.slug !== "loop-claim-ledger-unwritable") {
    throw new LoopFailure({ ...e.failure, fix: `${e.failure.fix} Or re-run the resume with --unclaimed.` });
  }
  throw e;
}

const runtimeOf = (s: LoopSession): string => (s.kind === "claude" ? RUNTIME : s.kind === "rex" ? s.rec.runtime : s.runtime);

/** Existing `raw` directory, else `fallback`. */
function existingDir(raw: string | undefined, fallback: string): string {
  const clean = (raw ?? "").trim();
  if (clean === "") return fallback;
  try {
    return statSync(clean).isDirectory() ? clean : fallback;
  } catch {
    return fallback;
  }
}

/** The claim a resume of `s` holds: the ledger's when bound to this session, else a fresh reservation; none for a non-loop session, `--unclaimed` or a claimless slug. */
async function holdClaim(run: Run, ep: () => Promise<GatesEndpoint>, s: LoopSession, unclaimed: boolean): Promise<Held | null> {
  const l = loopOf(sessionNameOf(s), run.legacyPrefixes);
  if (l === null || unclaimed || (run.defaults.claimless ?? []).includes(l.slug)) return null;
  const held = heldClaim(run.ledger, l.issue);
  if (held !== null && held.record.session_id === sessionIdOf(s)) return { issue: l.issue, claimId: held.record.claim_id, slug: held.record.loop, fresh: false };
  const reserved = await reserveClaim(await ep(), { ledger: run.ledger, issue: l.issue, slug: l.slug, runtime: runtimeOf(s), now: run.now() }).catch(unclaimedFix);
  return { issue: l.issue, claimId: reserved.claimId, slug: l.slug, fresh: true };
}

/** The build's `launchEnv` names for a loop session's resume (none for a session no loop name matches). */
async function resumeEnv(run: Run, s: LoopSession): Promise<Readonly<Record<string, string>>> {
  const l = loopOf(sessionNameOf(s), run.legacyPrefixes);
  if (l === null || run.defaults.launchEnv === undefined) return {};
  const cwd = (s.kind === "claude" ? trimmed(s.job.state.cwd) : s.kind === "rex" ? s.rec.cwd.trim() : s.session.cwd?.trim()) || run.cwd;
  return unwrap(await run.defaults.launchEnv(run.ctx, { issue: l.issue, slug: l.slug, cwd, runtime: runtimeOf(s) }));
}

function refuseWorkingSession(s: LoopSession): void {
  if (s.kind === "claude") {
    if (s.job.state.state === "working") refuseWorking(s.job);
  } else if (s.kind === "runtime" && s.rt.working(s.session)) {
    usage(`${s.runtime} session ${s.session.id} (${s.session.name.trim() || "unnamed"}) is currently working; wait for it to finish`, "Re-run once the session is no longer working.");
  }
}

async function resumeOne(run: Run, ep: () => Promise<GatesEndpoint>, s: LoopSession, prompt: string, unclaimed: boolean): Promise<string> {
  const name = sessionNameOf(s) || sessionIdOf(s);
  refuseWorkingSession(s);
  const held = await holdClaim(run, ep, s, unclaimed);
  let session: string;
  let rex: RexCoords | undefined;
  try {
    const next = continuationPrompt(prompt, held, runtimeOf(s));
    if (s.kind === "rex") {
      if (s.state.kind === "live") {
        await rexSubmit(run, s.rec.rex, next);
        session = s.rec.id;
        rex = s.rec.rex;
      } else {
        if (s.rec.runtime !== RUNTIME) {
          launchFailed(`Rex session ${s.rec.id} belongs to runtime '${s.rec.runtime}' and its block is ${rexStateWord(s.state)}`);
        }
        const claude = claudeOnPath(run);
        const host = await resolveMultiplexer(run, "rex");
        const cwd = existingDir(s.rec.cwd, run.cwd);
        const env = await resumeEnv(run, s);
        const mergedEnv = { ...childEnv(run.env, run.scrub), ...env };
        const unset = rexUnsetNames(run.env, run.scrub, mergedEnv);
        const l = loopOf(s.rec.name, run.legacyPrefixes);
        const windowLabel = l !== null ? `${l.slug}-${l.issue}` : s.rec.name;
        const sessionLabel = s.rec.rex_session ?? REX_SESSION_DEFAULT;
        const coords = await openRexWindow(run, {
          host: host!,
          sessionLabel,
          windowLabel,
          cwd,
          argv: [claude, "--resume", s.rec.id, ...wakeSettings(), next],
          env: mergedEnv,
          unset,
          idempotencyKey: `eris-loop-resume:${s.rec.id}:${randomBytes(6).toString("hex")}`,
        });
        const createdAt = new Date(run.now()).toISOString().replace(/\.\d{3}Z$/, "+00:00");
        writeRexRecord(run, { ...s.rec, cwd, created_at: createdAt, rex: coords, rex_session: sessionLabel });
        if (s.state.kind === "exited") {
          try {
            await rexClose(run, s.rec.rex);
          } catch {
            // old exited block cleanup is best effort after the new window is live
          }
        }
        session = s.rec.id;
        rex = coords;
      }
    } else {
      const env = await resumeEnv(run, s);
      if (s.kind === "claude") {
        session = await resumeClaude(run, s.job, next, run.cwd, env);
      } else {
        session = await s.rt.resume(runtimeEnv(run, run.cwd, env), s.session, next);
        if (s.rex !== undefined) {
          if (s.rex.state.kind === "live" && session === s.session.id) {
            rex = s.rex.rec.rex;
          } else if (s.rt.defaultHeadless === true) {
            if (s.rex.state.kind === "exited") {
              try {
                await rexClose(run, s.rex.rec.rex);
              } catch {
                // old exited TUI block cleanup is best effort
              }
            }
            dropRexRecord(run.home, s.session.id);
            const l = loopOf(s.session.name, run.legacyPrefixes);
            if (l !== null) clearClaimRex(run.ledger, l.issue, s.session.id, run.warn);
          } else if (s.rt.attach !== undefined) {
            const probe = await probeRex(run);
            const cwd = existingDir(s.session.cwd ?? s.rex.rec.cwd, run.cwd);
            const attachArgv = probe.ok ? s.rt.attach(runtimeEnv(run, cwd, env), { id: session, cwd }) : null;
            if (probe.ok && attachArgv !== null) {
              const mergedEnv = { ...childEnv(run.env, run.scrub), ...env };
              const unset = rexUnsetNames(run.env, run.scrub, mergedEnv);
              const l = loopOf(s.session.name, run.legacyPrefixes);
              const windowLabel = l !== null ? `${l.slug}-${l.issue}` : s.session.name;
              const sessionLabel = s.rex.rec.rex_session ?? REX_SESSION_DEFAULT;
              try {
                const coords = await openRexWindow(run, {
                  host: probe.host,
                  sessionLabel,
                  windowLabel,
                  cwd,
                  argv: attachArgv,
                  env: mergedEnv,
                  unset,
                  idempotencyKey: `eris-loop-resume:${s.runtime}:${session}:${randomBytes(6).toString("hex")}`,
                });
                const createdAt = new Date(run.now()).toISOString().replace(/\.\d{3}Z$/, "+00:00");
                if (session !== s.session.id) dropRexRecord(run.home, s.session.id);
                writeRexRecord(run, { ...s.rex.rec, id: session, cwd, created_at: createdAt, rex: coords, rex_session: sessionLabel });
                rex = coords;
              } catch (attachErr) {
                const why = attachErr instanceof LoopFailure ? attachErr.failure.what : (attachErr as Error).message;
                run.warn(`eris loop: could not reopen Rex window for ${s.runtime} session ${session} (${why}); continuing headless`);
              }
            }
          }
        }
      }
    }
  } catch (e) {
    if (held?.fresh === true) {
      const why = e instanceof LoopFailure ? e.failure.what : String(e);
      await releaseClaim(await ep(), { ledger: run.ledger, issue: held.issue, claimId: held.claimId, outcome: "aborted", body: `eris loop: the resume failed: ${why}`.slice(0, HAND_BACK_MAX), warn: run.warn });
    }
    throw e;
  }
  if (held !== null) {
    await bindClaim(await ep(), {
      ledger: run.ledger,
      issue: held.issue,
      claimId: held.claimId,
      slug: held.slug,
      runtime: runtimeOf(s),
      session,
      ...(rex !== undefined ? { multiplexer: "rex" as const, rex } : {}),
      sleep: run.sleep,
      warn: run.warn,
    });
  }
  return sessionReceipt("resumed", session, name, run.legacyPrefixes);
}

/** Every failed loop session: the Claude jobs', failed Rex Claude sessions, then each supplied runtime's. */
async function failedSessions(run: Run): Promise<ReadonlyArray<LoopSession>> {
  const out: LoopSession[] = listJobs(run.home)
    .filter((j) => j.state.state === "failed")
    .map((job) => ({ kind: "claude", job }));
  for (const rec of listRexRecords(run.home)) {
    if (rec.runtime !== RUNTIME || loopOf(rec.name, run.legacyPrefixes) === null) continue;
    const state = await rexBlockState(run, rec.rex);
    const failed = (state.kind === "exited" && state.code !== 0) || (state.kind === "live" && state.program === "error");
    if (failed) out.push({ kind: "rex", rec, state });
  }
  for (const [runtime, rt] of run.runtimes) for (const session of await rt.failed(runtimeEnv(run))) out.push({ kind: "runtime", runtime, rt, session });
  return out.filter((s) => loopOf(sessionNameOf(s), run.legacyPrefixes) !== null);
}

/** Resume the session `ref` names, or every failed loop session on an open issue with `--all`; one receipt line each. */
export async function resumeLoop(run: Run, input: ResumeInput): Promise<ReadonlyArray<string>> {
  const ref = input.ref?.trim() ?? "";
  if (input.all && ref !== "") usage("pass either a session ref or --all, not both");
  if (!input.all && ref === "") usage("resume requires <session id|name|ISSUE> or --all");
  const prompt = normaliseResumePrompt(input.prompt);
  let cached: GatesEndpoint | undefined;
  const ep = async () => (cached ??= await endpoint(run));
  if (!input.all) return [await resumeOne(run, ep, await findSession(run, ref), prompt, input.unclaimed)];
  const open: LoopSession[] = [];
  for (const s of await failedSessions(run)) if (!(await isClosed(await ep(), loopOf(sessionNameOf(s), run.legacyPrefixes)!.issue, run.warn))) open.push(s);
  const lines: string[] = [];
  for (const s of open) lines.push(await resumeOne(run, ep, s, prompt, input.unclaimed));
  return lines;
}
