/**
 * When `packages/bus-contract` stops matching what the hub sends: a required envelope key eris does not
 * handle, or a reader that refuses an envelope carrying a key it does not know. Observed by decoding the
 * envelopes the hub delivers. The hub's source is not in this repo, so nothing here compares the two.
 */

import { describe, expect, it, setDefaultTimeout } from "bun:test";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as SchemaAST from "effect/SchemaAST";
import { HeraSchema } from "@sibylline-labs/hera/core";
import {
  BusEnvelope,
  matchSubject,
  parseSubjectPattern,
} from "eris/bus-contract";

/** The tracker host an envelope URL must name; `acme` is no real workspace. */
const TRACKER = "https://linear.app";
setDefaultTimeout(60_000);

/** The envelope keys eris reads (`eris bus run`). A new required key upstream is a decision
 *  for eris, so it is listed here by hand, never derived. */
const ERIS_REQUIRED = [
  "envelope",
  "type",
  "action",
  "subjects",
  "actor",
  "actor_trust",
  "url",
  "occurred_at",
  "delivery_id",
  "facts",
] as const;

const SHA = "a".repeat(40);
const BUNDLE_SHA = "b".repeat(12);
const ALERT_ID = "8f2c1a8e-6f0b-4b7e-9c3d-2a1b0c9d8e7f";
const RUN_ID = "1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed";

/** The envelopes eris expects to read, plus one key it does not know (the tolerant reader strips it). */
const LABEL_ID = "7a7f8cb3-a638-433d-b0a4-1585e4250eb6";

const FIXTURES = [
  {
    envelope: "bus-envelope@1",
    type: "linear.issue",
    action: "update",
    subjects: ["linear:issue:ABC-3602", "linear:team:ABC"],
    actor: "cbeb2b49-4949-432d-83ac-e03c02c91079",
    actor_trust: "operator",
    url: `${TRACKER}/acme/issue/ABC-3602`,
    occurred_at: "2026-11-03T13:42:56.182Z",
    delivery_id: "8f2c1a8e-6f0b-4b7e-9c3d-2a1b0c9d8e7f",
    facts: { state_type: "started", from_state_type: "unstarted", changed: ["state"], label_ids: [LABEL_ID] },
  },
  {
    envelope: "bus-envelope@1",
    type: "linear.issue",
    action: "update",
    subjects: ["linear:issue:ABC-4137", "linear:team:ABC"],
    actor: "cbeb2b49-4949-432d-83ac-e03c02c91079",
    actor_trust: "operator",
    url: `${TRACKER}/acme/issue/ABC-4137`,
    occurred_at: "2026-11-11T17:16:39.038Z",
    delivery_id: "1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed",
    facts: { state_type: "started", changed: ["assignee", "delegate"] },
  },
  {
    envelope: "bus-envelope@1",
    type: "gh.check_suite",
    action: "completed",
    subjects: [`gh:check:acme/app@${SHA}`, "gh:pr:acme/app#273"],
    actor: "github-actions[bot]",
    actor_trust: "ours",
    url: "https://github.com/acme/app/pull/273",
    occurred_at: "2026-11-03T14:00:00Z",
    delivery_id: "72d3162e-cc78-11e3-81ab-4c9367dc0958",
    facts: { head_sha: SHA, status: "completed", conclusion: "success", added_later: true },
  },
  {
    envelope: "bus-envelope@1",
    type: "logfire.alert",
    action: "fired",
    subjects: [`logfire:alert:${ALERT_ID}`, "logfire:project:acme-prod"],
    actor: "logfire",
    actor_trust: "ours",
    url: `https://logfire-us.pydantic.dev/acme/prod/alerts/${ALERT_ID}?alertRunId=${RUN_ID}`,
    occurred_at: "2026-11-12T20:30:00.000Z",
    delivery_id: RUN_ID,
    facts: { rows: 3, added_later: true },
  },
  {
    envelope: "bus-envelope@1",
    type: "linear.document",
    action: "update",
    subjects: ["linear:document:abcdefabcdef"],
    actor: "cbeb2b49-4949-432d-83ac-e03c02c91079",
    actor_trust: "external",
    url: `${TRACKER}/acme/document/abcdefabcdef`,
    occurred_at: "2026-11-14T08:00:00.000Z",
    delivery_id: "9c1e2d3f-0000-4000-8000-000000000003",
    facts: { added_later: true },
  },
  {
    envelope: "bus-envelope@1",
    type: "executor.event",
    action: "emitted",
    subjects: ["executor:event:tracker.issue.opened", "executor:app:tracker"],
    actor: "executor",
    actor_trust: "external",
    url: "https://app.executor.sh",
    occurred_at: "2026-12-07T20:00:00.000Z",
    delivery_id: "executor:AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_AbCdE",
    facts: {
      app: "tracker",
      event: "issue.opened",
      event_id: "evt_01J00000000000000000000001",
      subscription_id: "sub_01J00000000000000000000001",
      added_later: true,
    },
  },
  {
    envelope: "bus-envelope@1",
    type: "demeter.run",
    action: "succeeded",
    subjects: ["demeter:run:01J00000000000000000000001", "gh:repo:acme/app", "linear:issue:ABC-42"],
    actor: "demeter",
    actor_trust: "ours",
    url: "https://dash.sibylline.group/demeter/runs/01J00000000000000000000001",
    occurred_at: "2026-12-15T18:00:00.000Z",
    delivery_id: "demeter:run:01J00000000000000000000001:succeeded",
    facts: {
      run_id: "01J00000000000000000000001",
      exported: true,
      has_pr: true,
      added_later: true,
    },
  },
  {
    envelope: "bus-envelope@1",
    type: "demeter.template",
    action: "failed",
    subjects: ["demeter:template:01J00000000000000000000002", "gh:repo:acme/app"],
    actor: "demeter",
    actor_trust: "ours",
    url: "https://dash.sibylline.group/demeter/templates",
    occurred_at: "2026-12-15T18:01:00.000Z",
    delivery_id: "demeter:template:01J00000000000000000000002:failed",
    facts: {
      template_id: "01J00000000000000000000002",
      error_code: "install_failed",
      added_later: true,
    },
  },
  {
    envelope: "bus-envelope@1",
    type: "linear.agent_session",
    action: "created",
    subjects: ["linear:issue:ABC-42", "linear:team:ABC", "linear:project:acme-bus"],
    actor: "cbeb2b49-4949-432d-83ac-e03c02c91079",
    actor_trust: "operator",
    url: `${TRACKER}/acme/issue/ABC-42`,
    occurred_at: "2026-12-15T18:02:00.000Z",
    delivery_id: "linear-agent-session-1",
    facts: { added_later: true },
  },
  {
    envelope: "bus-envelope@1",
    type: "gates.policy",
    action: "updated",
    subjects: ["gates:policy:org"],
    actor: "01J00000000000000000000003",
    actor_trust: "operator",
    url: "https://dash.sibylline.group/gates/doctrines",
    occurred_at: "2026-12-15T18:03:00.000Z",
    delivery_id: `gates:policy:org:${BUNDLE_SHA}`,
    facts: { bundle_sha: BUNDLE_SHA, added_later: true },
  },
  {
    envelope: "bus-envelope@1",
    type: "gh.push",
    action: "pushed",
    subjects: ["gh:repo:acme/app", `gh:check:acme/app@${"b".repeat(40)}`],
    actor: "octocat",
    actor_trust: "external",
    url: "https://github.com/acme/app/commit/bbbbbbbb",
    occurred_at: "2026-12-16T09:00:00.000Z",
    delivery_id: "gh-push-1",
    facts: { ref: "refs/heads/feature/ci-events", head_sha: "b".repeat(40), added_later: true },
  },
  {
    envelope: "bus-envelope@1",
    type: "ci.run",
    action: "failed",
    subjects: ["ci:run:ci-run-7", "gh:repo:acme/app", "gh:pr:acme/app#12"],
    actor: "ci-runner",
    actor_trust: "ours",
    url: "https://github.com/acme/app/pull/12",
    occurred_at: "2026-12-16T09:05:00.000Z",
    delivery_id: "ci-run-7:failed",
    facts: { ref: "refs/heads/feature/ci-events", failed_gate: "typecheck", runner_size: "sib-8vcpu", added_later: true },
  },
  {
    envelope: "bus-envelope@1",
    type: "gh.issue_comment",
    action: "created",
    subjects: ["gh:pr:acme/app#12", "gh:repo:acme/app"],
    actor: "octocat",
    actor_trust: "operator",
    url: "https://github.com/acme/app/pull/12#issuecomment-123",
    occurred_at: "2026-12-20T18:00:00.000Z",
    delivery_id: "gh-review-request-1",
    facts: { review_request: "comment", added_later: true },
  },
] as const;

describe("bus-envelope@1 contract", () => {
  // admits: the hub adds a required envelope field and eris copies it without handling it; the AST is a value
  it("requires exactly the keys eris reads", () => {
    const required = (BusEnvelope.ast as SchemaAST.Objects).propertySignatures
      .filter((p) => !SchemaAST.isOptional(p.type))
      .map((p) => String(p.name));
    expect(required).toEqual([...ERIS_REQUIRED]);
  });

  // admits: an upstream change makes the envelopes eris expects undecodable; a runtime decode property
  it("decodes the envelopes eris expects, stripping a fact it does not know", () => {
    const decode = Schema.decodeUnknownResult(BusEnvelope);
    for (const fixture of FIXTURES) {
      const result = decode(fixture);
      expect(Result.isSuccess(result)).toBe(true);
      expect(Object.keys(Result.getOrThrow(result).facts)).not.toContain("added_later");
    }
  });

  // admits: boundary-io: a linear.issue envelope off the wire keeps its label ids; a copy that lost the fact would strip it silently
  it("keeps facts.label_ids on a linear.issue envelope", () => {
    const decoded = Result.getOrThrow(Schema.decodeUnknownResult(BusEnvelope)(FIXTURES[0]));
    expect(decoded.facts.label_ids).toEqual([LABEL_ID]);
  });

  // admits: eris's matcher reading disagrees with the hub's; string semantics are runtime-only
  it("matches the subjects eris subscribes to", () => {
    const pr = parseSubjectPattern("gh:pr:acme/app#*");
    const issue = parseSubjectPattern("linear:issue:ABC-3602");
    if (!pr || !issue) throw new Error("the vendored grammar refused eris's own patterns");
    expect(matchSubject(pr, "gh:pr:acme/app#273")).toBe(true);
    expect(matchSubject(pr, `gh:check:acme/app@${SHA}`)).toBe(false);
    expect(matchSubject(issue, "linear:issue:ABC-3602")).toBe(true);
    expect(matchSubject(issue, "linear:issue:ABC-36020")).toBe(false);
  });

  // admits: the vendored grammar refuses a logfire pattern the CLI help advertises, or accepts a malformed one; string semantics are runtime-only
  it("matches the logfire subjects and refuses a malformed logfire pattern", () => {
    const glob = parseSubjectPattern("logfire:*");
    const alerts = parseSubjectPattern("logfire:alert:*");
    const project = parseSubjectPattern("logfire:project:acme-prod");
    if (!glob || !alerts || !project) throw new Error("the vendored grammar refused a logfire pattern");
    expect(matchSubject(glob, `logfire:alert:${ALERT_ID}`)).toBe(true);
    expect(matchSubject(alerts, `logfire:alert:${ALERT_ID}`)).toBe(true);
    expect(matchSubject(alerts, "logfire:project:acme-prod")).toBe(false);
    expect(matchSubject(project, "logfire:project:acme-prod")).toBe(true);
    expect(matchSubject(project, "logfire:project:acme-prod2")).toBe(false);
    expect(matchSubject(glob, "linear:issue:ABC-1")).toBe(false);
    for (const bad of ["logfire:", "logfire:alert:not-a-uuid", "logfire:project:Bad_Slug", "logfire:**"]) {
      expect(parseSubjectPattern(bad)).toBeNull();
    }
  });

  // admits: the vendored grammar refuses a mandate pattern a waiter subscribes with, or accepts a malformed one; string semantics are runtime-only
  it("matches the mandate subjects and refuses a malformed mandate pattern", () => {
    const ULID = "01MB1BA6BBZ7ASV3WB7ZG48RCX";
    const nodes = parseSubjectPattern("mandate:node:*");
    const requests = parseSubjectPattern("mandate:request:*");
    const one = parseSubjectPattern(`mandate:node:${ULID}`);
    if (!nodes || !requests || !one) throw new Error("the vendored grammar refused a mandate pattern");
    expect(matchSubject(nodes, `mandate:node:${ULID}`)).toBe(true);
    expect(matchSubject(nodes, `mandate:request:${ULID}`)).toBe(false);
    expect(matchSubject(requests, `mandate:request:${ULID}`)).toBe(true);
    expect(matchSubject(one, `mandate:node:${ULID}`)).toBe(true);
    expect(matchSubject(one, "mandate:node:01MB1BA6BBZ7ASV3WB7ZG48RCY")).toBe(false);
    for (const bad of ["mandate:", "mandate:node:not-a-ulid", "mandate:node:**"]) {
      expect(parseSubjectPattern(bad)).toBeNull();
    }
  });

  // admits: the vendored grammar refuses a linear:document exact subject or accepts a malformed one; string semantics are runtime-only
  it("matches linear:document subjects and refuses malformed document patterns", () => {
    const glob = parseSubjectPattern("linear:document:*");
    const doc = parseSubjectPattern("linear:document:runbook-1");
    if (!glob || !doc) throw new Error("the vendored grammar refused a linear:document pattern");
    expect(matchSubject(glob, "linear:document:abcdefabcdef")).toBe(true);
    expect(matchSubject(doc, "linear:document:runbook-1")).toBe(true);
    expect(matchSubject(doc, "linear:document:runbook-12")).toBe(false);
    expect(matchSubject(glob, "linear:issue:ABC-1")).toBe(false);
    for (const bad of ["linear:document:", "linear:document:Bad_Slug", "linear:document:-abc", "linear:document:a--b"]) {
      expect(parseSubjectPattern(bad)).toBeNull();
    }
  });

  // admits: boundary-io: an executor.event envelope off the wire must preserve app, event, event_id and subscription_id facts; a stale vendored copy would strip them or refuse the envelope
  it("keeps Executor facts on an executor.event envelope", () => {
    const decoded = Result.getOrThrow(Schema.decodeUnknownResult(BusEnvelope)(FIXTURES[5]));
    expect(decoded.type).toBe("executor.event");
    expect(decoded.action).toBe("emitted");
    expect(decoded.url).toBe("https://app.executor.sh");
    expect(decoded.facts).toEqual({
      app: "tracker",
      event: "issue.opened",
      event_id: "evt_01J00000000000000000000001",
      subscription_id: "sub_01J00000000000000000000001",
    });
  });

  // admits: algorithmic: executor subject and glob boundaries (dotted event names, hyphenated app slugs, refused bad globs) are runtime regex semantics
  it("matches executor subjects and globs and refuses malformed executor patterns", () => {
    const glob = parseSubjectPattern("executor:*");
    const appGlob = parseSubjectPattern("executor:app:*");
    const app = parseSubjectPattern("executor:app:tracker");
    const evt = parseSubjectPattern("executor:event:tracker.issue.opened");
    if (!glob || !appGlob || !app || !evt) throw new Error("the vendored grammar refused an executor pattern");
    expect(matchSubject(glob, "executor:event:tracker.issue.opened")).toBe(true);
    expect(matchSubject(glob, "executor:app:tracker")).toBe(true);
    expect(matchSubject(appGlob, "executor:app:tracker")).toBe(true);
    expect(matchSubject(appGlob, "executor:event:tracker.issue.opened")).toBe(false);
    expect(matchSubject(app, "executor:app:tracker")).toBe(true);
    expect(matchSubject(app, "executor:app:tracker2")).toBe(false);
    expect(matchSubject(evt, "executor:event:tracker.issue.opened")).toBe(true);
    expect(matchSubject(evt, "executor:event:tracker.issue.closed")).toBe(false);
    expect(matchSubject(glob, "linear:issue:ABC-1")).toBe(false);
    for (const bad of ["executor:", "executor:**", "executor:app:Bad_App", "executor:app:has.dot", "executor:event:tracker", "executor:event:tracker..opened"]) {
      expect(parseSubjectPattern(bad)).toBeNull();
    }
  });

  // admits: boundary-io: a ci.run or gh.push envelope off the wire loses ref, failed_gate or runner_size, or an unsafe ref/gate passes the strict facts decode
  it("keeps the ci.run and gh.push facts and refuses an unsafe ref or gate name", () => {
    const decode = Schema.decodeUnknownResult(BusEnvelope);
    const fixtures = FIXTURES.filter((f) => f.type === "ci.run" || f.type === "gh.push");
    expect(fixtures).toHaveLength(2);
    const failed = Result.getOrThrow(decode(fixtures[1]));
    expect(failed.facts).toEqual({ ref: "refs/heads/feature/ci-events", failed_gate: "typecheck", runner_size: "sib-8vcpu" });
    for (const facts of [{ ref: "refs/heads/a..b" }, { ref: "main" }, { ref: "refs/heads/x y" }, { failed_gate: "Type Check" }, { runner_size: "8 vcpu" }]) {
      expect(Result.isFailure(decode({ ...fixtures[1], facts }))).toBe(true);
    }
  });

  // admits: algorithmic: the ci: glob root and ci:run id grammar are runtime regex semantics
  it("matches ci:run subjects and the ci: glob and refuses malformed ones", () => {
    const glob = parseSubjectPattern("ci:*");
    const run = parseSubjectPattern("ci:run:ci-run-7");
    if (!glob || !run) throw new Error("the vendored grammar refused a ci pattern");
    expect(matchSubject(glob, "ci:run:ci-run-7")).toBe(true);
    expect(matchSubject(run, "ci:run:ci-run-7")).toBe(true);
    expect(matchSubject(run, "ci:run:ci-run-8")).toBe(false);
    for (const bad of ["ci:", "ci:run:", "ci:run:-bad", "ci:other:7"]) expect(parseSubjectPattern(bad)).toBeNull();
  });

  // admits: algorithmic: demeter and gates subject and glob boundaries (ULID length/alphabet, policy slug grammar) are runtime regex semantics
  it("matches demeter and gates subjects and globs and refuses malformed patterns", () => {
    const demeterGlob = parseSubjectPattern("demeter:*");
    const run = parseSubjectPattern("demeter:run:01J00000000000000000000001");
    const tmpl = parseSubjectPattern("demeter:template:01J00000000000000000000002");
    const gatesGlob = parseSubjectPattern("gates:*");
    const policy = parseSubjectPattern("gates:policy:org");
    if (!demeterGlob || !run || !tmpl || !gatesGlob || !policy) {
      throw new Error("the vendored grammar refused a demeter or gates pattern");
    }
    expect(matchSubject(demeterGlob, "demeter:run:01J00000000000000000000001")).toBe(true);
    expect(matchSubject(demeterGlob, "demeter:template:01J00000000000000000000002")).toBe(true);
    expect(matchSubject(run, "demeter:run:01J00000000000000000000001")).toBe(true);
    expect(matchSubject(run, "demeter:template:01J00000000000000000000001")).toBe(false);
    expect(matchSubject(tmpl, "demeter:template:01J00000000000000000000002")).toBe(true);
    expect(matchSubject(gatesGlob, "gates:policy:org")).toBe(true);
    expect(matchSubject(policy, "gates:policy:org")).toBe(true);
    expect(matchSubject(policy, "gates:policy:other")).toBe(false);
    for (const bad of ["demeter:", "demeter:**", "demeter:run:short", "demeter:template:not-ulid", "gates:", "gates:policy:Bad_Slug"]) {
      expect(parseSubjectPattern(bad)).toBeNull();
    }
  });

  // admits: boundary-io: a gh.issue_comment or gh.pull_request envelope off the wire must preserve facts.review_request through HeraSchema.decodeResult while stripping unknown keys
  it("preserves facts.review_request through HeraSchema.decodeResult and refuses unknown values", () => {
    const comment = FIXTURES[FIXTURES.length - 1];
    const commentDecoded = Result.getOrThrow(HeraSchema.decodeResult(BusEnvelope, comment));
    expect(commentDecoded.facts).toEqual({ review_request: "comment" });

    const reviewer = {
      ...comment,
      type: "gh.pull_request",
      action: "review_requested",
      delivery_id: "gh-review-request-2",
      facts: { head_sha: SHA, review_request: "reviewer", added_later: true },
    };
    const reviewerDecoded = Result.getOrThrow(HeraSchema.decodeResult(BusEnvelope, reviewer));
    expect(reviewerDecoded.facts).toEqual({ head_sha: SHA, review_request: "reviewer" });

    expect(Result.isFailure(HeraSchema.decodeResult(BusEnvelope, { ...comment, facts: { review_request: "other" } }))).toBe(true);
  });
});
