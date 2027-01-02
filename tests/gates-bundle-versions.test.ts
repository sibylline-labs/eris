import { describe, expect, it } from "bun:test";
import {
  GATES_BUNDLE_VERSION,
  GATES_BUNDLE_VERSION_UNSUPPORTED,
  GATES_BUNDLE_VERSIONS,
  gatesBundleNeeds,
  gatesBundleVersionOf,
  type GatesOrgBundle,
  GatesPolicyWireReply,
  openGatesOrgBundle,
  decodeResult,
} from "eris/gates-contract";

const baseBundle = (): GatesOrgBundle => ({
  active: "business-as-usual",
  postures: {
    "business-as-usual": {
      name: "Business as usual",
      bullets: ["The default posture."],
      policy: { profile_default: "spine", signoff: { "one-way": "human", "two-way": "self" } },
    },
  },
  profiles: { spine: ["premise-gate", "plan-review", "final-gates"] },
  loops: { "one-shot": "# One shot\n" },
});

describe("gates bundle versions", () => {
  // admits: algorithmic: ensures version assignment matches the v1-v6 boundaries so older eris releases are not stranded by bundles using only older fields.
  it("classifies v1 to v6 bundles and omits min_eris when none is published", () => {
    expect(GATES_BUNDLE_VERSION).toBe(6);
    expect(GATES_BUNDLE_VERSIONS.map((v) => v.version)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(GATES_BUNDLE_VERSION_UNSUPPORTED).toBe("bundle_version_unsupported");

    const v1 = baseBundle();
    expect(gatesBundleVersionOf(v1)).toBe(1);
    expect(gatesBundleNeeds(v1)).toEqual({ bundle_version: 1, min_eris: "0.3.21" });

    const v2: GatesOrgBundle = {
      ...v1,
      postures: {
        "business-as-usual": {
          ...v1.postures["business-as-usual"]!,
          policy: { ...v1.postures["business-as-usual"]!.policy, signoff: { "one-way": "human", unlock: "off" } },
        },
      },
    };
    expect(gatesBundleVersionOf(v2)).toBe(2);
    expect(gatesBundleNeeds(v2)).toEqual({ bundle_version: 2, min_eris: "0.4.0" });

    const v3: GatesOrgBundle = {
      ...v1,
      overrides: {
        "repo:acme/shop": { policy: { routing: { runtime: "opencode" } } },
      },
    };
    expect(gatesBundleVersionOf(v3)).toBe(3);
    expect(gatesBundleNeeds(v3)).toEqual({ bundle_version: 3, min_eris: "0.5.0" });

    const v4: GatesOrgBundle = {
      ...v1,
      mandated: { gates: { "premise-gate": "on" } },
    };
    expect(gatesBundleVersionOf(v4)).toBe(4);
    expect(gatesBundleNeeds(v4)).toEqual({ bundle_version: 4 });

    // The key raises the version wherever a policy can sit: a posture, a layer override, a complete override's posture.
    const raised = { profile_gates: { spine: { "plan-review": "on" as const } } };
    const posture = { ...v1.postures["business-as-usual"]!, policy: { ...v1.postures["business-as-usual"]!.policy, ...raised } };
    const v5s: GatesOrgBundle[] = [
      { ...v1, postures: { "business-as-usual": posture } },
      { ...v1, overrides: { "repo:acme/shop": { policy: raised } } },
      { ...v1, overrides: { "repo:acme/shop": { mode: "complete", postures: { "business-as-usual": posture } } } },
    ];
    for (const v5 of v5s) expect(gatesBundleNeeds(v5)).toEqual({ bundle_version: 5 });
    const asks = { ask: { mode: "paused" as const } };
    const asking = { ...v1.postures["business-as-usual"]!, policy: { ...v1.postures["business-as-usual"]!.policy, ...asks } };
    const v6s: GatesOrgBundle[] = [
      { ...v1, postures: { "business-as-usual": asking } },
      { ...v1, overrides: { "repo:acme/shop": { policy: asks } } },
      { ...v1, overrides: { "repo:acme/shop": { mode: "complete", postures: { "business-as-usual": asking } } } },
    ];
    for (const v6 of v6s) expect(gatesBundleNeeds(v6)).toEqual({ bundle_version: 6 });
    // A profile the bundle does not have would raise nothing, silently.
    expect(openGatesOrgBundle({ ...v1, overrides: { "repo:acme/shop": { policy: { profile_gates: { deeep: { "plan-review": "on" } } } } } })).toEqual({ _tag: "invalid" });
  });

  // admits: algorithmic: a name no profile has raises nothing; under a complete override the names are held to the postures and profiles that scope resolves to, so a typo fails on the save and not in every client that reads the scope.
  it("refuses a profile_gates name the scope's own profiles do not hold, under a complete override too", () => {
    /** When complete overrides go unchecked, a typo is saved and every client then refuses the resolved policy; observed at the opened tag. */
    const v1 = baseBundle();
    const own = v1.postures["business-as-usual"]!;
    const raising = (profile: string) => ({ ...own, policy: { ...own.policy, profile_gates: { [profile]: { "plan-review": "on" as const } } } });
    const under = (override: object, base: object = v1) => openGatesOrgBundle({ ...base, overrides: { "repo:acme/shop": { mode: "complete", ...override } } })._tag;
    const spine = v1.profiles.spine!;

    expect(under({ postures: { "business-as-usual": raising("deeep") } })).toBe("invalid");
    expect(under({ policy: { profile_gates: { deeep: { "plan-review": "on" } } } })).toBe("invalid");
    // The override's own profiles replace the org's, for its postures and for the ones it inherits.
    expect(under({ postures: { "business-as-usual": raising("deep") }, profiles: { spine, deep: spine } })).toBe("current");
    expect(under({ profiles: { spine } }, { ...v1, profiles: { spine, deep: spine }, postures: { "business-as-usual": raising("deep") } })).toBe("invalid");
  });

  // admits: boundary-io: prevents unknown keys from silently decoding away or corrupt bundles from masking as ahead versions.
  it("opens current, ahead (top-level and nested), and invalid bundles accurately", () => {
    const v1 = baseBundle();
    expect(openGatesOrgBundle(v1)).toEqual({ _tag: "current", bundle: v1 });

    const topAhead = { ...v1, future_section: { enabled: true } };
    expect(openGatesOrgBundle(topAhead, 6)).toEqual({ _tag: "invalid" });
    expect(openGatesOrgBundle(topAhead)).toEqual({ _tag: "invalid" });
    expect(openGatesOrgBundle(topAhead, 7)).toEqual({ _tag: "ahead", needs: 7, supports: 6, known: v1 });

    const nestedAhead = {
      ...v1,
      postures: {
        "business-as-usual": {
          ...v1.postures["business-as-usual"]!,
          policy: { ...v1.postures["business-as-usual"]!.policy, future_dial: "on" },
        },
      },
    };
    const openedNested = openGatesOrgBundle(nestedAhead, 7);
    expect(openedNested._tag).toBe("ahead");
    if (openedNested._tag === "ahead") {
      expect(openedNested.needs).toBe(7);
      expect(openedNested.supports).toBe(6);
      expect(openedNested.known).toEqual(v1);
    }

    const corrupt = { ...v1, active: "missing-posture", future_section: true };
    expect(openGatesOrgBundle(corrupt, 99)).toEqual({ _tag: "invalid" });

    const wire = decodeResult(GatesPolicyWireReply, {
      contract: "gates-contract/v1.5",
      bundle: nestedAhead,
      bundle_version: 7,
      min_eris: "0.6.0",
      bundle_sha: "a".repeat(12),
    });
    expect(wire._tag).toBe("Success");
  });
});
