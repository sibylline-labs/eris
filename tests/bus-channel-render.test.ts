/**
 * `renderChannelEvent`: what a Claude Code session is shown for one bus event, and the
 * channel's retry policy `nextAttempt`. Pure functions over decoded `bus-envelope@1` values.
 */

import { describe, expect, it, setDefaultTimeout } from "bun:test";
import * as Result from "effect/Result";
import { BUS_ACTIONS, BUS_TYPES, decodeBusEnvelope } from "eris/bus-contract";
import type { BusEnvelope, BusFacts, BusType } from "eris/bus-contract";
import { BACKOFF_CAP_MS } from "../plugins/bus/hub";
import { nextAttempt, renderChannelEvent } from "../plugins/bus/verb-channel";

setDefaultTimeout(60_000);

const SUBJECT: Record<BusType, string> = {
  "linear.issue": "linear:issue:ABC-7",
  "linear.comment": "linear:issue:ABC-7",
  "linear.document": "linear:document:runbook-1",
  "gh.pull_request": "gh:pr:acme/app#12",
  "gh.pull_request_review": "gh:pr:acme/app#12",
  "gh.pull_request_review_comment": "gh:pr:acme/app#12",
  "gh.issue_comment": "gh:repo:acme/app",
  "gh.check_suite": `gh:check:acme/app@${"a".repeat(40)}`,
  "gh.workflow_run": "gh:repo:acme/app",
  ask: "linear:issue:ABC-7",
  "logfire.alert": "logfire:project:acme-prod",
  "executor.event": "executor:event:tracker.issue.opened",
  "yak.checkpoint": "yak:observation:01M7BNXMF3T18TZRA2RYDT3A2A",
  "demeter.run": "demeter:run:01J00000000000000000000001",
  "demeter.template": "demeter:template:01J00000000000000000000002",
  "linear.agent_session": "linear:issue:ABC-7",
  "gates.policy": "gates:policy:org",
  "gh.push": "gh:repo:acme/app",
  "ci.run": "ci:run:ci-run-7",
  "mandate.request": "mandate:request:01MB1BA6BBZ7ASV3WB7ZG48RCX",
  "mandate.node": "mandate:node:01MB1BA6BBZ7ASV3WB7ZG48RCX",
  "host.notice": "host:notice:change/mini",
};

function envelope(type: BusType, facts: BusFacts = {}, subjects: string[] = [SUBJECT[type]]): BusEnvelope {
  return Result.getOrThrow(
    decodeBusEnvelope({
      envelope: "bus-envelope@1",
      type,
      action: BUS_ACTIONS[type][0],
      subjects,
      actor: "octocat",
      actor_trust: "external",
      url: "https://github.com/acme/app/pull/12",
      occurred_at: "2026-11-05T09:30:00Z",
      delivery_id: "d-1",
      facts,
    }),
  );
}

describe("renderChannelEvent", () => {
  // admits: the meta key set is what Claude Code keeps as tag attributes (identifier keys only); a type holds the keys, not the regex the docs state.
  it("renders every bus type with identifier meta keys, string values and the ack line last", () => {
    for (const type of BUS_TYPES) {
      const { content, meta } = renderChannelEvent({ op: "event", id: 41, envelope: envelope(type) });
      expect(Object.keys(meta).sort()).toEqual(["action", "actor_trust", "id", "subject", "type"]);
      for (const [k, v] of Object.entries(meta)) {
        expect(k).toMatch(/^[A-Za-z0-9_]+$/);
        expect(typeof v).toBe("string");
      }
      expect(meta).toEqual({ id: "41", type, action: BUS_ACTIONS[type][0], subject: SUBJECT[type], actor_trust: "external" });
      const body = content.split("\n");
      expect(body[0]).toBe(`${type} ${BUS_ACTIONS[type][0]} · ${SUBJECT[type]}`);
      expect(body.at(-1)).toBe("ack when handled: eris bus ack 41");
      // No fact set: no facts line, and the link line is present.
      expect(body.some((l) => l.startsWith("facts:"))).toBe(false);
      expect(body).toContain("link: https://github.com/acme/app/pull/12");
    }
  });

  // admits: the fact line's order and array joining are formatting choices only the rendered text shows.
  it("lists set facts in a fixed order, joins arrays with commas, and names every subject", () => {
    const e = envelope(
      "linear.issue",
      { changed: ["state", "priority"], state_type: "completed", from_state_type: "started", priority: 2, merged: false },
      ["linear:issue:ABC-7", "linear:project:acme-bus"],
    );
    const { content, meta } = renderChannelEvent({ op: "event", id: 3, envelope: e });
    expect(content.split("\n")).toEqual([
      "linear.issue create · linear:issue:ABC-7, linear:project:acme-bus",
      "actor: trust=external actor=octocat · at 2026-11-05T09:30:00Z",
      "facts: state_type=completed from_state_type=started changed=state,priority priority=2 merged=false",
      "link: https://github.com/acme/app/pull/12",
      "ack when handled: eris bus ack 3",
    ]);
    expect(meta.subject).toBe("linear:issue:ABC-7");
  });

  // admits: a Logfire alert's row count is dropped from, or misordered in, the facts line; formatting only the rendered text shows.
  it("renders a logfire alert's row count and subjects", () => {
    const alert = "logfire:alert:8f2c1a8e-6f0b-4b7e-9c3d-2a1b0c9d8e7f";
    const e = envelope("logfire.alert", { rows: 3 }, [alert, "logfire:project:acme-prod"]);
    const { content, meta } = renderChannelEvent({ op: "event", id: 5, envelope: e });
    expect(content.split("\n").slice(0, 3)).toEqual([
      `logfire.alert fired · ${alert}, logfire:project:acme-prod`,
      "actor: trust=external actor=octocat · at 2026-11-05T09:30:00Z",
      "facts: rows=3",
    ]);
    expect(meta.subject).toBe(alert);
  });

  // admits: algorithmic: review_request is formatted onto the facts line; only the rendered text confirms woken sessions see it.
  it("renders a review_request fact on a gh.issue_comment envelope", () => {
    const pr = "gh:pr:acme/app#12";
    const e = envelope("gh.issue_comment", { review_request: "comment" }, [pr]);
    const { content, meta } = renderChannelEvent({ op: "event", id: 6, envelope: e });
    expect(content.split("\n").slice(0, 3)).toEqual([
      `gh.issue_comment created · ${pr}`,
      "actor: trust=external actor=octocat · at 2026-11-05T09:30:00Z",
      "facts: review_request=comment",
    ]);
    expect(meta.subject).toBe(pr);
  });

  // admits: algorithmic: source and tag on a host.notice envelope are rendered onto the facts line in fixed order; only the rendered text proves woken sessions see both slugs.
  it("renders source and tag facts on a host.notice envelope", () => {
    const notice = "host:notice:change/mini";
    const e = envelope("host.notice", { source: "ares", tag: "gcloud-auth" }, [notice, "host:machine:mini"]);
    const { content, meta } = renderChannelEvent({ op: "event", id: 7, envelope: e });
    expect(content.split("\n").slice(0, 3)).toEqual([
      `host.notice emitted · ${notice}, host:machine:mini`,
      "actor: trust=external actor=octocat · at 2026-11-05T09:30:00Z",
      "facts: source=ares tag=gcloud-auth",
    ]);
    expect(meta.subject).toBe(notice);
  });
});

describe("nextAttempt", () => {
  // admits: the reset threshold is the anti-flap policy for two channels evicting each other under one PID; its boundary is arithmetic no type expresses.
  it("grows the attempt until a session held for the backoff cap, then resets", () => {
    expect(nextAttempt(0, 0)).toBe(1);
    expect(nextAttempt(4, BACKOFF_CAP_MS - 1)).toBe(5);
    expect(nextAttempt(4, BACKOFF_CAP_MS)).toBe(0);
    expect(nextAttempt(0, BACKOFF_CAP_MS * 10)).toBe(0);
  });
});

describe("renderChannelEvent actor", () => {
  // admits: the actor and its kind are dropped from the body, or break the one-line `actor:` row, so a session cannot tell `linear-code[bot]` from a person without a lookup.
  it("names the actor and its kind beside the trust on one line", () => {
    const bot = envelope("gh.issue_comment", { actor_kind: "bot" });
    const lines = renderChannelEvent({ op: "event", id: 8, envelope: { ...bot, actor: "linear-code[bot]" } }).content.split("\n");
    expect(lines[1]).toBe("actor: trust=external actor=linear-code[bot] actor_kind=bot · at 2026-11-05T09:30:00Z");
    expect(lines.some((l) => l.startsWith("facts:"))).toBe(false);
  });
});
