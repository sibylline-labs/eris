/**
 * packages/socrates-core, rubric@v5: the formal-acceptance answer, and the sign-off and ownership
 * wording it narrows, beside a frozen rubric@v4.
 *
 * Seam: the package's public entry, `extractFeatures` and `score` over a statement and a set of
 * answers, as `eris socrates classify` and the server run them.
 */

import { describe, expect, it } from "bun:test";
import { createHash } from "node:crypto";
import { type Answers, CURRENT_RUBRIC, extractFeatures, type FeatureContext, RUBRIC_V4, RUBRIC_V5, type RubricV5, rubricFor, score } from "../packages/socrates-core/src/index";

const NOTHING_RECORDED: FeatureContext = { recorded: [] };

/** An agent that answers every gate as passing. */
const PASSING: Answers<RubricV5> = {
  already_recorded: "new",
  end_condition: "none",
  owning_layer: "no-other-owner",
  practice: "what-the-system-is",
  reversibility: "more-than-a-setting",
  premise_basis: "observed",
  consequence: "a-rule-this-codebase-relies-on",
};

const features = (rubric: typeof RUBRIC_V4 | typeof RUBRIC_V5, statement: string) => extractFeatures(rubric, statement, NOTHING_RECORDED);
const verdictOf = (statement: string, end_condition: Answers<RubricV5>["end_condition"]) => score(RUBRIC_V5, { ...PASSING, end_condition }, features(RUBRIC_V5, statement));

const ACCEPTANCES = ["The unencrypted legacy bucket is accepted until the AWS cutover.", "The codec library is not used until a licence ruling."];
const SHORTCUTS = ["Use an in-memory map for now until we refactor.", "A temporary workaround wraps the client until the PR merges.", "The region is hardcoded until ABC-123 lands."];

describe("rubric@v5: a formal acceptance is recorded, a shortcut is not", () => {
  it("files a formal acceptance, and rejects it under the answer v4 had for it", () => {
    /** When `formal-acceptance` is not a passing answer, a risk accepted until a named event is rejected and goes unrecorded: observed at the verdict beside the one `has-end-condition` gets. */
    for (const s of ACCEPTANCES) {
      expect([s, verdictOf(s, "formal-acceptance").kind]).toEqual([s, "load-bearing"]);
      expect(verdictOf(s, "has-end-condition")).toMatchObject({ kind: "rejected", gate: "end_condition" });
    }
  });

  it("rejects temporary wording even when it is answered formal-acceptance", () => {
    /** When the new answer lifts the wording check, an agent files its own shortcut by calling it an acceptance: observed at the gate and feature that reject each one. */
    for (const s of SHORTCUTS) expect([s, verdictOf(s, "formal-acceptance")]).toMatchObject([s, { kind: "rejected", gate: "end_condition", feature: "end_condition_wording" }]);
  });
});

/** Sign-off and ownership wording that describes the system: v4 fires on each, v5 on none. */
const SYSTEM_SIGN_OFFS = [
  "A committed governance diff with zero wider rows does not force human sign-off on its own.",
  "The unlock check requires a human sign-off on a one-way door.",
  "A tightening change merges without human sign-off.",
  "The merge step reads `release-sign-off` and refuses a stale one.",
];
const PLAIN_OWNERS = [
  "Custody is keyed by principal id, so OAuth grants held by the same member share one claim.",
  "The lease is held by the worker that last renewed it.",
  "Each row is owned by an org, and a cross-org read answers 404.",
];
/** Steps people take and layers that hold a fact: both versions fire. */
const PEOPLE_STEPS = [
  "Every change is signed off before release.",
  "The design lead signs off every new screen.",
  "A reviewer's sign-off is recorded on the issue after each rollout.",
  "Plans need an owner's sign-off before code.",
];
const HOLDING_LAYERS = [
  "The ban is enforced by the gate.",
  "The contract is pinned by the conformance kit.",
  "The invariant is held by types and error-severity ast-grep rules.",
  "The version is pinned by the lockfile.",
  "The shape is owned by the shared schema.",
  "The rule is enforced by an ast-grep rule.",
];

describe("rubric@v5: sign-off and ownership wording", () => {
  it("reads a sign-off as a practice only when it is a step people take", () => {
    /** When the wording fires on every "sign-off", a rule about what a gate enforces goes to the Practices doc instead of review: observed at the feature in v4 and v5 on each statement. */
    for (const s of SYSTEM_SIGN_OFFS) expect([s, features(RUBRIC_V4, s).practice_wording, features(RUBRIC_V5, s).practice_wording]).toEqual([s, true, false]);
    for (const s of PEOPLE_STEPS) expect([s, features(RUBRIC_V5, s).practice_wording]).toEqual([s, true]);
  });

  it("reads \"held by\" as ownership only when a layer that holds facts follows", () => {
    /** When "held by the ..." fires on any noun, a decision about who holds a grant or a lease is rejected as owned elsewhere: observed at the feature in v4 and v5 on each statement. */
    for (const s of PLAIN_OWNERS) expect([s, features(RUBRIC_V4, s).owned_elsewhere_wording, features(RUBRIC_V5, s).owned_elsewhere_wording]).toEqual([s, true, false]);
    for (const s of HOLDING_LAYERS) expect([s, features(RUBRIC_V5, s).owned_elsewhere_wording]).toEqual([s, true]);
  });
});

describe("rubric@v5 is published beside a frozen rubric@v4", () => {
  it("is the current rubric, resolves by its stamp alongside frozen v4, and keeps v4's question keys", () => {
    /** When v5 is not the current rubric, classify and submit keep stamping v4; when v4 stops resolving or v5 renames a question, older stamps fail or stored org gates fall back to defaults: observed at the package entry. */
    expect(CURRENT_RUBRIC).toBe(RUBRIC_V5);
    expect(rubricFor("rubric@v5")).toBe(RUBRIC_V5);
    expect(rubricFor("rubric@v4")).toBe(RUBRIC_V4);
    expect(Object.keys(RUBRIC_V5.questions)).toEqual(Object.keys(RUBRIC_V4.questions));
  });

  it("keeps v4's definition byte for byte", () => {
    /** When v5's change edits v4 in place, every submission stamped rubric@v4 is reclassified by a rubric its client never ran: observed at the fingerprint of the published v4 definition. */
    const fingerprint = createHash("sha256")
      .update(JSON.stringify(RUBRIC_V4, (_k, v: unknown) => (typeof v === "function" ? v.toString() : v)))
      .digest("hex");
    expect(fingerprint).toBe("7525a71433b71374d35b222b61314714024594d251be8c20cba6d8ca06264b0d");
  });
});
