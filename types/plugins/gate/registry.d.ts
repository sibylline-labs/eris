/**
 * registry.ts — `.claude/surfaces.yml` validation and matching (re-exported from
 * `eris/gates-contract`) plus the gate plugin's `surfacesInvalid` refusal.
 */
export { expandBraces, globToRegex, issuesText, type MatchedSurface, matchSurfaces, type SurfacesIssue, type SurfacesValidationResult, validateSurfacesYaml, vocabularyPath, } from "../../packages/gates-contract/src/index";
/** Stop with `gate-surfaces-invalid` naming the registry `file` and why. */
export declare function surfacesInvalid(file: string, why: string): never;
