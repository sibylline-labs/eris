/**
 * The conjunctive filter grammar `eris bus subscribe` takes from the vendored `bus-event-filter`: terms
 * parse, canonicalise and fail closed; `tpm` and `tpm-intake` drop the machine noise a TPM never wakes
 * for; stored `tpm` expansions still read. Pure over the term and envelope, so a failure here is the
 * grammar or a preset changing, never the daemon.
 */

import { describe, expect, it } from "bun:test";
import * as Result from "effect/Result";
import { decodeBusEnvelope } from "eris/bus-contract";
import type { BusEnvelope, BusFacts } from "eris/bus-contract";
import { PRESETS, PRIOR_PRESETS, accepts, formatTerm, holdsPreset, parseTerm, passes, presetIncludesOf } from "../plugins/bus/subscription-filter";
import { termsOf } from "../plugins/bus/verb-subscribe";

const term = (raw: string) => {
  const parsed = parseTerm(raw);
  if (parsed === null) throw new Error(`did not parse: ${raw}`);
  return parsed;
};

let sequence = 0;

function envelope(type: BusEnvelope["type"], action: string, facts: BusFacts, subject: string, actor = "octocat"): BusEnvelope {
  return Result.getOrThrow(
    decodeBusEnvelope({
      envelope: "bus-envelope@1",
      type,
      action,
      subjects: [subject],
      actor,
      actor_trust: "external",
      url: "https://github.com/acme/app/pull/12",
      occurred_at: "2026-12-20T10:00:00Z",
      delivery_id: `d-${(sequence += 1)}`,
      facts,
    }),
  );
}

const PR = "gh:pr:acme/app#12";
const prEvent = (action: string, facts: BusFacts) => envelope("gh.pull_request", action, facts, PR);
const prComment = (facts: BusFacts, actor = "octocat") => envelope("gh.issue_comment", "created", facts, PR, actor);
const issueUpdate = (facts: BusFacts) => envelope("linear.issue", "update", facts, "linear:issue:ABC-9");

describe("conjunctive terms", () => {
  // admits: a conjunctive `--exclude` is read as one predicate, or reordered written form, so a repeat subscribe is no longer free.
  it("parse and format to one canonical form, whatever the order or repeats", () => {
    const canonical = "exclude:type=gh.pull_request&action=opened&facts.draft=true";
    for (const written of [
      "exclude:type=gh.pull_request&action=opened&draft=true",
      "exclude:draft=true&action=opened&type=gh.pull_request",
      "exclude:action=opened&action=opened&draft=true&type=gh.pull_request",
    ]) {
      expect(formatTerm(term(written))).toBe(canonical);
    }
    expect(formatTerm(term("where:priority=2,1"))).toBe("where:facts.priority=1,2");
    expect(formatTerm(term("exclude:actor_kind=bot|unless:comment_kind=train_hold"))).toBe("exclude:facts.actor_kind=bot|unless:facts.comment_kind=train_hold");
  });

  // admits: an unknown field, value or priority outside 0-4 is ignored instead of refused, so a typo silently filters nothing.
  it.each([
    "exclude:type=gh.pull_request&nonsense=1",
    "exclude:type=gh.pull_request&draft=maybe",
    "where:priority=5",
    "where:actor_kind=robot",
    "exclude:type=",
    "exclude:type=gh.pull_request&",
  ])("refuse %s", (written) => {
    expect(parseTerm(written)).toBeNull();
  });

  // admits: `none` is read as a vocabulary value, or `priority=none` fails to match an envelope that states no priority.
  it("`none` holds when the envelope states no value", () => {
    const urgent = [term("linear:issue:*"), term("where:priority=1,2,none")];
    expect(accepts(urgent, issueUpdate({ priority: 3 }))).toBe(false);
    expect(accepts(urgent, issueUpdate({ priority: 1 }))).toBe(true);
    expect(accepts(urgent, issueUpdate({}))).toBe(true);
  });

  // admits: the conjunction fires when only one predicate holds, so a ready PR open is dropped with the draft one.
  it("an exclude fires only when every predicate holds", () => {
    const terms = [term("gh:pr:*"), term("exclude:type=gh.pull_request&action=opened&draft=true")];
    expect(accepts(terms, prEvent("opened", { draft: true }))).toBe(false);
    expect(accepts(terms, prEvent("opened", { draft: false }))).toBe(true);
    expect(accepts(terms, prEvent("closed", { draft: true }))).toBe(true);
  });
});

describe("--preset tpm and tpm-intake", () => {
  const tpm = [term("gh:pr:*"), term("linear:issue:*"), ...PRESETS.tpm.map(term)];
  const intake = [term("gh:pr:*"), term("linear:issue:*"), ...PRESETS["tpm-intake"].map(term)];

  // admits: a preset term stops parsing, so `eris bus run` silently drops it and the preset filters less than it says.
  it("every preset term parses and is already canonical", () => {
    for (const name of ["tpm", "tpm-intake"] as const) for (const written of PRESETS[name]) expect(formatTerm(term(written))).toBe(written);
  });

  // admits: draft-PR opens and bot PR comments wake a TPM, or a human comment and a review request are dropped with them.
  it("tpm drops draft opens and bot PR comments, never a person's comment or a review request", () => {
    expect(accepts(tpm, prEvent("opened", { draft: true }))).toBe(false);
    expect(accepts(tpm, prEvent("opened", { draft: false }))).toBe(true);
    expect(accepts(tpm, prComment({ actor_kind: "bot" }, "linear-code[bot]"))).toBe(false);
    expect(accepts(tpm, prComment({ actor_kind: "human" }, "3266miles"))).toBe(true);
    expect(accepts(tpm, prComment({ actor_kind: "bot", review_request: "comment" }, "linear-code[bot]"))).toBe(true);
  });

  // admits: tpm-intake wakes on a backlog priority change or a bot comment that tpm drops, or drops the urgent and project moves it keeps.
  it("tpm-intake narrows tpm: an issue update wakes only on a project move, urgent or high priority, or a move to triage, Todo or Done", () => {
    expect(accepts(tpm, issueUpdate({ changed: ["state"], state_type: "started" }))).toBe(false);
    expect(accepts(tpm, issueUpdate({ changed: ["parent"] }))).toBe(true);
    expect(accepts(intake, issueUpdate({ changed: ["parent"] }))).toBe(false);
    expect(accepts(intake, issueUpdate({ changed: ["state"], state_type: "unstarted" }))).toBe(true);
    expect(accepts(intake, issueUpdate({ changed: ["project"] }))).toBe(true);
    expect(accepts(intake, issueUpdate({ changed: ["parent"], priority: 1 }))).toBe(true);
    expect(accepts(intake, prComment({ actor_kind: "human" }, "3266miles"))).toBe(true);
  });

  // admits: a session stored under an earlier `--preset tpm` or `tpm-intake` expansion is no longer recognised, so the hub filter and a re-subscribe disagree with what it holds.
  it("holdsPreset reads the current and every earlier tpm and tpm-intake expansion, and each preset only whole", () => {
    expect(holdsPreset("tpm", new Set(PRESETS.tpm))).toBe(true);
    for (const prior of PRIOR_PRESETS.tpm) expect(holdsPreset("tpm", new Set(prior))).toBe(true);
    expect(holdsPreset("tpm-intake", new Set(PRESETS["tpm-intake"]))).toBe(true);
    for (const prior of PRIOR_PRESETS["tpm-intake"]) expect(holdsPreset("tpm-intake", new Set(prior))).toBe(true);
    expect(holdsPreset("tpm-intake", new Set(PRESETS.tpm))).toBe(false);
    expect(holdsPreset("tpm", new Set(PRESETS.tpm.slice(1)))).toBe(false);
  });

  // admits: algorithmic: preset include subjects (`host:notice:*`) must match a `host.notice` event for both `tpm` and `tpm-intake` without an explicit subject argument, and `!host:notice:*` or `--exclude-type host.notice` must mute it.
  it("tpm and tpm-intake include host:notice:* by default and honour !host:notice:* and --exclude-type host.notice", () => {
    const notice = envelope("host.notice", "emitted", { source: "ares", tag: "gcloud-auth" }, "host:notice:change/mini", "operator");
    expect(presetIncludesOf("tpm").map((p) => (p.kind === "prefix" ? `${p.prefix}*` : ""))).toEqual(["host:notice:*"]);
    expect(presetIncludesOf("tpm-intake").map((p) => (p.kind === "prefix" ? `${p.prefix}*` : ""))).toEqual(["host:notice:*"]);
    expect(passes(tpm, notice)).toBe(true);
    expect(passes(intake, notice)).toBe(true);
    expect(passes([...tpm, term("!host:notice:*")], notice)).toBe(false);
    expect(passes([...tpm, term("exclude:type=host.notice")], notice)).toBe(false);
  });

  // admits: the flag expansion differs from the stored form, so `--preset tpm-intake` is refused or binds terms the daemon cannot read.
  it("termsOf expands both presets and refuses an unknown one", () => {
    expect(termsOf([], { preset: ["tpm-intake"] })).toEqual({ terms: [...PRESETS["tpm-intake"]] });
    expect(termsOf([], { exclude: ["type=gh.pull_request&action=opened&draft=true"] })).toEqual({ terms: ["exclude:type=gh.pull_request&action=opened&facts.draft=true"] });
    expect(termsOf([], { where: ["priority=1,2"] })).toEqual({ terms: ["where:facts.priority=1,2"] });
    expect(termsOf([], { preset: ["tpm-intake", "nope"] })).toEqual({ refused: "preset:nope" });
  });
});
