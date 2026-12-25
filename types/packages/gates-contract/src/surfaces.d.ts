/**
 * surfaces.ts — the `.claude/surfaces.yml` Schema: the tier-1 surface registry a doctrine's
 * `signoff.raise` keys name, and the second contract `eris doctrine effect` reads. Each knob
 * carries its explanation (explain.ts), so an edit renders as sentences like a policy change does.
 */
import * as Schema from "effect/Schema";
export declare const SURFACE_NAME: RegExp;
export declare const UNLOCK_GATE: RegExp;
export declare const AUDIT_TTL: RegExp;
/** An external door's graph id: `srn:door:<host-service>/<door>` (or legacy `srn:entrypoint:<host-service>/<door>`). */
export declare const ENTRYPOINT_SRN: RegExp;
/** An issue-tracker key: a project prefix and a number. */
export declare const LEDGER_KEY: RegExp;
export declare const SEVERITY_FLOORS: readonly ["critical", "high", "medium", "low"];
export declare const UNLOCK_ACTIONS: readonly ["merge", "deploy", "effect"];
export declare const DEFAULT_SEVERITY_FLOOR: "low";
export declare const DEFAULT_AUDIT_TTL: "30d";
export declare const DEFAULT_CHANGE_BUDGET: 10;
export declare const SeverityFloor: Schema.Literals<readonly ["critical", "high", "medium", "low"]>;
export type SeverityFloor = typeof SeverityFloor.Type;
export declare const UnlockGate: Schema.String;
export type UnlockGate = typeof UnlockGate.Type;
export declare const OneWayUnlock: Schema.Struct<{
    readonly merge: Schema.optionalKey<Schema.NonEmptyArray<Schema.String>>;
    readonly deploy: Schema.optionalKey<Schema.NonEmptyArray<Schema.String>>;
    readonly effect: Schema.optionalKey<Schema.NonEmptyArray<Schema.String>>;
}>;
export type OneWayUnlock = typeof OneWayUnlock.Type;
export declare const AuditTtl: Schema.String;
export type AuditTtl = typeof AuditTtl.Type;
export declare const ChangeBudget: Schema.Number;
export type ChangeBudget = typeof ChangeBudget.Type;
/** The issue that holds a surface's audit baseline and unlocked-action receipts, so a surface-wide baseline and change budget live on one issue. */
export declare const Ledger: Schema.String;
export type Ledger = typeof Ledger.Type;
/** Maximum length of one surface path glob pattern. */
export declare const MAX_SURFACE_GLOB_LENGTH = 512;
/** Maximum brace-expanded alternatives permitted per surface path glob (prevents 2^k expansion blowup). */
export declare const MAX_SURFACE_GLOB_EXPANSIONS = 64;
/**
 * Expand brace alternation `{a,b}` (nested braces included), returning `null` if expansion exceeds
 * `max` alternatives; unbalanced braces are treated as literal text.
 */
export declare function expandBracesBounded(pattern: string, max?: number): string[] | null;
/**
 * Whether `glob` is a positive canonical repo-relative surface glob: non-empty, bounded length
 * (`<= MAX_SURFACE_GLOB_LENGTH`) and brace expansion (`<= MAX_SURFACE_GLOB_EXPANSIONS`), no `\` or
 * ASCII control characters, and every brace-expanded pattern has no leading `!` or `/`, no trailing
 * `/`, and no empty, `.`, or `..` path segment.
 */
export declare function isSafeSurfaceGlob(glob: string): boolean;
export declare const SurfaceEntry: Schema.Struct<{
    readonly paths: Schema.NonEmptyArray<Schema.String>;
    readonly class_taxonomy: Schema.optionalKey<Schema.String>;
    readonly severity_floor: Schema.optionalKey<Schema.Literals<readonly ["critical", "high", "medium", "low"]>>;
    readonly description: Schema.optionalKey<Schema.String>;
    readonly one_way_unlock: Schema.optionalKey<Schema.Struct<{
        readonly merge: Schema.optionalKey<Schema.NonEmptyArray<Schema.String>>;
        readonly deploy: Schema.optionalKey<Schema.NonEmptyArray<Schema.String>>;
        readonly effect: Schema.optionalKey<Schema.NonEmptyArray<Schema.String>>;
    }>>;
    readonly audit_ttl: Schema.optionalKey<Schema.String>;
    readonly change_budget: Schema.optionalKey<Schema.Number>;
    readonly ledger: Schema.optionalKey<Schema.String>;
    readonly entrypoints: Schema.optionalKey<Schema.NonEmptyArray<Schema.String>>;
}>;
export type SurfaceEntry = typeof SurfaceEntry.Type;
export declare const SurfacesMap: Schema.$Record<Schema.String, Schema.Struct<{
    readonly paths: Schema.NonEmptyArray<Schema.String>;
    readonly class_taxonomy: Schema.optionalKey<Schema.String>;
    readonly severity_floor: Schema.optionalKey<Schema.Literals<readonly ["critical", "high", "medium", "low"]>>;
    readonly description: Schema.optionalKey<Schema.String>;
    readonly one_way_unlock: Schema.optionalKey<Schema.Struct<{
        readonly merge: Schema.optionalKey<Schema.NonEmptyArray<Schema.String>>;
        readonly deploy: Schema.optionalKey<Schema.NonEmptyArray<Schema.String>>;
        readonly effect: Schema.optionalKey<Schema.NonEmptyArray<Schema.String>>;
    }>>;
    readonly audit_ttl: Schema.optionalKey<Schema.String>;
    readonly change_budget: Schema.optionalKey<Schema.Number>;
    readonly ledger: Schema.optionalKey<Schema.String>;
    readonly entrypoints: Schema.optionalKey<Schema.NonEmptyArray<Schema.String>>;
}>>;
/** A canonical relative path inside the skill directory: `/`-separated, no leading/trailing `/`, `.`, `..`, `//`, `\`, or ASCII control characters. */
export declare const SKILL_RELATIVE_PATH: RegExp;
export declare const ReviewSkillEntry: Schema.Struct<{
    readonly checklist: Schema.String;
}>;
export type ReviewSkillEntry = typeof ReviewSkillEntry.Type;
export declare const ReviewSkillsMap: Schema.$Record<Schema.String, Schema.Struct<{
    readonly checklist: Schema.String;
}>>;
export declare const SurfacesFile: Schema.Struct<{
    readonly surfaces: Schema.$Record<Schema.String, Schema.Struct<{
        readonly paths: Schema.NonEmptyArray<Schema.String>;
        readonly class_taxonomy: Schema.optionalKey<Schema.String>;
        readonly severity_floor: Schema.optionalKey<Schema.Literals<readonly ["critical", "high", "medium", "low"]>>;
        readonly description: Schema.optionalKey<Schema.String>;
        readonly one_way_unlock: Schema.optionalKey<Schema.Struct<{
            readonly merge: Schema.optionalKey<Schema.NonEmptyArray<Schema.String>>;
            readonly deploy: Schema.optionalKey<Schema.NonEmptyArray<Schema.String>>;
            readonly effect: Schema.optionalKey<Schema.NonEmptyArray<Schema.String>>;
        }>>;
        readonly audit_ttl: Schema.optionalKey<Schema.String>;
        readonly change_budget: Schema.optionalKey<Schema.Number>;
        readonly ledger: Schema.optionalKey<Schema.String>;
        readonly entrypoints: Schema.optionalKey<Schema.NonEmptyArray<Schema.String>>;
    }>>;
    readonly review_skills: Schema.optionalKey<Schema.$Record<Schema.String, Schema.Struct<{
        readonly checklist: Schema.String;
    }>>>;
}>;
export type SurfacesFile = typeof SurfacesFile.Type;
