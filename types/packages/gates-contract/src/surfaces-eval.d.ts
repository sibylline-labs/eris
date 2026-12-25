/**
 * surfaces-eval.ts — pure `.claude/surfaces.yml` validation and v1 glob matching over `SurfacesFile`
 * (surfaces.ts). Data and pure functions only: zero filesystem or CLI runtime dependency, so both
 * `eris gate`, `eris surface`, lint passes, and any distribution share the exact validator and
 * matcher.
 *
 * Unknown keys are refused at every level (`decodeResultStrict`); anchors, aliases, merge keys and
 * multiple YAML documents are refused too.
 */
import { type AuditTtl, type ChangeBudget, type Ledger, type OneWayUnlock, type SeverityFloor, type SurfaceEntry, SurfacesFile } from "./surfaces";
export interface SurfacesIssue {
    readonly line?: number | undefined;
    readonly message: string;
}
export type SurfacesValidationResult = {
    readonly ok: true;
    readonly value: SurfacesFile;
} | {
    readonly ok: false;
    readonly issues: ReadonlyArray<SurfacesIssue>;
};
/** Validate `.claude/surfaces.yml` text: YAML syntax, one document, no anchors or merge keys, and the strict `SurfacesFile` decode. */
export declare function validateSurfacesYaml(text: string): SurfacesValidationResult;
/** One line per issue, as the `gate-surfaces-invalid` block names them. */
export declare const issuesText: (issues: ReadonlyArray<SurfacesIssue>) => string;
/** Expand brace alternation `{a,b}` (nested braces included, capped at `MAX_SURFACE_GLOB_EXPANSIONS`); unbalanced braces are literal. */
export declare function expandBraces(pattern: string): string[];
/** A brace-expanded v1 surface glob (`*`, `**`, `?`) as an anchored regular expression. */
export declare function globToRegex(pattern: string): string;
/** The default vocabulary path of a surface that names no `class_taxonomy`. */
export declare const vocabularyPath: (name: string, spec: Pick<SurfaceEntry, "class_taxonomy">) => string;
export interface MatchedSurface {
    readonly name: string;
    readonly matched_files: readonly string[];
    readonly class_taxonomy: string;
    readonly severity_floor: SeverityFloor;
    readonly one_way_unlock?: OneWayUnlock;
    readonly audit_ttl?: AuditTtl;
    readonly change_budget?: ChangeBudget;
    readonly ledger?: Ledger;
    readonly entrypoints?: readonly string[];
}
/** The surfaces of `registry` that `changedFiles` cross, each with its matched files and the v1 defaults applied. */
export declare function matchSurfaces(registry: SurfacesFile, changedFiles: readonly string[]): readonly MatchedSurface[];
