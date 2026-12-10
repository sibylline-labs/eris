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
 *  - `completed` is returned only for a decoded, validated payload whose `headSha` is the target head;
 *    a review of another head is never a pass (`not-requested`, or `in-progress` while a trigger waits).
 *  - The visible `**Linear Review** · N open` header, when present, must equal `findings.length`.
 *  - Anything this module cannot read (malformed base64 or JSON, an unknown `version`, a payload past
 *    `METADATA_MAX_CHARS`, an unrecognised state) is `unknown`, never a pass.
 *  - A receipt binds to a head only through exactly one `pr: <N> @ <40-hex>` evidence line.
 */

import type { GateReceipt } from "./receipt";

/** The gate a Linear Review receipt is recorded under. */
export const LINEAR_REVIEW_GATE = "linear-review";

/** Review gates whose evidence comes from an external reviewer: no review-report@1, bound by `pr: <N> @ <sha>`. */
export const EXTERNAL_REVIEW_GATES: ReadonlySet<string> = new Set([LINEAR_REVIEW_GATE]);

/** The comment a Linear Review run is requested with (Manual mode). */
export const LINEAR_REVIEW_TRIGGER = "@linear review";

/** The GitHub login Linear Review comments under. */
export const LINEAR_REVIEW_AUTHORS: ReadonlySet<string> = new Set(["linear-code[bot]", "linear-code"]);

/** The most base64 characters a metadata payload may carry before it reads `unknown`. */
export const METADATA_MAX_CHARS = 262_144;

/** The most characters of a finding's title kept in a receipt. */
const TITLE_MAX = 200;

const SHA40 = /^[0-9a-f]{40}$/;
const METADATA = /<!--\s*linear:sourceMetadata:([^\s>]*)\s*-->/;
const STOPPED_BADGE = /review-stopped\.svg/;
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

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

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

/** The finding list, validated; null when any entry is not a finding. */
function findingsOf(raw: unknown): LinearReviewFinding[] | null {
  if (!Array.isArray(raw)) return null;
  const out: LinearReviewFinding[] = [];
  for (const f of raw) {
    if (!isRecord(f) || typeof f.id !== "string" || f.id === "") return null;
    const title = typeof f.title === "string" ? f.title.replace(/\s+/g, " ").trim().slice(0, TITLE_MAX) : "";
    const severity = typeof f.severity === "string" && /^[a-z-]{1,20}$/.test(f.severity) ? f.severity : "unknown";
    out.push({ id: f.id, title, severity });
  }
  return out;
}

/** The `linear:sourceMetadata` payload of a comment body: none, invalid (why), or its review fields. */
export function decodeSourceMetadata(body: string): DecodedMetadata {
  const m = METADATA.exec(body);
  if (m === null) return { kind: "none" };
  const text = strictBase64(m[1]!);
  if (text === null) return { kind: "invalid", why: "the sourceMetadata payload is not valid base64 (or is too large)" };
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { kind: "invalid", why: "the sourceMetadata payload is not JSON" };
  }
  if (!isRecord(parsed) || !isRecord(parsed.pullRequestReviewMetadata)) return { kind: "invalid", why: "the sourceMetadata payload has no pullRequestReviewMetadata" };
  const prm = parsed.pullRequestReviewMetadata;
  if (prm.version !== 1) return { kind: "invalid", why: `pullRequestReviewMetadata.version ${JSON.stringify(prm.version)} is not 1` };
  const runState = typeof prm.runState === "string" ? prm.runState : null;
  if (prm.runState !== undefined && runState === null) return { kind: "invalid", why: "runState is not a string" };
  let headSha: string | null = null;
  if (prm.headSha !== undefined) {
    if (typeof prm.headSha !== "string" || !SHA40.test(prm.headSha)) return { kind: "invalid", why: "headSha is not a 40-hex commit sha" };
    headSha = prm.headSha;
  }
  let findings: LinearReviewFinding[] | null = null;
  if (prm.findings !== undefined) {
    findings = findingsOf(prm.findings);
    if (findings === null) return { kind: "invalid", why: "findings is not a list of findings" };
  }
  return { kind: "ok", runState, headSha, findings };
}

/** The Linear review link a comment body names, or null. */
export function reviewUrlOf(body: string): string | null {
  return REVIEW_URL.exec(body)?.[0] ?? null;
}

/** Whether a comment is a request for a Linear Review run (a non-bot comment starting `@linear review`). */
export function isLinearReviewTrigger(c: LinearReviewComment): boolean {
  return !LINEAR_REVIEW_AUTHORS.has(c.author) && TRIGGER.test(c.body.trimStart());
}

const byUpdated = (a: LinearReviewComment, b: LinearReviewComment) => (a.updatedAt < b.updatedAt ? -1 : a.updatedAt > b.updatedAt ? 1 : 0);

/**
 * Classify a pull request's comments for a Linear Review of `headSha` (40-hex). A completed review
 * of this head wins; otherwise the latest review comment and any trigger newer than it decide.
 */
export function classifyLinearReview(input: { readonly comments: ReadonlyArray<LinearReviewComment>; readonly headSha: string }): LinearReviewState {
  const head = input.headSha.toLowerCase();
  if (!SHA40.test(head)) return { state: "unknown", why: `head ${input.headSha} is not a 40-hex commit sha` };
  const bots = input.comments.filter((c) => LINEAR_REVIEW_AUTHORS.has(c.author)).sort(byUpdated);
  const reviews = bots.map((c) => ({ c, meta: decodeSourceMetadata(c.body) })).filter((r) => r.meta.kind !== "none" || STOPPED_BADGE.test(r.c.body) || saysCredits(r.c.body));

  const done = reviews.filter((r) => r.meta.kind === "ok" && r.meta.headSha === head && r.meta.findings !== null).at(-1);
  if (done !== undefined && done.meta.kind === "ok") {
    const findings = done.meta.findings!;
    const header = OPEN_HEADER.exec(done.c.body);
    if (header !== null && Number(header[1]) !== findings.length) {
      return { state: "unknown", why: `the comment says ${header[1]} open but its metadata lists ${findings.length} finding(s)`, commentId: done.c.id };
    }
    return { state: "completed", headSha: head, reviewUrl: reviewUrlOf(done.c.body), openCount: findings.length, findings, commentId: done.c.id };
  }

  const latest = reviews.at(-1);
  const trigger = input.comments.filter(isLinearReviewTrigger).sort(byUpdated).at(-1);
  if (trigger !== undefined && (latest === undefined || trigger.createdAt > latest.c.updatedAt)) {
    return { state: "in-progress", why: `a '${LINEAR_REVIEW_TRIGGER}' request (comment ${trigger.id}, ${trigger.createdAt}) has no review after it yet` };
  }
  if (latest === undefined) return { state: "not-requested", staleHead: null };
  const { c, meta } = latest;
  if (meta.kind === "invalid") return { state: "unknown", why: meta.why, commentId: c.id };
  if (meta.kind === "ok" && meta.runState === "stopped") return { state: "stopped", reviewUrl: reviewUrlOf(c.body), commentId: c.id };
  if (meta.kind === "none" && STOPPED_BADGE.test(c.body)) return { state: "stopped", reviewUrl: reviewUrlOf(c.body), commentId: c.id };
  if (meta.kind === "ok" && meta.headSha !== null && meta.findings !== null) return { state: "not-requested", staleHead: meta.headSha };
  if (meta.kind === "none" && saysCredits(c.body)) return { state: "credits-exhausted", commentId: c.id };
  if (meta.kind === "ok" && meta.headSha === null && meta.runState !== null) return { state: "in-progress", why: `the review comment ${c.id} reads runState ${meta.runState}` };
  return { state: "unknown", why: `the review comment ${c.id} matches no known Linear Review state`, commentId: c.id };
}

/** The `{ pr, headSha }` a receipt names in its one `pr: <N> @ <sha>` evidence line, or null (none, or several that differ). */
export function linearReviewHead(receipt: Pick<GateReceipt, "evidence">): { readonly pr: number; readonly headSha: string } | null {
  const found = new Map<string, { pr: number; headSha: string }>();
  for (const e of receipt.evidence) {
    if (e.kind !== "text" || !("content" in e) || typeof e.content !== "string") continue;
    for (const line of e.content.split("\n")) {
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
