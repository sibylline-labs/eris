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
  // admits: algorithmic: ensures version assignment matches the v1-v4 boundaries so older eris releases are not stranded by bundles using only older fields.
  it("classifies v1, v2, v3 and v4 bundles and omits min_eris when none is published", () => {
    expect(GATES_BUNDLE_VERSION).toBe(4);
    expect(GATES_BUNDLE_VERSIONS.map((v) => v.version)).toEqual([1, 2, 3, 4]);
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
  });

  // admits: boundary-io: prevents unknown keys from silently decoding away or corrupt bundles from masking as ahead versions.
  it("opens current, ahead (top-level and nested), and invalid bundles accurately", () => {
    const v1 = baseBundle();
    expect(openGatesOrgBundle(v1)).toEqual({ _tag: "current", bundle: v1 });

    const topAhead = { ...v1, future_section: { enabled: true } };
    expect(openGatesOrgBundle(topAhead, 4)).toEqual({ _tag: "invalid" });
    expect(openGatesOrgBundle(topAhead)).toEqual({ _tag: "invalid" });
    expect(openGatesOrgBundle(topAhead, 5)).toEqual({ _tag: "ahead", needs: 5, supports: 4, known: v1 });

    const nestedAhead = {
      ...v1,
      postures: {
        "business-as-usual": {
          ...v1.postures["business-as-usual"]!,
          policy: { ...v1.postures["business-as-usual"]!.policy, future_dial: "on" },
        },
      },
    };
    const openedNested = openGatesOrgBundle(nestedAhead, 5);
    expect(openedNested._tag).toBe("ahead");
    if (openedNested._tag === "ahead") {
      expect(openedNested.needs).toBe(5);
      expect(openedNested.supports).toBe(4);
      expect(openedNested.known).toEqual(v1);
    }

    const corrupt = { ...v1, active: "missing-posture", future_section: true };
    expect(openGatesOrgBundle(corrupt, 99)).toEqual({ _tag: "invalid" });

    const wire = decodeResult(GatesPolicyWireReply, {
      contract: "gates-contract/v1.5",
      bundle: nestedAhead,
      bundle_version: 5,
      min_eris: "0.6.0",
      bundle_sha: "a".repeat(12),
    });
    expect(wire._tag).toBe("Success");
  });
});
