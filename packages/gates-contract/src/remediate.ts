/**
 * remediate.ts — pure remediation-loop state machine: round partitioning, actor independence, span
 * calculation, and `@remediate` row grading over `ListedReceipt[]`. Zero git or CLI runtime dependency.
 */

import * as Schema from "effect/Schema";
import type { ListedReceipt } from "./client";
import { decodeResult } from "./decode";
import { GATE_MAX_ROUNDS_CAP } from "./explains";
import { isHumanGrant } from "./grants";
import {
  decodePayload,
  GATE_RECEIPT_SCHEMA_V3,
  type GateReceipt,
  hasValidDoorSignoffStamp,
  isAtOrAfterCutover,
  parseTimestampNs,
  safeCommentId,
} from "./receipt";
import { isBlankActor, isNonReviewerActor, sameActorOrSession } from "./review-report";
import { ADVERSARIAL_REVIEW_GATE } from "./routing-schema";
import { UNLOCK_ACTIONS } from "./surfaces";

export const REMEDIATE_GATE = "remediate";
/** The name of the inline text evidence item a launch receipt carries its round in. */
export const ROUND_EVIDENCE = "remediate-round";

const Text = Schema.String.check(Schema.isPattern(/\S/));
const PositiveInt = Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(1));
const MaxRounds = Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(1), Schema.isLessThanOrEqualTo(GATE_MAX_ROUNDS_CAP));
const HEX_SHA_RE = /^[0-9a-f]{7,64}$/;
const HexSha = Schema.String.check(Schema.isPattern(/^[0-9a-f]{7,64}$/i, { expected: "a 7 to 64 character hex commit SHA" }));

/** The `review-report@1` fields remediation reads structurally. */
export const ReviewReportLike = Schema.Struct({
  target: Schema.Struct({ head_sha: Text }),
  reviewer: Schema.Struct({ actor: Text }),
  author: Schema.Struct({ actor: Text }),
  findings: Schema.Array(Schema.Struct({ id: Text, severity: Text, class: Text, file: Text, line: Schema.Number, status: Text })),
});
export type ReviewReportLike = typeof ReviewReportLike.Type;
export type Finding = ReviewReportLike["findings"][number];

/** What a launch receipt records about its round, as JSON in its `remediate-round` text evidence. */
export const RoundRecord = Schema.Struct({
  round: PositiveInt,
  max_rounds: MaxRounds,
  loop: Text,
  runtime: Text,
  session: Text,
  head: HexSha,
  findings: Schema.Array(Text),
  report: Text,
});
export type RoundRecord = typeof RoundRecord.Type;

/** One review report and the receipt comment that carries it. */
export interface DatedReport {
  readonly report: ReviewReportLike;
  readonly comment: string;
  readonly at: string;
}

export interface Round {
  /** 0 for the reviews before the first launch. */
  readonly n: number;
  /** The launch that opened this round (absent for round 0). */
  readonly launch?: { readonly record: RoundRecord; readonly comment: string; readonly at: string } | undefined;
  readonly reports: readonly DatedReport[];
}

/** The `BLOCKING` `adversarial-review` receipts since the last human clear, oldest first, by sanitized comment id: what bounds a review launch. */
export interface ReviewCount {
  readonly blocking: readonly string[];
  /** The receipt that last cleared the count, if any. */
  readonly clearedBy?: string | undefined;
}

export interface RemediationState {
  readonly rounds: readonly Round[];
  /** The active (or most recently cleared) `max_rounds` hand-off (a `remediate` BLOCKING), and the human-granted PASS that cleared it, if any. */
  readonly handOff?: { readonly comment: string; readonly cleared?: string | undefined } | undefined;
  /** The review rounds since the last human clear; `stateOf` always sets it. */
  readonly reviews?: ReviewCount | undefined;
  /** Whether any `remediate` receipt exists (a launch, hand-off or clear), or an unparseable timestamp was observed. */
  readonly any: boolean;
  /** Sanitized comment ids of records whose `createdAt` failed strict ISO-8601 parsing (fail closed in `remediateRow`). */
  readonly invalidTimestamps?: readonly string[] | undefined;
  /** Sanitized comment ids of `remediate` AMENDED receipts whose `remediate-round` text evidence failed validation, or any undecodable receipt payload in the listing (fail closed in `remediateRow` and `planRound`). */
  readonly invalidRounds?: readonly string[] | undefined;
}

/** The review reports a record's evidence carries, read structurally (works on any receipt version). */
export function reportsOf(payload: unknown): ReviewReportLike[] {
  const evidence = (payload as { evidence?: unknown } | null)?.evidence;
  if (!Array.isArray(evidence)) return [];
  const out: ReviewReportLike[] = [];
  for (const e of evidence) {
    if ((e as { kind?: unknown } | null)?.kind !== "review-report") continue;
    const decoded = decodeResult(ReviewReportLike, (e as { report?: unknown }).report);
    if (decoded._tag === "Success") out.push(decoded.success);
  }
  return out;
}

/** Whether a `remediate` AMENDED receipt carries a named `text` `remediate-round` evidence item. */
function hasRoundEvidence(receipt: GateReceipt): boolean {
  return (
    receipt.gate === REMEDIATE_GATE &&
    receipt.verdict === "AMENDED" &&
    receipt.evidence.some((e) => e.kind === "text" && "content" in e && e.name === ROUND_EVIDENCE)
  );
}

/** A launch receipt's round, or undefined when the receipt is not a valid single-round launch. */
export function roundOf(receipt: GateReceipt): RoundRecord | undefined {
  if (receipt.gate !== REMEDIATE_GATE || receipt.verdict !== "AMENDED") return undefined;
  let found: RoundRecord | undefined;
  for (const e of receipt.evidence) {
    // Only eris writes a named `text` item; a `--log` file of that name is not a round.
    if (e.kind !== "text" || !("content" in e) || e.name !== ROUND_EVIDENCE) continue;
    if (found !== undefined) return undefined;
    try {
      const decoded = decodeResult(RoundRecord, JSON.parse(e.content));
      if (decoded._tag !== "Success") return undefined;
      found = decoded.success;
    } catch {
      return undefined;
    }
  }
  return found;
}

export interface RemediationStateOptions {
  /** The org's prose cutover instant (`prose_cutover_at`): at or after it, un-stamped prose `PASS` receipts cannot clear a hand-off. */
  readonly proseCutoverAt?: string | undefined;
  /** Require a matching direct-root v3 `door:signoff` (`door=remediate`) `MandateStamp` regardless of `proseCutoverAt`. */
  readonly requireMandate?: boolean | undefined;
  /** Require a direct human passkey root (`id === root_id`) on a v3 `door:signoff` stamp (default: `true`). */
  readonly directRootOnly?: boolean | undefined;
}

/** Whether a `PASS` is a human's clear for one of `doors` (none: never): a direct-root v3 `door:signoff` stamp naming it, or a pre-cutover prose human grant. A v3 receipt carrying a mismatched or delegated `mandate` stamp always fails closed and never falls back to prose. */
function humanClears(issue: string, r: GateReceipt, createdAt: string, doors: ReadonlyArray<string>, opts?: RemediationStateOptions): boolean {
  if (doors.length === 0 || r.verdict !== "PASS" || r.issue !== issue) return false;
  if (r.schema === GATE_RECEIPT_SCHEMA_V3 && r.mandate !== undefined) {
    return doors.some((door) => hasValidDoorSignoffStamp(r, door, issue, { directRootOnly: opts?.directRootOnly ?? true }));
  }
  if (opts?.requireMandate === true || isAtOrAfterCutover(createdAt, opts?.proseCutoverAt)) return false;
  return isHumanGrant(r.authorized);
}

/** Whether a `remediate` `PASS` clears a standing hand-off. */
const clearsHandOff = (issue: string, r: GateReceipt, createdAt: string, opts?: RemediationStateOptions): boolean => humanClears(issue, r, createdAt, [REMEDIATE_GATE], opts);

/** The gates whose human-granted `PASS` restarts the review count, and the doors each may sign. */
const REVIEW_CLEARS: ReadonlyMap<string, ReadonlyArray<string>> = new Map<string, ReadonlyArray<string>>([
  [REMEDIATE_GATE, [REMEDIATE_GATE]],
  ["door-signoff", UNLOCK_ACTIONS],
]);

/** Partitions an issue's receipt records (any order) into rounds, oldest first by UTC epoch ns (ties keep listing order); records with unparseable `createdAt` never fold and are flagged fail-closed. */
export function stateOf(issue: string, records: ReadonlyArray<ListedReceipt>, opts?: RemediationStateOptions): RemediationState {
  const dated: Array<{ readonly row: ListedReceipt; readonly idx: number; readonly ns: bigint }> = [];
  const invalidTimestamps: string[] = [];
  for (const [idx, row] of records.entries()) {
    const ns = parseTimestampNs(row.createdAt);
    if (ns === null) {
      invalidTimestamps.push(safeCommentId(row.id));
      continue;
    }
    dated.push({ row, idx, ns });
  }
  const sorted = dated
    .sort((a, b) => (a.ns < b.ns ? -1 : a.ns > b.ns ? 1 : a.idx - b.idx))
    .map((x) => x.row);
  const rounds: { n: number; launch?: Round["launch"]; reports: DatedReport[] }[] = [{ n: 0, reports: [] }];
  const invalidRounds: string[] = [];
  let handOff: { comment: string; cleared?: string } | undefined;
  let blockingReviews: string[] = [];
  let reviewsClearedBy: string | undefined;
  let any = invalidTimestamps.length > 0;
  for (const c of sorted) {
    const parsed = decodePayload(c.version, c.payload);
    if (parsed.kind !== "receipt") {
      any = true;
      invalidRounds.push(safeCommentId(c.id));
      continue;
    }
    const receipt = parsed.receipt;
    if (receipt.issue !== issue) continue;
    if (receipt.gate === ADVERSARIAL_REVIEW_GATE && receipt.verdict === "BLOCKING") blockingReviews.push(safeCommentId(c.id));
    else if (humanClears(issue, receipt, c.createdAt, REVIEW_CLEARS.get(receipt.gate) ?? [], opts)) {
      blockingReviews = [];
      reviewsClearedBy = safeCommentId(c.id);
    }
    if (receipt.gate === REMEDIATE_GATE) {
      any = true;
      const record = roundOf(receipt);
      // A launch never clears a hand-off, only a verified human/mandate PASS does, and a subsequent BLOCKING after a clear opens a new hand-off.
      if (record !== undefined) rounds.push({ n: rounds.length, launch: { record, comment: c.id, at: c.createdAt }, reports: [] });
      else if (hasRoundEvidence(receipt)) invalidRounds.push(safeCommentId(c.id));
      else if (receipt.verdict === "BLOCKING" && (handOff === undefined || handOff.cleared !== undefined)) handOff = { comment: c.id };
      else if (handOff !== undefined && handOff.cleared === undefined && clearsHandOff(issue, receipt, c.createdAt, opts)) handOff.cleared = c.id;
      continue;
    }
    for (const report of reportsOf(receipt)) rounds[rounds.length - 1]!.reports.push({ report, comment: c.id, at: c.createdAt });
  }
  return {
    rounds,
    handOff,
    reviews: { blocking: blockingReviews, ...(reviewsClearedBy !== undefined ? { clearedBy: reviewsClearedBy } : {}) },
    any,
    ...(invalidTimestamps.length > 0 ? { invalidTimestamps } : {}),
    ...(invalidRounds.length > 0 ? { invalidRounds } : {}),
  };
}

export function latestReport(state: RemediationState): DatedReport | undefined {
  for (let i = state.rounds.length - 1; i >= 0; i--) {
    const reports = state.rounds[i]!.reports;
    if (reports.length > 0) return reports[reports.length - 1];
  }
  return undefined;
}

/** A hand-off stands until a later human-granted `remediate` PASS clears it. */
export function handOffStands(state: RemediationState): boolean {
  return state.handOff !== undefined && state.handOff.cleared === undefined;
}

/** Normalize a commit SHA (trimmed lowercase 7..64-hex), or null when not a valid hex OID. */
function normalizeCommitSha(sha: string): string | null {
  const n = sha.trim().toLowerCase();
  return HEX_SHA_RE.test(n) ? n : null;
}

/**
 * True when `reportHead` and `launchHead` are both valid hex OIDs and do not refer to the same commit
 * (neither equal nor an abbreviated prefix of the other, case- and whitespace-insensitively).
 */
function isFreshHeadSha(reportHead: string, launchHead: string): boolean {
  const r = normalizeCommitSha(reportHead);
  const l = normalizeCommitSha(launchHead);
  if (r === null || l === null) return false;
  return r !== l && !r.startsWith(l) && !l.startsWith(r);
}

/** Whether round `r`'s launch has been answered by a fresh report on a valid head other than its launch head. */
function answered(r: Round): boolean {
  return r.launch === undefined || r.reports.some((d) => isFreshHeadSha(d.report.target.head_sha, r.launch!.record.head));
}

/**
 * Separation and freshness across rounds: each violation as one line. Round k >= 1's reviewer is
 * none of the authors of rounds 0..k (the remediators, including each launched remediation session,
 * and the original author) and none of the earlier reviewers; its author (and launched session) is
 * not round 0's author (the remediator is a different actor); all actor comparisons normalize via
 * `normActor` / `sameActorOrSession` (NFKC, format/control stripped, trimmed, case-insensitive,
 * `session:<id>` equivalent to `<id>`); and its report is bound to a valid head other than the
 * round's launch head (case-, whitespace-, and abbreviation-normalized).
 */
export function independence(state: RemediationState): string[] {
  const out: string[] = [];
  const authors: Array<{ readonly actor: string; readonly round: number }> = [];
  const reviewers: Array<{ readonly actor: string; readonly round: number }> = [];
  const originals: string[] = [];
  const firstMatch = (list: ReadonlyArray<{ readonly actor: string; readonly round: number }>, candidate: string): number | undefined =>
    list.find((e) => sameActorOrSession(e.actor, candidate))?.round;
  const recordOnce = (list: Array<{ readonly actor: string; readonly round: number }>, actor: string, round: number): void => {
    if (isBlankActor(actor)) return;
    if (firstMatch(list, actor) === undefined) list.push({ actor, round });
  };
  for (const d of state.rounds[0]!.reports) {
    if (isBlankActor(d.report.author.actor)) {
      if (state.rounds.length > 1) out.push(`round 0: report ${d.comment} has a blank author actor`);
    } else if (!originals.some((o) => sameActorOrSession(o, d.report.author.actor))) {
      originals.push(d.report.author.actor);
    }
    recordOnce(authors, d.report.author.actor, 0);
    recordOnce(reviewers, d.report.reviewer.actor, 0);
  }
  for (const r of state.rounds.slice(1)) {
    if (r.launch === undefined) {
      out.push(`round ${r.n}: missing launch record`);
      continue;
    }
    const launchedSession = r.launch.record.session;
    if (isBlankActor(launchedSession)) {
      out.push(`round ${r.n}: launch ${safeCommentId(r.launch.comment)} has a blank remediation session`);
    } else {
      if (originals.some((o) => sameActorOrSession(o, launchedSession))) {
        out.push(`round ${r.n}: launched remediation session ${launchedSession} is the original author`);
      }
      recordOnce(authors, launchedSession, r.n);
    }
    for (const d of r.reports) recordOnce(authors, d.report.author.actor, r.n);
    for (const d of r.reports) {
      const { reviewer, author, target } = d.report;
      if (isBlankActor(author.actor)) {
        out.push(`round ${r.n}: report ${d.comment} has a blank author actor`);
      } else if (originals.some((o) => sameActorOrSession(o, author.actor))) {
        out.push(`round ${r.n}: the remediator ${author.actor} is the original author`);
      }
      if (isNonReviewerActor(reviewer.actor)) {
        out.push(`round ${r.n}: reviewer ${reviewer.actor} is not an independent reviewer identity`);
      } else {
        const authored = firstMatch(authors, reviewer.actor);
        if (authored !== undefined) out.push(`round ${r.n}: reviewer ${reviewer.actor} authored round ${authored}`);
        const reviewed = firstMatch(reviewers, reviewer.actor);
        if (reviewed !== undefined && reviewed < r.n) out.push(`round ${r.n}: reviewer ${reviewer.actor} already reviewed round ${reviewed}`);
      }
      const reportHead = normalizeCommitSha(target.head_sha);
      const launchHead = normalizeCommitSha(r.launch.record.head);
      if (reportHead === null || launchHead === null) {
        out.push(`round ${r.n}: report ${d.comment} has an invalid commit SHA`);
      } else if (reportHead === launchHead || reportHead.startsWith(launchHead) || launchHead.startsWith(reportHead)) {
        out.push(`round ${r.n}: report ${d.comment} is bound to the launch head ${reportHead.slice(0, 12)}, not a fresh head`);
      }
    }
    for (const d of r.reports) recordOnce(reviewers, d.report.reviewer.actor, r.n);
  }
  return [...new Set(out)];
}

/** The base and head of the remediation diff: round 1's launch head and the latest report's head (normalized when valid hex). */
export function remediationSpan(state: RemediationState): { readonly base: string; readonly head: string } | undefined {
  const first = state.rounds[1]?.launch;
  const latest = latestReport(state);
  if (first === undefined || latest === undefined || state.rounds.length < 2) return undefined;
  const lastRound = state.rounds[state.rounds.length - 1]!;
  if (lastRound.reports.length === 0 && state.rounds.slice(1).every((r) => r.reports.length === 0)) return undefined;
  return {
    base: normalizeCommitSha(first.record.head) ?? first.record.head,
    head: normalizeCommitSha(latest.report.target.head_sha) ?? latest.report.target.head_sha,
  };
}

/** The surface bar a remediation diff is held to: `wider` names each path that widens a surface or edits a review skill. */
export interface SurfaceBar {
  readonly wider: (span: { readonly base: string; readonly head: string }) => Promise<readonly string[]>;
}

/** A path the conservative bar reads as wider: a surface/gates policy registry, surface vocabulary, JWKS trust anchor, or review/audit skill file. */
export const WIDER_PATH =
  /(^|\/)(?:\.claude\/surfaces\.yml|gates\.ya?ml|\.gates\/jwks\.json)$|(^|\/)(?:docs\/dev\/surfaces|docs\/vocabulary|thoughts\/vocabulary)\/|(^|\/)skills\/[^/]*(?:review|audit)[^/]*\//;

export interface RemediateRow {
  readonly status: "ok" | "pending" | "violated" | "hand-off";
  readonly round: string;
  readonly why: readonly string[];
}

/** Monotone governing `max_rounds`: minimum valid cap across launches so later launches can tighten but never raise it. */
function governingMaxRounds(launches: readonly Round[]): number | undefined {
  let max: number | undefined;
  for (const r of launches) {
    const m = r.launch?.record.max_rounds;
    if (m === undefined || !Number.isSafeInteger(m) || m < 1 || m > GATE_MAX_ROUNDS_CAP) continue;
    max = max === undefined ? m : Math.min(max, m);
  }
  return max;
}

/** The `@remediate` row `gate check` prints, or undefined when the issue has no `remediate` receipt. */
export async function remediateRow(state: RemediationState, bar: SurfaceBar): Promise<RemediateRow | undefined> {
  if (!state.any) return undefined;
  const launches = state.rounds.slice(1);
  const max = governingMaxRounds(launches);
  const round = `round ${launches.length}/${max ?? "-"}`;
  if (handOffStands(state)) return { status: "hand-off", round, why: [`max_rounds reached; a human signs off (${safeCommentId(state.handOff!.comment)})`] };
  const why = [
    ...(state.invalidTimestamps ?? []).map((id) => `receipt comment ${id} has an unparseable created_at timestamp`),
    ...(state.invalidRounds ?? []).map((id) => `receipt comment ${id} has an invalid remediate-round record`),
  ];
  for (const r of launches) {
    const rec = r.launch?.record;
    if (rec === undefined) continue;
    if (!Number.isSafeInteger(rec.round) || rec.round < 1 || !Number.isSafeInteger(rec.max_rounds) || rec.max_rounds < 1 || rec.max_rounds > GATE_MAX_ROUNDS_CAP) {
      why.push(`round ${r.n}: launch ${safeCommentId(r.launch!.comment)} has invalid round/max_rounds bounds`);
    } else if (max !== undefined && rec.round > max) {
      why.push(`round ${r.n}: launch ${safeCommentId(r.launch!.comment)} declared round ${rec.round} exceeding max_rounds (${max})`);
    }
  }
  if (max !== undefined && launches.length > max) {
    why.push(`remediation launches (${launches.length}) exceeded max_rounds (${max})`);
  }
  why.push(...independence(state));
  const span = remediationSpan(state);
  if (span !== undefined) for (const p of await bar.wider(span)) why.push(`the remediation diff widens a surface: ${p} (a human signs it)`);
  if (why.length > 0) return { status: "violated", round, why };
  const last = state.rounds[state.rounds.length - 1]!;
  return { status: answered(last) ? "ok" : "pending", round, why: [] };
}
