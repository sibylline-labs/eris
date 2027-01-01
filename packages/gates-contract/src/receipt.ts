/**
 * receipt.ts — the gate-receipt contract: the record `eris gate record` and `gate skip` write and the
 * gateway stores (`gate-receipt@v2`), the server-stamped `gate-receipt@v3`, and the legacy
 * `gate-receipt@v1` that `eris gate check` still reads and normalises to v2. Data and pure functions
 * only: the receipt routes in client.ts carry it, the gate verbs decide what it means.
 *
 * Invariants:
 *  - Every optional field is `optionalKey`, so a record written before that field existed still
 *    decodes, and no field is ever removed: stored records outlive their writer.
 *  - `artifact` is a tagged union on `_tag` (`git` | `file`), and `evidence` a union on `kind`
 *    (inline | media | review-report). A new kind is a new union member, never a widened string.
 *  - The listing hands back each record's payload as `unknown`; `decodePayload` is the one place a
 *    payload becomes a receipt. It strips keys the contract does not name, so a writer that adds a
 *    field never makes an older reader drop the record.
 *  - v3 spreads v2's fields, so it cannot drift from them. Clients write v2; only the gateway stamps
 *    a `mandate` and writes v3.
 */

import { createHash } from "node:crypto";
import { HeraSchema } from "@sibylline-labs/hera/schema";
import * as Schema from "effect/Schema";
import { type ContractFailure, fail, type Outcome, succeed } from "./failure";
import { GateReviewReportEvidence, isGateReviewReportEvidence } from "./review-report";
import { SURFACE_NAME } from "./surfaces";

export const GATE_RECEIPT_SCHEMA = "gate-receipt@v2";
export const GATE_RECEIPT_SCHEMA_V1 = "gate-receipt@v1";
export const GATE_RECEIPT_SCHEMA_V3 = "gate-receipt@v3";

/** The user-impact classes: U0 internal, U1 reversible, U2 availability, U3 loss. */
export const GATE_USER_IMPACTS = ["U0", "U1", "U2", "U3"] as const;
export const GateUserImpact = Schema.Literals(GATE_USER_IMPACTS);
export type GateUserImpact = typeof GateUserImpact.Type;

export const GATE_VERDICTS = ["PASS", "AMENDED", "BLOCKING", "SKIPPED"] as const;
export const GateVerdict = Schema.Literals(GATE_VERDICTS);
export type GateVerdict = typeof GateVerdict.Type;

/** Gate names are kebab-case slugs; issue keys are tracker identifiers (`ABC-123`). */
export const GATE_NAME = /^[a-z0-9]+(-[a-z0-9]+)*$/;
export const ISSUE_KEY = /^[A-Z][A-Z0-9]*-[0-9]+$/;
/** A lowercase 64-character hexadecimal SHA-256 digest. */
export const SHA256_HEX = /^[0-9a-f]{64}$/;
export const RECEIPT_GATE_MAX_LENGTH = 128;
export const RECEIPT_ISSUE_MAX_LENGTH = 64;
export const RECEIPT_ACTOR_MAX_LENGTH = 256;

const ISO_TIMESTAMP_RE = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?(?:Z|([+-])(\d{2}):?(\d{2}))$/i;
const ACTOR_CONTROL_CHAR_RE = /[\u0000-\u001f\u007f-\u009f\u061C\u200E\u200F\u2028-\u202E\u2066-\u2069]/;
const ACTOR_VISIBLE_CHAR_RE = /[^\s\p{Cf}\p{Cc}\u034F]/u;

function parseIsoParts(raw: string): { readonly ms: number; readonly ns: bigint } | null {
  if (typeof raw !== "string" || raw.length > 64) return null;
  const m = ISO_TIMESTAMP_RE.exec(raw);
  if (m === null) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const hour = Number(m[4]);
  const minute = Number(m[5]);
  const second = Number(m[6]);
  const frac = m[7] ?? "";
  const msPart = frac === "" ? 0 : Number(frac.slice(0, 3).padEnd(3, "0"));
  const subMsNs = frac.length > 3 ? Number(frac.slice(3, 9).padEnd(6, "0")) : 0;
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) return null;
  const wallMs = Date.UTC(year, month - 1, day, hour, minute, second, msPart);
  const check = new Date(wallMs);
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) return null;
  let offsetMs = 0;
  if (m[8] !== undefined) {
    const offHour = Number(m[9]);
    const offMin = Number(m[10]);
    if (offHour > 23 || offMin > 59) return null;
    const sign = m[8] === "+" ? 1 : -1;
    offsetMs = sign * (offHour * 60 + offMin) * 60_000;
  }
  const utcMs = wallMs - offsetMs;
  return { ms: utcMs, ns: BigInt(utcMs) * 1_000_000n + BigInt(subMsNs) };
}

/**
 * Parse an ISO-8601 timestamp with an explicit timezone (`Z` or `±HH:MM` / `±HHMM`) into UTC
 * epoch milliseconds, or `null` when malformed, timezone-less, or calendar-invalid (such as
 * Feb 30). Never falls back to host local time or JS engine quirks like `Date.parse("0")`.
 */
export function parseTimestampMs(raw: string): number | null {
  return parseIsoParts(raw)?.ms ?? null;
}

/**
 * Parse an ISO-8601 timestamp with an explicit timezone (`Z` or `±HH:MM` / `±HHMM`) into UTC
 * epoch nanoseconds (`bigint`), preserving sub-millisecond fractional digits up to 9 places
 * for exact chronological ordering, or `null` when invalid.
 */
export function parseTimestampNs(raw: string): bigint | null {
  return parseIsoParts(raw)?.ns ?? null;
}

/** True when `actor` is a non-blank single-line visible actor identifier (at most 256 characters, no control, line-separator, or Unicode bidi characters). */
export function isValidReceiptActor(actor: string): boolean {
  return typeof actor === "string" && actor.length <= RECEIPT_ACTOR_MAX_LENGTH && !ACTOR_CONTROL_CHAR_RE.test(actor) && ACTOR_VISIBLE_CHAR_RE.test(actor);
}

const Sha256Hex = Schema.String.check(
  Schema.isPattern(SHA256_HEX, { expected: "a 64-character lowercase hexadecimal SHA-256 digest" }),
);
const GateName = Schema.String.check(
  Schema.isMaxLength(RECEIPT_GATE_MAX_LENGTH),
  Schema.isPattern(GATE_NAME, { expected: "a kebab-case gate name" }),
);
const IssueKey = Schema.String.check(
  Schema.isMaxLength(RECEIPT_ISSUE_MAX_LENGTH),
  Schema.isPattern(ISSUE_KEY, { expected: "an issue key like ABC-123" }),
);
const ReceiptActor = Schema.String.check(
  Schema.isMaxLength(RECEIPT_ACTOR_MAX_LENGTH),
  Schema.makeFilter(isValidReceiptActor, {
    expected: "a non-blank single-line actor identifier without control characters (at most 256 characters)",
  }),
);
const IsoTimestamp = Schema.String.check(
  Schema.makeFilter((s: string) => parseTimestampMs(s) !== null, {
    expected: "an explicit-timezone ISO-8601 timestamp",
  }),
);

/** Inline evidence is capped so a receipt stays a comment, not a log store. */
export const INLINE_MAX_BYTES = 16 * 1024;
/** An encoded artifact copy past this is left out of the receipt (the store caps a decoded copy at 1 MiB). */
export const COPY_MAX_BYTES = 48 * 1024;
/** The store's cap on one uploaded media file. */
export const ASSET_MAX_BYTES = 25 * 1024 * 1024;

/** The artifact's (or doctrine's) bytes carried in the record: gzip, then base64. */
export const GateArtifactCopy = Schema.Struct({
  encoding: Schema.Literal("gzip+base64"),
  content: Schema.String,
  bytes: Schema.Number,
});
export type GateArtifactCopy = typeof GateArtifactCopy.Type;

/** The active doctrine posture snapshot; all but `path` and `sha256` postdate v2. */
export const GateDoctrine = Schema.Struct({
  path: Schema.String,
  sha256: Sha256Hex,
  name: Schema.optionalKey(Schema.String),
  posture: Schema.optionalKey(Schema.String),
  policy_hash: Schema.optionalKey(Schema.String),
  copy: Schema.optionalKey(GateArtifactCopy),
  /** The policy scope that governed: a scope key, or `org` for the org default. */
  scope: Schema.optionalKey(Schema.String),
  /** How the scope's override applied; absent on the org default. */
  mode: Schema.optionalKey(Schema.Literals(["complete", "layer"])),
  /** How many dials the org's floor held above what the scope chose. */
  clamped_count: Schema.optionalKey(Schema.Number),
});
export type GateDoctrine = typeof GateDoctrine.Type;

/** Actor display metadata frozen at record time; `actor` stays the raw key. */
export const GateActor = Schema.Struct({
  kind: Schema.Literals(["session", "human"]),
  name: Schema.String,
  runtime: Schema.optionalKey(Schema.String),
  url: Schema.optionalKey(Schema.String),
  launched_by: Schema.optionalKey(Schema.String),
});
export type GateActor = typeof GateActor.Type;

/** A full 40-character hexadecimal git commit SHA (case-insensitive to match stored records and `commitBoundToHead`). */
export const GIT_COMMIT_SHA = /^[0-9a-f]{40}$/i;
const GitCommitSha = Schema.String.check(
  Schema.isPattern(GIT_COMMIT_SHA, { expected: "a 40-character hexadecimal git commit SHA" }),
);

/** True when `path` is a safe repo-relative POSIX path for a `git` gate artifact (no traversal, backslashes, NUL, drive prefix, `.git` segment in any case, or leading/trailing `/`). */
export function isSafeGitArtifactPath(path: string): boolean {
  if (path === "" || path.includes("\0") || path.includes("\\") || path.startsWith("/") || path.endsWith("/")) return false;
  if (/^[A-Za-z]:/.test(path)) return false;
  const segments = path.split("/");
  return !segments.some((seg) => seg === "" || seg === "." || seg === ".." || seg.toLowerCase() === ".git");
}
const GitArtifactPath = Schema.String.check(
  Schema.makeFilter(isSafeGitArtifactPath, {
    expected: "a repo-relative file path without '..', '.', backslashes, '.git', or a leading '/'",
  }),
);

/** What the gate judged: a file in a git repo at a ref, located by the repo's origin slug. */
export const GateGitArtifact = Schema.TaggedStruct("git", {
  repo: Schema.String,
  ref: Schema.String,
  /** The 40-hex commit on `origin` whose tree holds `path` at `sha256`; absent on older records. */
  commit: Schema.optionalKey(GitCommitSha),
  path: GitArtifactPath,
  sha256: Sha256Hex,
  copy: Schema.optionalKey(GateArtifactCopy),
});
/** A file outside a checkout with a hosted origin. */
export const GateFileArtifact = Schema.TaggedStruct("file", {
  path: Schema.String,
  sha256: Sha256Hex,
  copy: Schema.optionalKey(GateArtifactCopy),
});
export const GateArtifact = Schema.Union([GateGitArtifact, GateFileArtifact]);
export type GateArtifact = typeof GateArtifact.Type;

/** Evidence whose content rides inline in the record. */
export const GATE_INLINE_KINDS = ["text", "log", "test-run", "e2e"] as const;
/** Evidence uploaded to the store's asset storage, cited by URL and digest. */
export const GATE_MEDIA_KINDS = ["screenshot", "video"] as const;
export type GateInlineKind = (typeof GATE_INLINE_KINDS)[number];
export type GateMediaKind = (typeof GATE_MEDIA_KINDS)[number];

export const GateInlineEvidence = Schema.Struct({
  kind: Schema.Literals(GATE_INLINE_KINDS),
  name: Schema.optionalKey(Schema.String),
  content: Schema.String,
  sha256: Sha256Hex,
});
export type GateInlineEvidence = typeof GateInlineEvidence.Type;

/** The host every stored asset URL names; the store refuses any other, and so does this client. */
export const GATES_ASSET_HOST = ["uploads", "linear", "app"].join(".");

const ASSET_URL_MAX_LENGTH = 4096;
const ASSET_URL_CONTROL_RE = /[\u0000-\u001f\u007f-\u009f\p{Cc}\p{Cf}\u034F]/u;

/**
 * Parse and canonicalize a stored media asset URL: strictly `https://` on exact ASCII
 * `GATES_ASSET_HOST`, with no port (including explicit `:443` or empty `:`), no embedded or empty
 * userinfo, no fragment, no IDNA/fullwidth homoglyphs, no raw control/format characters, no
 * whitespace, and no backslashes. Returns canonical `parsed.href`, or `null` when invalid.
 */
export function canonicalAssetUrl(raw: string): string | null {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > ASSET_URL_MAX_LENGTH) return null;
  if (ASSET_URL_CONTROL_RE.test(raw) || /\s/.test(raw)) return null;
  if (raw.includes("\\") || raw.includes("#") || !/^https:\/\/[^/\\]/i.test(raw)) return null;
  const rest = raw.slice("https://".length);
  const authEnd = rest.search(/[/?#]/);
  const rawAuthority = authEnd === -1 ? rest : rest.slice(0, authEnd);
  if (rawAuthority.toLowerCase() !== GATES_ASSET_HOST) return null;
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return null;
  }
  if (
    parsed.protocol !== "https:" ||
    parsed.hostname !== GATES_ASSET_HOST ||
    parsed.port !== "" ||
    parsed.username !== "" ||
    parsed.password !== "" ||
    parsed.hash !== ""
  ) {
    return null;
  }
  return parsed.href;
}

/** True for a validated `https://` URL on exact `GATES_ASSET_HOST`, with no userinfo, port, fragment, backslashes, whitespace, or control/format characters. */
export function onAssetHost(raw: string): boolean {
  return canonicalAssetUrl(raw) !== null;
}

const AssetUrl = Schema.String.check(
  Schema.makeFilter(onAssetHost, {
    expected: `an https URL on ${GATES_ASSET_HOST} with no userinfo, port, fragment, backslashes, whitespace, or control characters`,
  }),
);

export const GateMediaEvidence = Schema.Struct({
  kind: Schema.Literals(GATE_MEDIA_KINDS),
  name: Schema.String,
  content_type: Schema.String,
  bytes: Schema.Number,
  sha256: Sha256Hex,
  asset_url: AssetUrl,
});
export type GateMediaEvidence = typeof GateMediaEvidence.Type;

export const GateEvidence = Schema.Union([GateInlineEvidence, GateMediaEvidence, GateReviewReportEvidence]);
export type GateEvidence = typeof GateEvidence.Type;

export const isGateMediaEvidence = (e: GateEvidence): e is GateMediaEvidence => (GATE_MEDIA_KINDS as readonly string[]).includes(e.kind);
export { isGateReviewReportEvidence };

export const GateReceiptV2 = Schema.Struct({
  schema: Schema.Literal(GATE_RECEIPT_SCHEMA),
  gate: GateName,
  issue: IssueKey,
  verdict: GateVerdict,
  artifact: GateArtifact,
  /** Absent when no rubric was applied, never `[]`. */
  rubrics: Schema.optionalKey(Schema.NonEmptyArray(Schema.String)),
  doctrine: Schema.optionalKey(GateDoctrine),
  user_impact: Schema.optionalKey(GateUserImpact),
  /** The human grant behind this receipt. */
  authorized: Schema.optionalKey(Schema.String),
  /** Why a `SKIPPED` gate was not run; absent on other verdicts. */
  reason: Schema.optionalKey(Schema.String),
  actor: ReceiptActor,
  actor_info: Schema.optionalKey(GateActor),
  evidence: Schema.Array(GateEvidence),
  recorded_at: IsoTimestamp,
});
export type GateReceiptV2 = typeof GateReceiptV2.Type;

/** A ULID, the public id of a mandate node, a use or a root. */
const MANDATE_ID_RE = /^[0-9A-HJKMNP-TV-Z]{26}$/;
const MandateId = Schema.String.check(Schema.isPattern(MANDATE_ID_RE, { expected: "a 26-character ULID" }));
/** base64url SHA-256, unpadded: 43 characters. */
const MANDATE_DIGEST_RE = /^[A-Za-z0-9_-]{43}$/;
const MandateDigest = Schema.String.check(Schema.isPattern(MANDATE_DIGEST_RE, { expected: "43-character base64url SHA-256 digest" }));
/** A compact JWS (`header.payload.signature`). */
const MANDATE_ATTESTATION_RE = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;
const MANDATE_ATTESTATION_MAX_LENGTH = 4096;
const MandateAttestation = Schema.String.check(
  Schema.isPattern(MANDATE_ATTESTATION_RE, { expected: "compact JWS header.payload.signature" }),
  Schema.isMaxLength(MANDATE_ATTESTATION_MAX_LENGTH),
);

const SCOPE_PREFIX = "sr:us:mandate:";
const SCOPE_SEGMENT = /^[a-z][a-z0-9_]*$/;
const SCOPE_ACTION = /^[a-z][a-z0-9_]*(?:@[1-9][0-9]*)?$/;
/** Known versioned role verbs (`role:<name>@<N>`) whose Mandate role grants `gate:skip`. Unregistered or non-skip roles fail closed. */
export const GATE_SKIP_COVERING_ROLES: ReadonlySet<string> = new Set(["role:tpm@1"]);
/** Values may hold `:`, `/` and `,` (a set's separator), but no `*`, `%`, `&`, `=`, `?` or space. */
const SCOPE_VALUE = /^[A-Za-z0-9._:/,-]+$/;
/** A single `door` parameter value for `door:signoff` (e.g. `merge`, `U1:auth`, `review-stale:adversarial-review`): non-empty `:`/`/`-separated alphanumeric segments, no `..`, commas, or query delimiters. */
const DOOR_PARAM_RE = /^[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?(?:[:/][A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?)*$/;
/** Mandate `work_ref=linear:<KEY>` issue key grammar (aligned with `reviewEndorseScope` and Mandate registry: non-zero issue number, bounded length). */
const MANDATE_ISSUE_KEY = /^[A-Z][A-Z0-9]{0,15}-[1-9][0-9]{0,8}$/;
const BEARER_PREFIX_RE = /(?:mnd|mct)_/i;

/** The Mandate verb covering `SKIPPED` gate receipts (`gate:skip`). */
export const GATE_SKIP_VERB = "gate:skip";
/** The Mandate verb covering user-impact class lowering and floor waivers (`gate:lower_impact`, `role_eligible: true`). */
export const GATE_LOWER_IMPACT_VERB = "gate:lower_impact";
/** The Mandate verb covering human door sign-offs, surface widenings, stale-review acceptance, and remediation hand-off clears (`door:signoff`, `role_eligible: false`). */
export const DOOR_SIGNOFF_VERB = "door:signoff";
/** The Mandate verb covering lifting a surface kill-switch lock (`surface:unlock`). */
export const SURFACE_UNLOCK_VERB = "surface:unlock";

/** A harness session id (`session:<id>` or bare runtime id) a mandate can bind to. */
export const MANDATE_SESSION_RE = /^[A-Za-z0-9_:.-]{1,128}$/;

/** Parse `raw` as a mandate scope and return its canonical form (`sr:us:mandate:<domain>:<action>[?k=v(&k=v)*]`, keys sorted, at most 16, no bearer prefix anywhere in the literal), or null. */
export function canonicalMandateScope(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.length > 512 || !raw.startsWith(SCOPE_PREFIX) || BEARER_PREFIX_RE.test(raw)) return null;
  const rest = raw.slice(SCOPE_PREFIX.length);
  const q = rest.indexOf("?");
  const verb = q === -1 ? rest : rest.slice(0, q);
  const segments = verb.split(":");
  if (segments.length !== 2 || !SCOPE_SEGMENT.test(segments[0]!) || !SCOPE_ACTION.test(segments[1]!)) return null;
  if (q === -1) return `${SCOPE_PREFIX}${verb}`;
  const pairs = rest.slice(q + 1).split("&");
  if (pairs.length > 16) return null;
  const params: Array<readonly [string, string]> = [];
  const seen = new Set<string>();
  for (const pair of pairs) {
    const eq = pair.indexOf("=");
    if (eq === -1) return null;
    const key = pair.slice(0, eq);
    const value = pair.slice(eq + 1);
    if (!SCOPE_SEGMENT.test(key) || !SCOPE_VALUE.test(value) || seen.has(key)) return null;
    seen.add(key);
    params.push([key, value]);
  }
  params.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const canonical = `${SCOPE_PREFIX}${verb}?${params.map(([k, v]) => `${k}=${v}`).join("&")}`;
  return canonical.length <= 512 ? canonical : null;
}

/** Canonical `gate:skip` mandate scope for skipping `gate` on `issue`, or `null` when invalid. */
export function gateSkipScope(gate: string, issue: string): string | null {
  if (typeof gate !== "string" || typeof issue !== "string" || !GATE_NAME.test(gate) || !MANDATE_ISSUE_KEY.test(issue)) return null;
  return canonicalMandateScope(`${SCOPE_PREFIX}${GATE_SKIP_VERB}?gate=${gate}&work_ref=linear:${issue}`);
}

/** Canonical `gate:lower_impact` mandate scope for lowering `issue`'s user-impact class to `impact`, or `null` when invalid. */
export function gateLowerImpactScope(impact: string, issue: string): string | null {
  if (
    typeof impact !== "string" ||
    typeof issue !== "string" ||
    !(GATE_USER_IMPACTS as readonly string[]).includes(impact) ||
    !MANDATE_ISSUE_KEY.test(issue)
  ) {
    return null;
  }
  return canonicalMandateScope(`${SCOPE_PREFIX}${GATE_LOWER_IMPACT_VERB}?impact=${impact}&work_ref=linear:${issue}`);
}

/** Canonical `door:signoff` mandate scope for signing off `door` on `issue`, or `null` when invalid. */
export function doorSignoffScope(door: string, issue: string): string | null {
  if (
    typeof door !== "string" ||
    typeof issue !== "string" ||
    !DOOR_PARAM_RE.test(door) ||
    door.includes("..") ||
    BEARER_PREFIX_RE.test(door) ||
    !MANDATE_ISSUE_KEY.test(issue)
  ) {
    return null;
  }
  return canonicalMandateScope(`${SCOPE_PREFIX}${DOOR_SIGNOFF_VERB}?door=${door}&work_ref=linear:${issue}`);
}

/** Canonical `surface:unlock` mandate scope for lifting `surface`'s kill-switch lock on `ledger`, or `null` when invalid. */
export function surfaceUnlockScope(surface: string, ledger: string): string | null {
  if (
    typeof surface !== "string" ||
    typeof ledger !== "string" ||
    !SURFACE_NAME.test(surface) ||
    BEARER_PREFIX_RE.test(surface) ||
    !MANDATE_ISSUE_KEY.test(ledger)
  ) {
    return null;
  }
  return canonicalMandateScope(`${SCOPE_PREFIX}${SURFACE_UNLOCK_VERB}?surface=${surface}&work_ref=linear:${ledger}`);
}

const MandateScope = Schema.String.check(Schema.makeFilter((s: string) => canonicalMandateScope(s) === s, { expected: "canonical sr:us:mandate:{domain}:{action}?{params} scope" }));

/** The mandate use the gateway stamped a v3 receipt with: public ids, digests and the signed attestation only. */
export const GateMandateStamp = Schema.Struct({
  id: MandateId,
  use_id: MandateId,
  root_id: MandateId,
  scope: MandateScope,
  chain_digest: MandateDigest,
  attestation: MandateAttestation,
});
export type GateMandateStamp = typeof GateMandateStamp.Type;

export const GateReceiptV3 = Schema.Struct({
  ...GateReceiptV2.fields,
  schema: Schema.Literal(GATE_RECEIPT_SCHEMA_V3),
  /** The mandate use that authorised this receipt; absent when no mandate was used. */
  mandate: Schema.optionalKey(GateMandateStamp),
});
export type GateReceiptV3 = typeof GateReceiptV3.Type;

/** The receipt every reader sees: v2 (v1 normalised to it) or a gateway-stamped v3, by `schema`. */
export type GateReceipt = GateReceiptV2 | GateReceiptV3;

const HashedFile = Schema.Struct({ path: Schema.String, sha256: Sha256Hex });

export const GateReceiptV1 = Schema.Struct({
  schema: Schema.Literal(GATE_RECEIPT_SCHEMA_V1),
  gate: GateName,
  issue: IssueKey,
  verdict: GateVerdict,
  artifact: HashedFile,
  rubric_version: Schema.optionalKey(Schema.String),
  doctrine: Schema.optionalKey(HashedFile),
  user_impact: Schema.optionalKey(GateUserImpact),
  authorized: Schema.optionalKey(Schema.String),
  actor: ReceiptActor,
  evidence: Schema.Array(Schema.String),
  recorded_at: IsoTimestamp,
});
export type GateReceiptV1 = typeof GateReceiptV1.Type;

export const sha256Hex = (data: string | Uint8Array): string => createHash("sha256").update(data).digest("hex");

/** A v1 receipt in v2's shape: its artifact stays a (cwd-relative) `file`, its strings `text`. */
export function fromV1(r: GateReceiptV1): GateReceiptV2 {
  return {
    schema: GATE_RECEIPT_SCHEMA,
    gate: r.gate,
    issue: r.issue,
    verdict: r.verdict,
    artifact: { _tag: "file", path: r.artifact.path, sha256: r.artifact.sha256 },
    ...(r.rubric_version !== undefined ? { rubrics: [r.rubric_version] as const } : {}),
    ...(r.doctrine !== undefined ? { doctrine: r.doctrine } : {}),
    ...(r.user_impact !== undefined ? { user_impact: r.user_impact } : {}),
    ...(r.authorized !== undefined ? { authorized: r.authorized } : {}),
    actor: r.actor,
    evidence: r.evidence.map((content) => ({ kind: "text" as const, content, sha256: sha256Hex(content) })),
    recorded_at: r.recorded_at,
  };
}

/** A stored record's payload read as a receipt of its marker version (v1 normalised to v2), or invalid. */
export type DecodedPayload = { readonly kind: "receipt"; readonly receipt: GateReceipt; readonly version: "v1" | "v2" } | { readonly kind: "invalid" };

/** A record's payload as a receipt of `version`, or invalid; the gateway lists a stamped v3 under version "v2". */
export function decodePayload(version: "v1" | "v2", json: unknown): DecodedPayload {
  if (version === "v1") {
    const v1 = HeraSchema.decodeResult(GateReceiptV1, json);
    return v1._tag === "Success" ? { kind: "receipt", receipt: fromV1(v1.success), version: "v1" } : { kind: "invalid" };
  }
  const v2 = HeraSchema.decodeResult(GateReceiptV2, json);
  if (v2._tag === "Success") return { kind: "receipt", receipt: v2.success, version: "v2" };
  const v3 = HeraSchema.decodeResult(GateReceiptV3, json);
  return v3._tag === "Success" ? { kind: "receipt", receipt: v3.success, version: "v2" } : { kind: "invalid" };
}

const RECEIPT_SCHEMA_LABEL = /^gate-receipt@[A-Za-z0-9._-]{1,32}$/;
const KNOWN_RECEIPT_SCHEMAS: ReadonlySet<string> = new Set([GATE_RECEIPT_SCHEMA_V1, GATE_RECEIPT_SCHEMA, GATE_RECEIPT_SCHEMA_V3]);
const MAX_GATE_LABEL_LEN = 64;

/**
 * Whether an instant `at` falls at or after an org's `cutover` instant (strict explicit-timezone
 * ISO-8601 UTC epoch ns). Returns `false` when `cutover` is absent; fails closed (`true`) when
 * `cutover` is set and either `at` or `cutover` does not parse.
 */
export function isAtOrAfterCutover(at: string, cutover: string | undefined): boolean {
  if (cutover === undefined) return false;
  const atNs = parseTimestampNs(at);
  const cutNs = parseTimestampNs(cutover);
  return atNs === null || cutNs === null || atNs >= cutNs;
}

/**
 * Whether `receipt` is a server-stamped `gate-receipt@v3` carrying a structurally valid
 * `MandateStamp` matching canonical `expected.scope` (and `expected.issue` when supplied, plus
 * direct-root `id === root_id` when `expected.directRootOnly` is true). Fails closed on null/non-object
 * receipts or stamps, non-canonical expected scopes, issue mismatch, non-string or inherited fields,
 * malformed stamp fields, or scope mismatch.
 */
export function hasValidMandateStamp(
  receipt: GateReceipt,
  expected: {
    readonly scope: string | null;
    readonly issue?: string | undefined;
    readonly directRootOnly?: boolean | undefined;
  },
): boolean {
  if (typeof receipt !== "object" || receipt === null || Array.isArray(receipt)) return false;
  const rec = receipt as unknown as Record<string, unknown>;
  if (!Object.hasOwn(rec, "schema") || rec.schema !== GATE_RECEIPT_SCHEMA_V3) return false;
  if (!Object.hasOwn(rec, "issue") || typeof rec.issue !== "string") return false;
  if (typeof expected.scope !== "string" || canonicalMandateScope(expected.scope) !== expected.scope) return false;
  if (expected.issue !== undefined && rec.issue !== expected.issue) return false;
  const raw = Object.hasOwn(rec, "mandate") ? rec.mandate : undefined;
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return false;
  const m = raw as Record<string, unknown>;
  const id = Object.hasOwn(m, "id") ? m.id : undefined;
  const useId = Object.hasOwn(m, "use_id") ? m.use_id : undefined;
  const rootId = Object.hasOwn(m, "root_id") ? m.root_id : undefined;
  const scope = Object.hasOwn(m, "scope") ? m.scope : undefined;
  const chainDigest = Object.hasOwn(m, "chain_digest") ? m.chain_digest : undefined;
  const attestation = Object.hasOwn(m, "attestation") ? m.attestation : undefined;
  if (
    typeof id !== "string" ||
    typeof useId !== "string" ||
    typeof rootId !== "string" ||
    typeof scope !== "string" ||
    typeof chainDigest !== "string" ||
    typeof attestation !== "string"
  ) {
    return false;
  }
  if (
    !MANDATE_ID_RE.test(id) ||
    !MANDATE_ID_RE.test(useId) ||
    !MANDATE_ID_RE.test(rootId) ||
    !MANDATE_DIGEST_RE.test(chainDigest) ||
    attestation.length > MANDATE_ATTESTATION_MAX_LENGTH ||
    !MANDATE_ATTESTATION_RE.test(attestation)
  ) {
    return false;
  }
  if (expected.directRootOnly === true && id !== rootId) return false;
  return scope === expected.scope;
}

/**
 * Whether `raw` is a canonical covering role mandate scope (`sr:us:mandate:role:<name>@<version>?work_ref=linear:<issue>`)
 * for an allowlisted `gate:skip`-granting role (`GATE_SKIP_COVERING_ROLES`, currently `role:tpm@1`) bound to
 * the exact expected `issue`. Fails closed on non-strings, non-canonical scopes, unregistered or non-skip
 * roles, non-`role` domains, unversioned or malformed role actions, missing/wrong/multi-value `work_ref`,
 * legacy `issue=` parameters, or extra unverified query parameters.
 */
export function isCoveringRoleScope(raw: unknown, issue: string): raw is string {
  if (typeof raw !== "string" || typeof issue !== "string" || !MANDATE_ISSUE_KEY.test(issue)) return false;
  if (canonicalMandateScope(raw) !== raw) return false;
  const rest = raw.slice(SCOPE_PREFIX.length);
  const q = rest.indexOf("?");
  if (q === -1) return false;
  const verb = rest.slice(0, q);
  if (!GATE_SKIP_COVERING_ROLES.has(verb)) return false;
  return rest.slice(q + 1) === `work_ref=linear:${issue}`;
}

/** Whether `receipt` is a `SKIPPED` receipt carrying a server-stamped v3 `gate:skip` `MandateStamp` matching `(receipt.gate, expectedIssue ?? receipt.issue)` or an allowlisted covering role mandate scope (`GATE_SKIP_COVERING_ROLES`, e.g. `sr:us:mandate:role:tpm@1?work_ref=linear:<issue>`) bound to that exact issue. */
export function hasValidSkipMandateStamp(receipt: GateReceipt, expectedIssue?: string): boolean {
  if (typeof receipt !== "object" || receipt === null || Array.isArray(receipt)) return false;
  const rec = receipt as unknown as Record<string, unknown>;
  if (!Object.hasOwn(rec, "verdict") || rec.verdict !== "SKIPPED") return false;
  if (!Object.hasOwn(rec, "gate") || typeof rec.gate !== "string") return false;
  if (!Object.hasOwn(rec, "issue") || typeof rec.issue !== "string") return false;
  const issue = expectedIssue ?? rec.issue;
  const exactScope = gateSkipScope(rec.gate, issue);
  if (exactScope === null) return false;
  if (hasValidMandateStamp(receipt, { scope: exactScope, issue })) return true;
  const rawMandate = Object.hasOwn(rec, "mandate") ? rec.mandate : undefined;
  if (typeof rawMandate !== "object" || rawMandate === null || Array.isArray(rawMandate)) return false;
  const rawScope = Object.hasOwn(rawMandate, "scope") ? (rawMandate as Record<string, unknown>).scope : undefined;
  if (!isCoveringRoleScope(rawScope, issue)) return false;
  return hasValidMandateStamp(receipt, { scope: rawScope, issue });
}

/** Whether `receipt` is a `PASS`/`AMENDED` receipt carrying `user_impact === impact` and a server-stamped v3 `gate:lower_impact` `MandateStamp` matching `(impact, expectedIssue ?? receipt.issue)`. */
export function hasValidLowerImpactStamp(
  receipt: GateReceipt,
  impact: GateUserImpact,
  expectedIssue?: string,
  opts?: { readonly directRootOnly?: boolean | undefined },
): boolean {
  if (typeof receipt !== "object" || receipt === null || Array.isArray(receipt)) return false;
  const rec = receipt as unknown as Record<string, unknown>;
  if (!Object.hasOwn(rec, "verdict") || (rec.verdict !== "PASS" && rec.verdict !== "AMENDED")) return false;
  if (!Object.hasOwn(rec, "user_impact") || rec.user_impact !== impact) return false;
  if (!Object.hasOwn(rec, "issue") || typeof rec.issue !== "string") return false;
  const issue = expectedIssue ?? rec.issue;
  return hasValidMandateStamp(receipt, {
    scope: gateLowerImpactScope(impact, issue),
    issue,
    directRootOnly: opts?.directRootOnly,
  });
}

/** Whether `receipt` is a `PASS`/`AMENDED` receipt carrying a server-stamped v3 `door:signoff` `MandateStamp` matching `(door, expectedIssue ?? receipt.issue)` (requiring direct human passkey root `id === root_id` by default). */
export function hasValidDoorSignoffStamp(
  receipt: GateReceipt,
  door: string,
  expectedIssue?: string,
  opts?: { readonly directRootOnly?: boolean | undefined },
): boolean {
  if (typeof receipt !== "object" || receipt === null || Array.isArray(receipt)) return false;
  const rec = receipt as unknown as Record<string, unknown>;
  if (!Object.hasOwn(rec, "verdict") || (rec.verdict !== "PASS" && rec.verdict !== "AMENDED")) return false;
  if (!Object.hasOwn(rec, "issue") || typeof rec.issue !== "string") return false;
  const issue = expectedIssue ?? rec.issue;
  return hasValidMandateStamp(receipt, {
    scope: doorSignoffScope(door, issue),
    issue,
    directRootOnly: opts?.directRootOnly ?? true,
  });
}

/** Whether `receipt` is a `surface-lock` `AMENDED` receipt carrying a server-stamped v3 `surface:unlock` `MandateStamp` matching `(surface, expectedLedger ?? receipt.issue)` (requiring direct human passkey root `id === root_id` by default). */
export function hasValidSurfaceUnlockStamp(
  receipt: GateReceipt,
  surface: string,
  expectedLedger?: string,
  opts?: { readonly directRootOnly?: boolean | undefined },
): boolean {
  if (typeof receipt !== "object" || receipt === null || Array.isArray(receipt)) return false;
  const rec = receipt as unknown as Record<string, unknown>;
  if (!Object.hasOwn(rec, "gate") || rec.gate !== "surface-lock") return false;
  if (!Object.hasOwn(rec, "verdict") || rec.verdict !== "AMENDED") return false;
  if (!Object.hasOwn(rec, "issue") || typeof rec.issue !== "string") return false;
  const ledger = expectedLedger ?? rec.issue;
  return hasValidMandateStamp(receipt, {
    scope: surfaceUnlockScope(surface, ledger),
    issue: ledger,
    directRootOnly: opts?.directRootOnly ?? true,
  });
}

/** A structured listing row whose `createdAt` parsed to UTC epoch ms/ns and whose payload decoded as a receipt. */
export interface DecodedListedReceipt {
  readonly receipt: GateReceipt;
  readonly version: "v1" | "v2";
  readonly at: string;
  readonly atMs: number;
  readonly atNs: bigint;
  readonly id: string;
}

/** Sanitize an untrusted comment id before embedding it in a diagnostic line (strips control chars, caps at 128 chars). */
export const safeCommentId = (id: string): string => id.replace(/[\r\n\t\p{Cc}]/gu, " ").trim().slice(0, 128) || "(unknown)";

/**
 * Build the fail-closed `gate-contract-mismatch` failure for an undecodable structured receipt
 * row in a listing, distinguishing unknown `gate-receipt@*` schema versions from malformed
 * records without echoing raw untrusted payload text.
 */
export function describeUndecodableReceipt(
  row: { readonly id: string; readonly version: "v1" | "v2"; readonly payload: unknown },
  issue: string,
): ContractFailure {
  const id = safeCommentId(row.id);
  const raw =
    typeof row.payload === "object" && row.payload !== null && !Array.isArray(row.payload)
      ? (row.payload as Record<string, unknown>)
      : null;
  const rawSchema = raw !== null && Object.hasOwn(raw, "schema") ? raw.schema : undefined;
  const schema = typeof rawSchema === "string" && RECEIPT_SCHEMA_LABEL.test(rawSchema) ? rawSchema : null;
  if (schema !== null && !KNOWN_RECEIPT_SCHEMAS.has(schema)) {
    return {
      slug: "gate-contract-mismatch",
      what: `receipt comment ${id} on ${issue} uses unsupported schema ${schema}; this eris reads ${GATE_RECEIPT_SCHEMA_V1}, ${GATE_RECEIPT_SCHEMA} and ${GATE_RECEIPT_SCHEMA_V3}`,
      fix: "Update eris ('eris update'); if it persists, the gateway and this client disagree on the gates contract.",
      docs: "docs/ERRORS.md#gate-contract-mismatch",
      exit: 3,
    };
  }
  const rawGate = raw !== null && Object.hasOwn(raw, "gate") ? raw.gate : undefined;
  const gateNote = typeof rawGate === "string" && rawGate.length <= MAX_GATE_LABEL_LEN && GATE_NAME.test(rawGate) ? `, gate ${rawGate}` : "";
  return {
    slug: "gate-contract-mismatch",
    what: `receipt comment ${id} on ${issue} (marker ${row.version}${gateNote}) does not decode under the gates contract`,
    fix: `Update eris ('eris update'), or inspect comment ${id} on ${issue}; an undecodable receipt record is never ignored.`,
    docs: "docs/ERRORS.md#gate-contract-mismatch",
    exit: 3,
  };
}

/**
 * Decode one structured receipt listing row, failing closed (`gate-contract-mismatch`) on an
 * unparseable `createdAt` timestamp, an unknown receipt schema version, or a malformed payload.
 */
export function decodeListedReceipt(
  row: { readonly id: string; readonly createdAt: string; readonly version: "v1" | "v2"; readonly payload: unknown },
  issue: string,
): Outcome<DecodedListedReceipt> {
  const parsedTime = parseIsoParts(row.createdAt);
  if (parsedTime === null) {
    const id = safeCommentId(row.id);
    return fail({
      slug: "gate-contract-mismatch",
      what: `receipt comment ${id} on ${issue} has an unparseable created_at timestamp`,
      fix: "Update eris ('eris update'); if it persists, the gateway and this client disagree on the gates contract.",
      docs: "docs/ERRORS.md#gate-contract-mismatch",
      exit: 3,
    });
  }
  const parsed = decodePayload(row.version, row.payload);
  if (parsed.kind === "invalid") return fail(describeUndecodableReceipt(row, issue));
  return succeed({ receipt: parsed.receipt, version: parsed.version, at: row.createdAt, atMs: parsedTime.ms, atNs: parsedTime.ns, id: row.id });
}
