/**
 * remediate-run.ts — `eris gate remediate`'s planner and runner: read the active posture and the issue's
 * receipts, plan the next round over the pure state machine in `eris/gates-contract`, launch one bounded
 * loop session, and record the launch, or the hand-off once `max_rounds` is reached.
 *
 * Invariants:
 *  - The bound is enforced in `planRound`, before anything spawns.
 *  - The per-issue lock is held across plan, launch and record, so two concurrent calls launch one round.
 *  - A failed launch records nothing.
 *  - The loop launcher belongs to another plugin, so the build passes it in (plugins/index.ts).
 */

import { randomUUID } from "node:crypto";
import { closeSync, constants, fstatSync, linkSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { ErisError, fn } from "@sibylline-labs/hera/cli";
import {
  activePosture,
  decodeResult,
  fail,
  invalidDoctrine,
  readDoctrineFile,
  succeed,
  type DatedReport,
  effectiveAsk,
  effectiveRemediate,
  type Finding,
  GATE_MAX_ROUNDS_CAP,
  type GateActor,
  type GateEffectiveRemediate,
  handOffStands,
  latestReport,
  normActor,
  REMEDIATE_GATE,
  type RemediateTrigger,
  type RemediationState,
  type ReviewReportLike,
  ROUND_EVIDENCE,
  type Round,
  RoundRecord,
  stateOf,
} from "eris/gates-contract";
import { fromOutcome, type GitCtx, type VerbContext } from "../../src/cli/gateway";
import { GateFailure, invalidListingFailure } from "./failure";
import { type GateDeps, verbFor } from "./gate";
import { doorSignoffMandateCommands, proseCutoverState } from "./mandate";
import { raiseOnce } from "./notice";
import type { GateDefaults } from "./index";
import { listGateReceipts, recordGateReceipt } from "./sdk-helpers";
import type { LaunchRound } from "./subcommands";

const OPEN_SEVERITIES: ReadonlySet<string> = new Set(["blocking", "major"]);
export const CONTEXT_MAX_CHARS = 1024;
const HEX_SHA_RE = /^[0-9a-f]{7,64}$/;

/** The open findings a round fixes: `open` at `blocking` or `major`. */
export function openFindings(report: ReviewReportLike): Finding[] {
  return report.findings.filter((f) => f.status === "open" && OPEN_SEVERITIES.has(f.severity));
}

function humanCleared(state: RemediationState): boolean {
  return state.handOff?.cleared !== undefined;
}

function isFreshHeadSha(reportHead: string, launchHead: string): boolean {
  const r = reportHead.trim().toLowerCase();
  const l = launchHead.trim().toLowerCase();
  if (!HEX_SHA_RE.test(r) || !HEX_SHA_RE.test(l)) return false;
  return r !== l && !r.startsWith(l) && !l.startsWith(r);
}

function answered(r: Round): boolean {
  return r.launch === undefined || r.reports.some((d) => isFreshHeadSha(d.report.target.head_sha, r.launch!.record.head));
}

export type RoundPlan =
  | { readonly kind: "off"; readonly why: string }
  | { readonly kind: "nothing"; readonly why: string }
  | { readonly kind: "invalid"; readonly why: string }
  | { readonly kind: "pending"; readonly n: number; readonly max: number; readonly session: string }
  | { readonly kind: "handed-off"; readonly max: number; readonly comment: string }
  | { readonly kind: "exhausted"; readonly max: number; readonly report: DatedReport }
  | {
      readonly kind: "launch";
      readonly n: number;
      readonly max: number;
      readonly runtime: string;
      /** Set when an unset `runtime.default` fell back to `claude` because this build lacks that runtime. */
      readonly fallbackFrom?: string;
      readonly report: DatedReport;
      readonly findings: readonly Finding[];
    };

export interface PlanRoundOptions {
  /** Runtimes this build can launch; absent leaves `eff.runtime.default` unchanged. */
  readonly runtimes?: ReadonlyArray<string> | undefined;
  /** Whether the active posture explicitly set `remediate.runtime.default`. Defaults to true (fail closed). */
  readonly runtimeDefaultExplicit?: boolean | undefined;
}

function governingMax(effMax: number, state: RemediationState): number {
  if (!Number.isSafeInteger(effMax) || effMax < 1) return 0;
  let max = Math.min(effMax, GATE_MAX_ROUNDS_CAP);
  for (const r of state.rounds.slice(1)) {
    const m = r.launch?.record.max_rounds;
    if (m !== undefined && Number.isSafeInteger(m) && m >= 1 && m <= GATE_MAX_ROUNDS_CAP && m < max) max = m;
  }
  return max;
}

/** What `gate remediate` does next (pure): the bound is enforced here, before anything spawns. */
export function planRound(
  eff: GateEffectiveRemediate | undefined,
  state: RemediationState,
  trigger: RemediateTrigger,
  options?: PlanRoundOptions,
): RoundPlan {
  if (eff === undefined) return { kind: "off", why: "the active posture has no remediate block" };
  if (!eff.on.includes(trigger)) return { kind: "off", why: `the active posture's remediate.on is ${eff.on.join(",")}, not ${trigger}` };
  const max = governingMax(eff.max_rounds, state);
  if (max < 1) return { kind: "invalid", why: `policy remediate.max_rounds is invalid (${String(eff.max_rounds)})` };
  if (handOffStands(state)) return { kind: "handed-off", max, comment: state.handOff!.comment };
  if ((state.invalidTimestamps?.length ?? 0) > 0) {
    return { kind: "invalid", why: `receipt comment(s) have an unparseable created_at timestamp: ${state.invalidTimestamps!.join(", ")}` };
  }
  if ((state.invalidRounds?.length ?? 0) > 0) {
    return { kind: "invalid", why: `receipt comment(s) have an invalid remediate record: ${state.invalidRounds!.join(", ")}` };
  }
  for (const r of state.rounds.slice(1)) {
    const rec = r.launch?.record;
    if (rec === undefined) continue;
    if (!Number.isSafeInteger(rec.round) || rec.round < 1 || !Number.isSafeInteger(rec.max_rounds) || rec.max_rounds < 1 || rec.max_rounds > GATE_MAX_ROUNDS_CAP) {
      return { kind: "invalid", why: `round ${r.n} has invalid round/max_rounds bounds` };
    }
    if (rec.round > max) {
      return { kind: "invalid", why: `round ${r.n} declared round ${rec.round} exceeding max_rounds (${max})` };
    }
  }
  if (humanCleared(state)) return { kind: "off", why: `a human signed off the remediation hand-off (${state.handOff!.cleared})` };
  const launched = state.rounds.length - 1;
  const last = state.rounds[launched]!;
  if (!answered(last)) return { kind: "pending", n: launched, max, session: last.launch!.record.session };
  const report = latestReport(state);
  if (report === undefined) return { kind: "nothing", why: "no review-report@1 on the issue names the findings to fix" };
  if (!HEX_SHA_RE.test(report.report.target.head_sha.trim().toLowerCase())) {
    return { kind: "invalid", why: `latest review report (${report.comment}) has an invalid target.head_sha` };
  }
  const findings = openFindings(report.report);
  if (findings.length === 0) return { kind: "nothing", why: `the latest review report (${report.comment}) has no open blocking or major finding` };
  const n = launched + 1;
  if (n > max) return { kind: "exhausted", max, report };
  const chosen = n === 1 ? eff.runtime.default : eff.runtime.escalate;
  const fallback =
    n === 1 &&
    options?.runtimeDefaultExplicit === false &&
    options.runtimes !== undefined &&
    !options.runtimes.includes(chosen.split("/")[0]!) &&
    options.runtimes.includes("claude");
  return {
    kind: "launch",
    n,
    max,
    runtime: fallback ? "claude" : chosen,
    ...(fallback ? { fallbackFrom: chosen } : {}),
    report,
    findings,
  };
}

/** At most `MAX_EXCLUDED` actors in the brief, so the findings always fit; the full list is in the report receipts. */
export const MAX_EXCLUDED = 6;

function excludedList(actors: readonly string[]): string {
  const shown = actors.slice(0, MAX_EXCLUDED).join(", ");
  return actors.length > MAX_EXCLUDED ? `${shown} +${actors.length - MAX_EXCLUDED} more` : shown;
}

/** The one-line brief (≤1024 chars): finding ids and locations only, never the reviewer's prose. */
export function briefLine(input: {
  readonly issue: string;
  readonly n: number;
  readonly max: number;
  readonly scope: string;
  readonly head: string;
  readonly report: string;
  readonly findings: readonly Finding[];
  readonly excluded: readonly string[];
}): string {
  const head =
    `Remediation round ${input.n}/${input.max} for ${input.issue} (doctrine remediate, scope ${input.scope}): ` +
    `fix only these open review findings on head ${input.head.slice(0, 12)}, push, then have a fresh reviewer ` +
    `(not you${input.excluded.length > 0 ? `, not ${excludedList(input.excluded)}` : ""}) record a review-report@1 on the new head. ` +
    `Full report: receipt comment ${input.report}. Findings:`;
  const one = (t: string) => t.replace(/\s+/g, " ").trim();
  const items = input.findings.map((f) => ` ${one(f.id)} ${one(f.severity)} ${one(f.class)} ${one(f.file)}:${f.line};`);
  let line = head.replace(/\s+/g, " ");
  for (const [i, item] of items.entries()) {
    const rest = items.length - i - 1;
    const tail = rest > 0 ? ` +${rest} more` : "";
    if ((line + item + tail).length > CONTEXT_MAX_CHARS) {
      const more = ` +${items.length - i} more`;
      return (line + more).slice(0, CONTEXT_MAX_CHARS);
    }
    line += item;
  }
  return line.replace(/\s+/g, " ").slice(0, CONTEXT_MAX_CHARS);
}

export interface RemediateInput {
  readonly issue: string;
  readonly trigger: RemediateTrigger;
  /** The doctrine file; absent when none is named or pulled (no doctrine: remediation is off). */
  readonly doctrine?: string | undefined;
  readonly cwd: string;
  readonly git: GitCtx;
  readonly home: string;
  readonly actor: string;
  readonly actorInfo?: GateActor | undefined;
  readonly now: Date;
  readonly ctx: VerbContext;
  readonly gateDefaults: GateDefaults;
  readonly gateDeps?: GateDeps | undefined;
  /** Launches the round's session. */
  readonly launch: LaunchRound;
  /** Runtimes this build can launch; absent leaves `remediate.runtime.default` unchanged. */
  readonly runtimes?: ReadonlyArray<string> | undefined;
  /** Retry backoff schedule (ms) when releasing the issue lock contends with `reclaimLock` (default `LOCK_RELEASE_DELAYS_MS`). */
  readonly lockReleaseDelaysMs?: ReadonlyArray<number> | undefined;
}

export type RemediateOutcome =
  | { readonly kind: "off" | "nothing"; readonly why: string }
  | { readonly kind: "pending"; readonly n: number; readonly max: number; readonly session: string }
  | {
      readonly kind: "launched";
      readonly n: number;
      readonly max: number;
      readonly session: string;
      readonly comment: string;
      readonly runtime: string;
      /** Set when an unset `runtime.default` fell back to `claude` because this build lacks that runtime. */
      readonly fallbackFrom?: string;
    }
  | { readonly kind: "hand-off"; readonly max: number; readonly comment: string; readonly recorded: boolean; readonly mandateRequired?: boolean | undefined };

function fromGateFailure(e: unknown): ErisError {
  if (e instanceof ErisError) return e;
  if (e instanceof GateFailure) {
    const f = e.failure;
    return f.exit === 2
      ? ErisError.usage(f.slug, { what: f.what, fix: f.fix, docs: f.docs })
      : ErisError.precondition(f.slug, { what: f.what, fix: f.fix, docs: f.docs });
  }
  return ErisError.precondition("gate-remediate-launch-failed", {
    what: e instanceof Error ? e.message : String(e),
    fix: "Fix what the failure names, then run 'eris gate remediate' again.",
    docs: "docs/ERRORS.md#gate-remediate-launch-failed",
  });
}

/** A launch refusal as its slug and text; the loop plugin's failure class is not this plugin's to import. */
function failureText(e: unknown): string {
  const f = typeof e === "object" && e !== null && "failure" in e ? (e as { failure: { slug?: unknown; what?: unknown } }).failure : undefined;
  return f !== undefined && typeof f.slug === "string" ? `${f.slug}: ${String(f.what)}` : e instanceof Error ? e.message : String(e);
}

function launchFailed(what: string): ErisError {
  return ErisError.precondition("gate-remediate-launch-failed", {
    what,
    fix: "Fix what the launch failure names, then run 'eris gate remediate' again; nothing was recorded.",
    docs: "docs/ERRORS.md#gate-remediate-launch-failed",
  });
}

const gitDir = fn("Remediate.gitDir")(function* (git: GitCtx, cwd: string) {
  const res = yield* Effect.promise(() => git.runner.run(["git", "rev-parse", "--absolute-git-dir"], { timeoutMs: 30_000, cwd, env: { ...git.env } }));
  if (res.kind !== "ok") {
    return yield* ErisError.precondition("gate-remediate-launch-failed", {
      what: `${cwd}: not inside a git checkout`,
      fix: "Run 'eris gate remediate' from the issue's worktree (or pass --cwd <repo root>).",
      docs: "docs/ERRORS.md#gate-remediate-launch-failed",
    });
  }
  return res.stdout.toString("utf8").trim();
});

const repoRoot = fn("Remediate.repoRoot")(function* (git: GitCtx, cwd: string) {
  const res = yield* Effect.promise(() => git.runner.run(["git", "rev-parse", "--show-toplevel"], { timeoutMs: 30_000, cwd, env: { ...git.env } }));
  return res.kind === "ok" ? res.stdout.toString("utf8").trim() : cwd;
});

function reportLines(state: RemediationState): string[] {
  return state.rounds.flatMap((r) =>
    r.reports.map((d) => {
      const open = openFindings(d.report).map((f) => f.id);
      return `round ${r.n}: report ${d.comment} · head ${d.report.target.head_sha.slice(0, 12)} · reviewer ${d.report.reviewer.actor} · author ${d.report.author.actor} · open ${open.join(",") || "none"}`;
    }),
  );
}

interface HandOff {
  readonly comment: string;
  readonly max: number;
  readonly lines: ReadonlyArray<string>;
  readonly signoffPrompt: string;
  readonly link?: string | undefined;
  readonly paused: boolean;
}

/** The blocking ask of a hand-off, once per hand-off receipt. The receipt holds the gate either way, so a failure only warns. */
const askHandOff = (input: RemediateInput, h: HandOff) =>
  Effect.promise(async () => {
    const title = `Remediation hand-off on ${input.issue} (receipt ${h.comment})`;
    let why: string | null;
    try {
      const v = await verbFor(input.ctx, input.gateDefaults, { home: input.home, cwd: input.cwd, ...input.gateDeps }, input.issue);
      const failed = await raiseOnce(
        { ep: await v.endpoint(), raise: input.gateDefaults.raiseAsk, paused: h.paused },
        {
          issue: input.issue,
          question:
            `${title}: max_rounds ${h.max} reached with open findings. Sign off? ${h.signoffPrompt}\n` +
            // Newest first: a cut question loses the oldest round.
            [...h.lines].reverse().join("\n"),
          blocking: true,
          door: "one-way",
          options: [
            { id: "sign-off", label: "Sign off the hand-off" },
            { id: "keep-blocked", label: "Leave it blocked" },
          ],
          links: h.link === undefined ? [] : [h.link],
          actor: input.actor,
          actorInfo: input.actorInfo,
        },
        (question) => question.startsWith(title),
      );
      why = failed?.slug ?? null;
    } catch (e) {
      why = e instanceof GateFailure ? e.failure.slug : e instanceof Error ? e.name : "unknown";
    }
    if (why !== null) input.ctx.stderr.write(`WARN the hand-off ask was not raised (${why}); re-run 'eris gate remediate' to raise it\n`);
  });

/** A lock older than this is a dead caller's: taken over, never waited on. */
export const LOCK_STALE_MS = 10 * 60_000;
/** Short staleness bound on the synchronous reclaim lock so a SIGKILL mid-reclaim cannot deadlock an issue. */
const RECLAIM_STALE_MS = 30_000;
/** Bounded exponential backoff (ms) when releasing the issue lock contends with `reclaimLock` (~2.6 s across 11 attempts). */
export const LOCK_RELEASE_DELAYS_MS: ReadonlyArray<number> = [10, 20, 40, 80, 160, 320, 500, 500, 500, 500];

const raced = (issue: string) =>
  ErisError.precondition("gate-remediate-raced", {
    what: `${issue}: another 'eris gate remediate' holds this issue's lock; nothing was launched`,
    fix: "Run 'eris gate remediate' again once it finishes: it then reports the open round as pending.",
    docs: "docs/ERRORS.md#gate-remediate-raced",
  });

const PendingLaunching = Schema.Struct({
  status: Schema.Literal("launching"),
  commentId: Schema.String.check(Schema.isPattern(/\S/)),
  issue: Schema.String.check(Schema.isPattern(/\S/)),
  artifact: Schema.String.check(Schema.isPattern(/\S/)),
  round: Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(1)),
  max_rounds: Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(1), Schema.isLessThanOrEqualTo(GATE_MAX_ROUNDS_CAP)),
  loop: Schema.String.check(Schema.isPattern(/\S/)),
  runtime: Schema.String.check(Schema.isPattern(/\S/)),
  head: Schema.String.check(Schema.isPattern(/^[0-9a-f]{7,64}$/i)),
  findings: Schema.Array(Schema.String.check(Schema.isPattern(/\S/))),
  report: Schema.String.check(Schema.isPattern(/\S/)),
  startedAt: Schema.String.check(Schema.isPattern(/\S/)),
  fallbackFrom: Schema.optionalKey(Schema.String),
});
const PendingLaunched = Schema.Struct({
  status: Schema.optionalKey(Schema.Literal("launched")),
  commentId: Schema.String.check(Schema.isPattern(/\S/)),
  issue: Schema.String.check(Schema.isPattern(/\S/)),
  artifact: Schema.String.check(Schema.isPattern(/\S/)),
  record: RoundRecord,
  fallbackFrom: Schema.optionalKey(Schema.String),
});
const PendingJournal = Schema.Union([PendingLaunching, PendingLaunched]);
type PendingJournal = typeof PendingJournal.Type;

function sanitizeLockSlug(issue: string): string | null {
  const slug = issue.replace(/[^A-Za-z0-9._-]/g, "_");
  return slug === "" || slug === "." || slug === ".." ? null : slug;
}

function errCode(e: unknown): string | undefined {
  return typeof e === "object" && e !== null && "code" in e && typeof (e as { code: unknown }).code === "string"
    ? (e as { code: string }).code
    : undefined;
}

/** Verify via one O_NOFOLLOW file descriptor that `path` is a regular file with exact inode and owner token. */
function ownsRegularLockFile(path: string, expectedIno: number | bigint | undefined, expectedOwner: string): boolean {
  if (expectedIno === undefined) return false;
  let fd: number | undefined;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    const st = fstatSync(fd);
    if (!st.isFile() || st.ino !== expectedIno) return false;
    return readFileSync(fd, "utf8").trim() === expectedOwner;
  } catch {
    return false;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

function tryEvictStaleReclaim(
  reclaimLock: string,
  reclaimTmp: string,
  reclaimIno: number | bigint,
  reclaimOwner: string,
  staleIno: number | bigint,
): { readonly acquired: boolean; readonly tmpConsumed: boolean } {
  const evictLock = `${reclaimLock}.evict.${staleIno}.lock`;
  const evictOwner = randomUUID();
  let evictIno: number | bigint | undefined;
  const openExclusive = (path: string, ownerToken: string): number | bigint | undefined => {
    let efd: number | undefined;
    try {
      efd = openSync(path, "wx", 0o600);
      writeFileSync(efd, `${ownerToken}\n`, "utf8");
      return fstatSync(efd).ino;
    } catch (e) {
      if (errCode(e) === "EEXIST") return undefined;
      throw e;
    } finally {
      if (efd !== undefined) closeSync(efd);
    }
  };
  evictIno = openExclusive(evictLock, evictOwner);
  if (evictIno === undefined) {
    let est: ReturnType<typeof lstatSync> | undefined;
    try {
      est = lstatSync(evictLock);
    } catch (e) {
      if (errCode(e) === "ENOENT") evictIno = openExclusive(evictLock, evictOwner);
      else throw e;
    }
    if (evictIno === undefined && est !== undefined) {
      if (!est.isFile()) throw new Error(`${evictLock}: eviction lock is not a regular file`);
      if (Date.now() - Number(est.mtimeMs) >= RECLAIM_STALE_MS) {
        // Serialize stale eviction-sentinel cleanup via a strict O_CREAT|O_EXCL meta sentinel keyed by est.ino (never unlinked by a non-owner).
        const metaLock = `${reclaimLock}.evict.${est.ino}.meta.lock`;
        const metaOwner = randomUUID();
        const metaIno = openExclusive(metaLock, metaOwner);
        if (metaIno !== undefined) {
          try {
            let est2: ReturnType<typeof lstatSync> | undefined;
            try {
              est2 = lstatSync(evictLock);
            } catch (e) {
              if (errCode(e) !== "ENOENT") throw e;
            }
            if (est2 !== undefined && est2.isFile() && est2.ino === est.ino && Date.now() - Number(est2.mtimeMs) >= RECLAIM_STALE_MS) {
              rmSync(evictLock, { force: true });
            }
            evictIno = openExclusive(evictLock, evictOwner);
          } finally {
            if (ownsRegularLockFile(metaLock, metaIno, metaOwner)) {
              try {
                rmSync(metaLock, { force: true });
              } catch {
                // Best-effort verified cleanup of the meta eviction sentinel.
              }
            }
          }
        }
      }
    }
  }
  if (evictIno === undefined) return { acquired: false, tmpConsumed: false };
  try {
    let st2: ReturnType<typeof lstatSync>;
    try {
      st2 = lstatSync(reclaimLock);
    } catch (e) {
      if (errCode(e) === "ENOENT") {
        try {
          linkSync(reclaimTmp, reclaimLock);
          return { acquired: true, tmpConsumed: false };
        } catch (le) {
          if (errCode(le) === "EEXIST") return { acquired: false, tmpConsumed: false };
          throw le;
        }
      }
      throw e;
    }
    if (!st2.isFile()) throw new Error(`${reclaimLock}: reclaim lock is not a regular file`);
    if (st2.ino !== staleIno || Date.now() - Number(st2.mtimeMs) < RECLAIM_STALE_MS) {
      return { acquired: false, tmpConsumed: false };
    }
    renameSync(reclaimTmp, reclaimLock);
    return { acquired: ownsRegularLockFile(reclaimLock, reclaimIno, reclaimOwner), tmpConsumed: true };
  } finally {
    if (ownsRegularLockFile(evictLock, evictIno, evictOwner)) {
      try {
        rmSync(evictLock, { force: true });
      } catch {
        // Best-effort verified cleanup of the eviction sentinel.
      }
    }
  }
}

function withReclaimLock<T>(reclaimLock: string, action: () => T): { readonly acquired: true; readonly value: T } | { readonly acquired: false } {
  const reclaimOwner = randomUUID();
  const reclaimTmp = `${reclaimLock}.${reclaimOwner}.tmp`;
  let reclaimIno: number | undefined;
  let tmpConsumed = false;
  let fd: number | undefined;
  try {
    fd = openSync(reclaimTmp, "wx", 0o600);
    writeFileSync(fd, `${reclaimOwner}\n`, "utf8");
    reclaimIno = fstatSync(fd).ino;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
  const tryReclaimLink = (): boolean => {
    try {
      linkSync(reclaimTmp, reclaimLock);
      return true;
    } catch (e) {
      if (errCode(e) === "EEXIST") return false;
      throw e;
    }
  };
  let acquired = false;
  try {
    if (tryReclaimLink()) {
      acquired = true;
    } else {
      let st: ReturnType<typeof lstatSync> | undefined;
      try {
        st = lstatSync(reclaimLock);
      } catch (e) {
        if (errCode(e) === "ENOENT") {
          acquired = tryReclaimLink();
        } else {
          throw e;
        }
      }
      if (!acquired && st !== undefined) {
        if (!st.isFile()) throw new Error(`${reclaimLock}: reclaim lock is not a regular file`);
        if (Date.now() - Number(st.mtimeMs) >= RECLAIM_STALE_MS && reclaimIno !== undefined) {
          const evicted = tryEvictStaleReclaim(reclaimLock, reclaimTmp, reclaimIno, reclaimOwner, st.ino);
          tmpConsumed = evicted.tmpConsumed;
          acquired = evicted.acquired;
        }
      }
    }
  } finally {
    if (!tmpConsumed) rmSync(reclaimTmp, { force: true });
  }
  if (!acquired) return { acquired: false };
  try {
    return { acquired: true, value: action() };
  } finally {
    if (ownsRegularLockFile(reclaimLock, reclaimIno, reclaimOwner)) {
      try {
        rmSync(reclaimLock, { force: true });
      } catch {
        // Best-effort verified cleanup of the reclaim lock.
      }
    }
  }
}

function writeAtomicText(path: string, text: string): void {
  let existing: ReturnType<typeof lstatSync> | undefined;
  try {
    existing = lstatSync(path);
  } catch (e) {
    if (errCode(e) !== "ENOENT") throw e;
  }
  if (existing !== undefined && !existing.isFile()) {
    throw new Error(`${path}: target artifact path is not a regular file`);
  }
  const tmp = `${path}.${randomUUID()}.tmp`;
  let fd: number | undefined;
  try {
    fd = openSync(tmp, "wx", 0o600);
    writeFileSync(fd, text, "utf8");
    closeSync(fd);
    fd = undefined;
    renameSync(tmp, path);
  } catch (e) {
    if (fd !== undefined) closeSync(fd);
    rmSync(tmp, { force: true });
    throw e;
  }
}

function writeAtomicJson(path: string, payload: unknown): void {
  writeAtomicText(path, JSON.stringify(payload));
}

const withIssueLock = <A, E, R>(
  git: GitCtx,
  cwd: string,
  issue: string,
  body: (commonDir: string, lockSlug: string) => Effect.Effect<A, E, R>,
  releaseOpts?: { readonly delaysMs?: ReadonlyArray<number> | undefined; readonly warn?: ((line: string) => void) | undefined },
) =>
  fn("Remediate.lock")(function* () {
    const lockSlug = sanitizeLockSlug(issue);
    if (lockSlug === null) {
      return yield* launchFailed(`${issue}: invalid issue key for remediation lock`);
    }
    const res = yield* Effect.promise(() =>
      git.runner.run(["git", "rev-parse", "--path-format=absolute", "--git-common-dir"], { timeoutMs: 30_000, cwd, env: { ...git.env } }),
    );
    const commonDir = res.kind === "ok" ? res.stdout.toString("utf8").trim() : "";
    if (res.kind !== "ok" || commonDir === "") {
      return yield* launchFailed(`${cwd}: cannot resolve git common dir to lock ${issue}`);
    }
    const dir = join(commonDir, "eris");
    const lock = join(dir, `remediate-${lockSlug}.lock`);
    const reclaimLock = join(dir, `.remediate-${lockSlug}.reclaim.lock`);
    const owner = randomUUID();
    const tmp = join(dir, `.remediate-${lockSlug}.${owner}.tmp`);
    let myIno: number | undefined;
    let tmpConsumed = false;
    const tryLink = (): "acquired" | "exists" => {
      try {
        linkSync(tmp, lock);
        return "acquired";
      } catch (e) {
        if (errCode(e) === "EEXIST") return "exists";
        throw e;
      }
    };
    const acquired = yield* Effect.try({
      try: () => {
        mkdirSync(dir, { recursive: true });
        let fd: number | undefined;
        try {
          fd = openSync(tmp, "wx", 0o600);
          writeFileSync(fd, `${owner}\n`, "utf8");
          myIno = fstatSync(fd).ino;
        } finally {
          if (fd !== undefined) closeSync(fd);
        }
        try {
          if (tryLink() === "acquired") return "acquired" as const;
          let st: ReturnType<typeof lstatSync> | undefined;
          try {
            st = lstatSync(lock);
          } catch (e) {
            if (errCode(e) === "ENOENT") {
              return tryLink() === "acquired" ? ("acquired" as const) : ("raced" as const);
            }
            throw e;
          }
          if (!st.isFile()) return "non-file" as const;
          if (Date.now() - st.mtimeMs < LOCK_STALE_MS) return "raced" as const;
          const taken = withReclaimLock(reclaimLock, () => {
            let st2: ReturnType<typeof lstatSync> | undefined;
            try {
              st2 = lstatSync(lock);
            } catch (e) {
              if (errCode(e) === "ENOENT") {
                return tryLink() === "acquired" ? ("acquired" as const) : ("raced" as const);
              }
              throw e;
            }
            if (!st2.isFile()) return "non-file" as const;
            if (Date.now() - st2.mtimeMs < LOCK_STALE_MS) return "raced" as const;
            renameSync(tmp, lock);
            tmpConsumed = true;
            return ownsRegularLockFile(lock, myIno, owner) ? ("acquired" as const) : ("raced" as const);
          });
          return taken.acquired ? taken.value : ("raced" as const);
        } finally {
          if (!tmpConsumed) rmSync(tmp, { force: true });
        }
      },
      catch: (e) => launchFailed(`${lock}: failed to acquire remediation lock (${e instanceof Error ? e.message : String(e)})`),
    });
    if (acquired === "raced") return yield* raced(issue);
    if (acquired === "non-file") return yield* launchFailed(`${lock}: remediation lock path is not a regular file`);
    const releaseDelays = releaseOpts?.delaysMs ?? LOCK_RELEASE_DELAYS_MS;
    return yield* Effect.ensuring(
      body(commonDir, lockSlug),
      Effect.gen(function* () {
        for (let attempt = 0; attempt <= releaseDelays.length; attempt++) {
          if (!ownsRegularLockFile(lock, myIno, owner)) return;
          let done = false;
          try {
            const released = withReclaimLock(reclaimLock, () => {
              if (!ownsRegularLockFile(lock, myIno, owner)) return;
              rmSync(lock, { force: true });
            });
            done = released.acquired;
          } catch {
            // Best-effort cleanup never masks body's result; owner check ensures another caller's lock is never unlinked.
            done = true;
          }
          if (done) return;
          const delay = releaseDelays[attempt];
          if (delay !== undefined && Number.isFinite(delay) && delay > 0) yield* Effect.sleep(`${delay} millis`);
        }
        releaseOpts?.warn?.(
          `WARN ${issue}: failed to release remediation lock ${lock} after ${releaseDelays.length + 1} attempts (reclaim lock contended); it will expire after ${Math.round(LOCK_STALE_MS / 60_000)}m`,
        );
      }),
    );
  })();

/** Runs one remediation step for `input.issue`, holding the per-issue clone lock across plan, launch, and record. */
export const remediateGate = (input: RemediateInput) =>
  withIssueLock(
    input.git,
    input.cwd,
    input.issue,
    (commonDir, lockSlug) => remediateStep(input, commonDir, lockSlug),
    {
      delaysMs: input.lockReleaseDelaysMs,
      warn: (line) => void input.ctx.stderr.write(`${line}\n`),
    },
  );

const remediateStep = fn("Remediate.run")(function* (input: RemediateInput, commonDir: string, lockSlug: string) {
  const file = input.doctrine;
  const read = file === undefined ? null : yield* fromOutcome(readDoctrineFile(file));
  const invalid = read === null || file === undefined ? null : invalidDoctrine(file, read);
  const posture = activePosture(yield* fromOutcome(invalid === null ? succeed(read) : fail(invalid)));
  const eff = effectiveRemediate(posture?.policy);
  const asksPaused = effectiveAsk(posture?.policy).mode === "paused";
  const gateDeps: GateDeps = { home: input.home, cwd: input.cwd, now: () => input.now, ...input.gateDeps };
  const listing = yield* Effect.tryPromise({
    try: () => listGateReceipts(input.ctx, input.gateDefaults, input.issue, gateDeps),
    catch: fromGateFailure,
  });
  const invalidListing = invalidListingFailure(input.issue, listing.invalid, "plan remediation fail-open", "running 'eris gate remediate'");
  if (invalidListing !== null) {
    return yield* ErisError.precondition("gate-contract-mismatch", {
      what: invalidListing.what,
      fix: invalidListing.fix,
      docs: invalidListing.docs,
    });
  }
  const state = stateOf(input.issue, listing.receipts, {
    proseCutoverAt: listing.proseCutoverAt,
    requireMandate: listing.mandateActive === true,
  });
  const pendingPath = join(commonDir, "eris", `remediate-${lockSlug}.pending.json`);
  const pendingRead = yield* Effect.try({
    try: (): { readonly kind: "none" } | { readonly kind: "ok"; readonly value: PendingJournal } | { readonly kind: "corrupt"; readonly why: string } => {
      let st: ReturnType<typeof lstatSync>;
      try {
        st = lstatSync(pendingPath);
      } catch (e) {
        if (errCode(e) === "ENOENT") return { kind: "none" };
        throw e;
      }
      if (!st.isFile()) return { kind: "corrupt", why: `${pendingPath} is not a regular file` };
      let parsed: unknown;
      try {
        parsed = JSON.parse(readFileSync(pendingPath, "utf8"));
      } catch (e) {
        return { kind: "corrupt", why: `${pendingPath} is not valid JSON (${e instanceof Error ? e.message : String(e)})` };
      }
      const decoded = decodeResult(PendingJournal, parsed);
      if (decoded._tag !== "Success" || decoded.success.issue !== input.issue) {
        return { kind: "corrupt", why: `${pendingPath} does not match a valid pending remediation launch for ${input.issue}` };
      }
      return { kind: "ok", value: decoded.success };
    },
    catch: (e) =>
      ErisError.precondition("gate-contract-mismatch", {
        what: `${input.issue}: cannot read pending remediation journal (${e instanceof Error ? e.message : String(e)})`,
        fix: `Inspect or remove ${pendingPath} after checking the issue's remediation receipts.`,
        docs: "docs/ERRORS.md#gate-contract-mismatch",
      }),
  });
  if (pendingRead.kind === "corrupt") {
    return yield* ErisError.precondition("gate-contract-mismatch", {
      what: `${input.issue}: ${pendingRead.why}`,
      fix: `Inspect or remove ${pendingPath} after checking the issue's remediation receipts.`,
      docs: "docs/ERRORS.md#gate-contract-mismatch",
    });
  }
  if (pendingRead.kind === "ok") {
    if ((state.invalidTimestamps?.length ?? 0) > 0 || (state.invalidRounds?.length ?? 0) > 0) {
      const bad = [...(state.invalidTimestamps ?? []), ...(state.invalidRounds ?? [])].join(", ");
      return yield* ErisError.precondition("gate-contract-mismatch", {
        what: `${input.issue}: cannot reconcile pending remediation journal while receipt comment(s) fail validation (${bad})`,
        fix: `Inspect the malformed receipt comment(s) on ${input.issue} before re-running 'eris gate remediate'.`,
        docs: "docs/ERRORS.md#gate-contract-mismatch",
      });
    }
    const pending = pendingRead.value;
    if (pending.status === "launching") {
      const alreadyRecorded =
        listing.receipts.some((r) => r.id === pending.commentId) ||
        state.rounds.some((r) => r.launch?.record.round === pending.round);
      if (alreadyRecorded) {
        rmSync(pendingPath, { force: true });
      } else {
        return yield* ErisError.precondition("gate-contract-mismatch", {
          what: `${input.issue}: prior remediation round ${pending.round} exited mid-launch before recording a session (pending journal ${pendingPath}); refusing to launch a duplicate round`,
          fix: `Check whether a session for ${input.issue} round ${pending.round} is still running, then remove ${pendingPath} before re-running 'eris gate remediate'.`,
          docs: "docs/ERRORS.md#gate-contract-mismatch",
        });
      }
    } else {
      const alreadyRecorded =
        listing.receipts.some((r) => r.id === pending.commentId) ||
        state.rounds.some((r) => r.launch?.record.round === pending.record.round && r.launch?.record.session === pending.record.session);
      if (alreadyRecorded) {
        rmSync(pendingPath, { force: true });
      } else {
        const rec = pending.record;
        const expectedDir = join(yield* gitDir(input.git, input.cwd), "eris");
        const expectedArtifact = join(expectedDir, `remediate-round-${rec.round}.md`);
        if (resolve(pending.artifact) !== resolve(expectedArtifact)) {
          return yield* ErisError.precondition("gate-contract-mismatch", {
            what: `${input.issue}: pending remediation journal names an unexpected artifact path outside ${expectedDir}`,
            fix: `Inspect or remove ${pendingPath} after checking the issue's remediation receipts.`,
            docs: "docs/ERRORS.md#gate-contract-mismatch",
          });
        }
        const artifactState = yield* Effect.try({
          try: () => {
            try {
              const st = lstatSync(expectedArtifact);
              return st.isFile() ? ("exists" as const) : ("non-file" as const);
            } catch (e) {
              if (errCode(e) === "ENOENT") return "missing" as const;
              throw e;
            }
          },
          catch: (e) =>
            ErisError.precondition("gate-contract-mismatch", {
              what: `${input.issue}: cannot inspect pending remediation artifact (${e instanceof Error ? e.message : String(e)})`,
              fix: `Inspect or remove ${pendingPath} after checking the issue's remediation receipts.`,
              docs: "docs/ERRORS.md#gate-contract-mismatch",
            }),
        });
        if (artifactState === "non-file") {
          return yield* ErisError.precondition("gate-contract-mismatch", {
            what: `${input.issue}: pending remediation artifact ${expectedArtifact} is not a regular file`,
            fix: `Inspect or remove ${expectedArtifact} and ${pendingPath} before re-running 'eris gate remediate'.`,
            docs: "docs/ERRORS.md#gate-contract-mismatch",
          });
        }
        if (artifactState === "missing") {
          yield* Effect.try({
            try: () => {
              mkdirSync(expectedDir, { recursive: true });
              let fd: number | undefined;
              try {
                fd = openSync(expectedArtifact, "wx", 0o600);
                writeFileSync(
                  fd,
                  `# Remediation round ${rec.round}/${rec.max_rounds} — ${input.issue}\n\nRecovered pending launch for session ${rec.session} on head ${rec.head.slice(0, 12)}.\n`,
                  "utf8",
                );
              } finally {
                if (fd !== undefined) closeSync(fd);
              }
            },
            catch: (e) =>
              ErisError.precondition("gate-contract-mismatch", {
                what: `${input.issue}: cannot recreate pending remediation artifact (${e instanceof Error ? e.message : String(e)})`,
                fix: `Inspect or remove ${pendingPath} before re-running 'eris gate remediate'.`,
                docs: "docs/ERRORS.md#gate-contract-mismatch",
              }),
          });
        }
        const written = yield* Effect.tryPromise({
          try: () =>
            recordGateReceipt(
              input.ctx,
              input.gateDefaults,
              {
                commentId: pending.commentId,
                gate: REMEDIATE_GATE,
                issue: input.issue,
                verdict: "AMENDED",
                artifact: expectedArtifact,
                evidence: [
                  { kind: "text", name: ROUND_EVIDENCE, content: JSON.stringify(rec) },
                  { kind: "text", content: `remediate round ${rec.round}/${rec.max_rounds}: ${rec.loop} (${rec.runtime}) session ${rec.session} on head ${rec.head.slice(0, 12)}` },
                ],
                actor: input.actor,
                actorInfo: input.actorInfo,
              },
              gateDeps,
            ),
          catch: fromGateFailure,
        });
        rmSync(pendingPath, { force: true });
        return {
          kind: "launched",
          n: rec.round,
          max: rec.max_rounds,
          session: rec.session,
          comment: written.commentId,
          runtime: rec.runtime,
          ...(pending.fallbackFrom !== undefined ? { fallbackFrom: pending.fallbackFrom } : {}),
        } as RemediateOutcome;
      }
    }
  }
  const cutover = proseCutoverState({
    mandateActive: listing.mandateActive,
    proseCutoverAt: listing.proseCutoverAt,
    serverTime: listing.serverTime,
    receiptCreatedAt: listing.receipts.map((r) => r.createdAt),
    now: input.now,
  });
  const signoffCmds = doorSignoffMandateCommands({
    gate: REMEDIATE_GATE,
    issue: input.issue,
    door: REMEDIATE_GATE,
    verdict: "PASS",
    artifact: "<note>",
  });
  const signoffPrompt = cutover.active
    ? `A human signs off with a direct-root passkey mandate:\n  ${signoffCmds.requestCmd}\n  ${signoffCmds.recordCmd}`
    : `A human signs off: 'eris gate record remediate --issue ${input.issue} --verdict PASS --artifact <note> --authorized "<name> asked: <request>"'` +
      (listing.proseCutoverAt !== undefined
        ? ` (at or after prose cutover ${listing.proseCutoverAt}, request a direct-root passkey mandate: ${signoffCmds.requestCmd} && ${signoffCmds.recordCmd}).`
        : ".");
  const plan = planRound(eff, state, input.trigger, {
    runtimes: input.runtimes,
    runtimeDefaultExplicit: posture?.policy?.remediate?.runtime?.default !== undefined,
  });
  switch (plan.kind) {
    case "off":
    case "nothing":
      return { kind: plan.kind, why: plan.why } satisfies RemediateOutcome as RemediateOutcome;
    case "invalid":
      return yield* ErisError.precondition("gate-contract-mismatch", {
        what: `${input.issue}: cannot plan remediation: ${plan.why}`,
        fix: "Inspect the malformed or out-of-bounds remediation receipt(s) on the issue before running 'eris gate remediate'.",
        docs: "docs/ERRORS.md#gate-contract-mismatch",
      });
    case "pending":
      return { kind: "pending", n: plan.n, max: plan.max, session: plan.session } as RemediateOutcome;
    case "handed-off":
      yield* askHandOff(input, { comment: plan.comment, max: plan.max, lines: reportLines(state), signoffPrompt, paused: asksPaused });
      return { kind: "hand-off", max: plan.max, comment: plan.comment, recorded: false, ...(cutover.active ? { mandateRequired: true } : {}) } as RemediateOutcome;
    case "exhausted": {
      const dir = join(yield* gitDir(input.git, input.cwd), "eris");
      const artifact = join(dir, "remediate-handoff.md");
      const lines = reportLines(state);
      mkdirSync(dir, { recursive: true });
      yield* Effect.try({
        try: () =>
          writeAtomicText(
            artifact,
            `# Remediation hand-off — ${input.issue}\n\nmax_rounds ${plan.max} reached; the latest review (${plan.report.comment}) still has open findings.\n` +
              `${signoffPrompt}\n\n` +
              lines.map((l) => `- ${l}`).join("\n") +
              "\n",
          ),
        catch: (e) =>
          launchFailed(`cannot write remediation hand-off artifact ${artifact}: ${e instanceof Error ? e.message : String(e)}`),
      });
      const written = yield* Effect.tryPromise({
        try: () =>
          recordGateReceipt(
            input.ctx,
            input.gateDefaults,
            {
              gate: REMEDIATE_GATE,
              issue: input.issue,
              verdict: "BLOCKING",
              artifact,
              reason: `max_rounds ${plan.max} reached with open findings; human sign-off required`,
              evidence: lines.map((content) => ({ kind: "text" as const, content })),
              actor: input.actor,
              actorInfo: input.actorInfo,
            },
            gateDeps,
          ),
        catch: fromGateFailure,
      });
      yield* askHandOff(input, { comment: written.commentId, max: plan.max, lines, signoffPrompt, link: written.linkUrl, paused: asksPaused });
      return { kind: "hand-off", max: plan.max, comment: written.commentId, recorded: true, ...(cutover.active ? { mandateRequired: true } : {}) } as RemediateOutcome;
    }
    case "launch": {
      const seenExcluded = new Set<string>();
      const excluded: string[] = [];
      for (const actor of state.rounds.flatMap((r) => [
        ...(r.launch !== undefined ? [r.launch.record.session] : []),
        ...r.reports.flatMap((d) => [d.report.author.actor, d.report.reviewer.actor]),
      ])) {
        const key = normActor(actor).replace(/^(?:session\s*:+\s*)+/, "");
        if (key === "" || seenExcluded.has(key)) continue;
        seenExcluded.add(key);
        excluded.push(actor);
      }
      const head = plan.report.report.target.head_sha.trim().toLowerCase();
      const context = briefLine({
        issue: input.issue,
        n: plan.n,
        max: plan.max,
        scope: eff!.scope,
        head,
        report: plan.report.comment,
        findings: plan.findings,
        excluded,
      });
      const dir = join(yield* gitDir(input.git, input.cwd), "eris");
      const artifact = join(dir, `remediate-round-${plan.n}.md`);
      mkdirSync(dir, { recursive: true });
      yield* Effect.try({
        try: () => writeAtomicText(artifact, `# Remediation round ${plan.n}/${plan.max} — ${input.issue}\n\n${context}\n`),
        catch: (e) =>
          launchFailed(`cannot write remediation round artifact ${artifact}: ${e instanceof Error ? e.message : String(e)}`),
      });
      const [runtime, sub] = plan.runtime.split("/");
      const cwd = yield* repoRoot(input.git, input.cwd);
      const commentId = randomUUID();
      const findingIds = plan.findings.map((f) => f.id);
      const launchingPayload: PendingJournal = {
        status: "launching",
        commentId,
        issue: input.issue,
        artifact,
        round: plan.n,
        max_rounds: plan.max,
        loop: eff!.loop,
        runtime: plan.runtime,
        head,
        findings: findingIds,
        report: plan.report.comment,
        startedAt: input.now.toISOString(),
        ...(plan.fallbackFrom !== undefined ? { fallbackFrom: plan.fallbackFrom } : {}),
      };
      // Write-ahead journal BEFORE spawning so an OS crash/SIGKILL mid-launch cannot spawn a duplicate round.
      yield* Effect.try({
        try: () => writeAtomicJson(pendingPath, launchingPayload),
        catch: (e) =>
          launchFailed(`remediation round ${plan.n} could not persist pre-launch journal ${pendingPath}: ${e instanceof Error ? e.message : String(e)}`),
      });
      const launched = yield* Effect.tryPromise({
        try: () =>
          input.launch(
            input.ctx,
            {
              loop: eff!.loop,
              issue: input.issue,
              cwd,
              runtime,
              model: runtime === "claude" ? (sub ?? "sonnet") : undefined,
              ...(runtime !== "claude" && sub !== undefined ? { runtimeFlags: { "--pool": sub } } : {}),
              reportTo: input.issue,
              caller: input.actorInfo?.name ?? input.actor,
              context,
              force: false,
              unclaimed: false,
            },
            { home: input.home, cwd },
          ),
        catch: (e) => {
          try {
            rmSync(pendingPath, { force: true });
          } catch {
            // Best-effort cleanup of the pre-launch journal on clean launch failure.
          }
          const why = failureText(e);
          return launchFailed(`eris loop launch ${eff!.loop} ${input.issue} (round ${plan.n}, ${plan.runtime}) failed: ${why}`);
        },
      });
      const session = launched.session;
      const record: RoundRecord = {
        round: plan.n,
        max_rounds: plan.max,
        loop: eff!.loop,
        runtime: plan.runtime,
        session,
        head,
        findings: findingIds,
        report: plan.report.comment,
      };
      const pendingPayload: PendingJournal = {
        status: "launched",
        commentId,
        issue: input.issue,
        artifact,
        record,
        ...(plan.fallbackFrom !== undefined ? { fallbackFrom: plan.fallbackFrom } : {}),
      };
      yield* Effect.try({
        try: () => writeAtomicJson(pendingPath, pendingPayload),
        catch: (e) =>
          launchFailed(`remediation round ${plan.n} launched session ${session} but could not persist pending journal ${pendingPath}: ${e instanceof Error ? e.message : String(e)}`),
      });
      const written = yield* Effect.tryPromise({
        try: () =>
          recordGateReceipt(
            input.ctx,
            input.gateDefaults,
            {
              commentId,
              gate: REMEDIATE_GATE,
              issue: input.issue,
              verdict: "AMENDED",
              artifact,
              evidence: [
                { kind: "text", name: ROUND_EVIDENCE, content: JSON.stringify(record) },
                { kind: "text", content: `remediate round ${plan.n}/${plan.max}: ${eff!.loop} (${plan.runtime}) session ${session} on head ${head.slice(0, 12)}` },
              ],
              actor: input.actor,
              actorInfo: input.actorInfo,
            },
            gateDeps,
          ),
        catch: fromGateFailure,
      });
      rmSync(pendingPath, { force: true });
      return {
        kind: "launched",
        n: plan.n,
        max: plan.max,
        session,
        comment: written.commentId,
        runtime: plan.runtime,
        ...(plan.fallbackFrom !== undefined ? { fallbackFrom: plan.fallbackFrom } : {}),
      } as RemediateOutcome;
    }
  }
});
