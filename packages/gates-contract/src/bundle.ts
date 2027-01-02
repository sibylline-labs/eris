/**
 * bundle.ts — the hosted org policy bundle (`gates-contract/v1.5`): what `GET /v1/gates/policy` and
 * `/settings` serve, the 12-hex `bundle_sha` taken over them, and the files the bundle is written to
 * disk as (docs/dev/GATES-CLIENT.md#the-pulled-tree).
 *
 * Invariants:
 *  - Every posture's `policy` is a `GateDoctrinePolicy`, so decoding a bundle enforces the floor.
 *  - `active` names a posture; every `profile_default` names a profile; every posture's effective
 *    remediation loop names a loop; every `profile_gates` names profiles its scope holds, under any override;
 *    the loops total at most `GATES_LOOPS_MAX_BYTES` UTF-8 bytes.
 *  - A `layer` override holds the same floor and cross-references as the postures it layers over. What a
 *    `complete` override or the org's floor (`mandated`) makes of the default is the gateway's to judge on
 *    a save and to compute on a read: this package resolves no scope (client.ts names the ones that may
 *    govern, `governingScopes`).
 *  - `bundle_sha` is taken over the decoded values, so keys a lax decode dropped never reach it.
 *  - Bundles and settings have versions: a stated `bundle_version` or `settings_version` only picks the
 *    wording of a refusal; a value is accepted by a strict decode and a bundle by its recomputed `bundle_sha`.
 *  - `renderBundle` is a byte contract: every eris build writes the same files for the same bundle,
 *    so builds on one machine share one tree. `bundleFromFiles` reads those files back to the
 *    bundle they were rendered from.
 */

import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import type * as SchemaIssue from "effect/SchemaIssue";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";
import { decodeResult, decodeResultStrict } from "./decode";
import { effectiveRemediate, GateDoctrinePolicy } from "./doctrine";
import { readBundleSections } from "./file";
import { GatesMandatedFloor } from "./mandated";
import { GateProfiles } from "./profile";

/** The policy surface's version. */
export const GATES_POLICY_CONTRACT_VERSION = "gates-contract/v1.5" as const;

/** The loops' total UTF-8 size cap. */
export const GATES_LOOPS_MAX_BYTES = 256 * 1024;

const KEBAB = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const kebab = (expected: string) => Schema.String.check(Schema.isPattern(KEBAB, { expected }));
const kebabKeys = <V extends Schema.Top>(value: V, expected: string) =>
  Schema.Record(Schema.String, value).check(Schema.makeFilter((r) => Object.keys(r).every((k) => KEBAB.test(k)), { expected }));

export const GatesBundleSha = Schema.String.check(Schema.isPattern(/^[0-9a-f]{12}$/, { expected: "12 lowercase hex characters" }));
export type GatesBundleSha = typeof GatesBundleSha.Type;

/** A posture: the `## <slug>` section of `doctrine.md` as data. */
export const GatesPosture = Schema.Struct({
  name: Schema.String.check(Schema.isMinLength(1)),
  bullets: Schema.Array(Schema.String),
  policy: GateDoctrinePolicy,
});
export type GatesPosture = typeof GatesPosture.Type;

const utf8 = new TextEncoder();
const loopBytes = (loops: Readonly<Record<string, string>>): number => Object.values(loops).reduce((n, body) => n + utf8.encode(body).length, 0);

const PostureSlug = kebab("a kebab-case posture slug");
const Postures = kebabKeys(GatesPosture, "kebab-case posture slugs");
const Loops = kebabKeys(Schema.String, "kebab-case loop slugs");

/**
 * One scope's override. `complete` runs in place of the org default: what it sets replaces the org's.
 * `layer` puts a partial `policy` over every posture and merges `profiles` by name. An absent `mode`
 * reads as `isLayer` does.
 */
export const GatesScopeOverride = Schema.Struct({
  /** Display text; the key holds the identity. */
  label: Schema.optionalKey(Schema.String),
  mode: Schema.optionalKey(Schema.Literals(["complete", "layer"])),
  active: Schema.optionalKey(PostureSlug),
  postures: Schema.optionalKey(Postures),
  policy: Schema.optionalKey(GateDoctrinePolicy),
  profiles: Schema.optionalKey(GateProfiles),
  loops: Schema.optionalKey(Loops),
}).check(
  Schema.makeFilter((o) => o.mode !== "layer" || (o.active === undefined && o.postures === undefined && o.loops === undefined), {
    expected: "mode: complete on an override that sets active, postures or loops",
  }),
);
export type GatesScopeOverride = typeof GatesScopeOverride.Type;

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
/** `repo:<owner/name>` or `linear:<team|project>:<uuid>` in lowercase, or `srn:<prefix>:<locator>`. */
const SCOPE_KEY = new RegExp(`^(repo:[a-z0-9](?:[a-z0-9-]{0,38})/[a-z0-9._-]{1,100}|srn:[a-z_]+:\\S+|linear:(?:team|project):${UUID})$`);

/** Whether an override layers over the org default; any other replaces it. */
const isLayer = (key: string, o: GatesScopeOverride): boolean =>
  o.mode === undefined ? !key.startsWith("linear:") && o.active === undefined && o.postures === undefined && o.loops === undefined : o.mode === "layer";

const GatesOverrides = Schema.Record(Schema.String, GatesScopeOverride).check(
  Schema.makeFilter((r) => Object.keys(r).every((k) => SCOPE_KEY.test(k)), {
    expected: "scope keys: repo:<owner/name>, linear:team:<uuid> or linear:project:<uuid> in lowercase, or srn:<prefix>:<locator>",
  }),
);

const MERGED_FIELDS = ["gates", "profile_gates", "signoff", "close", "ceilings", "lifts", "ask", "user_impact"] as const;

/** `layer` over `base`: map-valued fields and `signoff` merge per key, every other field replaces. */
function layerPolicy(base: GateDoctrinePolicy, layer: GateDoctrinePolicy | undefined): GateDoctrinePolicy {
  if (layer === undefined) return base;
  const out: Record<string, unknown> = { ...base, ...layer };
  for (const field of MERGED_FIELDS) {
    if (base[field] !== undefined && layer[field] !== undefined) out[field] = { ...base[field], ...layer[field] };
  }
  return out as GateDoctrinePolicy;
}

type Layered = {
  readonly postures: Readonly<Record<string, GatesPosture>>;
  readonly profiles: GateProfiles;
  readonly loops: Readonly<Record<string, string>>;
  readonly overrides?: Readonly<Record<string, GatesScopeOverride>>;
};

/** Whether `holds` for every posture's policy, as the org default and under each `layer` override. */
const everyPolicy = (b: Layered, holds: (policy: GateDoctrinePolicy, profiles: GateProfiles) => boolean): boolean =>
  [{}, ...Object.entries(b.overrides ?? {}).flatMap(([key, o]) => (isLayer(key, o) ? [o] : []))].every((o: GatesScopeOverride) =>
    Object.values(b.postures).every((p) => holds(layerPolicy(p.policy, o.policy), { ...b.profiles, ...o.profiles })),
  );

const raisesKnown = (policy: GateDoctrinePolicy | undefined, profiles: GateProfiles): boolean =>
  Object.keys(policy?.profile_gates ?? {}).every((name) => Object.hasOwn(profiles, name));

/**
 * Whether every `profile_gates` names a profile its scope holds. Under a `complete` override that is
 * the override's postures and profiles, each the org's where it sets none.
 */
const raisedProfilesKnown = (b: Layered): boolean =>
  everyPolicy(b, raisesKnown) &&
  Object.entries(b.overrides ?? {}).every(([key, o]) => {
    if (isLayer(key, o)) return true;
    const profiles = o.profiles ?? b.profiles;
    return raisesKnown(o.policy, profiles) && Object.values(o.postures ?? b.postures).every((p) => raisesKnown(p.policy, profiles));
  });

/** The org's versioned policy bundle. */
export const GatesOrgBundle = Schema.Struct({
  active: PostureSlug,
  postures: Postures,
  profiles: GateProfiles,
  loops: Loops,
  overrides: Schema.optionalKey(GatesOverrides),
  mandated: Schema.optionalKey(GatesMandatedFloor),
}).check(
  Schema.makeFilter((b) => Object.hasOwn(b.postures, b.active), { expected: "an active posture that the postures map holds" }),
  Schema.makeFilter((b) => everyPolicy(b, (policy, profiles) => policy.profile_default === undefined || Object.hasOwn(profiles, policy.profile_default)), {
    expected: "every posture's profile_default naming a profile in profiles",
  }),
  Schema.makeFilter(raisedProfilesKnown, { expected: "every posture's profile_gates naming profiles in profiles, under each override too" }),
  Schema.makeFilter(
    (b) =>
      everyPolicy(b, (policy) => {
        const r = effectiveRemediate(policy);
        return r === undefined || Object.hasOwn(b.loops, r.loop);
      }),
    { expected: "every posture's remediation loop naming a loop in loops" },
  ),
  Schema.makeFilter((b) => [b, ...Object.values(b.overrides ?? {})].reduce((n, s) => n + loopBytes(s.loops ?? {}), 0) <= GATES_LOOPS_MAX_BYTES, { expected: `loops totalling at most ${GATES_LOOPS_MAX_BYTES} UTF-8 bytes` }),
);
export type GatesOrgBundle = typeof GatesOrgBundle.Type;


const GITHUB_REPO = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9._-]{1,100}$/;
const GITHUB_LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})(\[bot\])?$/;

/** What CI does with a pull request: profile checks on or off, untracked PRs, and the bots exempt from an issue key. */
export const GatesCiSettings = Schema.Struct({
  check_profile_in_ci: Schema.Literals(["on", "off"]),
  untracked_prs: Schema.Literals(["block", "warn", "allow"]),
  bot_allowlist: Schema.Array(Schema.String.check(Schema.isPattern(GITHUB_LOGIN, { expected: "a GitHub login, optionally ending [bot]" }))),
});
export type GatesCiSettings = typeof GatesCiSettings.Type;

/** Bounds and default for the org's CLI passkey approval lifetime (`approval_ttl_seconds`). */
export const GATES_APPROVAL_TTL_MIN_S = 60;
export const GATES_APPROVAL_TTL_MAX_S = 3600;
export const GATES_APPROVAL_TTL_DEFAULT_S = 300;

const PositiveInt = Schema.Number.check(Schema.makeFilter((n) => Number.isSafeInteger(n) && n > 0, { expected: "a positive integer" }));

const SettingsV1 = Schema.Struct({
  skills_repo: Schema.optionalKey(Schema.String.check(Schema.isPattern(GITHUB_REPO, { expected: "owner/repo" }))),
  staleness: Schema.Literals(["soft", "hard"]),
  ci: GatesCiSettings,
  spend_cap_calls: Schema.optionalKey(PositiveInt),
});

const SettingsV2 = Schema.Struct({
  ...SettingsV1.fields,
  approval_ttl_seconds: Schema.optionalKey(
    Schema.Number.check(
      Schema.makeFilter(
        (n) => Number.isSafeInteger(n) && n >= GATES_APPROVAL_TTL_MIN_S && n <= GATES_APPROVAL_TTL_MAX_S,
        { expected: `an integer between ${GATES_APPROVAL_TTL_MIN_S} and ${GATES_APPROVAL_TTL_MAX_S}` },
      ),
    ),
  ),
});

/** The org's Gates settings: the newest shape. */
export const GatesSettings = SettingsV2;
export type GatesSettings = typeof GatesSettings.Type;

export interface GatesSettingsShape {
  readonly version: number;
  readonly schema: Schema.Decoder<Partial<GatesSettings>>;
  /** The first published eris that reads this version, or null while none does. */
  readonly min_eris: string | null;
}

/** Every settings shape, oldest first. The last one is `GatesSettings`. */
export const GATES_SETTINGS_VERSIONS: readonly [GatesSettingsShape, ...GatesSettingsShape[]] = [
  { version: 1, schema: SettingsV1, min_eris: "0.3.21" },
  { version: 2, schema: GatesSettings, min_eris: "0.5.0" },
];

/** The newest settings version this build reads. */
export const GATES_SETTINGS_VERSION: number = GATES_SETTINGS_VERSIONS.length;

/** The refusal code a Gates server answers a policy save with when the stored settings are ahead of it. */
export const GATES_SETTINGS_VERSION_UNSUPPORTED = "settings_version_unsupported" as const;

const shapeOf = (settings: unknown): GatesSettingsShape | undefined => GATES_SETTINGS_VERSIONS.find(({ schema }) => decodeResultStrict(schema, settings)._tag === "Success");

/** The lowest version whose shape holds every key `settings` sets. */
export const gatesSettingsVersionOf = (settings: GatesSettings): number => shapeOf(settings)?.version ?? GATES_SETTINGS_VERSION;

/** The fields a settings reply carries beside `settings`: the version it needs, and the eris that reads it when one is published. */
export function gatesSettingsNeeds(settings: GatesSettings): { readonly settings_version: number; readonly min_eris?: string } {
  const settings_version = gatesSettingsVersionOf(settings);
  const min_eris = GATES_SETTINGS_VERSIONS[settings_version - 1]?.min_eris;
  return { settings_version, ...(min_eris == null ? {} : { min_eris }) };
}

export type OpenedGatesSettings =
  /** Every key is known. A client still checks `bundle_sha` over `settings`. */
  | { readonly _tag: "current"; readonly settings: GatesSettings }
  /** The value needs a newer build. `known` is the part this build reads: never hash it, save it, or treat it as the org's whole settings. */
  | { readonly _tag: "ahead"; readonly needs: number; readonly supports: number; readonly known: GatesSettings }
  | { readonly _tag: "invalid" };

/** Read `raw` settings from a reply, with the `settings_version` stated beside them. */
export function openGatesSettings(raw: unknown, stated?: number | null): OpenedGatesSettings {
  const whole = decodeResultStrict(GatesSettings, raw);
  if (whole._tag === "Success") return { _tag: "current", settings: whole.success };
  if (stated == null || !Number.isSafeInteger(stated) || stated <= GATES_SETTINGS_VERSION) return { _tag: "invalid" };
  const known = decodeResult(GatesSettings, raw);
  if (known._tag !== "Success") return { _tag: "invalid" };
  return { _tag: "ahead", needs: stated, supports: GATES_SETTINGS_VERSION, known: known.success };
}

const SemVer = Schema.String.check(Schema.isPattern(/^\d{1,9}\.\d{1,9}\.\d{1,9}$/, { expected: "MAJOR.MINOR.PATCH" }));

const policyReply = <S extends Schema.Top>(bundle: S) =>
  Schema.Struct({
    contract: Schema.Literal(GATES_POLICY_CONTRACT_VERSION),
    bundle,
    /** The bundle version the reply needs (`gatesBundleNeeds`). Absent from a server that predates it. */
    bundle_version: Schema.optionalKey(PositiveInt),
    /** The first published eris that reads `bundle_version`. Absent while none does. */
    min_eris: Schema.optionalKey(SemVer),
    bundle_sha: GatesBundleSha,
  });

/** `GET /v1/gates/policy`, as a server sends it. */
export const GatesPolicyReply = policyReply(GatesOrgBundle);
export type GatesPolicyReply = typeof GatesPolicyReply.Type;

/** `GET /v1/gates/policy`, as a client reads it: `bundle` stays undecoded until `openGatesOrgBundle` has judged it. */
export const GatesPolicyWireReply = policyReply(Schema.Unknown);
export type GatesPolicyWireReply = typeof GatesPolicyWireReply.Type;

/** `GET /v1/gates/policy/resolve`: the bundle with one scope's override and the org's floor applied, decoded by the caller. */
export const GatesResolveReply = Schema.Struct({
  contract: Schema.Literal(GATES_POLICY_CONTRACT_VERSION),
  bundle: Schema.Unknown,
  bundle_sha: GatesBundleSha,
  resolution: Schema.Struct({
    /** The scope key whose override won, or `org`. */
    matched_scope: Schema.String,
    mode: Schema.optionalKey(Schema.Literals(["complete", "layer"])),
    active_posture: Schema.String,
    candidates_checked: Schema.Array(Schema.String),
    /** The dials the org's floor holds, as paths (`gates.plan-review`). */
    clamped_fields: Schema.Array(Schema.String),
    /** Present when the issue was in flight before the org tightened its policy: `bundle` is the policy it was working under. */
    grandfathered: Schema.optionalKey(
      Schema.Struct({
        /** The issue's first receipt. */
        started_at: Schema.String,
        /** The policy version kept. */
        version: PositiveInt,
        /** The posture an issue started now runs. */
        live_posture: Schema.String,
      }),
    ),
  }),
});
export type GatesResolveReply = typeof GatesResolveReply.Type;

const settingsReply = <S extends Schema.Top>(settings: S) =>
  Schema.Struct({
    contract: Schema.Literal(GATES_POLICY_CONTRACT_VERSION),
    settings,
    /** The settings version the reply needs (`gatesSettingsNeeds`). Absent from a server that predates it. */
    settings_version: Schema.optionalKey(PositiveInt),
    /** The first published eris that reads `settings_version`. Absent while none does. */
    min_eris: Schema.optionalKey(SemVer),
    bundle_sha: GatesBundleSha,
  });

/** `GET /v1/gates/settings`, as a server sends it. */
export const GatesSettingsReply = settingsReply(GatesSettings);
export type GatesSettingsReply = typeof GatesSettingsReply.Type;

/** `GET /v1/gates/settings`, as a client reads it: `settings` stays undecoded until `openGatesSettings` has judged it. */
export const GatesSettingsWireReply = settingsReply(Schema.Unknown);
export type GatesSettingsWireReply = typeof GatesSettingsWireReply.Type;

/** Deterministic JSON: object keys sorted, `undefined` members dropped, `undefined` array slots as `null`. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((v) => (v === undefined ? "null" : canonicalJson(v))).join(",")}]`;
  const o = value as Record<string, unknown>;
  return `{${Object.keys(o)
    .filter((k) => o[k] !== undefined)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`)
    .join(",")}}`;
}

/** The 12-hex `bundle_sha`: SHA-256 over the canonical JSON of `{ bundle, settings }`, first 12 lowercase hex. */
export async function computeGatesBundleSha(bundle: GatesOrgBundle, settings: GatesSettings): Promise<GatesBundleSha> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", utf8.encode(canonicalJson({ bundle, settings }))));
  let hex = "";
  for (const b of digest) hex += b.toString(16).padStart(2, "0");
  return hex.slice(0, 12);
}

/** Each slug of `from` and `to` (sorted) whose value differs, as `<label> <slug> added|removed|<edited>`. */
function keyedChanges(label: string, edited: string, from: Readonly<Record<string, unknown>>, to: Readonly<Record<string, unknown>>): string[] {
  const out: string[] = [];
  for (const slug of [...new Set([...Object.keys(from), ...Object.keys(to)])].sort()) {
    if (!Object.hasOwn(from, slug)) out.push(`${label} ${slug} added`);
    else if (!Object.hasOwn(to, slug)) out.push(`${label} ${slug} removed`);
    else if (canonicalJson(from[slug]) !== canonicalJson(to[slug])) out.push(`${label} ${slug} ${edited}`);
  }
  return out;
}

/**
 * The parts of `base` that `next` changes, in bundle order: `active`, `posture <slug> added|removed|changed`,
 * `profiles`, `loop <slug> added|removed|edited`, `override <scope> added|removed|changed`, `mandated`. Key order is not a change; equal bundles answer `[]`.
 */
export function bundleChanges(base: GatesOrgBundle, next: GatesOrgBundle): string[] {
  return [
    ...(base.active === next.active ? [] : ["active"]),
    ...keyedChanges("posture", "changed", base.postures, next.postures),
    ...(canonicalJson(base.profiles) === canonicalJson(next.profiles) ? [] : ["profiles"]),
    ...keyedChanges("loop", "edited", base.loops, next.loops),
    ...keyedChanges("override", "changed", base.overrides ?? {}, next.overrides ?? {}),
    ...(canonicalJson(base.mandated ?? null) === canonicalJson(next.mandated ?? null) ? [] : ["mandated"]),
  ];
}

export const BUNDLE_DOCTRINE_FILE = "doctrine.md";
export const BUNDLE_PROFILES_FILE = "profiles.yaml";
export const BUNDLE_LOOPS_DIR = "loops";
/** Written only when the bundle carries `overrides`; an empty map still hashes, so it is kept. */
export const BUNDLE_OVERRIDES_FILE = "overrides.yaml";
/** Written only when the bundle carries `mandated`, as `overrides.yaml` is. */
export const BUNDLE_MANDATED_FILE = "mandated.yaml";
const OPTIONAL_FILES = { overrides: BUNDLE_OVERRIDES_FILE, mandated: BUNDLE_MANDATED_FILE } as const;
/** The files a bundle renders to, as a refusal lists them. */
export const BUNDLE_FILES_TEXT = "doctrine.md, profiles.yaml, overrides.yaml, mandated.yaml, loops/<slug>.md";

/** The files a bundle is written as, by path relative to the tree. */
export function renderBundle(bundle: GatesOrgBundle): Record<string, string> {
  const doc = [`active: ${bundle.active}`, ""];
  for (const [slug, p] of Object.entries(bundle.postures)) {
    doc.push(`## ${slug}`, p.name, ...p.bullets.map((b) => `- ${b}`), "", "```yaml", stringifyYaml({ policy: p.policy }).trimEnd(), "```", "");
  }
  const files: Record<string, string> = { [BUNDLE_DOCTRINE_FILE]: doc.join("\n"), [BUNDLE_PROFILES_FILE]: stringifyYaml(bundle.profiles) };
  for (const key of ["overrides", "mandated"] as const) if (bundle[key] !== undefined) files[OPTIONAL_FILES[key]] = stringifyYaml(bundle[key]);
  for (const [slug, body] of Object.entries(bundle.loops)) files[`${BUNDLE_LOOPS_DIR}/${slug}.md`] = body;
  return files;
}

/** Whether `rel` is a path a bundle renders to (`BUNDLE_FILES_TEXT`). */
export function isBundleFile(rel: string): boolean {
  return rel === BUNDLE_DOCTRINE_FILE || rel === BUNDLE_PROFILES_FILE || rel === BUNDLE_OVERRIDES_FILE || rel === BUNDLE_MANDATED_FILE || (rel.startsWith(`${BUNDLE_LOOPS_DIR}/`) && rel.endsWith(".md") && rel.length > BUNDLE_LOOPS_DIR.length + 4);
}

const MAX_KEY_SEGMENT = 64;

function safeKeySegment(segment: string): string {
  const clean = segment.replace(/[\x00-\x1f\x7f]/g, "").trim();
  if (clean.length === 0) return "<key>";
  return clean.length > MAX_KEY_SEGMENT ? `${clean.slice(0, MAX_KEY_SEGMENT)}…` : clean;
}

function collectUnexpectedKeyPaths(issue: SchemaIssue.Issue, path: readonly PropertyKey[] = []): string[][] {
  switch (issue._tag) {
    case "Pointer":
      return collectUnexpectedKeyPaths(issue.issue, [...path, ...issue.path]);
    case "Composite":
      return issue.issues.flatMap((child) => collectUnexpectedKeyPaths(child, path));
    case "Filter":
    case "Encoding":
      return collectUnexpectedKeyPaths(issue.issue, path);
    case "AnyOf": {
      const hits = issue.issues.map((child) => collectUnexpectedKeyPaths(child, path)).filter((p) => p.length > 0);
      return hits.length === 1 ? hits[0]! : [];
    }
    case "UnexpectedKey":
      return [path.map(String)];
    default:
      return [];
  }
}

function formatUnexpectedKeyPath(path: readonly string[]): string {
  if (path[0] === "postures" && path[1] !== undefined && path[2] === "policy" && path.length > 3) {
    return `${BUNDLE_DOCTRINE_FILE}: ${safeKeySegment(path[1])}: policy.${path.slice(3).map(safeKeySegment).join(".")}`;
  }
  if (path[0] === "profiles" && path[1] !== undefined && path.length > 2) {
    return `${BUNDLE_PROFILES_FILE}: ${safeKeySegment(path[1])}.${path.slice(2).map(safeKeySegment).join(".")}`;
  }
  if (path[0] === "overrides" && path[1] !== undefined && path.length > 2) {
    return `${BUNDLE_OVERRIDES_FILE}: ${safeKeySegment(path[1])}: ${path.slice(2).map(safeKeySegment).join(".")}`;
  }
  if (path[0] === "mandated" && path.length > 1) return `${BUNDLE_MANDATED_FILE}: ${path.slice(1).map(safeKeySegment).join(".")}`;
  return path.map(safeKeySegment).join(".");
}

const strictBundleDecoder = Schema.decodeUnknownResult(GatesOrgBundle, { errors: "all", reportInput: false, onExcessProperty: "error" });

/**
 * Decode an operator-edited bundle strictly, refusing any undeclared object key in `doctrine.md`
 * posture `policy:` blocks, `overrides.yaml`, `mandated.yaml` or `profiles.yaml` profile structs (plus any `extraKeys` from a fence
 * root), returning each refused key path without echoing values.
 */
export function decodeOrgBundleStrict(
  input: unknown,
  extraKeys: readonly string[] = [],
): { readonly ok: true; readonly bundle: GatesOrgBundle } | { readonly ok: false; readonly unsupportedKeys: readonly string[] } {
  const decoded = strictBundleDecoder(input);
  const schemaUnexpected = Result.isFailure(decoded) ? collectUnexpectedKeyPaths(decoded.failure.issue).map(formatUnexpectedKeyPath) : [];
  const unsupportedKeys = [...new Set([...extraKeys, ...schemaUnexpected])].sort();
  if (unsupportedKeys.length > 0) return { ok: false, unsupportedKeys };
  if (Result.isFailure(decoded)) return { ok: false, unsupportedKeys: [] };
  return { ok: true, bundle: decoded.success };
}

/**
 * The bundle a tree's files hold, undecoded (the caller decodes it as `GatesOrgBundle`), or the first
 * file that cannot be read as one. Each posture's policy is its fence's raw `policy:` value, so the
 * bundle decode, not the doctrine reader's wider policy Schema, decides what it holds.
 */
export function bundleFromFiles(files: Readonly<Record<string, string>>): { readonly value: unknown; readonly extraKeys: readonly string[] } | { readonly bad: string } {
  const read = readBundleSections(files[BUNDLE_DOCTRINE_FILE] ?? "");
  if (read.problems.length > 0) return { bad: `${BUNDLE_DOCTRINE_FILE} line ${read.problems[0]!.line}: ${read.problems[0]!.message}` };
  let profiles: unknown;
  try {
    profiles = parseYaml(files[BUNDLE_PROFILES_FILE] ?? "");
  } catch {
    return { bad: `${BUNDLE_PROFILES_FILE} is not YAML` };
  }
  const optional: { overrides?: unknown; mandated?: unknown } = {};
  for (const key of ["overrides", "mandated"] as const) {
    const text = files[OPTIONAL_FILES[key]];
    if (text === undefined) continue;
    try {
      optional[key] = parseYaml(text) as unknown;
    } catch {
      return { bad: `${OPTIONAL_FILES[key]} is not YAML` };
    }
  }
  const loops: Record<string, string> = {};
  for (const [rel, body] of Object.entries(files)) {
    if (rel.startsWith(`${BUNDLE_LOOPS_DIR}/`) && rel.endsWith(".md")) loops[rel.slice(BUNDLE_LOOPS_DIR.length + 1, -3)] = body;
  }
  const extraKeys = read.postures.flatMap((p) => p.extraKeys.map((k) => `${BUNDLE_DOCTRINE_FILE}: ${safeKeySegment(p.slug)}: ${safeKeySegment(k)}`));
  const postures = Object.fromEntries(read.postures.map((p) => [p.slug, { name: p.name, bullets: p.bullets, policy: p.policy }]));
  return { value: { active: read.active, postures, profiles, loops, ...optional }, extraKeys };
}
