/**
 * Subscription filters in `eris bus run`, black-box over the daemon's socket and a fake hub:
 * negative subjects, `where`/`exclude` predicates and `--preset tpm` drop an event before any push and
 * mark it handled for that session; `ack_all` and the session-less `ack`/`unwatch` reach a session's
 * stored rows. Ordering proves the zero-wake claim: a session's next event is the next one its filter
 * passes, so nothing it dropped was pushed in between.
 */

import { afterEach, beforeEach, describe, expect, it, setDefaultTimeout } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import { decodeBusEnvelope } from "eris/bus-contract";
import type { BusEnvelope, BusFacts } from "eris/bus-contract";
import { attachSession, requestBus } from "../plugins/bus/client";
import type { BusSession } from "../plugins/bus/client";
import { startBus } from "../plugins/bus/daemon";
import type { BusHandle } from "../plugins/bus/daemon";
import type { LocalEvent, LocalReply, LocalRequest } from "../plugins/bus/local-wire";
import { PRESETS, accepts, formatTerm, parseTerm } from "../plugins/bus/subscription-filter";
import type { SubscriptionTerm } from "../plugins/bus/subscription-filter";
import { termsOf } from "../plugins/bus/verb-subscribe";
import { startBusHub } from "./helpers/bus-hub";
import type { BusHub } from "./helpers/bus-hub";

/** The tracker host an envelope URL must name; `acme` is no real workspace. */
const TRACKER = "https://linear.app";

setDefaultTimeout(60_000);

const TOKEN = `sib_test_${crypto.randomUUID().replaceAll("-", "")}`;
const WAIT_MS = 2000;
const IDENTITY = { version: "v9.9.9", build: "build-a", exe: "/opt/eris/bin/eris" } as const;

let root: string;
let hub: BusHub;
let log = "";
const running: BusHandle[] = [];
const sessions: BusSession[] = [];

/** A Linear comment on `issue` with the class facts the gateway derives (no prose). */
function comment(n: number, facts: BusFacts, issue = "ABC-9", type: BusEnvelope["type"] = "linear.comment"): BusEnvelope {
  return Result.getOrThrow(
    decodeBusEnvelope({
      envelope: "bus-envelope@1",
      type,
      action: type === "linear.comment" ? "create" : "completed",
      subjects: [`linear:issue:${issue}`],
      actor: "cbeb2b49-4949-432d-83ac-e03c02c91079",
      actor_trust: "external",
      url: `${TRACKER}/acme/issue/${issue}`,
      occurred_at: "2026-11-25T10:00:00Z",
      delivery_id: `delivery-${n}`,
      facts,
    }),
  );
}

/** A Linear issue update naming the fields it `changed`. */
function issueUpdate(n: number, changed: BusFacts["changed"]): BusEnvelope {
  return Result.getOrThrow(
    decodeBusEnvelope({
      envelope: "bus-envelope@1",
      type: "linear.issue",
      action: "update",
      subjects: ["linear:issue:ABC-9"],
      actor: "cbeb2b49-4949-432d-83ac-e03c02c91079",
      actor_trust: "external",
      url: `${TRACKER}/acme/issue/ABC-9`,
      occurred_at: "2026-11-25T10:00:00Z",
      delivery_id: `delivery-${n}`,
      facts: { changed },
    }),
  );
}

const RECEIPT_PASS = { comment_kind: "gate_receipt", gate_verdict: "pass" } as const;
const RECEIPT_BLOCKING = { comment_kind: "gate_receipt", gate_verdict: "blocking" } as const;
const HANDBACK = { comment_kind: "handback" } as const;
const DOCTRINE = { comment_kind: "doctrine" } as const;

async function start(): Promise<BusHandle> {
  const bus = await Effect.runPromise(
    startBus({
      dir: join(root, "h", ".eris"),
      identity: IDENTITY,
      login: { url: hub.url, token: TOKEN },
      stderr: (text: string) => void (log += text),
      backoff: () => 10,
      hostname: "test-host",
    }),
  );
  running.push(bus);
  const deadline = Date.now() + WAIT_MS;
  while (!log.includes('"bus.connected"') && Date.now() < deadline) await Bun.sleep(5);
  return bus;
}

async function call(bus: BusHandle, request: LocalRequest): Promise<LocalReply> {
  const reply = await requestBus(bus.socketPath, request);
  if (Result.isFailure(reply)) throw new Error(`requestBus failed: ${JSON.stringify(reply.failure)}`);
  return reply.success;
}

async function attach(bus: BusHandle, pid: number): Promise<() => Promise<LocalEvent>> {
  const attached = await attachSession(bus.socketPath, pid);
  if (Result.isFailure(attached)) throw new Error(`attachSession failed: ${JSON.stringify(attached.failure)}`);
  sessions.push(attached.success);
  const events = attached.success.events[Symbol.asyncIterator]();
  return async () => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`session ${pid}: no event within ${WAIT_MS} ms`)), WAIT_MS);
    });
    try {
      const step = await Promise.race([events.next(), timeout]);
      if (step.done === true) throw new Error(`session ${pid} closed`);
      return step.value;
    } finally {
      clearTimeout(timer);
    }
  };
}

async function subscribeAll(bus: BusHandle, pid: number, terms: readonly string[]): Promise<LocalReply[]> {
  const replies: LocalReply[] = [];
  for (const pattern of terms) replies.push(await call(bus, { op: "subscribe", ancestry: [pid], pattern }));
  return replies;
}

async function pendingIds(bus: BusHandle, pid: number): Promise<number[]> {
  const reply = await call(bus, { op: "pending", ancestry: [pid] });
  if (reply.op !== "pending") throw new Error(JSON.stringify(reply));
  return reply.events.map((e) => e.id);
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "eris-bus-f-"));
  hub = startBusHub();
  log = "";
});

afterEach(async () => {
  for (const session of sessions.splice(0)) session.close();
  for (const bus of running.splice(0)) await bus.stop();
  hub.stop();
  rmSync(root, { recursive: true, force: true });
});

describe("subscription terms (pure)", () => {
  const term = (raw: string): SubscriptionTerm => {
    const t = parseTerm(raw);
    if (t === null) throw new Error(raw);
    return t;
  };

  // admits: algorithmic: precedence wrong (a positive glob beating a negative, an `unless` ignored) silences a hand-back or wakes on a PASS receipt.
  it("negative beats positive, unless beats exclude, and every where must hold", () => {
    const tpm = [term("linear:issue:*"), ...PRESETS.tpm.map(term)];
    expect(accepts(tpm, comment(1, RECEIPT_PASS))).toBe(false);
    expect(accepts(tpm, comment(2, RECEIPT_BLOCKING))).toBe(true);
    expect(accepts(tpm, comment(3, HANDBACK))).toBe(true);
    expect(accepts(tpm, comment(4, {}))).toBe(true);
    expect(accepts(tpm, comment(5, DOCTRINE))).toBe(false);
    expect(accepts(tpm, comment(6, { conclusion: "failure" }, "ABC-9", "gh.check_suite"))).toBe(false);
    expect(accepts([term("linear:issue:*"), term("!linear:issue:ABC-9")], comment(7, HANDBACK))).toBe(false);
    expect(accepts([term("linear:issue:*"), term("!linear:issue:ABC-9")], comment(8, HANDBACK, "ABC-8"))).toBe(true);
    expect(accepts([term("linear:issue:*"), term("where:type=linear.comment"), term("where:comment_kind=handback")], comment(9, HANDBACK))).toBe(true);
    expect(accepts([term("linear:issue:*"), term("where:type=linear.comment"), term("where:comment_kind=handback")], comment(10, {}))).toBe(false);
    expect(accepts([term("!linear:issue:*")], comment(11, HANDBACK))).toBe(false);
  });

  // admits: algorithmic: the tracker-churn exclude drops a pure assignee/cycle/delegate/description/estimate/labels/title update, or lets one that also moved state, parent or a project, or an urgent or high priority, go quiet.
  it("--preset tpm drops a Linear update that only changed churn fields, never one that also changed a structural field", () => {
    const tpm = [term("linear:issue:*"), ...PRESETS.tpm.map(term)];
    for (const noise of [["delegate"], ["cycle"], ["labels", "assignee"], ["labels", "title"], ["description"], ["delegate", "priority"]] as const) {
      expect(accepts(tpm, issueUpdate(20, [...noise]))).toBe(false);
    }
    for (const real of [["cycle", "state"], ["state"], ["parent", "title"], ["project"]] as const) {
      expect(accepts(tpm, issueUpdate(21, [...real]))).toBe(true);
    }
    expect(accepts(tpm, comment(22, HANDBACK))).toBe(true);
  });

  /** A `ci.run` envelope in `action`, on the subjects an emitter sends. */
  const ciRun = (n: number, action: BusEnvelope["action"], subjects = ["ci:run:ci-run-7", "gh:repo:acme/app", "gh:pr:acme/app#12", "linear:issue:ABC-9"]): BusEnvelope =>
    Result.getOrThrow(
      decodeBusEnvelope({
        envelope: "bus-envelope@1",
        type: "ci.run",
        action,
        subjects,
        actor: "ci-runner",
        actor_trust: "ours",
        url: "https://github.com/acme/app/pull/12",
        occurred_at: "2026-12-16T09:00:00Z",
        delivery_id: `ci-${n}`,
        facts: action === "failed" ? { failed_gate: "typecheck", ref: "refs/heads/feature/x" } : {},
      }),
    );

  // admits: algorithmic: --preset tpm lets queued/running ci.run wake a TPM, drops a failed run, or wakes on a passed run through a bare linear:issue subscription.
  it("--preset tpm drops ci.run progress, always wakes on a failed run, and wakes on a passed run only for an explicit gh:pr or ci:run subscription", () => {
    const hold = (...subjects: string[]) => [...subjects.map(term), ...PRESETS.tpm.map(term)];
    for (const subs of [["linear:issue:*"], ["linear:issue:*", "gh:pr:acme/app#12"], ["ci:run:*"]]) {
      expect(accepts(hold(...subs), ciRun(1, "queued"))).toBe(false);
      expect(accepts(hold(...subs), ciRun(2, "running"))).toBe(false);
      expect(accepts(hold(...subs), ciRun(3, "failed"))).toBe(true);
    }
    expect(accepts(hold("linear:issue:*"), ciRun(4, "passed"))).toBe(false);
    expect(accepts(hold("linear:issue:*"), ciRun(5, "cancelled"))).toBe(false);
    expect(accepts(hold("linear:issue:*", "gh:pr:acme/app#12"), ciRun(6, "passed"))).toBe(true);
    expect(accepts(hold("ci:run:ci-run-7"), ciRun(7, "passed"))).toBe(true);
    expect(accepts(hold("gh:pr:*"), ciRun(8, "cancelled"))).toBe(true);
    expect(accepts(hold("gh:repo:acme/app"), ciRun(9, "passed"))).toBe(false);
    expect(accepts([term("linear:issue:*")], ciRun(10, "queued"))).toBe(true);
  });

  // admits: boundary-io: the unless-subscribed term written two ways kept twice, an empty or non-glob prefix accepted (fail open), or it dropped on a round trip.
  it("writes unless-subscribed canonically and refuses a bad prefix", () => {
    const written = "exclude:type=ci.run|unless:action=failed|unless-subscribed:gh:pr:,ci:run:";
    expect(formatTerm(term(written))).toBe(written);
    expect(formatTerm(term("exclude:type=ci.run|unless-subscribed:ci:run:"))).toBe("exclude:type=ci.run|unless-subscribed:ci:run:");
    for (const bad of ["exclude:type=ci.run|unless-subscribed:", "exclude:type=ci.run|unless-subscribed:bogus:", "exclude:type=ci.run|unless-subscribed:gh:pr:,", "exclude:type=ci.run|unless-subscribed:*"]) expect(parseTerm(bad)).toBeNull();
  });

  // admits: boundary-io: a typo'd field or value accepted as a filter that matches nothing (fail open), or two spellings of one filter kept twice.
  it("refuses an unknown field or value and writes one canonical form; flags expand through it", () => {
    for (const bad of ["where:bogus=x", "exclude:type=gh.nope", "exclude:comment_kind=", "where:=x", "!*", "exclude:type=gh.check_suite|unless:x=y"]) expect(parseTerm(bad)).toBeNull();
    expect(formatTerm(term("exclude:comment_kind=doctrine,gate_receipt,doctrine"))).toBe("exclude:facts.comment_kind=gate_receipt,doctrine");
    expect(termsOf(["linear:issue:ABC-1"], { preset: ["tpm"], type: ["linear.comment"], excludeType: ["gh.workflow_run"] })).toEqual({
      terms: ["linear:issue:ABC-1", ...PRESETS.tpm, "where:type=linear.comment", "exclude:type=gh.workflow_run"],
    });
    expect(termsOf([], { preset: ["quiet"] })).toEqual({ refused: "preset:quiet" });
  });

  // admits: algorithmic: parsing, canonical formatting, vocabulary refusal, and matching for facts.review_request are runtime filter semantics.
  it("parses, formats and filters on facts.review_request", () => {
    const filter = term("where:review_request=reviewer,comment,comment");
    expect(formatTerm(filter)).toBe("where:facts.review_request=comment,reviewer");
    expect(parseTerm("where:review_request=other")).toBeNull();

    const ghEvent = (n: number, type: "gh.issue_comment" | "gh.pull_request", facts: BusFacts): BusEnvelope =>
      Result.getOrThrow(
        decodeBusEnvelope({
          envelope: "bus-envelope@1",
          type,
          action: type === "gh.issue_comment" ? "created" : "review_requested",
          subjects: ["gh:pr:acme/app#12", "gh:repo:acme/app"],
          actor: "octocat",
          actor_trust: "operator",
          url: "https://github.com/acme/app/pull/12",
          occurred_at: "2026-12-20T18:00:00Z",
          delivery_id: `rr-${n}`,
          facts,
        }),
      );

    const sub = [term("gh:pr:acme/app#12"), filter];
    expect(accepts(sub, ghEvent(1, "gh.issue_comment", { review_request: "comment" }))).toBe(true);
    expect(accepts(sub, ghEvent(2, "gh.pull_request", { review_request: "reviewer" }))).toBe(true);
    expect(accepts(sub, ghEvent(3, "gh.issue_comment", {}))).toBe(false);
    expect(accepts(sub, ghEvent(4, "gh.pull_request", { draft: false }))).toBe(false);
  });
});

describe("eris bus run filters", () => {
  // admits: integration: a filtered event still pushed to (waking) the session, or left pending for it.
  it("--preset tpm and --exclude comment_kind=gate_receipt push nothing they drop, and mark it handled for that session only", async () => {
    const bus = await start();
    const tpm = await attach(bus, 501);
    const quiet = await attach(bus, 502);
    const plain = await attach(bus, 503);
    await subscribeAll(bus, 501, ["linear:issue:ABC-9", ...PRESETS.tpm]);
    await subscribeAll(bus, 502, ["linear:issue:ABC-9", "exclude:comment_kind=gate_receipt"]);
    await subscribeAll(bus, 503, ["linear:issue:ABC-9"]);

    hub.push(comment(1, RECEIPT_PASS));
    hub.push(comment(2, HANDBACK));
    hub.push(comment(3, {}));
    hub.push(comment(4, RECEIPT_BLOCKING));
    hub.push(comment(5, DOCTRINE));
    hub.push(comment(6, HANDBACK));

    expect([(await tpm()).id, (await tpm()).id, (await tpm()).id, (await tpm()).id]).toEqual([2, 3, 4, 6]);
    expect([(await quiet()).id, (await quiet()).id, (await quiet()).id, (await quiet()).id]).toEqual([2, 3, 5, 6]);
    for (let id = 1; id <= 6; id++) expect((await plain()).id).toBe(id);

    expect(await pendingIds(bus, 501)).toEqual([2, 3, 4, 6]);
    expect(await pendingIds(bus, 502)).toEqual([2, 3, 5, 6]);
    expect(await pendingIds(bus, 503)).toEqual([1, 2, 3, 4, 5, 6]);
  });

  // admits: integration: a negative subject losing to the glob it narrows, or a filter added later replaying what it drops.
  it("a negative subject suppresses its issue under a glob; a filter added after the backlog drops it from catch-up and the replay count", async () => {
    const bus = await start();
    hub.push(comment(1, HANDBACK, "ABC-1"));
    hub.push(comment(2, HANDBACK, "ABC-2"));
    hub.push(comment(3, RECEIPT_PASS, "ABC-3"));
    hub.push(comment(4, HANDBACK, "ABC-4"));
    await hub.until(() => hub.cursor() === 4, "cursor 4");

    const next = await attach(bus, 601);
    const [neg, excl] = await subscribeAll(bus, 601, ["!linear:issue:ABC-2", "exclude:comment_kind=gate_receipt"]);
    expect(neg).toMatchObject({ op: "subscribed", pattern: "!linear:issue:ABC-2" });
    expect(excl).toMatchObject({ op: "subscribed", pattern: "exclude:facts.comment_kind=gate_receipt" });
    expect(await subscribeAll(bus, 601, ["linear:issue:*"])).toEqual([{ op: "subscribed", pid: 601, pattern: "linear:issue:*", replayed: 2 }]);
    expect([(await next()).id, (await next()).id]).toEqual([1, 4]);

    hub.push(comment(5, HANDBACK, "ABC-2"));
    hub.push(comment(6, HANDBACK, "ABC-6"));
    expect((await next()).id).toBe(6);
    expect(await pendingIds(bus, 601)).toEqual([1, 4, 6]);

    // Removing the filter does not bring back what it dropped.
    expect(await call(bus, { op: "unwatch", ancestry: [601], pattern: "exclude:comment_kind=gate_receipt" })).toMatchObject({ removed: ["exclude:facts.comment_kind=gate_receipt"] });
    expect(await pendingIds(bus, 601)).toEqual([1, 4, 6]);
  });

  // admits: integration: `ack --all` leaving events pending, or a session-less ack/unwatch refused (or landing on another session).
  it("ack_all empties pending; after a daemon restart, ack and unwatch reach the session's stored rows before it re-attaches", async () => {
    // A live PID: a starting daemon prunes the keyless rows of dead PIDs.
    const me = process.pid;
    const first = await start();
    const next = await attach(first, me);
    await subscribeAll(first, me, ["linear:issue:ABC-9", "linear:issue:ABC-8"]);
    hub.push(comment(1, HANDBACK));
    hub.push(comment(2, {}));
    hub.push(comment(3, {}, "ABC-8"));
    expect([(await next()).id, (await next()).id, (await next()).id]).toEqual([1, 2, 3]);
    expect(await call(first, { op: "ack_all", ancestry: [me] })).toEqual({ op: "acked_many", handled: 3, already: 0, unknown: [] });
    expect(await pendingIds(first, me)).toEqual([]);

    hub.push(comment(4, HANDBACK));
    hub.push(comment(5, {}, "ABC-8"));
    expect([(await next()).id, (await next()).id]).toEqual([4, 5]);
    // The daemon goes first: a keyless session's own close would delete its rows, a stop does not.
    await running.splice(0)[0]!.stop();
    for (const session of sessions.splice(0)) session.close();

    const second = await start();
    expect(await call(second, { op: "ack", ancestry: [999_999, me], id: 4 })).toEqual({ op: "acked", id: 4, state: "handled" });
    expect(await call(second, { op: "unwatch", ancestry: [me], pattern: "linear:issue:ABC-8" })).toMatchObject({ op: "unwatched", pid: me, removed: ["linear:issue:ABC-8"] });
    expect(await call(second, { op: "ack", ancestry: [process.ppid], id: 4 })).toEqual({ op: "error", code: "no_session" });

    await attach(second, me);
    const status = await call(second, { op: "status" });
    expect(status).toMatchObject({ sessions: [{ pid: me, patterns: ["linear:issue:ABC-9"] }] });
    expect(await pendingIds(second, me)).toEqual([]);
  });
});
