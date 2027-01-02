/**
 * gates-policy.ts — pure `gates.yaml` (`gates-policy@2`) validation and rule matching.
 *
 * Data and pure functions only: zero filesystem or CLI runtime dependency, so `eris gate check --unlock`,
 * `eris gate ci`, and tests share one strict fail-closed parser and matcher.
 *
 * Refuses oversized policies, YAML syntax errors, duplicate keys, multiple documents, anchors, aliases,
 * merge keys, non-scalar map keys, unknown keys at every level, raw `token` fields, malformed globs,
 * and malformed requirement declarations. Glob matching uses an O(N * M) NFA simulation (no regex backtracking).
 */

import { isAlias, isMap, isScalar, isSeq, LineCounter, parseAllDocuments, type Node as YamlNode } from "yaml";
import { GATE_REVIEW_EFFORTS, type GateReviewEffort } from "./review-report";
import { expandBracesBounded, isSafeSurfaceGlob, MAX_SURFACE_GLOB_EXPANSIONS, SURFACE_NAME, UNLOCK_GATE } from "./surfaces";

/** Schema identifier for Composable Gates v2 policy files (`gates.yaml`). */
export const GATES_POLICY_SCHEMA = "gates-policy@2" as const;

/** Default repository-relative path for a Composable Gates v2 policy file. */
export const GATES_POLICY_FILE = "gates.yaml" as const;

/** Maximum byte size for `gates.yaml` (matches `gates-action` `POLICY_MAX_BYTES`). */
export const GATES_POLICY_MAX_BYTES = 256 * 1024;

/** Maximum wildcard atoms (`**`, `*`, `?`) permitted per brace-expanded glob pattern. */
export const MAX_GATES_POLICY_WILDCARDS = 12;

/** Valid rule id pattern in `gates-policy@2`. */
export const GATES_POLICY_RULE_ID = /^[a-z0-9]+(?:[-_.][a-z0-9]+)*$/;

const PACK_REF_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*@[1-9][0-9]*$/;
const CHECK_ID_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*(?:\/[a-z0-9]+(?:-[a-z0-9]+)*)+$/;
const ISSUE_KEY_RE = /^[A-Z][A-Z0-9]*-[0-9]+$/;

const CONTROL_CHARS = /[\x00-\x1f\x7f]/;
const TOP_LEVEL_KEYS: ReadonlySet<string> = new Set([
  "schema",
  "packs",
  "config",
  "receipts",
  "attestation_trust",
  "surfaces",
  "rules",
  "description",
  "name",
]);
const WHEN_KEYS: ReadonlySet<string> = new Set(["paths", "surface", "labels", "branches", "always"]);
const RECEIPTS_CONFIG_KEYS: ReadonlySet<string> = new Set([
  "issue",
  "path",
  "store_url",
  "token_env",
  "jwks_path",
  "expected_org_id",
  "expected_issuer",
  "allow_insecure_http",
]);
const RECEIPT_REQ_KEYS: ReadonlySet<string> = new Set([
  "receipt",
  "issue",
  "receipt_path",
  "store_url",
  "token_env",
  "jwks_path",
  "expected_org_id",
  "expected_issuer",
  "allow_skipped",
  "require_human_grant",
  "allow_insecure_http",
  "effort",
]);
const PACK_OR_CHECK_REQ_EXTRA_KEYS: ReadonlySet<string> = new Set(["accept_attestation"]);
const MANDATE_REQ_KEYS: ReadonlySet<string> = new Set([
  "mandate",
  "proof_path",
  "proof_env",
  "jwks_path",
  "expected_rp_id",
  "expected_origin",
  "expected_org_id",
  "expected_issuer",
]);
const ACCEPT_ATTESTATION_KEYS: ReadonlySet<string> = new Set(["min_tier", "max_age_seconds", "sample_rerun_rate", "no_skip"]);
const ATTESTATION_TIERS: ReadonlySet<string> = new Set(["tier-a", "tier-b", "tier-c"]);
const TIER1_SURFACES: ReadonlySet<string> = new Set(["auth", "secrets", "migrations", "signing", "billing"]);
const SURFACE_KEYS: ReadonlySet<string> = new Set(["class_taxonomy"]);

export interface GatesPolicyIssue {
  readonly line?: number | undefined;
  readonly message: string;
}

export interface GatesPolicyReceiptReq {
  /** Normalized gate identifier (e.g. `adversarial-review`, `adversarial-review:high`, `audit-surfaces`). */
  readonly gate: string;
  /** Whether an authorized `SKIPPED` receipt satisfies this requirement (default `false`). */
  readonly allow_skipped: boolean;
  /** Whether the receipt must carry a human grant / direct-root passkey mandate (default `false`). */
  readonly require_human_grant: boolean;
  /** Minimum review effort when combined with a non-effort qualifier such as `:clean`. */
  readonly effort?: GateReviewEffort | undefined;
}

export interface GatesPolicyWhen {
  readonly paths?: readonly string[] | undefined;
  readonly surface?: readonly string[] | undefined;
  readonly labels?: readonly string[] | undefined;
  readonly branches?: readonly string[] | undefined;
  readonly always?: boolean | undefined;
}

export interface GatesPolicyRule {
  readonly id: string;
  readonly when?: GatesPolicyWhen | undefined;
  readonly receipts: readonly GatesPolicyReceiptReq[];
}

export interface GatesPolicySurface {
  readonly class_taxonomy: string;
}

export interface GatesPolicyFile {
  readonly schema: typeof GATES_POLICY_SCHEMA;
  readonly surfaces: Readonly<Record<string, GatesPolicySurface>>;
  readonly rules: readonly GatesPolicyRule[];
}

export type GatesPolicyValidationResult =
  | { readonly ok: true; readonly value: GatesPolicyFile }
  | { readonly ok: false; readonly issues: readonly GatesPolicyIssue[] };

export interface MatchedGatesPolicySurface {
  readonly name: string;
  readonly class_taxonomy: string;
}

export interface MatchedGatesPolicyRule {
  readonly id: string;
  readonly matched_files: readonly string[];
  readonly matched_surfaces: readonly string[];
  readonly matched_always: boolean;
  /** Single resolved surface when `rule.id` maps to a policy surface or exactly one surface matched. */
  readonly surface?: MatchedGatesPolicySurface | undefined;
  /** All resolved surfaces required by this rule (multi-surface `when.surface` keeps every crossed surface). */
  readonly surfaces: readonly MatchedGatesPolicySurface[];
  readonly receipts: readonly GatesPolicyReceiptReq[];
}

function isPlainRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function isCanonicalRelPath(p: string): boolean {
  if (p.length === 0 || p.startsWith("/") || p.endsWith("/") || p.includes("\\") || CONTROL_CHARS.test(p)) return false;
  return p.split("/").every((seg) => seg !== "" && seg !== "." && seg !== "..");
}

function countWildcards(expandedPattern: string): number {
  let count = 0;
  let i = 0;
  while (i < expandedPattern.length) {
    const ch = expandedPattern[i]!;
    if (ch === "*") {
      count += 1;
      while (i < expandedPattern.length && expandedPattern[i] === "*") i += 1;
    } else if (ch === "?") {
      count += 1;
      i += 1;
    } else {
      i += 1;
    }
  }
  return count;
}

/** Whether `glob` is a safe `gates.yaml` path/branch glob (positive repo-relative glob, or `!` followed by one, bounded wildcards). */
export function isSafeGatesPolicyGlob(glob: string): boolean {
  const inner = glob.startsWith("!") ? glob.slice(1) : glob;
  if (!isSafeSurfaceGlob(inner)) return false;
  const expanded = expandBracesBounded(inner, MAX_SURFACE_GLOB_EXPANSIONS);
  if (expanded === null || expanded.length === 0) return false;
  return expanded.every((e) => countWildcards(e) <= MAX_GATES_POLICY_WILDCARDS);
}

function nodeLine(lines: LineCounter, node: { range?: readonly number[] | null } | null | undefined): number {
  return lines.linePos(node?.range?.[0] ?? 0).line;
}

function collectConstructIssues(lines: LineCounter, node: YamlNode | null | undefined, out: GatesPolicyIssue[]): void {
  if (node === null || node === undefined) return;
  if (isAlias(node)) {
    out.push({ line: nodeLine(lines, node), message: `alias '*${node.source}' is not supported in gates.yaml` });
    return;
  }
  const anchor = (node as { anchor?: string }).anchor;
  if (anchor !== undefined && anchor !== "") out.push({ line: nodeLine(lines, node), message: `anchor '&${anchor}' is not supported in gates.yaml` });
  if (isMap(node)) {
    for (const pair of node.items) {
      const k = pair.key as YamlNode | null;
      if (k !== null && !isScalar(k)) out.push({ line: nodeLine(lines, k), message: "collection map keys are not supported in gates.yaml" });
      else if (k !== null && isScalar(k) && String(k.value ?? "") === "<<") out.push({ line: nodeLine(lines, k), message: "merge key '<<' is not supported in gates.yaml" });
      collectConstructIssues(lines, pair.value as YamlNode | null, out);
    }
    return;
  }
  if (isSeq(node)) for (const item of node.items) collectConstructIssues(lines, item as YamlNode | null, out);
}

function validateStringArray(
  raw: unknown,
  label: string,
  issues: GatesPolicyIssue[],
  opts: { readonly nonEmpty?: boolean; readonly check?: (item: string) => string | null } = {},
): string[] | undefined {
  if (!Array.isArray(raw)) {
    issues.push({ message: `${label} must be a list of strings` });
    return undefined;
  }
  if (opts.nonEmpty === true && raw.length === 0) {
    issues.push({ message: `${label} must not be empty` });
    return undefined;
  }
  const out: string[] = [];
  for (let i = 0; i < raw.length; i++) {
    const item = raw[i];
    if (typeof item !== "string" || item.trim() === "") {
      issues.push({ message: `${label}[${i}] must be a non-empty string` });
      continue;
    }
    if (opts.check !== undefined) {
      const problem = opts.check(item);
      if (problem !== null) {
        issues.push({ message: `${label}[${i}]: ${problem}` });
        continue;
      }
    }
    out.push(item);
  }
  return out;
}

function validateAcceptAttestation(raw: unknown, rPrefix: string, issues: GatesPolicyIssue[]): string | undefined {
  if (!isPlainRecord(raw)) {
    issues.push({ message: `${rPrefix}.accept_attestation must be a mapping` });
    return undefined;
  }
  for (const k of Object.keys(raw)) {
    if (!ACCEPT_ATTESTATION_KEYS.has(k)) {
      issues.push({ message: `${rPrefix}.accept_attestation: unknown key '${k}'` });
    }
  }
  const minTier = raw.min_tier ?? "tier-b";
  if (typeof minTier !== "string" || !ATTESTATION_TIERS.has(minTier)) {
    issues.push({ message: `${rPrefix}.accept_attestation.min_tier must be tier-a, tier-b, or tier-c` });
  }
  if (raw.max_age_seconds !== undefined && (!Number.isSafeInteger(raw.max_age_seconds) || (raw.max_age_seconds as number) <= 0)) {
    issues.push({ message: `${rPrefix}.accept_attestation.max_age_seconds must be a positive integer` });
  }
  if (raw.sample_rerun_rate !== undefined && (typeof raw.sample_rerun_rate !== "number" || !(raw.sample_rerun_rate >= 0 && raw.sample_rerun_rate <= 1))) {
    issues.push({ message: `${rPrefix}.accept_attestation.sample_rerun_rate must be a number from 0 to 1` });
  }
  if (raw.no_skip !== undefined && typeof raw.no_skip !== "boolean") {
    issues.push({ message: `${rPrefix}.accept_attestation.no_skip must be a boolean` });
  }
  return typeof minTier === "string" ? minTier : undefined;
}

function effortRank(e: GateReviewEffort): number {
  return (GATE_REVIEW_EFFORTS as readonly string[]).indexOf(e);
}

function splitFirstColon(gate: string): readonly [string, string | undefined] {
  const i = gate.indexOf(":");
  return i === -1 ? [gate, undefined] : [gate.slice(0, i), gate.slice(i + 1)];
}

/** Validate `gates.yaml` text strictly as `gates-policy@2`. */
export function validateGatesPolicyYaml(text: string): GatesPolicyValidationResult {
  if (new TextEncoder().encode(text).byteLength > GATES_POLICY_MAX_BYTES) {
    return { ok: false, issues: [{ line: 1, message: `gates.yaml exceeds ${GATES_POLICY_MAX_BYTES}-byte maximum` }] };
  }
  const lines = new LineCounter();
  const all = parseAllDocuments(text, { version: "1.2", uniqueKeys: true, lineCounter: lines });
  const docs = Array.isArray(all) ? all : [all];
  const syntax: GatesPolicyIssue[] = [];
  for (const d of docs) for (const e of d.errors) syntax.push({ line: e.linePos?.[0]?.line, message: `not valid YAML: ${e.message.split("\n")[0]}` });
  if (syntax.length > 0) return { ok: false, issues: syntax };
  if (docs.length > 1) return { ok: false, issues: [{ line: nodeLine(lines, docs[1]), message: "multiple YAML documents ('---') are not supported in gates.yaml" }] };
  const doc = docs[0];
  if (doc === undefined || doc.contents === null || doc.contents === undefined) {
    return { ok: false, issues: [{ line: 1, message: "policy must be a YAML mapping with 'schema: gates-policy@2' and 'rules:'" }] };
  }
  const constructs: GatesPolicyIssue[] = [];
  collectConstructIssues(lines, doc.contents as YamlNode | null, constructs);
  if (constructs.length > 0) return { ok: false, issues: constructs };

  const raw: unknown = doc.toJS();
  if (!isPlainRecord(raw)) {
    return { ok: false, issues: [{ line: 1, message: "policy root must be a YAML mapping" }] };
  }
  const issues: GatesPolicyIssue[] = [];
  for (const key of Object.keys(raw)) {
    if (!TOP_LEVEL_KEYS.has(key)) issues.push({ message: `unknown top-level key '${key}' in gates.yaml` });
  }
  if (raw.schema !== GATES_POLICY_SCHEMA) {
    issues.push({ message: `schema must be '${GATES_POLICY_SCHEMA}'` });
  }
  if (raw.description !== undefined && typeof raw.description !== "string") {
    issues.push({ message: "description must be a string" });
  }
  if (raw.name !== undefined && (typeof raw.name !== "string" || raw.name.trim() === "")) {
    issues.push({ message: "name must be a non-empty string" });
  }
  if (raw.packs !== undefined) {
    validateStringArray(raw.packs, "packs", issues);
  }
  if (raw.config !== undefined) {
    if (!isPlainRecord(raw.config)) {
      issues.push({ message: "config must be a mapping of check_id -> mapping" });
    } else {
      for (const [k, v] of Object.entries(raw.config)) {
        if (!CHECK_ID_RE.test(k) || !isPlainRecord(v)) {
          issues.push({ message: `config['${k}'] must key a valid check id to a mapping` });
        }
      }
    }
  }
  if (raw.attestation_trust !== undefined) {
    if (typeof raw.attestation_trust !== "string" || !isCanonicalRelPath(raw.attestation_trust)) {
      issues.push({ message: "attestation_trust must be a canonical repo-relative file path" });
    }
  }
  if (raw.receipts !== undefined) {
    if (!isPlainRecord(raw.receipts)) {
      issues.push({ message: "receipts must be a mapping" });
    } else {
      if (Object.hasOwn(raw.receipts, "token")) {
        issues.push({ message: "receipts.token is forbidden in gates.yaml (use token_env instead)" });
      }
      for (const [k, v] of Object.entries(raw.receipts)) {
        if (k === "token") continue;
        if (!RECEIPTS_CONFIG_KEYS.has(k)) {
          issues.push({ message: `unknown key 'receipts.${k}' in gates.yaml` });
        } else if (k === "allow_insecure_http") {
          if (typeof v !== "boolean") issues.push({ message: "receipts.allow_insecure_http must be a boolean" });
        } else if (typeof v !== "string" || v.trim() === "") {
          issues.push({ message: `receipts.${k} must be a non-empty string` });
        } else if (k === "issue" && !ISSUE_KEY_RE.test(v)) {
          issues.push({ message: "receipts.issue must be an issue key (e.g. ABC-123)" });
        }
      }
      if (raw.receipts.path !== undefined && raw.receipts.store_url !== undefined) {
        issues.push({ message: "receipts cannot specify both path and store_url" });
      }
    }
  }

  const surfaces: Record<string, GatesPolicySurface> = {};
  if (raw.surfaces !== undefined) {
    if (!isPlainRecord(raw.surfaces)) {
      issues.push({ message: "surfaces must be a mapping" });
    } else {
      for (const [name, spec] of Object.entries(raw.surfaces)) {
        if (!SURFACE_NAME.test(name)) {
          issues.push({ message: `surfaces.${name}: surface name must be kebab-case` });
          continue;
        }
        if (!isPlainRecord(spec)) {
          issues.push({ message: `surfaces.${name} must be a mapping` });
          continue;
        }
        for (const k of Object.keys(spec)) {
          if (!SURFACE_KEYS.has(k)) issues.push({ message: `surfaces.${name}: unknown key '${k}'` });
        }
        if (typeof spec.class_taxonomy !== "string" || !isCanonicalRelPath(spec.class_taxonomy)) {
          issues.push({ message: `surfaces.${name}.class_taxonomy must be a canonical repo-relative path` });
        } else {
          surfaces[name] = { class_taxonomy: spec.class_taxonomy };
        }
      }
    }
  }

  const rules: GatesPolicyRule[] = [];
  if (!Array.isArray(raw.rules)) {
    issues.push({ message: "rules must be a list of rule mappings" });
  } else {
    const seenIds = new Set<string>();
    for (let i = 0; i < raw.rules.length; i++) {
      const entry = raw.rules[i];
      const prefix = `rules[${i}]`;
      if (!isPlainRecord(entry)) {
        issues.push({ message: `${prefix} must be a mapping` });
        continue;
      }
      for (const k of Object.keys(entry)) {
        if (k !== "id" && k !== "when" && k !== "require" && k !== "description") {
          issues.push({ message: `${prefix}: unknown key '${k}'` });
        }
      }
      const id = entry.id;
      if (typeof id !== "string" || !GATES_POLICY_RULE_ID.test(id)) {
        issues.push({ message: `${prefix}.id must be a non-empty rule id matching ${GATES_POLICY_RULE_ID.source}` });
        continue;
      }
      if (seenIds.has(id)) {
        issues.push({ message: `${prefix}.id '${id}' duplicates an earlier rule id` });
        continue;
      }
      seenIds.add(id);
      if (entry.description !== undefined && typeof entry.description !== "string") {
        issues.push({ message: `${prefix}.description must be a string` });
      }

      let when: GatesPolicyWhen | undefined;
      if (entry.when !== undefined) {
        if (!isPlainRecord(entry.when)) {
          issues.push({ message: `${prefix}.when must be a mapping` });
        } else {
          for (const k of Object.keys(entry.when)) {
            if (!WHEN_KEYS.has(k)) issues.push({ message: `${prefix}.when: unknown key '${k}'` });
          }
          const paths =
            entry.when.paths !== undefined
              ? validateStringArray(entry.when.paths, `${prefix}.when.paths`, issues, {
                  nonEmpty: true,
                  check: (pat) => (isSafeGatesPolicyGlob(pat) ? null : "invalid or unsafe repo-relative glob pattern"),
                })
              : undefined;
          const surface =
            entry.when.surface !== undefined
              ? validateStringArray(entry.when.surface, `${prefix}.when.surface`, issues, { nonEmpty: true })
              : undefined;
          const labels =
            entry.when.labels !== undefined
              ? validateStringArray(entry.when.labels, `${prefix}.when.labels`, issues, { nonEmpty: true })
              : undefined;
          const branches =
            entry.when.branches !== undefined
              ? validateStringArray(entry.when.branches, `${prefix}.when.branches`, issues, {
                  nonEmpty: true,
                  check: (pat) => (isSafeGatesPolicyGlob(pat) ? null : "invalid or unsafe branch glob pattern"),
                })
              : undefined;
          let always: boolean | undefined;
          if (entry.when.always !== undefined) {
            if (typeof entry.when.always !== "boolean") issues.push({ message: `${prefix}.when.always must be a boolean` });
            else always = entry.when.always;
          }
          when = {
            ...(paths !== undefined ? { paths } : {}),
            ...(surface !== undefined ? { surface } : {}),
            ...(labels !== undefined ? { labels } : {}),
            ...(branches !== undefined ? { branches } : {}),
            ...(always !== undefined ? { always } : {}),
          };
        }
      }

      const tier1Surface = when?.surface?.find((tag) => TIER1_SURFACES.has(tag));
      const receipts: GatesPolicyReceiptReq[] = [];
      if (!Array.isArray(entry.require)) {
        issues.push({ message: `${prefix}.require must be a list` });
      } else {
        for (let j = 0; j < entry.require.length; j++) {
          const req = entry.require[j];
          const rPrefix = `${prefix}.require[${j}]`;
          if (typeof req === "string") {
            if (req.trim() === "") {
              issues.push({ message: `${rPrefix} must be a non-empty string` });
            } else if (req.startsWith("receipt:")) {
              const gate = req.slice("receipt:".length);
              if (!UNLOCK_GATE.test(gate)) {
                issues.push({ message: `${rPrefix}: '${req}' is not a valid receipt:<gate> name` });
              } else {
                receipts.push({ gate, allow_skipped: false, require_human_grant: false });
              }
            } else if (req.startsWith("mandate:")) {
              if (req.slice("mandate:".length).trim() === "") {
                issues.push({ message: `${rPrefix}: '${req}' is not a valid mandate:<scope>` });
              }
            } else if (!PACK_REF_RE.test(req) && !CHECK_ID_RE.test(req)) {
              issues.push({ message: `${rPrefix}: '${req}' must be a pack@major, pack/check, mandate:<scope>, or receipt:<gate>` });
            }
            continue;
          }
          if (!isPlainRecord(req)) {
            issues.push({ message: `${rPrefix} must be a string or mapping` });
            continue;
          }
          if (Object.hasOwn(req, "token")) {
            issues.push({ message: `${rPrefix}.token is forbidden in gates.yaml (use token_env instead)` });
          }
          if (Object.hasOwn(req, "receipt")) {
            if (Object.hasOwn(req, "accept_attestation")) {
              issues.push({ message: `${rPrefix}.accept_attestation is only allowed on a pack or check requirement` });
            }
            for (const k of Object.keys(req)) {
              if (k === "token" || k === "accept_attestation") continue;
              if (!RECEIPT_REQ_KEYS.has(k)) {
                issues.push({ message: `${rPrefix}: unknown key '${k}'` });
              }
            }
            if (typeof req.receipt !== "string" || !UNLOCK_GATE.test(req.receipt)) {
              issues.push({ message: `${rPrefix}.receipt must be a valid kebab-case gate name (with optional :qualifier)` });
              continue;
            }
            let allowSkipped = false;
            if (req.allow_skipped !== undefined) {
              if (typeof req.allow_skipped !== "boolean") issues.push({ message: `${rPrefix}.allow_skipped must be a boolean` });
              else allowSkipped = req.allow_skipped;
            }
            let requireHumanGrant = false;
            if (req.require_human_grant !== undefined) {
              if (typeof req.require_human_grant !== "boolean") issues.push({ message: `${rPrefix}.require_human_grant must be a boolean` });
              else requireHumanGrant = req.require_human_grant;
            }
            if (req.allow_insecure_http !== undefined && typeof req.allow_insecure_http !== "boolean") {
              issues.push({ message: `${rPrefix}.allow_insecure_http must be a boolean` });
            }
            let effort: GateReviewEffort | undefined;
            if (req.effort !== undefined) {
              if (typeof req.effort !== "string" || !(GATE_REVIEW_EFFORTS as readonly string[]).includes(req.effort)) {
                issues.push({ message: `${rPrefix}.effort must be one of ${GATE_REVIEW_EFFORTS.join(", ")}` });
              } else {
                effort = req.effort as GateReviewEffort;
              }
            }
            for (const strKey of ["issue", "receipt_path", "store_url", "token_env", "jwks_path", "expected_org_id", "expected_issuer"] as const) {
              const v = req[strKey];
              if (v !== undefined) {
                if (typeof v !== "string" || v.trim() === "") {
                  issues.push({ message: `${rPrefix}.${strKey} must be a non-empty string` });
                } else if (strKey === "issue" && !ISSUE_KEY_RE.test(v)) {
                  issues.push({ message: `${rPrefix}.issue must be an issue key (e.g. ABC-123)` });
                }
              }
            }
            if (req.receipt_path !== undefined && req.store_url !== undefined) {
              issues.push({ message: `${rPrefix} cannot specify both receipt_path and store_url` });
            }
            const [, qual] = splitFirstColon(req.receipt);
            let gate = req.receipt;
            let reqEffort: GateReviewEffort | undefined;
            if (effort !== undefined) {
              if (qual === undefined) {
                gate = `${req.receipt}:${effort}`;
              } else if ((GATE_REVIEW_EFFORTS as readonly string[]).includes(qual)) {
                if (qual !== effort) {
                  issues.push({ message: `${rPrefix}: effort '${effort}' conflicts with receipt qualifier ':${qual}'` });
                }
              } else if (qual === "clean") {
                reqEffort = effort;
              } else {
                issues.push({ message: `${rPrefix}: cannot combine effort '${effort}' with qualifier ':${qual}'` });
              }
            }
            receipts.push({
              gate,
              allow_skipped: allowSkipped,
              require_human_grant: requireHumanGrant,
              ...(reqEffort !== undefined ? { effort: reqEffort } : {}),
            });
          } else if (Object.hasOwn(req, "pack")) {
            for (const k of Object.keys(req)) {
              if (k === "token") continue;
              if (k !== "pack" && !PACK_OR_CHECK_REQ_EXTRA_KEYS.has(k)) {
                issues.push({ message: `${rPrefix}: unknown key '${k}'` });
              }
            }
            if (typeof req.pack !== "string" || !PACK_REF_RE.test(req.pack)) {
              issues.push({ message: `${rPrefix}.pack must match pack@major` });
            }
            if (req.accept_attestation !== undefined) {
              const minTier = validateAcceptAttestation(req.accept_attestation, rPrefix, issues);
              if (tier1Surface !== undefined && minTier === "tier-c") {
                issues.push({ message: `${prefix} covers the ${tier1Surface} surface, which never accepts tier-c` });
              }
            }
          } else if (Object.hasOwn(req, "check")) {
            for (const k of Object.keys(req)) {
              if (k === "token") continue;
              if (k !== "check" && !PACK_OR_CHECK_REQ_EXTRA_KEYS.has(k)) {
                issues.push({ message: `${rPrefix}: unknown key '${k}'` });
              }
            }
            if (typeof req.check !== "string" || !CHECK_ID_RE.test(req.check)) {
              issues.push({ message: `${rPrefix}.check must match pack/check` });
            }
            if (req.accept_attestation !== undefined) {
              const minTier = validateAcceptAttestation(req.accept_attestation, rPrefix, issues);
              if (tier1Surface !== undefined && minTier === "tier-c") {
                issues.push({ message: `${prefix} covers the ${tier1Surface} surface, which never accepts tier-c` });
              }
            }
          } else if (Object.hasOwn(req, "mandate")) {
            if (Object.hasOwn(req, "accept_attestation")) {
              issues.push({ message: `${rPrefix}.accept_attestation is only allowed on a pack or check requirement` });
            }
            for (const k of Object.keys(req)) {
              if (k === "token" || k === "accept_attestation") continue;
              if (!MANDATE_REQ_KEYS.has(k)) {
                issues.push({ message: `${rPrefix}: unknown key '${k}'` });
              } else if (k === "mandate") {
                if (typeof req.mandate !== "string" || !req.mandate.startsWith("mandate:") || req.mandate.slice("mandate:".length).trim() === "") {
                  issues.push({ message: `${rPrefix}.mandate must be a non-empty mandate:<scope>` });
                }
              } else if (req[k] !== undefined && (typeof req[k] !== "string" || (req[k] as string).trim() === "")) {
                issues.push({ message: `${rPrefix}.${k} must be a non-empty string` });
              }
            }
          } else {
            issues.push({ message: `${rPrefix} must declare a valid receipt, pack, check, or mandate requirement` });
          }
        }
      }
      rules.push({ id, ...(when !== undefined ? { when } : {}), receipts });
    }
  }

  if (issues.length > 0) return { ok: false, issues };
  return { ok: true, value: { schema: GATES_POLICY_SCHEMA, surfaces, rules } };
}

/** One-line summary of validation issues for `gate-policy-invalid`. */
export const gatesPolicyIssuesText = (issues: readonly GatesPolicyIssue[]): string =>
  issues.map((i) => (i.line !== undefined ? `line ${i.line}: ${i.message}` : i.message)).join("; ");

// ---------------------------------------------------------------------------
// Linear-time O(N * M) NFA glob matcher (zero regex backtracking / ReDoS-free)
// ---------------------------------------------------------------------------

type GlobState =
  | { readonly kind: "lit"; readonly ch: string; readonly next: number }
  | { readonly kind: "q"; readonly next: number }
  | { readonly kind: "star"; readonly self: number; readonly next: number }
  | { readonly kind: "any"; readonly self: number; readonly next: number }
  | { readonly kind: "any_dirs_start"; readonly seg: number; readonly skip: number }
  | { readonly kind: "any_dirs_seg"; readonly self: number; readonly loop: number }
  | { readonly kind: "opt_slash_any"; readonly tail: number; readonly skip: number }
  | { readonly kind: "accept" };

function compileGlobNfa(pattern: string): { readonly states: readonly GlobState[]; readonly accept: number } {
  const normalized = pattern
    .replace(/\*{2,}/g, "**")
    .replace(/(?:^|\/)(?:\*\*\/)+/g, (m) => (m.startsWith("/") ? "/**/" : "**/"));
  const states: GlobState[] = [];
  let i = 0;
  const n = normalized.length;
  while (i < n) {
    const ch = normalized[i]!;
    if (normalized.startsWith("**", i) && (i === 0 || normalized[i - 1] === "/")) {
      if (i + 2 < n && normalized[i + 2] === "/") {
        const start = states.length;
        states.push({ kind: "any_dirs_start", seg: start + 1, skip: start + 2 });
        states.push({ kind: "any_dirs_seg", self: start + 1, loop: start });
        i += 3;
        continue;
      }
      if (i + 2 === n) {
        const s = states.length;
        states.push({ kind: "any", self: s, next: s + 1 });
        i += 2;
        continue;
      }
    }
    if (ch === "/" && normalized.slice(i + 1) === "**") {
      const opt = states.length;
      const tail = opt + 1;
      const accept = opt + 2;
      states.push({ kind: "opt_slash_any", tail, skip: accept });
      states.push({ kind: "any", self: tail, next: accept });
      states.push({ kind: "accept" });
      return { states, accept };
    }
    const s = states.length;
    if (normalized.startsWith("**", i)) {
      states.push({ kind: "any", self: s, next: s + 1 });
      i += 2;
    } else if (ch === "*") {
      states.push({ kind: "star", self: s, next: s + 1 });
      i += 1;
    } else if (ch === "?") {
      states.push({ kind: "q", next: s + 1 });
      i += 1;
    } else {
      states.push({ kind: "lit", ch, next: s + 1 });
      i += 1;
    }
  }
  const accept = states.length;
  states.push({ kind: "accept" });
  return { states, accept };
}

function addEpsilon(states: readonly GlobState[], active: Uint8Array, s: number): void {
  const stack: number[] = [s];
  while (stack.length > 0) {
    const cur = stack.pop()!;
    if (active[cur] === 1) continue;
    active[cur] = 1;
    const st = states[cur]!;
    if (st.kind === "star" || st.kind === "any") stack.push(st.next);
    else if (st.kind === "any_dirs_start" || st.kind === "opt_slash_any") stack.push(st.skip);
  }
}

function testGlobNfa(nfa: { readonly states: readonly GlobState[]; readonly accept: number }, candidate: string): boolean {
  const { states, accept } = nfa;
  let cur = new Uint8Array(states.length);
  let next = new Uint8Array(states.length);
  addEpsilon(states, cur, 0);
  for (let i = 0; i < candidate.length; i++) {
    const ch = candidate[i]!;
    next.fill(0);
    let anyActive = false;
    for (let s = 0; s < states.length; s++) {
      if (cur[s] === 0) continue;
      const st = states[s]!;
      switch (st.kind) {
        case "lit":
          if (ch === st.ch) {
            addEpsilon(states, next, st.next);
            anyActive = true;
          }
          break;
        case "q":
          if (ch !== "/") {
            addEpsilon(states, next, st.next);
            anyActive = true;
          }
          break;
        case "star":
          if (ch !== "/") {
            addEpsilon(states, next, st.self);
            anyActive = true;
          }
          break;
        case "any":
          addEpsilon(states, next, st.self);
          anyActive = true;
          break;
        case "any_dirs_start":
          if (ch !== "/") {
            addEpsilon(states, next, st.seg);
            anyActive = true;
          }
          break;
        case "any_dirs_seg":
          if (ch !== "/") {
            addEpsilon(states, next, st.self);
            anyActive = true;
          } else {
            addEpsilon(states, next, st.loop);
            anyActive = true;
          }
          break;
        case "opt_slash_any":
          if (ch === "/") {
            addEpsilon(states, next, st.tail);
            anyActive = true;
          }
          break;
        case "accept":
          break;
      }
    }
    if (!anyActive) return false;
    const tmp = cur;
    cur = next;
    next = tmp;
  }
  return cur[accept] === 1;
}

interface CompiledGlobEntry {
  readonly negated: boolean;
  readonly variants: readonly { readonly states: readonly GlobState[]; readonly accept: number }[];
}

function compileGlobList(patterns: readonly string[]): CompiledGlobEntry[] {
  return patterns.map((raw) => {
    const negated = raw.startsWith("!");
    const inner = negated ? raw.slice(1) : raw;
    const expanded = expandBracesBounded(inner, MAX_SURFACE_GLOB_EXPANSIONS) ?? [inner];
    return { negated, variants: expanded.map(compileGlobNfa) };
  });
}

/** Ordered glob list matcher matching `gates-action` `matchesGlobList`: later positives re-include after `!negation`. */
function matchesCompiledGlobList(entries: readonly CompiledGlobEntry[], candidate: string): boolean {
  if (entries.length === 0) return false;
  let matched = false;
  for (const e of entries) {
    if (e.negated) {
      if (matched && e.variants.some((v) => testGlobNfa(v, candidate))) matched = false;
    } else if (!matched && e.variants.some((v) => testGlobNfa(v, candidate))) {
      matched = true;
    }
  }
  return matched;
}

function matchPathsGlobs(patterns: readonly string[], files: readonly string[]): string[] {
  if (patterns.length === 0) return [];
  const compiled = compileGlobList(patterns);
  return [...new Set(files.filter((f) => matchesCompiledGlobList(compiled, f)))].sort();
}

function mergeReceipts(lists: readonly (readonly GatesPolicyReceiptReq[])[]): GatesPolicyReceiptReq[] {
  const byGate = new Map<string, GatesPolicyReceiptReq>();
  const order: string[] = [];
  for (const list of lists) {
    for (const r of list) {
      const prev = byGate.get(r.gate);
      if (prev === undefined) {
        order.push(r.gate);
        byGate.set(r.gate, r);
      } else {
        const effort =
          prev.effort !== undefined && r.effort !== undefined
            ? effortRank(r.effort) > effortRank(prev.effort)
              ? r.effort
              : prev.effort
            : (prev.effort ?? r.effort);
        byGate.set(r.gate, {
          gate: r.gate,
          allow_skipped: prev.allow_skipped && r.allow_skipped,
          require_human_grant: prev.require_human_grant || r.require_human_grant,
          ...(effort !== undefined ? { effort } : {}),
        });
      }
    }
  }
  return order.map((g) => byGate.get(g)!);
}

/**
 * Evaluate `policy` against `changedFiles` (and optional `crossedSurfaces`, `branch`, `labels`),
 * returning every matching rule that requires at least one receipt gate.
 * Unknown `branch` or `labels` fail closed when a rule filters on them.
 */
export function matchGatesPolicy(
  policy: GatesPolicyFile,
  input: {
    readonly changedFiles: readonly string[];
    readonly crossedSurfaces?: readonly string[] | undefined;
    readonly branch?: string | null | undefined;
    readonly labels?: readonly string[] | undefined;
    readonly surfaceTaxonomies?: Readonly<Record<string, string>> | undefined;
  },
): readonly MatchedGatesPolicyRule[] {
  const crossed = new Set(input.crossedSurfaces ?? []);
  const labelSet = input.labels !== undefined ? new Set(input.labels) : undefined;
  const out: MatchedGatesPolicyRule[] = [];
  for (const rule of policy.rules) {
    if (rule.receipts.length === 0) continue;
    const w = rule.when;
    let matchedFiles: string[] = [];
    let matchedSurfaces: string[] = [];
    let matchedAlways = false;
    if (w === undefined || (w.paths === undefined && w.surface === undefined && w.labels === undefined && w.branches === undefined && w.always === undefined)) {
      if (input.changedFiles.length === 0) continue;
      matchedAlways = true;
    } else {
      if (w.always === false) continue;
      if (w.always === true) matchedAlways = true;
      if (w.labels !== undefined) {
        if (w.labels.length === 0) continue;
        // Fail closed when PR labels were not provided by the caller.
        if (labelSet !== undefined && !w.labels.some((l) => labelSet.has(l))) continue;
      }
      if (w.branches !== undefined) {
        if (w.branches.length === 0) continue;
        // Fail closed when head branch is unknown (e.g. detached HEAD without --head-branch).
        if (input.branch !== undefined && input.branch !== null && input.branch !== "") {
          const branchGlobs = compileGlobList(w.branches);
          if (!matchesCompiledGlobList(branchGlobs, input.branch)) continue;
        }
      }
      if (w.surface !== undefined) {
        matchedSurfaces = [...new Set(w.surface.filter((s) => crossed.has(s)))].sort();
        if (matchedSurfaces.length === 0) continue;
      }
      if (w.paths !== undefined) {
        matchedFiles = matchPathsGlobs(w.paths, input.changedFiles);
        if (matchedFiles.length === 0) continue;
      }
    }
    const resolvedSurfaces: MatchedGatesPolicySurface[] = [];
    const seenSurfaces = new Set<string>();
    const pushSurface = (sName: string) => {
      if (seenSurfaces.has(sName)) return;
      const tax =
        (Object.hasOwn(policy.surfaces, sName) ? policy.surfaces[sName]?.class_taxonomy : undefined) ??
        (input.surfaceTaxonomies !== undefined && Object.hasOwn(input.surfaceTaxonomies, sName) ? input.surfaceTaxonomies[sName] : undefined) ??
        `thoughts/vocabulary/${sName}.md`;
      seenSurfaces.add(sName);
      resolvedSurfaces.push({ name: sName, class_taxonomy: tax });
    };
    if (matchedSurfaces.length > 0) {
      for (const sName of matchedSurfaces) pushSurface(sName);
    } else if (Object.hasOwn(policy.surfaces, rule.id)) {
      pushSurface(rule.id);
    }
    const surface = resolvedSurfaces.length === 1 ? resolvedSurfaces[0] : undefined;
    out.push({
      id: rule.id,
      matched_files: matchedFiles,
      matched_surfaces: matchedSurfaces,
      matched_always: matchedAlways,
      ...(surface !== undefined ? { surface } : {}),
      surfaces: resolvedSurfaces,
      receipts: mergeReceipts([rule.receipts]),
    });
  }
  return out;
}

/**
 * Monotonically union matched `gates.yaml` rules across policy sides (merge-base, base tip, HEAD, working tree),
 * so a PR can never weaken or drop a base rule while newly added or tightened rules also apply.
 */
export function unionGatesPolicyMatches(sides: readonly (readonly MatchedGatesPolicyRule[])[]): readonly MatchedGatesPolicyRule[] {
  const byId = new Map<string, MatchedGatesPolicyRule>();
  const order: string[] = [];
  for (const matches of sides) {
    for (const m of matches) {
      const prev = byId.get(m.id);
      if (prev === undefined) {
        order.push(m.id);
        byId.set(m.id, m);
      } else {
        const bySurfName = new Map<string, MatchedGatesPolicySurface>();
        for (const s of prev.surfaces) bySurfName.set(s.name, s);
        for (const s of m.surfaces) if (!bySurfName.has(s.name)) bySurfName.set(s.name, s);
        const surfaces = [...bySurfName.values()].sort((a, b) => a.name.localeCompare(b.name));
        const surface = surfaces.length === 1 ? surfaces[0] : (prev.surface ?? m.surface);
        byId.set(m.id, {
          id: m.id,
          matched_files: [...new Set([...prev.matched_files, ...m.matched_files])].sort(),
          matched_surfaces: [...new Set([...prev.matched_surfaces, ...m.matched_surfaces])].sort(),
          matched_always: prev.matched_always || m.matched_always,
          ...(surface !== undefined ? { surface } : {}),
          surfaces,
          receipts: mergeReceipts([prev.receipts, m.receipts]),
        });
      }
    }
  }
  return order.map((id) => byId.get(id)!);
}
