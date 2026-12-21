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

import { closeSync, mkdirSync, openSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import { ErisError, fn } from "@sibylline-labs/hera/cli";
import {
  activePosture,
  fail,
  invalidDoctrine,
  readDoctrineFile,
  succeed,
  type DatedReport,
  effectiveRemediate,
  type Finding,
  GATE_MAX_ROUNDS_CAP,
  type GateActor,
  type GateEffectiveRemediate,
  handOffStands,
  latestReport,
  REMEDIATE_GATE,
  type RemediateTrigger,
  type RemediationState,
  type ReviewReportLike,
  ROUND_EVIDENCE,
  type Round,
  type RoundRecord,
  stateOf,
} from "eris/gates-contract";
import { fromOutcome, type GitCtx, type VerbContext } from "../../src/cli/gateway";
import { GateFailure } from "./failure";
import type { GateDeps } from "./gate";
import type { GateDefaults } from "./index";
import { listGateReceipts, recordGateReceipt } from "./sdk-helpers";
import type { LaunchRound } from "./subcommands";

const OPEN_SEVERITIES: ReadonlySet<string> = new Set(["blocking", "major"]);
export const CONTEXT_MAX_CHARS = 1024;

/** The open findings a round fixes: `open` at `blocking` or `major`. */
export function openFindings(report: ReviewReportLike): Finding[] {
  return report.findings.filter((f) => f.status === "open" && OPEN_SEVERITIES.has(f.severity));
}

function humanCleared(state: RemediationState): boolean {
  return state.handOff?.cleared !== undefined;
}

function answered(r: Round): boolean {
  return r.launch === undefined || r.reports.some((d) => d.report.target.head_sha !== r.launch!.record.head);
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
  | { readonly kind: "hand-off"; readonly max: number; readonly comment: string; readonly recorded: boolean };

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

/** A lock older than this is a dead caller's: taken over, never waited on. */
export const LOCK_STALE_MS = 10 * 60_000;

const raced = (issue: string) =>
  ErisError.precondition("gate-remediate-raced", {
    what: `${issue}: another 'eris gate remediate' holds this issue's lock; nothing was launched`,
    fix: "Run 'eris gate remediate' again once it finishes: it then reports the open round as pending.",
    docs: "docs/ERRORS.md#gate-remediate-raced",
  });

const withIssueLock = <A, E, R>(git: GitCtx, cwd: string, issue: string, body: Effect.Effect<A, E, R>) =>
  fn("Remediate.lock")(function* () {
    const res = yield* Effect.promise(() =>
      git.runner.run(["git", "rev-parse", "--path-format=absolute", "--git-common-dir"], { timeoutMs: 30_000, cwd, env: { ...git.env } }),
    );
    if (res.kind !== "ok") return yield* body;
    const dir = join(res.stdout.toString("utf8").trim(), "eris");
    mkdirSync(dir, { recursive: true });
    const lock = join(dir, `remediate-${issue}.lock`);
    const take = (): boolean => {
      try {
        closeSync(openSync(lock, "wx"));
        return true;
      } catch {
        return false;
      }
    };
    if (!take()) {
      let age = 0;
      try {
        age = Date.now() - statSync(lock).mtimeMs;
      } catch {
        age = Number.POSITIVE_INFINITY;
      }
      if (age < LOCK_STALE_MS) return yield* raced(issue);
      rmSync(lock, { force: true });
      if (!take()) return yield* raced(issue);
    }
    return yield* Effect.ensuring(body, Effect.sync(() => rmSync(lock, { force: true })));
  })();

/** Runs one remediation step for `input.issue`, holding the per-issue clone lock across plan, launch, and record. */
export const remediateGate = (input: RemediateInput) => withIssueLock(input.git, input.cwd, input.issue, remediateStep(input));

const remediateStep = fn("Remediate.run")(function* (input: RemediateInput) {
  const file = input.doctrine;
  const read = file === undefined ? null : yield* fromOutcome(readDoctrineFile(file));
  const invalid = read === null || file === undefined ? null : invalidDoctrine(file, read);
  const posture = activePosture(yield* fromOutcome(invalid === null ? succeed(read) : fail(invalid)));
  const eff = effectiveRemediate(posture?.policy);
  const gateDeps: GateDeps = { home: input.home, cwd: input.cwd, now: () => input.now, ...input.gateDeps };
  const listing = yield* Effect.tryPromise({
    try: () => listGateReceipts(input.ctx, input.gateDefaults, input.issue, gateDeps),
    catch: fromGateFailure,
  });
  const state = stateOf(input.issue, listing.receipts);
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
      return { kind: "hand-off", max: plan.max, comment: plan.comment, recorded: false } as RemediateOutcome;
    case "exhausted": {
      const dir = join(yield* gitDir(input.git, input.cwd), "eris");
      const artifact = join(dir, "remediate-handoff.md");
      const lines = reportLines(state);
      mkdirSync(dir, { recursive: true });
      writeFileSync(
        artifact,
        `# Remediation hand-off — ${input.issue}\n\nmax_rounds ${plan.max} reached; the latest review (${plan.report.comment}) still has open findings.\n` +
          `A human signs off: 'eris gate record remediate --issue ${input.issue} --verdict PASS --artifact <note> --authorized "<name> asked: …"'.\n\n` +
          lines.map((l) => `- ${l}`).join("\n") +
          "\n",
      );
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
      return { kind: "hand-off", max: plan.max, comment: written.commentId, recorded: true } as RemediateOutcome;
    }
    case "launch": {
      const prior = state.rounds.flatMap((r) => r.reports.flatMap((d) => [d.report.author.actor, d.report.reviewer.actor]));
      const excluded = [...new Set(prior)];
      const head = plan.report.report.target.head_sha;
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
      writeFileSync(artifact, `# Remediation round ${plan.n}/${plan.max} — ${input.issue}\n\n${context}\n`);
      const [runtime, sub] = plan.runtime.split("/");
      const cwd = yield* repoRoot(input.git, input.cwd);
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
        findings: plan.findings.map((f) => f.id),
        report: plan.report.comment,
      };
      const written = yield* Effect.tryPromise({
        try: () =>
          recordGateReceipt(
            input.ctx,
            input.gateDefaults,
            {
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
