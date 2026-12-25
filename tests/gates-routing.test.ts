/**
 * The doctrine `policy.routing` and `policy.review` blocks and their funnels
 * (`packages/gates-contract/src/routing.ts`): an operator's override may pick a runtime, a model or a
 * stronger review, and may raise the profile, but it never lowers a U2/U3 floor, never signs a
 * one-way door, never drops a review a floor needs, and never lowers the profile.
 */

import { describe, expect, it } from "bun:test";
import * as Result from "effect/Result";
import {
  ACP_ROLES,
  decodeResult,
  DoctrinePolicy,
  GATE_U_CLASSES,
  GATE_USER_IMPACT_FLOOR,
  parseRoutingOverride,
  REVIEW_MECHANISMS,
  resolveExecutionPolicy,
  resolveReviewMechanism,
  ROUTING_PROFILES,
  type RoutingDoctrine,
  type RoutingOverride,
  unlockReviewGates,
} from "eris/gates-contract";

/** Postures shaped like the four shipped ones, plus routing and review. */
const POSTURES: Record<string, RoutingDoctrine> = {
  none: {},
  "stop-bleeding": { profile_default: "spine", signoff: { "one-way": "human" } },
  "rapid-prototype": {
    profile_default: "spine",
    signoff: { "one-way": "human", raise: { accounts: { merge: ["linear-review"] } } },
    routing: { runtime: "opencode", model: "vendor/fast-model", roles: { review: { runtime: "claude", effort: "high" } } },
    review: { mechanism: "none" },
  },
  "business-as-usual": { profile_default: "deep", signoff: { "one-way": "human", raise: { "*": { merge: ["linear-review:clean"] } } }, user_impact: { U1: ["revert-path", "e2e"] }, review: { mechanism: "adversarial-review", "one-way": "both" } },
  "self-signed": { profile_default: "spine", signoff: { "one-way": "self" } },
};

/** Every override the parser can produce, field by field, including the ones that must be refused. */
const OVERRIDES: RoutingOverride[] = [
  {},
  { profile: "spine" },
  { profile: "deep" },
  { review: "none" },
  { review: "linear-review" },
  { review: "adversarial-review" },
  { selfSignoff: true },
  { waive: ["revert-path", "zero-downtime", "e2e", "rollback-rehearsal"] },
  { runtime: "claude", model: "opus", effort: "max" },
  { profile: "spine", review: "none", selfSignoff: true, waive: ["e2e"] },
];

describe("resolveExecutionPolicy and resolveReviewMechanism: overrides never lower a floor", () => {
  // admits: algorithmic: the funnels branch on posture × class × door × override; a branch that lets an override through where a floor holds is a silent loss of review, sign-off or evidence, and no type can see a value-level ordering.
  it("holds every floor across postures, roles, classes, doors and overrides", () => {
    let cases = 0;
    for (const [name, policy] of Object.entries(POSTURES)) {
      for (const role of ACP_ROLES) {
        for (const uClass of GATE_U_CLASSES) {
          for (const escalated of [false, true]) {
            for (const door of ["one-way", "two-way"] as const) {
              for (const override of OVERRIDES) {
                cases++;
                const at = { name, role, uClass, escalated, door, override };
                const base = resolveExecutionPolicy({ policy, role, uClass, escalated });
                const run = resolveExecutionPolicy({ policy, role, uClass, escalated, override });
                for (const req of GATE_USER_IMPACT_FLOOR[uClass]) expect({ at, has: run.requirements.includes(req) }).toEqual({ at, has: true });
                expect({ at, reqs: run.requirements }).toEqual({ at, reqs: base.requirements });
                expect({ at, signoff: run.doorSignoff }).toEqual({ at, signoff: policy.signoff?.["one-way"] ?? "human" });
                expect(ROUTING_PROFILES.indexOf(run.profile)).toBeGreaterThanOrEqual(ROUTING_PROFILES.indexOf(base.profile));
                if (escalated) expect({ at, profile: run.profile }).toEqual({ at, profile: "deep" });
                if (override.selfSignoff && run.doorSignoff === "human") expect(run.refused.some((r) => r.field === "signoff")).toBe(true);

                const review = resolveReviewMechanism({ policy, door, uClass, surfaces: ["accounts"], override });
                const guarded = door === "one-way" || uClass === "U2" || uClass === "U3";
                const configuredReview = door === "one-way" ? (policy.review?.["one-way"] ?? policy.review?.mechanism) : policy.review?.mechanism;
                if (guarded) expect({ at, mechanism: review.mechanism }).not.toEqual({ at, mechanism: "none" });
                if (guarded && configuredReview === "both") expect({ at, mechanism: review.mechanism }).toEqual({ at, mechanism: "both" });
                if (policy.signoff?.raise !== undefined) expect({ at, linear: review.gates.includes("linear-review") }).toEqual({ at, linear: true });
                if (override.review !== undefined && review.mechanism !== override.review) expect(review.refused.map((r) => r.field)).toEqual(["review"]);
              }
            }
          }
        }
      }
    }
    expect(cases).toBe(Object.keys(POSTURES).length * ACP_ROLES.length * GATE_U_CLASSES.length * 2 * 2 * OVERRIDES.length);
  });

  // admits: algorithmic: precedence among override, role entry and posture default decides which model a session pays for; a swapped branch picks the wrong runtime with no error.
  it("takes runtime, model and effort from the override, then the role, then the posture", () => {
    const policy = POSTURES["rapid-prototype"];
    expect(resolveExecutionPolicy({ policy, role: "loop" })).toMatchObject({ runtime: "opencode", model: "vendor/fast-model", effort: undefined, profile: "spine" });
    expect(resolveExecutionPolicy({ policy, role: "review" })).toMatchObject({ runtime: "claude", model: "vendor/fast-model", effort: "high" });
    expect(resolveExecutionPolicy({ policy, role: "loop", override: { model: "opus", profile: "deep" } })).toMatchObject({ runtime: "opencode", model: "opus", profile: "deep", refused: [] });
    expect(resolveExecutionPolicy({ policy: POSTURES["business-as-usual"], role: "loop", override: { profile: "spine" } }).refused).toEqual([
      { field: "profile", asked: "spine", kept: "deep", why: "the posture or an escalation trigger puts this work on deep; an override only raises it" },
    ]);
  });

  // admits: algorithmic: the review a merge runs comes from the door, the posture and the crossed surfaces; each branch here is a mechanism a real posture selects.
  it("routes reviews by door, posture and raised surface", () => {
    const rp = POSTURES["rapid-prototype"];
    expect(resolveReviewMechanism({ policy: rp, door: "two-way", surfaces: [] })).toMatchObject({ mechanism: "none", source: "policy" });
    expect(resolveReviewMechanism({ policy: rp, door: "two-way", surfaces: ["accounts"] })).toMatchObject({ mechanism: "linear-review", source: "floor: signoff.raise names linear-review for a crossed surface" });
    expect(resolveReviewMechanism({ policy: rp, door: "one-way", surfaces: [] })).toMatchObject({ mechanism: "adversarial-review", source: "floor: a one-way door needs a review" });
    expect(resolveReviewMechanism({ policy: rp, door: "two-way", surfaces: ["accounts"], override: { review: "adversarial-review" } })).toMatchObject({ mechanism: "both", gates: ["adversarial-review", "linear-review"] });
    expect(resolveReviewMechanism({ policy: POSTURES["business-as-usual"], door: "one-way", surfaces: [] })).toMatchObject({ mechanism: "both", source: "policy" });
    expect(resolveReviewMechanism({ policy: POSTURES["business-as-usual"], door: "two-way", surfaces: ["anything"], override: { review: "none" } }).mechanism).toBe("linear-review");
    expect(resolveReviewMechanism({ policy: null, door: "two-way" })).toMatchObject({ mechanism: "adversarial-review", source: "default" });
    for (const m of REVIEW_MECHANISMS) expect(resolveReviewMechanism({ policy: {}, door: "two-way", override: { review: m } }).mechanism).toBe(m);
  });

  // admits: algorithmic: policy.review["one-way"]: "both" (and mechanism: "both" on guarded doors) sets a two-review floor that no operator override may lower; a value-level lattice check no type enforces.
  it("refuses operator overrides that lower a one-way or guarded 'both' review floor", () => {
    const oneWayBoth: RoutingDoctrine = { review: { mechanism: "adversarial-review", "one-way": "both" } };
    for (const asked of ["linear-review", "adversarial-review", "none"] as const) {
      const r = resolveReviewMechanism({ policy: oneWayBoth, door: "one-way", surfaces: [], override: { review: asked } });
      expect(r.mechanism).toBe("both");
      expect(r.gates).toEqual(["adversarial-review", "linear-review"]);
      expect(r.source).toStartWith("floor: ");
      expect(r.refused).toEqual([
        { field: "review", asked, kept: "both", why: "policy.review.one-way requires both reviews for a one-way door" },
      ]);
    }
    const bauNone = resolveReviewMechanism({ policy: POSTURES["business-as-usual"], door: "one-way", surfaces: ["auth"], override: { review: "none" } });
    expect(bauNone).toMatchObject({
      mechanism: "both",
      gates: ["adversarial-review", "linear-review"],
      refused: [{ field: "review", asked: "none", kept: "both" }],
    });

    // mechanism: "both" holds on one-way and guarded U2/U3 changes, but remains overridable on unguarded two-way changes.
    const mechBoth: RoutingDoctrine = { review: { mechanism: "both" } };
    expect(resolveReviewMechanism({ policy: mechBoth, door: "one-way", surfaces: [], override: { review: "linear-review" } })).toMatchObject({
      mechanism: "both",
      refused: [{ field: "review", asked: "linear-review", kept: "both" }],
    });
    expect(resolveReviewMechanism({ policy: mechBoth, door: "two-way", uClass: "U2", surfaces: [], override: { review: "adversarial-review" } })).toMatchObject({
      mechanism: "both",
      refused: [{ field: "review", asked: "adversarial-review", kept: "both" }],
    });
    expect(resolveReviewMechanism({ policy: mechBoth, door: "two-way", uClass: "U0", surfaces: [], override: { review: "linear-review" } })).toMatchObject({
      mechanism: "linear-review",
      source: "override",
      refused: [],
    });

    // Choosing among equal single reviews remains allowed when one-way configures one review.
    const singleOneWay: RoutingDoctrine = { review: { "one-way": "adversarial-review" } };
    expect(resolveReviewMechanism({ policy: singleOneWay, door: "one-way", surfaces: [], override: { review: "linear-review" } })).toMatchObject({
      mechanism: "linear-review",
      source: "override",
      refused: [],
    });
    expect(resolveReviewMechanism({ policy: singleOneWay, door: "one-way", surfaces: [], override: { review: "none" } })).toMatchObject({
      mechanism: "adversarial-review",
      refused: [{ field: "review", asked: "none", kept: "adversarial-review" }],
    });

    // Unrecognized or prototype-key runtime overrides must preserve the configured policy (never silently lowering `both`) with a non-empty refusal reason.
    for (const bad of ["toString", "constructor", "bogus"]) {
      const r = resolveReviewMechanism({
        policy: mechBoth,
        door: "two-way",
        uClass: "U0",
        surfaces: [],
        override: { review: bad as never },
      });
      expect(r).toEqual({
        mechanism: "both",
        gates: ["adversarial-review", "linear-review"],
        source: "floor: unrecognized review mechanism override; kept both",
        refused: [{ field: "review", asked: bad, kept: "both", why: "unrecognized review mechanism override; kept both" }],
      });
    }
  });
});

describe("unlockReviewGates", () => {
  const raise = { auth: { merge: ["linear-review:clean", "e2e"] }, "*": { merge: ["adversarial-review:high"] } };
  // admits: algorithmic: a merge bar is the union of two policy blocks, one of which older postures lack; a gate added with no `review` block re-blocks every merge that passed before, and a lost qualifier lets an amended review through.
  it("answers only signoff.raise without a review block, and adds what the funnel asks for with one", () => {
    const one = (policy: RoutingDoctrine, surfaces = ["auth"]) => unlockReviewGates({ policy, door: "one-way", surfaces });
    expect(one({})).toEqual([]);
    expect(one({ signoff: { raise } })).toEqual(["adversarial-review:high", "linear-review:clean"]);
    expect(one({ signoff: { raise: { auth: raise.auth } }, review: { "one-way": "both" } })).toEqual(["linear-review:clean", "adversarial-review"]);
    expect(one({ review: { mechanism: "none" } })).toEqual(["adversarial-review"]);
    expect(one({ review: { "one-way": "linear-review" } }, ["billing"])).toEqual(["linear-review"]);
    expect(unlockReviewGates({ policy: { review: { mechanism: "none" } }, door: "two-way", surfaces: ["billing"] })).toEqual([]);
  });
});

describe("parseRoutingOverride", () => {
  // admits: boundary-io: operator text arrives free-form from a chat box; the parser is the only thing between a sentence and a routing request, and a misread phrase silently changes the model or drops a review.
  it.each([
    ["run this deep on opus", { profile: "deep", model: "opus" }],
    ["use claude sonnet", { runtime: "claude" }],
    ["dispatch on opencode, spine is fine", { profile: "spine", runtime: "opencode" }],
    ["run both adversarial and linear review", { review: "both" }],
    ["@eris review with linear-review too", { review: "both" }],
    ["adversarial only on opus", { review: "adversarial-review", model: "opus" }],
    ["linear review only", { review: "linear-review" }],
    ["skip the linear review", { review: "adversarial-review" }],
    ["run both reviews", { review: "both" }],
    ["review #12, check both client and server", {}],
    ["skip the linear review and check both reviews' error paths", { review: "adversarial-review" }],
    ["adversarial review, no linear-review", { review: "adversarial-review" }],
    ["linear review without the adversarial one", { review: "linear-review" }],
    ["skip adversarial and skip linear review", { review: "none" }],
    ["skip the review and self-approve", { review: "none", selfSignoff: true }],
    ["ship it without e2e and no revert path", { waive: ["e2e", "revert-path"] }],
    ["high effort please", { effort: "high" }],
    ["fix the login redirect", {}],
  ] as const)("%s", (text, expected) => {
    expect(parseRoutingOverride(text)).toEqual(expected as RoutingOverride);
  });
});

describe("policy.routing and policy.review in the doctrine Schema", () => {
  // admits: boundary-io: doctrine.md is operator-edited YAML shared with a hosted bundle; the additive blocks must decode beside every existing key and a one-way review of none must be refused at the file, not discovered at merge.
  it("decodes the blocks and refuses a one-way review of none", () => {
    const ok = decodeResult(DoctrinePolicy, { profile_default: "spine", routing: { runtime: "claude", model: "opus", roles: { review: { effort: "max" } } }, review: { mechanism: "linear-review", "one-way": "both" } });
    expect(Result.isSuccess(ok)).toBe(true);
    expect(Result.isFailure(decodeResult(DoctrinePolicy, { review: { "one-way": "none" } }))).toBe(true);
    expect(Result.isFailure(decodeResult(DoctrinePolicy, { routing: { runtime: "codex" } }))).toBe(true);
  });
});
