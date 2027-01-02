/**
 * linear-review.ts — the `linear-review` gate: an external review whose evidence is a Linear Review
 * comment on the pull request, not a review-report@1. Pure: it reads comment bodies and receipts and
 * performs no I/O.
 *
 * A completed Linear Review comment ends in `<!-- linear:sourceMetadata:<base64 JSON> -->` whose
 * `pullRequestReviewMetadata` names the reviewed `headSha` and its `findings[]`; a stopped one carries
 * `runState: "stopped"` and the `review-stopped.svg` badge, with no head. Linear edits one comment in
 * place, so its `updatedAt` says when it last changed.
 *
 * Invariants:
 *  - `completed` is returned only for a decoded, validated payload whose `headSha` is the target head,
 *    whose `runState` is absent or `"completed"`, and whose comment body carries no `review-stopped.svg`
 *    badge; a review of another head is never a pass (`not-requested`, or `in-progress` while a trigger waits).
 *  - The visible `**Linear Review** · N open` header, when present, must equal `findings.length`.
 *  - A sourceMetadata payload without a `pullRequestReviewMetadata` key belongs to some other Linear
 *    Agent comment and is skipped, as a comment with no payload is.
 *  - Anything this module cannot read (malformed base64 or JSON, a payload `ReviewMetadata` does not
 *    decode, a payload past `METADATA_MAX_CHARS`, an unrecognised state) is `unknown`, never a pass.
 *  - A receipt binds to a head only through exactly one `pr: <N> @ <40-hex>` evidence line.
 */

import { HeraSchema } from "@sibylline-labs/hera/schema";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { type GateReceipt, parseTimestampNs } from "./receipt";

/** The gate a Linear Review receipt is recorded under. */
export const LINEAR_REVIEW_GATE = "linear-review";

/** Review gates whose evidence comes from an external reviewer: no review-report@1, bound by `pr: <N> @ <sha>`. */
export const EXTERNAL_REVIEW_GATES: ReadonlySet<string> = new Set([LINEAR_REVIEW_GATE]);

/** The comment a Linear Review run is requested with (Manual mode). */
export const LINEAR_REVIEW_TRIGGER = "@linear review";

/** The GitHub App bot login Linear Review comments under (REST API always appends `[bot]`; plain usernames are never trusted). */
export const LINEAR_REVIEW_AUTHORS: ReadonlySet<string> = new Set(["linear-code[bot]"]);

/** The most base64 characters a metadata payload may carry before it reads `unknown`. */
export const METADATA_MAX_CHARS = 262_144;

/** The most characters of a finding's title kept in a receipt. */
const TITLE_MAX = 200;

const SHA40 = /^[0-9a-f]{40}$/;
const METADATA_ALL = /<!--\s*linear:sourceMetadata:([^\s>]*)\s*-->/g;
/** Linear's stopped-review badge rendered as an HTML `<img>` or markdown image URL (never matching prose mentions). */
const STOPPED_BADGE = /(?:src=["']https:\/\/[^\s"'<>]*\/review-stopped\.svg(?:\?[^\s"'<>]*)?["']|!\[[^\]]*\]\(https:\/\/[^\s)<>]*\/review-stopped\.svg(?:\?[^\s)<>]*)?\))/;
/** `runState` values that indicate a Linear Review run is still active (never completed). */
const IN_PROGRESS_RUN_STATES: ReadonlySet<string> = new Set(["running", "in_progress", "in-progress", "pending", "queued"]);

/** True when `s` holds only whitespace and well-formed HTML comments (linear-time, no regex backtracking). */
function trailingOnlyCommentsOrSpace(s: string): boolean {
  let i = 0;
  while (i < s.length) {
    while (i < s.length && /\s/.test(s[i]!)) i++;
    if (i >= s.length) return true;
    if (!s.startsWith("<!--", i)) return false;
    const end = s.indexOf("-->", i + 4);
    if (end === -1) return false;
    i = end + 3;
  }
  return true;
}
const CREDITS = /\b(?:out of|no|not enough|insufficient|ran out of|run out of)\s+(?:\w+\s+){0,3}credits?\b|\bcredits?\s+(?:\w+\s+){0,3}(?:exhausted|depleted|used up|limit)/i;
const URLS = /https?:\/\/\S+/g;
/** Whether a body (links aside, so a branch slug never matches) says the workspace is out of review credits. */
const saysCredits = (body: string): boolean => CREDITS.test(body.replace(URLS, ""));
const OPEN_HEADER = /\*\*Linear Review\*\*\s*·\s*(\d{1,6})\s+open\b/;
const REVIEW_URL = /https:\/\/linear\.app\/[A-Za-z0-9_-]+\/review\/[^\s"'()<>\]]+/;
const TRIGGER = /^@linear\s+review\b/i;
const HEAD_LINE = /^pr:\s*([1-9][0-9]{0,9})\s*@\s*([0-9a-f]{40})$/;

/** One pull request comment, as `gh api repos/<r>/issues/<n>/comments` lists it. */
export interface LinearReviewComment {
  readonly id: string;
  readonly author: string;
  /** GitHub REST `.user.type` (for example `"Bot"` or `"User"`); when supplied, review comments must carry `"Bot"`. */
  readonly authorType?: string | undefined;
  readonly body: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface LinearReviewFinding {
  readonly id: string;
  readonly title: string;
  readonly severity: string;
}

/** What a PR's comments say about a Linear Review of one head. */
export type LinearReviewState =
  | {
      readonly state: "completed";
      readonly headSha: string;
      readonly reviewUrl: string | null;
      readonly openCount: number;
      readonly findings: ReadonlyArray<LinearReviewFinding>;
      readonly commentId: string;
    }
  | { readonly state: "in-progress"; readonly why: string }
  | { readonly state: "stopped"; readonly reviewUrl: string | null; readonly commentId: string }
  | { readonly state: "credits-exhausted"; readonly commentId: string }
  | { readonly state: "not-requested"; readonly staleHead: string | null }
  | { readonly state: "unknown"; readonly why: string; readonly commentId?: string | undefined };

/** A decoded payload's review fields. */
export type DecodedMetadata =
  | { readonly kind: "none" }
  | { readonly kind: "invalid"; readonly why: string }
  | {
      readonly kind: "ok";
      readonly runState: string | null;
      readonly headSha: string | null;
      readonly findings: ReadonlyArray<LinearReviewFinding> | null;
    };

/** Strict base64 to UTF-8 text, or null: standard or URL-safe alphabet, optional padding, never a dangling sextet. */
function strictBase64(b64: string): string | null {
  if (b64.length === 0 || b64.length > METADATA_MAX_CHARS) return null;
  if (!/^[A-Za-z0-9+/_-]+={0,2}$/.test(b64)) return null;
  const bare = b64.replace(/=+$/, "");
  if (bare.length % 4 === 1) return null;
  const bytes = Buffer.from(bare.replace(/-/g, "+").replace(/_/g, "/"), "base64");
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

const Sha40 = Schema.String.check(Schema.isPattern(SHA40, { expected: "a 40-hex commit sha" }));

/** One finding as Linear Review writes it; only the fields a receipt names are read. */
const ReviewFinding = Schema.Struct({
  id: Schema.String.check(Schema.isMinLength(1)),
  title: Schema.optionalKey(Schema.String),
  severity: Schema.optionalKey(Schema.String),
});

/** The `linear:sourceMetadata` payload: version 1 of `pullRequestReviewMetadata`; other keys are stripped. */
export const ReviewMetadata = Schema.Struct({
  pullRequestReviewMetadata: Schema.Struct({
    version: Schema.Literal(1),
    runState: Schema.optionalKey(Schema.String),
    headSha: Schema.optionalKey(Sha40),
    findings: Schema.optionalKey(Schema.Array(ReviewFinding)),
  }),
});

const decodeReviewMetadata = HeraSchema.decodeResult(ReviewMetadata);

/** A decoded finding with its title bounded and an unknown severity named so. */
const findingOf = (f: typeof ReviewFinding.Type): LinearReviewFinding => ({
  id: f.id,
  title: (f.title ?? "").replace(/\s+/g, " ").trim().slice(0, TITLE_MAX),
  severity: f.severity !== undefined && /^[a-z-]{1,20}$/.test(f.severity) ? f.severity : "unknown",
});

/** The `linear:sourceMetadata` payload of a comment body: none, invalid (why), or its review fields. */
export function decodeSourceMetadata(body: string): DecodedMetadata {
  const matches = [...body.matchAll(METADATA_ALL)];
  if (matches.length === 0) return { kind: "none" };
  if (matches.length > 1) return { kind: "invalid", why: "the comment carries multiple sourceMetadata payloads" };
  const m = matches[0]!;
  const trailing = body.slice((m.index ?? 0) + m[0].length);
  if (!trailingOnlyCommentsOrSpace(trailing)) return { kind: "invalid", why: "the sourceMetadata payload must appear at the end of the comment" };
  const text = strictBase64(m[1]!);
  if (text === null) return { kind: "invalid", why: "the sourceMetadata payload is not valid base64 (or is too large)" };
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { kind: "invalid", why: "the sourceMetadata payload is not JSON" };
  }
  // A payload with no `pullRequestReviewMetadata` key is another Linear Agent comment (an acknowledgement, a confirmation prompt), not a review.
  if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) && !("pullRequestReviewMetadata" in parsed)) return { kind: "none" };
  const decoded = decodeReviewMetadata(parsed);
  if (Result.isFailure(decoded)) return { kind: "invalid", why: `the sourceMetadata payload is not pullRequestReviewMetadata v1: ${decoded.failure.message}` };
  const prm = decoded.success.pullRequestReviewMetadata;
  return { kind: "ok", runState: prm.runState ?? null, headSha: prm.headSha ?? null, findings: prm.findings === undefined ? null : prm.findings.map(findingOf) };
}

/** The Linear review link a comment body names, or null. */
export function reviewUrlOf(body: string): string | null {
  return REVIEW_URL.exec(body)?.[0] ?? null;
}

/** Whether `c` was posted by the Linear Review GitHub App bot (`linear-code[bot]`, and `authorType === "Bot"` whenever supplied). */
export function isLinearReviewAuthor(c: Pick<LinearReviewComment, "author" | "authorType">): boolean {
  return LINEAR_REVIEW_AUTHORS.has(c.author) && (c.authorType === undefined || c.authorType === "Bot");
}

/** Whether a comment is a request for a Linear Review run (a non-bot comment starting `@linear review`). */
export function isLinearReviewTrigger(c: LinearReviewComment): boolean {
  return !isLinearReviewAuthor(c) && TRIGGER.test(c.body.trimStart());
}

const cmpNs = (a: bigint, b: bigint): number => (a < b ? -1 : a > b ? 1 : 0);

/** Whether a decoded review comment represents a genuinely completed run (never stopped, in-progress, or unrecognized runState). */
function isCompletedRun(
  r: { readonly c: LinearReviewComment; readonly meta: DecodedMetadata },
): r is {
  readonly c: LinearReviewComment;
  readonly meta: Extract<DecodedMetadata, { readonly kind: "ok" }> & { readonly headSha: string; readonly findings: ReadonlyArray<LinearReviewFinding> };
} {
  return (
    r.meta.kind === "ok" &&
    r.meta.headSha !== null &&
    r.meta.findings !== null &&
    (r.meta.runState === null || r.meta.runState === "completed") &&
    !STOPPED_BADGE.test(r.c.body)
  );
}

/**
 * Classify a pull request's comments for a Linear Review of `headSha` (40-hex). A completed review
 * of this head wins; otherwise the latest review comment and any trigger newer than it decide.
 */
export function classifyLinearReview(input: {
  readonly comments: ReadonlyArray<LinearReviewComment>;
  readonly headSha: string;
  /** When the head commit was made: a request older than it asked for an earlier head, so it never waits on this one. */
  readonly headCommittedAt?: string | undefined;
}): LinearReviewState {
  const head = input.headSha.toLowerCase();
  const headCommittedNs = input.headCommittedAt === undefined ? null : parseTimestampNs(input.headCommittedAt);
  if (!SHA40.test(head)) return { state: "unknown", why: `head ${input.headSha} is not a 40-hex commit sha` };
  const bots = input.comments.filter(isLinearReviewAuthor);
  const rawReviews = bots
    .map((c) => ({ c, meta: decodeSourceMetadata(c.body) }))
    .filter((r) => r.meta.kind !== "none" || STOPPED_BADGE.test(r.c.body) || saysCredits(r.c.body));
  const reviews: Array<{ readonly c: LinearReviewComment; readonly meta: DecodedMetadata; readonly updatedNs: bigint }> = [];
  for (const r of rawReviews) {
    const updatedNs = parseTimestampNs(r.c.updatedAt);
    if (updatedNs === null) {
      return { state: "unknown", why: `the review comment ${r.c.id} carries an unparseable updatedAt timestamp`, commentId: r.c.id };
    }
    reviews.push({ ...r, updatedNs });
  }
  // At equal updatedAt seconds, non-completed/invalid comments sort after completed ones so fail-closed states win as `latest`.
  reviews.sort((a, b) => cmpNs(a.updatedNs, b.updatedNs) || (isCompletedRun(a) === isCompletedRun(b) ? 0 : isCompletedRun(a) ? -1 : 1));

  const done = reviews.filter((r) => isCompletedRun(r) && r.meta.headSha === head).at(-1);
  const supersededByNonCompleted = done !== undefined && reviews.some((r) => r !== done && r.updatedNs >= done.updatedNs && !isCompletedRun(r));
  if (done !== undefined && isCompletedRun(done) && !supersededByNonCompleted) {
    const findings = done.meta.findings;
    const header = OPEN_HEADER.exec(done.c.body);
    if (header !== null && Number(header[1]) !== findings.length) {
      return { state: "unknown", why: `the comment says ${header[1]} open but its metadata lists ${findings.length} finding(s)`, commentId: done.c.id };
    }
    return { state: "completed", headSha: head, reviewUrl: reviewUrlOf(done.c.body), openCount: findings.length, findings, commentId: done.c.id };
  }

  const latest = reviews.at(-1);
  const triggers: Array<{ readonly c: LinearReviewComment; readonly createdNs: bigint }> = [];
  for (const c of input.comments.filter(isLinearReviewTrigger)) {
    const createdNs = parseTimestampNs(c.createdAt);
    if (createdNs === null) {
      return { state: "unknown", why: `the trigger comment ${c.id} carries an unparseable createdAt timestamp`, commentId: c.id };
    }
    if (headCommittedNs !== null && createdNs < headCommittedNs) continue;
    triggers.push({ c, createdNs });
  }
  triggers.sort((a, b) => cmpNs(a.createdNs, b.createdNs));
  const trigger = triggers.at(-1);
  if (trigger !== undefined && (latest === undefined || trigger.createdNs > latest.updatedNs)) {
    return { state: "in-progress", why: `a '${LINEAR_REVIEW_TRIGGER}' request (comment ${trigger.c.id}, ${trigger.c.createdAt}) has no review after it yet` };
  }
  if (latest === undefined) return { state: "not-requested", staleHead: null };
  const { c, meta } = latest;
  if (meta.kind === "invalid") return { state: "unknown", why: meta.why, commentId: c.id };
  if ((meta.kind === "ok" && meta.runState === "stopped") || STOPPED_BADGE.test(c.body)) {
    return { state: "stopped", reviewUrl: reviewUrlOf(c.body), commentId: c.id };
  }
  if (isCompletedRun(latest)) return { state: "not-requested", staleHead: latest.meta.headSha };
  if (meta.kind === "none" && saysCredits(c.body)) return { state: "credits-exhausted", commentId: c.id };
  if (meta.kind === "ok" && meta.runState !== null && IN_PROGRESS_RUN_STATES.has(meta.runState)) {
    // A run still reading active on an earlier head is no run of this one.
    if (meta.headSha !== null && meta.headSha !== head) return { state: "not-requested", staleHead: meta.headSha };
    return { state: "in-progress", why: `the review comment ${c.id} reads runState ${meta.runState}` };
  }
  return { state: "unknown", why: `the review comment ${c.id} matches no known Linear Review state`, commentId: c.id };
}

/** The `{ pr, headSha }` a receipt names in its one `pr: <N> @ <sha>` evidence line, or null (none, or several that differ). */
export function linearReviewHead(receipt: Pick<GateReceipt, "evidence">): { readonly pr: number; readonly headSha: string } | null {
  const found = new Map<string, { pr: number; headSha: string }>();
  for (const e of receipt.evidence) {
    if (e.kind !== "text" || !("content" in e) || typeof e.content !== "string") continue;
    for (const line of e.content.split(/\r\n|\r|\n/)) {
      const m = HEAD_LINE.exec(line.trim());
      if (m !== null) found.set(`${m[1]}@${m[2]}`, { pr: Number(m[1]), headSha: m[2]! });
    }
  }
  return found.size === 1 ? [...found.values()][0]! : null;
}

/** The evidence lines a `linear-review` receipt carries for a completed review (the first binds it to the head). */
export function linearReviewEvidence(pr: number, review: Extract<LinearReviewState, { state: "completed" }>): string[] {
  return [
    `pr: ${pr} @ ${review.headSha}`,
    `review: ${review.reviewUrl ?? "(no link in the comment)"}`,
    `findings: ${review.openCount} open`,
    ...review.findings.map((f) => `finding: ${f.severity} ${f.id} ${f.title}`),
  ];
}
