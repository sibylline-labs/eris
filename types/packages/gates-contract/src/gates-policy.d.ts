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
import { type GateReviewEffort } from "./review-report";
/** Schema identifier for Composable Gates v2 policy files (`gates.yaml`). */
export declare const GATES_POLICY_SCHEMA: "gates-policy@2";
/** Default repository-relative path for a Composable Gates v2 policy file. */
export declare const GATES_POLICY_FILE: "gates.yaml";
/** Maximum byte size for `gates.yaml` (matches `gates-action` `POLICY_MAX_BYTES`). */
export declare const GATES_POLICY_MAX_BYTES: number;
/** Maximum wildcard atoms (`**`, `*`, `?`) permitted per brace-expanded glob pattern. */
export declare const MAX_GATES_POLICY_WILDCARDS = 12;
/** Valid rule id pattern in `gates-policy@2`. */
export declare const GATES_POLICY_RULE_ID: RegExp;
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
export type GatesPolicyValidationResult = {
    readonly ok: true;
    readonly value: GatesPolicyFile;
} | {
    readonly ok: false;
    readonly issues: readonly GatesPolicyIssue[];
};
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
/** Whether `glob` is a safe `gates.yaml` path/branch glob (positive repo-relative glob, or `!` followed by one, bounded wildcards). */
export declare function isSafeGatesPolicyGlob(glob: string): boolean;
/** Validate `gates.yaml` text strictly as `gates-policy@2`. */
export declare function validateGatesPolicyYaml(text: string): GatesPolicyValidationResult;
/** One-line summary of validation issues for `gate-policy-invalid`. */
export declare const gatesPolicyIssuesText: (issues: readonly GatesPolicyIssue[]) => string;
/**
 * Evaluate `policy` against `changedFiles` (and optional `crossedSurfaces`, `branch`, `labels`),
 * returning every matching rule that requires at least one receipt gate.
 * Unknown `branch` or `labels` fail closed when a rule filters on them.
 */
export declare function matchGatesPolicy(policy: GatesPolicyFile, input: {
    readonly changedFiles: readonly string[];
    readonly crossedSurfaces?: readonly string[] | undefined;
    readonly branch?: string | null | undefined;
    readonly labels?: readonly string[] | undefined;
    readonly surfaceTaxonomies?: Readonly<Record<string, string>> | undefined;
}): readonly MatchedGatesPolicyRule[];
/**
 * Monotonically union matched `gates.yaml` rules across policy sides (merge-base, base tip, HEAD, working tree),
 * so a PR can never weaken or drop a base rule while newly added or tightened rules also apply.
 */
export declare function unionGatesPolicyMatches(sides: readonly (readonly MatchedGatesPolicyRule[])[]): readonly MatchedGatesPolicyRule[];
