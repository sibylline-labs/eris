/**
 * gates-policy.ts — pure `gates.yaml` (`gates-policy@2`) validation and rule matching.
 *
 * Data and pure functions only: zero filesystem or CLI runtime dependency, so `eris gate check --unlock`,
 * `eris gate ci`, and tests share one strict fail-closed parser and matcher.
 *
 * Refuses YAML syntax errors, duplicate keys, multiple documents, anchors, aliases, merge keys,
 * non-scalar map keys, unknown `when` / receipt keys, raw `token` fields, malformed globs, and
 * malformed `receipt:<gate>` declarations.
 */

import { isAlias, isMap, isScalar, isSeq, LineCounter, parseAllDocuments, type Node as YamlNode } from "yaml";
import { GATE_REVIEW_EFFORTS, type GateReviewEffort } from "./review-report";
import { isSafeSurfaceGlob, SURFACE_NAME, UNLOCK_GATE } from "./surfaces";
import { expandBraces, globToRegex } from "./surfaces-eval";

/** Schema identifier for Composable Gates v2 policy files (`gates.yaml`). */
export const GATES_POLICY_SCHEMA = "gates-policy@2" as const;

/** Default repository-relative path for a Composable Gates v2 policy file. */
export const GATES_POLICY_FILE = "gates.yaml" as const;

/** Valid rule id pattern in `gates-policy@2`. */
export const GATES_POLICY_RULE_ID = /^[a-z0-9]+(?:[-_.][a-z0-9]+)*$/;

const CONTROL_CHARS = /[\x00-\x1f\x7f]/;
const TOP_LEVEL_KEYS: ReadonlySet<string> = new Set(["schema", "packs", "surfaces", "receipts", "rules", "description", "name"]);
const WHEN_KEYS: ReadonlySet<string> = new Set(["paths", "surface", "labels", "branches", "always"]);
const RECEIPTS_CONFIG_KEYS: ReadonlySet<string> = new Set(["path", "jwks_path", "store_url", "token_env"]);
const RECEIPT_REQ_KEYS: ReadonlySet<string> = new Set(["receipt", "allow_skipped", "require_human_grant", "effort", "store_url", "token_env", "issue", "path", "jwks_path"]);
const NON_RECEIPT_REQ_KEYS: ReadonlySet<string> = new Set(["pack", "check", "mandate"]);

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
  readonly class_taxonomy?: string | undefined;
}

export interface GatesPolicyFile {
  readonly schema: typeof GATES_POLICY_SCHEMA;
  readonly surfaces: Readonly<Record<string, GatesPolicySurface>>;
  readonly rules: readonly GatesPolicyRule[];
}

export type GatesPolicyValidationResult =
  | { readonly ok: true; readonly value: GatesPolicyFile }
  | { readonly ok: false; readonly issues: readonly GatesPolicyIssue[] };

export interface MatchedGatesPolicyRule {
  readonly id: string;
  readonly matched_files: readonly string[];
  readonly matched_surfaces: readonly string[];
  readonly matched_always: boolean;
  readonly surface?: { readonly name: string; readonly class_taxonomy: string } | undefined;
  readonly receipts: readonly GatesPolicyReceiptReq[];
}

function isPlainRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function isCanonicalRelPath(p: string): boolean {
  if (p.length === 0 || p.startsWith("/") || p.endsWith("/") || p.includes("\\") || CONTROL_CHARS.test(p)) return false;
  return p.split("/").every((seg) => seg !== "" && seg !== "." && seg !== "..");
}

/** Whether `glob` is a safe `gates.yaml` path glob (positive repo-relative glob, or `!` followed by one). */
export function isSafeGatesPolicyGlob(glob: string): boolean {
  if (glob.startsWith("!")) return isSafeSurfaceGlob(glob.slice(1));
  return isSafeSurfaceGlob(glob);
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

function validateNonEmptyStringArray(raw: unknown, label: string, issues: GatesPolicyIssue[], check?: (item: string) => string | null): string[] | undefined {
  if (!Array.isArray(raw)) {
    issues.push({ message: `${label} must be a list of strings` });
    return undefined;
  }
  const out: string[] = [];
  for (let i = 0; i < raw.length; i++) {
    const item = raw[i];
    if (typeof item !== "string" || item.trim() === "") {
      issues.push({ message: `${label}[${i}] must be a non-empty string` });
      continue;
    }
    if (check !== undefined) {
      const problem = check(item);
      if (problem !== null) {
        issues.push({ message: `${label}[${i}]: ${problem}` });
        continue;
      }
    }
    out.push(item);
  }
  return out;
}

function normalizeReceiptGate(rawGate: string, effort: GateReviewEffort | undefined): string {
  if (effort === undefined || rawGate.includes(":")) return rawGate;
  return `${rawGate}:${effort}`;
}

/** Validate `gates.yaml` text strictly as `gates-policy@2`. */
export function validateGatesPolicyYaml(text: string): GatesPolicyValidationResult {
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
    validateNonEmptyStringArray(raw.packs, "packs", issues);
  }
  if (raw.receipts !== undefined) {
    if (!isPlainRecord(raw.receipts)) {
      issues.push({ message: "receipts must be a mapping" });
    } else {
      for (const [k, v] of Object.entries(raw.receipts)) {
        if (k === "token") {
          issues.push({ message: "receipts.token is forbidden in gates.yaml (use token_env instead)" });
        } else if (!RECEIPTS_CONFIG_KEYS.has(k)) {
          issues.push({ message: `unknown key 'receipts.${k}' in gates.yaml` });
        } else if (typeof v !== "string" || v.trim() === "") {
          issues.push({ message: `receipts.${k} must be a non-empty string` });
        }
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
        let classTaxonomy: string | undefined;
        if (spec.class_taxonomy !== undefined) {
          if (typeof spec.class_taxonomy !== "string" || !isCanonicalRelPath(spec.class_taxonomy)) {
            issues.push({ message: `surfaces.${name}.class_taxonomy must be a canonical repo-relative path` });
          } else {
            classTaxonomy = spec.class_taxonomy;
          }
        }
        surfaces[name] = classTaxonomy !== undefined ? { class_taxonomy: classTaxonomy } : {};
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
              ? validateNonEmptyStringArray(entry.when.paths, `${prefix}.when.paths`, issues, (pat) =>
                  isSafeGatesPolicyGlob(pat) ? null : "invalid or unsafe repo-relative glob pattern",
                )
              : undefined;
          const surface = entry.when.surface !== undefined ? validateNonEmptyStringArray(entry.when.surface, `${prefix}.when.surface`, issues) : undefined;
          const labels = entry.when.labels !== undefined ? validateNonEmptyStringArray(entry.when.labels, `${prefix}.when.labels`, issues) : undefined;
          const branches = entry.when.branches !== undefined ? validateNonEmptyStringArray(entry.when.branches, `${prefix}.when.branches`, issues) : undefined;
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
            }
            continue;
          }
          if (!isPlainRecord(req)) {
            issues.push({ message: `${rPrefix} must be a string or mapping` });
            continue;
          }
          if (Object.hasOwn(req, "receipt")) {
            for (const k of Object.keys(req)) {
              if (k === "token") {
                issues.push({ message: `${rPrefix}.token is forbidden in gates.yaml (use token_env instead)` });
              } else if (!RECEIPT_REQ_KEYS.has(k)) {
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
            let effort: GateReviewEffort | undefined;
            if (req.effort !== undefined) {
              if (typeof req.effort !== "string" || !(GATE_REVIEW_EFFORTS as readonly string[]).includes(req.effort)) {
                issues.push({ message: `${rPrefix}.effort must be one of ${GATE_REVIEW_EFFORTS.join(", ")}` });
              } else {
                effort = req.effort as GateReviewEffort;
              }
            }
            for (const strKey of ["store_url", "token_env", "issue", "path", "jwks_path"] as const) {
              if (req[strKey] !== undefined && (typeof req[strKey] !== "string" || (req[strKey] as string).trim() === "")) {
                issues.push({ message: `${rPrefix}.${strKey} must be a non-empty string` });
              }
            }
            receipts.push({
              gate: normalizeReceiptGate(req.receipt, effort),
              allow_skipped: allowSkipped,
              require_human_grant: requireHumanGrant,
            });
          } else {
            const hasKnown = [...NON_RECEIPT_REQ_KEYS].some((k) => typeof req[k] === "string" && (req[k] as string).trim() !== "");
            if (!hasKnown) {
              issues.push({ message: `${rPrefix} must declare a valid receipt, pack, check, or mandate requirement` });
            }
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

const compileGlobs = (patterns: readonly string[]): RegExp[] =>
  patterns.flatMap((p) => expandBraces(p).map((e) => new RegExp(globToRegex(e))));

function matchPathsGlobs(patterns: readonly string[], files: readonly string[]): string[] {
  const positive: string[] = [];
  const negative: string[] = [];
  for (const pat of patterns) {
    if (pat.startsWith("!")) negative.push(pat.slice(1));
    else positive.push(pat);
  }
  const posRe = compileGlobs(positive);
  const negRe = compileGlobs(negative);
  return [...new Set(files.filter((f) => (posRe.length === 0 || posRe.some((re) => re.test(f))) && !negRe.some((re) => re.test(f))))].sort();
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
        byGate.set(r.gate, {
          gate: r.gate,
          allow_skipped: prev.allow_skipped && r.allow_skipped,
          require_human_grant: prev.require_human_grant || r.require_human_grant,
        });
      }
    }
  }
  return order.map((g) => byGate.get(g)!);
}

/**
 * Evaluate `policy` against `changedFiles` (and optional `crossedSurfaces` / `targetBranch`),
 * returning every matching rule that requires at least one receipt gate.
 */
export function matchGatesPolicy(
  policy: GatesPolicyFile,
  input: {
    readonly changedFiles: readonly string[];
    readonly crossedSurfaces?: readonly string[] | undefined;
    readonly targetBranch?: string | null | undefined;
    readonly surfaceTaxonomies?: Readonly<Record<string, string>> | undefined;
  },
): readonly MatchedGatesPolicyRule[] {
  const crossed = new Set(input.crossedSurfaces ?? []);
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
      if (w.labels !== undefined) continue;
      if (w.branches !== undefined) {
        if (w.branches.length === 0) continue;
        if (input.targetBranch !== undefined && input.targetBranch !== null && input.targetBranch !== "") {
          const branchRe = compileGlobs(w.branches);
          if (!branchRe.some((re) => re.test(input.targetBranch!))) continue;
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
    let surface: { readonly name: string; readonly class_taxonomy: string } | undefined;
    if (Object.hasOwn(policy.surfaces, rule.id) && policy.surfaces[rule.id]?.class_taxonomy !== undefined) {
      surface = { name: rule.id, class_taxonomy: policy.surfaces[rule.id]!.class_taxonomy! };
    } else if (matchedSurfaces.length === 1) {
      const sName = matchedSurfaces[0]!;
      const tax =
        (Object.hasOwn(policy.surfaces, sName) ? policy.surfaces[sName]?.class_taxonomy : undefined) ??
        (input.surfaceTaxonomies !== undefined && Object.hasOwn(input.surfaceTaxonomies, sName) ? input.surfaceTaxonomies[sName] : undefined);
      if (tax !== undefined) surface = { name: sName, class_taxonomy: tax };
    }
    out.push({
      id: rule.id,
      matched_files: matchedFiles,
      matched_surfaces: matchedSurfaces,
      matched_always: matchedAlways,
      ...(surface !== undefined ? { surface } : {}),
      receipts: mergeReceipts([rule.receipts]),
    });
  }
  return out;
}

/**
 * Monotonically union matched `gates.yaml` rules across policy sides (merge-base, HEAD, working tree),
 * so a PR can never weaken or drop a merge-base rule while newly added or tightened rules also apply.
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
        byId.set(m.id, {
          id: m.id,
          matched_files: [...new Set([...prev.matched_files, ...m.matched_files])].sort(),
          matched_surfaces: [...new Set([...prev.matched_surfaces, ...m.matched_surfaces])].sort(),
          matched_always: prev.matched_always || m.matched_always,
          ...(prev.surface !== undefined ? { surface: prev.surface } : m.surface !== undefined ? { surface: m.surface } : {}),
          receipts: mergeReceipts([prev.receipts, m.receipts]),
        });
      }
    }
  }
  return order.map((id) => byId.get(id)!);
}
