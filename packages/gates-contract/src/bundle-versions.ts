/**
 * bundle-versions.ts — the org's Gates policy bundle, as an ordered list of shapes.
 *
 * A client hashes the bundle it decoded, so one that lacks a field drops it (or refuses a nested
 * shape) and `bundle_sha` no longer matches. The bundle version names the shape a value needs, so
 * that client can say what it is missing.
 *
 * Invariants:
 *  - A shape never changes once it is on the default branch. A new field is a new version, appended
 *    to `GATES_BUNDLE_VERSIONS`.
 *  - From v4 onward, a version only adds optional keys, at any depth. Any other change (a new
 *    literal, a widened key pattern, a changed bound, a new union branch, a removed key) breaks
 *    older lax decoders and needs a new `GATES_POLICY_CONTRACT_VERSION`.
 *  - A stated version only explains a refusal. A value is accepted by a strict decode, and a bundle
 *    by its recomputed `bundle_sha`.
 */

import * as Schema from "effect/Schema";
import { GATES_LOOPS_MAX_BYTES, GatesOrgBundle, GatesPosture } from "./bundle";
import { decodeResult, decodeResultStrict } from "./decode";
import { effectiveRemediate, GateDoctrinePolicy } from "./doctrine";
import { GateProfiles } from "./profile";
import { GateSignoffPolicy } from "./signoff";

const KEBAB = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const kebab = (expected: string) => Schema.String.check(Schema.isPattern(KEBAB, { expected }));
const kebabKeys = <V extends Schema.Top>(value: V, expected: string) =>
  Schema.Record(Schema.String, value).check(Schema.makeFilter((r) => Object.keys(r).every((k) => KEBAB.test(k)), { expected }));

const MERGED_FIELDS = ["gates", "signoff", "close", "ceilings", "lifts", "user_impact"] as const;
function layerGatePolicy(base: GateDoctrinePolicy, layer: GateDoctrinePolicy | undefined): GateDoctrinePolicy {
  if (layer === undefined) return base;
  const out: Record<string, unknown> = { ...base, ...layer };
  for (const field of MERGED_FIELDS) {
    if (base[field] !== undefined && layer[field] !== undefined) out[field] = { ...base[field], ...layer[field] };
  }
  return out as GateDoctrinePolicy;
}

const sf = GateSignoffPolicy.fields;
const SignoffV1 = Schema.Struct({
  "one-way": sf["one-way"],
  "two-way": sf["two-way"],
});
const SignoffV2 = Schema.Struct({
  ...SignoffV1.fields,
  unlock: sf.unlock,
  raise: sf.raise,
});

const pf = GateDoctrinePolicy.fields;
const PolicyV1 = Schema.Struct({
  profile_default: pf.profile_default,
  escalate_on: pf.escalate_on,
  gates: pf.gates,
  signoff: Schema.optionalKey(SignoffV1),
  close: pf.close,
  ceilings: pf.ceilings,
  lifts: pf.lifts,
  remediate: pf.remediate,
  user_impact: pf.user_impact,
});
const PolicyV2 = Schema.Struct({
  profile_default: pf.profile_default,
  escalate_on: pf.escalate_on,
  gates: pf.gates,
  signoff: Schema.optionalKey(SignoffV2),
  close: pf.close,
  ceilings: pf.ceilings,
  lifts: pf.lifts,
  remediate: pf.remediate,
  user_impact: pf.user_impact,
});
const PolicyV3 = Schema.Struct({
  profile_default: pf.profile_default,
  escalate_on: pf.escalate_on,
  gates: pf.gates,
  signoff: Schema.optionalKey(SignoffV2),
  close: pf.close,
  ceilings: pf.ceilings,
  lifts: pf.lifts,
  remediate: pf.remediate,
  routing: pf.routing,
  review: pf.review,
  user_impact: pf.user_impact,
});

const PostureSlug = kebab("a kebab-case posture slug");
const Loops = kebabKeys(Schema.String, "kebab-case loop slugs");
const utf8 = new TextEncoder();
const loopBytes = (loops: Readonly<Record<string, string>>): number => Object.values(loops).reduce((n, body) => n + utf8.encode(body).length, 0);

const PostureV1 = Schema.Struct({
  name: GatesPosture.fields.name,
  bullets: GatesPosture.fields.bullets,
  policy: PolicyV1,
});
const PostureV2 = Schema.Struct({
  name: GatesPosture.fields.name,
  bullets: GatesPosture.fields.bullets,
  policy: PolicyV2,
});
const PostureV3 = Schema.Struct({
  name: GatesPosture.fields.name,
  bullets: GatesPosture.fields.bullets,
  policy: PolicyV3,
});

type SimpleBundleValue = {
  readonly active: string;
  readonly postures: Readonly<Record<string, { readonly policy: GateDoctrinePolicy }>>;
  readonly profiles: GateProfiles;
  readonly loops: Readonly<Record<string, string>>;
};

const simpleChecks = [
  Schema.makeFilter((b: SimpleBundleValue) => Object.hasOwn(b.postures, b.active), {
    expected: "an active posture that the postures map holds",
  }),
  Schema.makeFilter(
    (b: SimpleBundleValue) => Object.values(b.postures).every((p) => p.policy.profile_default === undefined || Object.hasOwn(b.profiles, p.policy.profile_default)),
    { expected: "every posture's profile_default naming a profile in profiles" },
  ),
  Schema.makeFilter(
    (b: SimpleBundleValue) =>
      Object.values(b.postures).every((p) => {
        const r = effectiveRemediate(p.policy);
        return r === undefined || Object.hasOwn(b.loops, r.loop);
      }),
    { expected: "every posture's remediation loop naming a loop in loops" },
  ),
  Schema.makeFilter((b: SimpleBundleValue) => loopBytes(b.loops) <= GATES_LOOPS_MAX_BYTES, {
    expected: `loops totalling at most ${GATES_LOOPS_MAX_BYTES} UTF-8 bytes`,
  }),
] as const;

const BundleV1 = Schema.Struct({
  active: PostureSlug,
  postures: kebabKeys(PostureV1, "kebab-case posture slugs"),
  profiles: GateProfiles,
  loops: Loops,
}).check(...simpleChecks);

const BundleV2 = Schema.Struct({
  active: PostureSlug,
  postures: kebabKeys(PostureV2, "kebab-case posture slugs"),
  profiles: GateProfiles,
  loops: Loops,
}).check(...simpleChecks);

const GATES_SCOPE_KEY_V3 = /^(repo:[a-z0-9](?:[a-z0-9-]{0,38})\/[a-z0-9._-]{1,100}|srn:[a-z_]+:\S+)$/;
const OverrideV3 = Schema.Struct({
  policy: Schema.optionalKey(PolicyV3),
  profiles: Schema.optionalKey(GateProfiles),
});
const OverridesV3 = Schema.Record(Schema.String, OverrideV3).check(
  Schema.makeFilter((r) => Object.keys(r).every((k) => GATES_SCOPE_KEY_V3.test(k)), {
    expected: "scope keys: repo:<owner/name> in lowercase, or srn:<prefix>:<locator>",
  }),
);
const BundleV3Fields = Schema.Struct({
  active: PostureSlug,
  postures: kebabKeys(PostureV3, "kebab-case posture slugs"),
  profiles: GateProfiles,
  loops: Loops,
  overrides: Schema.optionalKey(OverridesV3),
});
type BundleV3Value = typeof BundleV3Fields.Type;
const everyPolicyV3 = (b: BundleV3Value, holds: (policy: GateDoctrinePolicy, profiles: GateProfiles) => boolean): boolean =>
  [{}, ...Object.values(b.overrides ?? {})].every((o) =>
    Object.values(b.postures).every((p) => holds(layerGatePolicy(p.policy, o.policy), { ...b.profiles, ...o.profiles })),
  );
const BundleV3 = BundleV3Fields.check(
  Schema.makeFilter((b) => Object.hasOwn(b.postures, b.active), {
    expected: "an active posture that the postures map holds",
  }),
  Schema.makeFilter(
    (b) => everyPolicyV3(b, (policy, profiles) => policy.profile_default === undefined || Object.hasOwn(profiles, policy.profile_default)),
    { expected: "every posture's profile_default naming a profile in profiles" },
  ),
  Schema.makeFilter(
    (b) =>
      everyPolicyV3(b, (policy) => {
        const r = effectiveRemediate(policy);
        return r === undefined || Object.hasOwn(b.loops, r.loop);
      }),
    { expected: "every posture's remediation loop naming a loop in loops" },
  ),
  Schema.makeFilter((b) => loopBytes(b.loops) <= GATES_LOOPS_MAX_BYTES, {
    expected: `loops totalling at most ${GATES_LOOPS_MAX_BYTES} UTF-8 bytes`,
  }),
);

/** Every policy a bundle carries: each posture's, and each override's. */
const policiesOf = (b: GatesOrgBundle): ReadonlyArray<GateDoctrinePolicy | undefined> => [
  ...Object.values(b.postures).map((p) => p.policy),
  ...Object.values(b.overrides ?? {}).flatMap((o) => [o.policy, ...Object.values(o.postures ?? {}).map((p) => p.policy)]),
];

const noAsk = Schema.makeFilter((b: GatesOrgBundle) => policiesOf(b).every((p) => p?.ask === undefined), { expected: "no ask (bundle version 6)" });

/** v5 is v6 without `ask`, and v4 is v5 without `profile_gates`. A key a later version adds is excluded in both. */
const BundleV5 = GatesOrgBundle.check(noAsk);
const BundleV4 = BundleV5.check(
  Schema.makeFilter((b) => policiesOf(b).every((p) => p?.profile_gates === undefined), { expected: "no profile_gates (bundle version 5)" }),
);

export interface GatesBundleShape {
  readonly version: number;
  readonly schema: Schema.Decoder<Partial<GatesOrgBundle>>;
  /** The first published eris that reads this version, or null while none does. */
  readonly min_eris: string | null;
}

/** Every bundle shape, oldest first. The last one is `GatesOrgBundle`. */
export const GATES_BUNDLE_VERSIONS: readonly [GatesBundleShape, ...GatesBundleShape[]] = [
  { version: 1, schema: BundleV1, min_eris: "0.3.21" },
  { version: 2, schema: BundleV2, min_eris: "0.4.0" },
  { version: 3, schema: BundleV3, min_eris: "0.5.0" },
  { version: 4, schema: BundleV4, min_eris: null },
  { version: 5, schema: BundleV5, min_eris: null },
  { version: 6, schema: GatesOrgBundle, min_eris: null },
];

/** The newest bundle version this build reads. */
export const GATES_BUNDLE_VERSION: number = GATES_BUNDLE_VERSIONS.length;

/** The refusal code a Gates server answers a save with when the stored policy bundle is ahead of it. */
export const GATES_BUNDLE_VERSION_UNSUPPORTED = "bundle_version_unsupported" as const;

const shapeOf = (bundle: unknown): GatesBundleShape | undefined =>
  GATES_BUNDLE_VERSIONS.find(({ schema }) => decodeResultStrict(schema, bundle)._tag === "Success");

/**
 * The lowest version whose shape holds every key `bundle` sets, so an org that leaves newer fields
 * unset still reads on older clients. A save that raises it strands clients below its `min_eris`.
 */
export const gatesBundleVersionOf = (bundle: GatesOrgBundle): number => shapeOf(bundle)?.version ?? GATES_BUNDLE_VERSION;

/** The fields a policy reply carries beside `bundle`: the version it needs, and the eris that reads it when one is published. */
export function gatesBundleNeeds(bundle: GatesOrgBundle): { readonly bundle_version: number; readonly min_eris?: string } {
  const bundle_version = gatesBundleVersionOf(bundle);
  const min_eris = GATES_BUNDLE_VERSIONS[bundle_version - 1]?.min_eris;
  return { bundle_version, ...(min_eris == null ? {} : { min_eris }) };
}

export type OpenedGatesOrgBundle =
  /** Every key is known. A client still checks `bundle_sha` over `bundle` and `settings`. */
  | { readonly _tag: "current"; readonly bundle: GatesOrgBundle }
  /**
   * The value needs a newer build. `known` is the part this build reads: never hash it, save it, or
   * treat it as the org's whole bundle.
   */
  | { readonly _tag: "ahead"; readonly needs: number; readonly supports: number; readonly known: GatesOrgBundle }
  | { readonly _tag: "invalid" };

/** Read a `raw` org bundle from a reply or a stored row, with the `bundle_version` stated beside it. */
export function openGatesOrgBundle(raw: unknown, stated?: number | null): OpenedGatesOrgBundle {
  const whole = decodeResultStrict(GatesOrgBundle, raw);
  if (whole._tag === "Success") return { _tag: "current", bundle: whole.success };
  if (stated == null || !Number.isSafeInteger(stated) || stated <= GATES_BUNDLE_VERSION) return { _tag: "invalid" };
  const known = decodeResult(GatesOrgBundle, raw);
  if (known._tag !== "Success") return { _tag: "invalid" };
  return { _tag: "ahead", needs: stated, supports: GATES_BUNDLE_VERSION, known: known.success };
}
