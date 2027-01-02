/**
 * `eris gate linear-review` and its parser (`packages/gates-contract/src/linear-review.ts`,
 * `plugins/gate/linear-review.ts`): a Linear Review comment is read fail closed, a review of another
 * head never passes, and the `@linear review` trigger is posted at most once per head, since each
 * run bills.
 *
 * Comment bodies follow the shapes Linear Review writes (a completed review carries
 * `linear:sourceMetadata` with `headSha` and `findings[]`; a stopped one `runState: "stopped"` and
 * the stopped badge). `gh` and the gate store are fakes behind `LinearReviewIo`.
 */

import { describe, expect, it } from "bun:test";
import { classifyLinearReview, decodeSourceMetadata, isLinearReviewAuthor, LINEAR_REVIEW_AUTHORS, type LinearReviewComment, linearReviewEvidence, linearReviewHead } from "eris/gates-contract";
import { GateFailure } from "../plugins/gate/failure";
import { linearReview, type LinearReviewInput, type LinearReviewIo } from "../plugins/gate/linear-review";
import type { RunResult } from "../src/cli/plugin";

const HEAD = "a".repeat(40);
const OLD = "b".repeat(40);
const BOT = "linear-code[bot]";
/** The tracker host, assembled so no literal workspace URL sits in the tree. */
const HOST = `https://${["linear", "app"].join(".")}`;
const URL = `${HOST}/acme/review/feat-thing-0123456789ab#comment-1`;

const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64");
const meta = (prm: Record<string, unknown>) => `<!-- linear:isThreadRoot -->\n<!-- linear:sourceMetadata:${b64({ id: "x", type: "ai", pullRequestReviewMetadata: { version: 1, ...prm } })} -->`;
const finding = (id: string, title = `finding ${id}`) => ({ id, title, severity: "medium", kind: "behavior", origin: "introduced" });
const completedBody = (headSha: string, findings: ReturnType<typeof finding>[], header = true) =>
  `${header ? `**Linear Review** · ${findings.length} open · [Open in Linear](${URL})\n\n` : ""}${meta({ headSha, findings, followUps: [] })}`;
const stoppedBody = () => `<a href="${URL}"><img src="${HOST}/static/review/light/review-stopped.svg" alt="Linear Review: Review stopped"></a>\n\n${meta({ runState: "stopped" })}`;

let seq = 0;
const at = (min: number) => new Date(Date.UTC(2026, 11, 10, 12, min)).toISOString();
const comment = (author: string, body: string, created: number, updated = created, authorType?: string): LinearReviewComment => ({
  id: String(++seq),
  author,
  ...(authorType !== undefined ? { authorType } : {}),
  body,
  createdAt: at(created),
  updatedAt: at(updated),
});
const linkback = () => comment(BOT, `<!-- linear-linkback -->\n<p><a href="${HOST}/acme/issue/ABC-1">ABC-1</a></p>\n<!-- linear-review-link -->\n<p><a href="${URL}">Review in Linear</a></p>`, 0);

describe("decodeSourceMetadata", () => {
  // admits: boundary-io: a Linear Agent acknowledgement (aiMetadata, no pullRequestReviewMetadata) must be skipped, not read unknown; red if the gate errors while a review is still pending.
  it("a non-review Linear Agent comment is skipped and the pending trigger still waits", () => {
    const ack = `<!-- linear:sourceMetadata:${b64({ type: "ai", aiMetadata: { source: "linear-agent", sourceType: "pullRequestComment" } })} -->`;
    expect(decodeSourceMetadata(ack).kind).toBe("none");
    const s = classifyLinearReview({ headSha: HEAD, comments: [comment("alice", "@linear review", 1), comment(BOT, ack, 2)] });
    expect(s.state).toBe("in-progress");
  });

  // admits: boundary-io: untrusted base64 must decode only when well formed and versioned; anything else must read invalid, never a review.
  it("reads a valid payload and refuses bad base64, non-JSON, an unknown version and a bad head", () => {
    expect(decodeSourceMetadata(completedBody(HEAD, [finding("f1")]))).toMatchObject({ kind: "ok", headSha: HEAD, findings: [{ id: "f1", severity: "medium" }] });
    expect(decodeSourceMetadata("no metadata here")).toEqual({ kind: "none" });
    expect(decodeSourceMetadata("<!-- linear:sourceMetadata:eyJh -->").kind).toBe("invalid");
    expect(decodeSourceMetadata("<!-- linear:sourceMetadata:abcde -->").kind).toBe("invalid");
    expect(decodeSourceMetadata(`<!-- linear:sourceMetadata:${Buffer.from("not json").toString("base64")} -->`).kind).toBe("invalid");
    expect(decodeSourceMetadata(`<!-- linear:sourceMetadata:${b64({ pullRequestReviewMetadata: { version: 2, headSha: HEAD, findings: [] } })} -->`).kind).toBe("invalid");
    expect(decodeSourceMetadata(`<!-- linear:sourceMetadata:${b64({ pullRequestReviewMetadata: { version: 1, headSha: "abc", findings: [] } })} -->`).kind).toBe("invalid");
    const urlSafe = Buffer.from(JSON.stringify({ pullRequestReviewMetadata: { version: 1, headSha: HEAD, findings: [{ id: "f", title: "a>?b" }] } })).toString("base64url");
    expect(decodeSourceMetadata(`<!-- linear:sourceMetadata:${urlSafe} -->`)).toMatchObject({ kind: "ok", headSha: HEAD });
  });
});

describe("classifyLinearReview", () => {
  // admits: boundary-io: the completed state must carry the head, link and findings that the receipt records, and only for the target head.
  it("reads a completed review of the head, with its findings and link", () => {
    const s = classifyLinearReview({ headSha: HEAD, comments: [linkback(), comment(BOT, completedBody(HEAD, [finding("f1"), finding("f2")]), 1, 2)] });
    expect(s).toMatchObject({ state: "completed", headSha: HEAD, openCount: 2, reviewUrl: URL });
    const clean = classifyLinearReview({ headSha: HEAD, comments: [comment(BOT, completedBody(HEAD, [], false), 1)] });
    expect(clean).toMatchObject({ state: "completed", openCount: 0 });
  });

  // admits: boundary-io: a review of an older head, a stopped run, a credit stop or an unreadable comment must never classify as completed.
  it("never reads a stale head, a stopped run, credits or a bad comment as completed", () => {
    expect(classifyLinearReview({ headSha: HEAD, comments: [comment(BOT, completedBody(OLD, []), 1)] })).toEqual({ state: "not-requested", staleHead: OLD });
    expect(classifyLinearReview({ headSha: HEAD, comments: [comment(BOT, stoppedBody(), 1)] }).state).toBe("stopped");
    expect(classifyLinearReview({ headSha: HEAD, comments: [comment(BOT, "Linear Review could not run: your workspace is out of review credits.", 1)] }).state).toBe("credits-exhausted");
    expect(classifyLinearReview({ headSha: HEAD, comments: [comment(BOT, "<!-- linear:sourceMetadata:!!! -->", 1)] }).state).toBe("unknown");
    const mismatch = classifyLinearReview({ headSha: HEAD, comments: [comment(BOT, completedBody(HEAD, [finding("f1")]).replace("1 open", "0 open"), 1)] });
    expect(mismatch.state).toBe("unknown");
    expect(classifyLinearReview({ headSha: HEAD, comments: [comment(BOT, meta({ runState: "running" }), 1)] }).state).toBe("in-progress");
    expect(classifyLinearReview({ headSha: HEAD, comments: [comment("someone", completedBody(HEAD, []), 1)] }).state).toBe("not-requested");
  });

  // admits: algorithmic: stopped, in-progress, or unrecognized runState values and STOPPED_BADGE must never classify as completed (or stale completed) even when headSha and findings are present; types alone cannot enforce multi-field state invariants.
  it("rejects non-completed runState and STOPPED_BADGE even when headSha and findings are present", () => {
    const withBadge = (prm: Record<string, unknown>) =>
      `<a href="${URL}"><img src="${HOST}/static/review/light/review-stopped.svg" alt="Linear Review: Review stopped"></a>\n\n${meta(prm)}`;

    expect(classifyLinearReview({ headSha: HEAD, comments: [comment(BOT, meta({ runState: "stopped", headSha: HEAD, findings: [] }), 1)] }).state).toBe("stopped");
    expect(classifyLinearReview({ headSha: HEAD, comments: [comment(BOT, meta({ runState: "stopped", headSha: OLD, findings: [] }), 1)] }).state).toBe("stopped");
    expect(classifyLinearReview({ headSha: HEAD, comments: [comment(BOT, withBadge({ headSha: HEAD, findings: [] }), 1)] }).state).toBe("stopped");
    expect(classifyLinearReview({ headSha: HEAD, comments: [comment(BOT, withBadge({ runState: "completed", headSha: HEAD, findings: [] }), 1)] }).state).toBe("stopped");
    expect(classifyLinearReview({ headSha: HEAD, comments: [comment(BOT, withBadge({ headSha: OLD, findings: [] }), 1)] }).state).toBe("stopped");

    for (const active of ["running", "in_progress", "in-progress", "pending", "queued"]) {
      expect(classifyLinearReview({ headSha: HEAD, comments: [comment(BOT, meta({ runState: active, headSha: HEAD, findings: [] }), 1)] }).state, active).toBe("in-progress");
      expect(classifyLinearReview({ headSha: HEAD, comments: [comment(BOT, meta({ runState: active, headSha: OLD, findings: [] }), 1)] }), `${active}-old`).toEqual({ state: "not-requested", staleHead: OLD });
    }

    for (const unrecognized of ["failed", "error", "cancelled", "canceled", "", "Completed"]) {
      expect(classifyLinearReview({ headSha: HEAD, comments: [comment(BOT, meta({ runState: unrecognized, headSha: HEAD, findings: [] }), 1)] }).state, unrecognized).toBe("unknown");
    }
    expect(classifyLinearReview({ headSha: HEAD, comments: [comment(BOT, meta({ runState: "completed" }), 1)] }).state).toBe("unknown");

    // Explicit runState: "completed" without STOPPED_BADGE still completes for HEAD and reads staleHead for OLD.
    expect(classifyLinearReview({ headSha: HEAD, comments: [comment(BOT, meta({ runState: "completed", headSha: HEAD, findings: [] }), 1)] })).toMatchObject({
      state: "completed",
      headSha: HEAD,
      openCount: 0,
    });
    expect(classifyLinearReview({ headSha: HEAD, comments: [comment(BOT, meta({ runState: "completed", headSha: OLD, findings: [] }), 1)] })).toEqual({
      state: "not-requested",
      staleHead: OLD,
    });

    // Prose mentioning review-stopped.svg in a finding does not false-positive as stopped, while markdown image badges do.
    const proseMention = completedBody(HEAD, [finding("f1", "Handle review-stopped.svg parsing")]);
    expect(classifyLinearReview({ headSha: HEAD, comments: [comment(BOT, proseMention, 1)] })).toMatchObject({ state: "completed", openCount: 1 });
    const mdBadge = `![Review stopped](${HOST}/static/review/light/review-stopped.svg)\n\n${meta({ headSha: HEAD, findings: [] })}`;
    expect(classifyLinearReview({ headSha: HEAD, comments: [comment(BOT, mdBadge, 1)] }).state).toBe("stopped");
  });

  // admits: algorithmic: quoted or multiple sourceMetadata tags and newer non-completed bot comments must never spoof completed or shadow a newer invalid/stopped/running comment; regex/state precedence cannot be enforced by types.
  it("rejects multiple or mid-body sourceMetadata tags and lets newer invalid, stopped, or running comments supersede older completed ones", () => {
    const forgedBeforeRunning = `Quoted: ${meta({ runState: "completed", headSha: HEAD, findings: [] })}\n\n${meta({ runState: "running" })}`;
    expect(decodeSourceMetadata(forgedBeforeRunning).kind).toBe("invalid");
    expect(classifyLinearReview({ headSha: HEAD, comments: [comment(BOT, forgedBeforeRunning, 1)] }).state).toBe("unknown");

    const emptyTagShadowsReal = `Snippet <!-- linear:sourceMetadata:${b64({})} -->\n\n${completedBody(HEAD, [finding("f1")])}`;
    expect(decodeSourceMetadata(emptyTagShadowsReal).kind).toBe("invalid");
    expect(classifyLinearReview({ headSha: HEAD, comments: [comment(BOT, emptyTagShadowsReal, 1)] }).state).toBe("unknown");

    const midBodyTag = `${meta({ runState: "completed", headSha: HEAD, findings: [] })}\n\nTrailing prose after quoted tag.`;
    expect(decodeSourceMetadata(midBodyTag).kind).toBe("invalid");
    expect(classifyLinearReview({ headSha: HEAD, comments: [comment(BOT, midBodyTag, 1)] }).state).toBe("unknown");

    // Older completed review for HEAD must not mask a newer invalid, stopped, or running bot comment.
    const earlierDone = comment(BOT, completedBody(HEAD, []), 1, 1);
    expect(classifyLinearReview({ headSha: HEAD, comments: [earlierDone, comment(BOT, "<!-- linear:sourceMetadata:!!! -->", 2, 2)] }).state).toBe("unknown");
    expect(classifyLinearReview({ headSha: HEAD, comments: [earlierDone, comment(BOT, stoppedBody(), 2, 2)] }).state).toBe("stopped");
    expect(classifyLinearReview({ headSha: HEAD, comments: [earlierDone, comment(BOT, meta({ runState: "running", headSha: HEAD, findings: [] }), 2, 2)] }).state).toBe("in-progress");
  });

  // admits: boundary-io: a branch named for credits in a link must not read as a credit stop (the linkback comment carries the review URL slug).
  it("ignores a credits word that only appears in a link", () => {
    const c = comment(BOT, `<!-- linear-review-link -->\n<p><a href="${HOST}/acme/review/fix-out-of-credits-banner-1234">Review in Linear</a></p>`, 1);
    expect(classifyLinearReview({ headSha: HEAD, comments: [c] }).state).toBe("not-requested");
  });

  // admits: integration: a trigger newer than every review comment is a request in flight, which the verb waits on instead of posting again.
  it("reads a trigger newer than the latest review as in flight, and an older one as spent", () => {
    const stale = comment(BOT, completedBody(OLD, []), 1, 3);
    expect(classifyLinearReview({ headSha: HEAD, comments: [stale, comment("dev", "@linear review", 5)] }).state).toBe("in-progress");
    expect(classifyLinearReview({ headSha: HEAD, comments: [comment("dev", "@linear review", 0), stale] }).state).toBe("not-requested");
    expect(classifyLinearReview({ headSha: HEAD, comments: [comment(BOT, stoppedBody(), 1), comment("dev", "@Linear Review please", 2)] }).state).toBe("in-progress");
  });

  // admits: boundary-io: a run still reading active on an earlier head, or a request made before the head commit, must not hold a newer head in-progress forever (the verb would never post); red if either reads in-progress.
  it("never waits on a prior head's active run or a request older than the head commit", () => {
    const running = comment(BOT, meta({ runState: "running", headSha: OLD }), 2);
    expect(classifyLinearReview({ headSha: HEAD, comments: [comment("dev", "@linear review", 1), running] })).toEqual({ state: "not-requested", staleHead: OLD });
    const stuck = [comment("dev", "@linear review", 1), comment(BOT, "Confirmation required", 2)];
    expect(classifyLinearReview({ headSha: HEAD, comments: stuck }).state).toBe("in-progress");
    expect(classifyLinearReview({ headSha: HEAD, comments: stuck, headCommittedAt: at(5) })).toEqual({ state: "not-requested", staleHead: null });
    expect(classifyLinearReview({ headSha: HEAD, comments: [comment("dev", "@linear review", 6)], headCommittedAt: at(5) }).state).toBe("in-progress");
  });

  // admits: boundary-io: GitHub REST comments from non-bot users or plain linear-code must never spoof Linear Review verdicts; runtime author and user.type validation cannot be held by types.
  it("requires bot identity: rejects plain linear-code login and non-Bot authorType", () => {
    expect(LINEAR_REVIEW_AUTHORS.has("linear-code")).toBe(false);
    expect(LINEAR_REVIEW_AUTHORS.has(BOT)).toBe(true);
    expect(isLinearReviewAuthor({ author: BOT, authorType: "Bot" })).toBe(true);
    expect(isLinearReviewAuthor({ author: BOT, authorType: "User" })).toBe(false);
    expect(isLinearReviewAuthor({ author: BOT, authorType: "" })).toBe(false);
    expect(isLinearReviewAuthor({ author: "linear-code", authorType: "Bot" })).toBe(false);

    expect(classifyLinearReview({ headSha: HEAD, comments: [comment("linear-code", completedBody(HEAD, []), 1, 1, "Bot")] }).state).toBe("not-requested");
    expect(classifyLinearReview({ headSha: HEAD, comments: [comment("linear-code", completedBody(HEAD, []), 1)] }).state).toBe("not-requested");
    expect(classifyLinearReview({ headSha: HEAD, comments: [comment(BOT, completedBody(HEAD, []), 1, 1, "User")] }).state).toBe("not-requested");
    expect(classifyLinearReview({ headSha: HEAD, comments: [comment(BOT, completedBody(HEAD, []), 1, 1, "")] }).state).toBe("not-requested");
    expect(classifyLinearReview({ headSha: HEAD, comments: [comment(BOT, completedBody(HEAD, []), 1, 1, "Bot")] })).toMatchObject({ state: "completed", openCount: 0 });
  });

  // admits: algorithmic: chronological sorting of triggers by createdAt vs updatedAt and nanosecond UTC comparison prevent trigger masking and format skew.
  it("sorts triggers by createdAt so editing an older trigger cannot mask a newer request and fails closed on invalid review timestamps", () => {
    const editedOlderTrigger = comment("dev", "@linear review", 1, 10);
    const staleReview = comment(BOT, completedBody(OLD, []), 2, 3, "Bot");
    const newerTrigger = comment("dev", "@linear review", 5, 5);
    expect(classifyLinearReview({ headSha: HEAD, comments: [editedOlderTrigger, staleReview, newerTrigger] }).state).toBe("in-progress");

    // Identical UTC instant formatted without vs with fractional seconds must not falsely treat trigger as newer.
    const sameInstantReview: LinearReviewComment = {
      id: "r1",
      author: BOT,
      authorType: "Bot",
      body: completedBody(OLD, []),
      createdAt: "2026-12-10T12:05:00.000Z",
      updatedAt: "2026-12-10T12:05:00.000Z",
    };
    const sameInstantTrigger: LinearReviewComment = {
      id: "t1",
      author: "dev",
      authorType: "User",
      body: "@linear review",
      createdAt: "2026-12-10T12:05:00Z",
      updatedAt: "2026-12-10T12:05:00Z",
    };
    expect(classifyLinearReview({ headSha: HEAD, comments: [sameInstantReview, sameInstantTrigger] }).state).toBe("not-requested");

    // Unparseable review updatedAt or trigger createdAt must fail closed to unknown rather than silently mis-sorting or dropping.
    const badTimestamp: LinearReviewComment = {
      id: "r2",
      author: BOT,
      authorType: "Bot",
      body: completedBody(HEAD, []),
      createdAt: "2026-12-10T12:05:00Z",
      updatedAt: "not-a-timestamp",
    };
    expect(classifyLinearReview({ headSha: HEAD, comments: [badTimestamp] }).state).toBe("unknown");

    const badTriggerTimestamp: LinearReviewComment = {
      id: "t2",
      author: "dev",
      authorType: "User",
      body: "@linear review",
      createdAt: "not-a-timestamp",
      updatedAt: "2026-12-10T12:05:00Z",
    };
    expect(classifyLinearReview({ headSha: HEAD, comments: [badTriggerTimestamp] }).state).toBe("unknown");

    // Same-second updatedAt tie: an earlier-listed stopped/invalid review comment in the same second must still supersede completed.
    const sameSecStopped = comment(BOT, stoppedBody(), 1, 5, "Bot");
    const sameSecDone = comment(BOT, completedBody(HEAD, []), 5, 5, "Bot");
    expect(classifyLinearReview({ headSha: HEAD, comments: [sameSecStopped, sameSecDone] }).state).toBe("stopped");
  });
});

describe("linearReviewHead", () => {
  // admits: boundary-io: the unlock check binds the receipt to the head through this line; two differing lines must bind nothing.
  it("reads exactly one pr line, and nothing from two that differ", () => {
    const t = (content: string) => ({ kind: "text" as const, content, sha256: "0".repeat(64) });
    expect(linearReviewHead({ evidence: [t(`pr: 7 @ ${HEAD}`), t("findings: 0 open")] })).toEqual({ pr: 7, headSha: HEAD });
    expect(linearReviewHead({ evidence: [t(`pr: 7 @ ${HEAD}`), t(`pr: 7 @ ${OLD}`)] })).toBeNull();
    expect(linearReviewHead({ evidence: [t("findings: 0 open")] })).toBeNull();
    const s = classifyLinearReview({ headSha: HEAD, comments: [comment(BOT, completedBody(HEAD, [finding("f1", "Bad | thing")]), 1)] });
    if (s.state !== "completed") throw new Error(s.state);
    expect(linearReviewEvidence(7, s)).toEqual([`pr: 7 @ ${HEAD}`, `review: ${URL}`, "findings: 1 open", "finding: medium f1 Bad | thing"]);
  });

  // admits: boundary-io: splitting only on "\n" or /\r\n|\n/ lets a conflicting pr: line hide behind a bare "\r" (especially after a non-"pr:" prefix), so the unlock check would bind the first head instead of failing closed; red on both split("\n") and split(/\r\n|\n/).
  it("splits CRLF and bare CR cleanly and returns null when a conflicting pr line hides behind a bare CR prefix", () => {
    const t = (content: string) => ({ kind: "text" as const, content, sha256: "0".repeat(64) });
    expect(linearReviewHead({ evidence: [t(`pr: 7 @ ${HEAD}\r\nfindings: 0 open`)] })).toEqual({ pr: 7, headSha: HEAD });
    expect(linearReviewHead({ evidence: [t(`pr: 7 @ ${HEAD}\rfindings: 0 open`)] })).toEqual({ pr: 7, headSha: HEAD });
    expect(linearReviewHead({ evidence: [t(`pr: 7 @ ${HEAD}\r\npr: 8 @ ${OLD}`)] })).toBeNull();
    expect(linearReviewHead({ evidence: [t(`pr: 7 @ ${HEAD}\rpr: 8 @ ${OLD}`)] })).toBeNull();
    expect(linearReviewHead({ evidence: [t(`pr: 441 @ ${HEAD}\nfoo\rpr: 442 @ ${OLD}`)] })).toBeNull();
    expect(linearReviewHead({ evidence: [t(`pr: 441 @ ${HEAD}\nfoo\rpr: 441 @ ${OLD}`)] })).toBeNull();
  });
});

/** A fake PR: its head, its comments, and every gh call and record made against it. */
function fakePr(start: { head?: string; comments?: LinearReviewComment[]; open?: boolean } = {}) {
  const pr = { head: start.head ?? HEAD, comments: [...(start.comments ?? [])], open: start.open ?? true, calls: [] as string[][], records: [] as { verdict: string; evidence: readonly string[]; summary: string }[], clock: 0 };
  /** Called on each sleep: lets a test advance the PR (Linear answers, the head moves). */
  let onSleep: (n: number) => void = () => {};
  let sleeps = 0;
  const res = (stdout: string): RunResult => ({ kind: "ok", code: 0, stdout: Buffer.from(stdout), stderr: Buffer.alloc(0) });
  const io: LinearReviewIo = {
    gh: async (args) => {
      pr.calls.push([...args]);
      if (args[0] === "pr" && args[1] === "view") return res(JSON.stringify({ headRefOid: pr.head, state: pr.open ? "OPEN" : "MERGED" }));
      if (args[0] === "api") return res(pr.comments.map((c) => JSON.stringify(c)).join("\n"));
      if (args[0] === "pr" && args[1] === "comment") {
        pr.comments.push(comment("dev", args[args.indexOf("--body") + 1]!, 10 + pr.calls.length));
        return res("");
      }
      throw new Error(`unexpected gh ${args.join(" ")}`);
    },
    sleep: async (ms) => {
      pr.clock += ms;
      onSleep(++sleeps);
    },
    now: () => pr.clock,
    note: () => {},
    record: async (r) => {
      pr.records.push({ verdict: r.verdict, evidence: r.evidence, summary: r.summary });
      return `rec-${pr.records.length}`;
    },
  };
  return { pr, io, on: (f: (n: number) => void) => void (onSleep = f), posts: () => pr.calls.filter((c) => c[0] === "pr" && c[1] === "comment").length };
}

const INPUT: LinearReviewInput = { issue: "ABC-1", pr: 7, repo: "acme/shop", wait: true, timeoutS: 60, pollS: 15, dryRun: false };

async function failure(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    if (e instanceof GateFailure) return e.failure.slug;
    throw e;
  }
  throw new Error("expected a gate failure");
}

describe("linearReview: the verb", () => {
  // admits: integration: a review already completed for the head must be recorded without buying another run.
  it("records a completed review of the head and posts nothing", async () => {
    const f = fakePr({ comments: [linkback(), comment(BOT, completedBody(HEAD, []), 1, 2)] });
    const out = await linearReview(f.io, INPUT);
    expect(out).toMatchObject({ kind: "recorded", verdict: "PASS", headSha: HEAD, openCount: 0, triggered: false, commentId: "rec-1" });
    expect(f.posts()).toBe(0);
    expect(f.pr.records[0]!.evidence[0]).toBe(`pr: 7 @ ${HEAD}`);
  });

  // admits: integration: the core double-billing guard: one trigger per head, however many polls and runs, then BLOCKING on open findings.
  it("posts once for an unreviewed head, waits, and records BLOCKING; a second run never posts again", async () => {
    const f = fakePr({ comments: [comment(BOT, completedBody(OLD, []), 1)] });
    f.on((n) => {
      if (n === 3) f.pr.comments[0] = { ...f.pr.comments[0]!, body: completedBody(HEAD, [finding("f1"), finding("f2")]), updatedAt: at(40) };
    });
    const out = await linearReview(f.io, INPUT);
    expect(out).toMatchObject({ kind: "recorded", verdict: "BLOCKING", openCount: 2, triggered: true });
    expect(f.posts()).toBe(1);
    expect(f.pr.calls.find((c) => c[1] === "comment")).toEqual(["pr", "comment", "7", "-R", "acme/shop", "--body", "@linear review"]);
    expect(f.pr.records[0]!.summary).toContain("| medium | f2 | finding f2 |");
    await linearReview(f.io, INPUT);
    expect(f.posts()).toBe(1);
  });

  // admits: integration: a request already in flight (a re-run after a timeout, or a human's trigger) must be waited on, never re-posted.
  it("waits on a request in flight without posting, and times out without posting", async () => {
    const f = fakePr({ comments: [comment("dev", "@linear review", 5)] });
    expect(await failure(linearReview(f.io, { ...INPUT, timeoutS: 30 }))).toBe("gate-linear-review-timeout");
    expect(f.posts()).toBe(0);
    expect(await failure(linearReview(f.io, { ...INPUT, wait: false }))).toBe("gate-linear-review-pending");
    expect(f.posts()).toBe(0);
  });

  // admits: integration: a run asked for through Linear leaves no trigger comment, so without --no-request the verb would buy a second run of the same head.
  it("waits for a run requested another way without posting under noRequest", async () => {
    const f = fakePr({ comments: [linkback()] });
    f.on((n) => {
      if (n === 2) f.pr.comments.push(comment(BOT, completedBody(HEAD, []), 20));
    });
    expect(await linearReview(f.io, { ...INPUT, noRequest: true })).toMatchObject({ kind: "recorded", verdict: "PASS", triggered: false });
    expect(f.posts()).toBe(0);
  });

  // admits: boundary-io: a stopped, credit-exhausted or unreadable review must stop the run fail closed, with no trigger and no receipt.
  it("stops on stopped, credits and unknown, posting and recording nothing", async () => {
    for (const [body, slug] of [
      [stoppedBody(), "gate-linear-review-stopped"],
      [meta({ runState: "stopped", headSha: HEAD, findings: [] }), "gate-linear-review-stopped"],
      ["Linear Review is paused: out of review credits.", "gate-linear-review-credits"],
      ["<!-- linear:sourceMetadata:%%% -->", "gate-linear-review-unknown"],
      [meta({ runState: "failed", headSha: HEAD, findings: [] }), "gate-linear-review-unknown"],
    ] as const) {
      const f = fakePr({ comments: [comment(BOT, body, 1)] });
      expect(await failure(linearReview(f.io, INPUT))).toBe(slug);
      expect({ posts: f.posts(), records: f.pr.records.length }).toEqual({ posts: 0, records: 0 });
    }
    const running = fakePr({ comments: [comment(BOT, meta({ runState: "running", headSha: HEAD, findings: [] }), 1)] });
    expect(await failure(linearReview(running.io, { ...INPUT, wait: false }))).toBe("gate-linear-review-pending");
    expect({ posts: running.posts(), records: running.pr.records.length }).toEqual({ posts: 0, records: 0 });
  });

  // admits: integration: a push during the wait makes the pending review stale; recording it would bind a review of old code to the new head.
  it("stops when the head moves while waiting", async () => {
    const f = fakePr();
    f.on(() => void (f.pr.head = OLD));
    expect(await failure(linearReview(f.io, INPUT))).toBe("gate-linear-review-head-moved");
    expect({ posts: f.posts(), records: f.pr.records.length }).toEqual({ posts: 1, records: 0 });
  });

  // admits: integration: --dry-run must neither post nor record; a closed PR is read but never asked for a review.
  it("dry-run posts and records nothing; a closed PR is never triggered", async () => {
    const f = fakePr();
    expect(await linearReview(f.io, { ...INPUT, dryRun: true })).toEqual({ kind: "dry-run", state: "not-requested", headSha: HEAD, wouldTrigger: true });
    expect({ posts: f.posts(), records: f.pr.records.length }).toEqual({ posts: 0, records: 0 });
    const closed = fakePr({ open: false });
    expect(await failure(linearReview(closed.io, INPUT))).toBe("gate-linear-review-gh");
    expect(closed.posts()).toBe(0);
  });

  // admits: boundary-io: gh api commentsOf must forward authorType to reject non-Bot comments and fail closed on non-string authorType.
  it("forwards authorType from gh api comments and refuses non-string authorType", async () => {
    const nonBot = fakePr({ comments: [comment(BOT, completedBody(HEAD, []), 1, 1, "User")] });
    expect(await linearReview(nonBot.io, { ...INPUT, dryRun: true })).toEqual({ kind: "dry-run", state: "not-requested", headSha: HEAD, wouldTrigger: true });

    const res = (stdout: string): RunResult => ({ kind: "ok", code: 0, stdout: Buffer.from(stdout), stderr: Buffer.alloc(0) });
    const badIo: LinearReviewIo = {
      gh: async (args) => {
        if (args[0] === "pr") return res(JSON.stringify({ headRefOid: HEAD, state: "OPEN" }));
        return res(JSON.stringify({ id: "1", author: BOT, authorType: 123, body: completedBody(HEAD, []), createdAt: at(1), updatedAt: at(1) }));
      },
      sleep: async () => {},
      now: () => 0,
      note: () => {},
      record: async () => "rec-1",
    };
    expect(await failure(linearReview(badIo, { ...INPUT, dryRun: true }))).toBe("gate-linear-review-gh");
  });
});
