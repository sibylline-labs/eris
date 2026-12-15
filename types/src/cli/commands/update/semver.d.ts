/**
 * semver.ts — the order `eris update` puts release tags in. A tag is
 * `[v]MAJOR.MINOR.PATCH[-prerelease]`, ordered as semver.org defines: the
 * numbers first, a prerelease before its release, prerelease identifiers
 * compared one by one (numbers numerically, below words).
 */
/**
 * A release tag: `vMAJOR.MINOR.PATCH[-prerelease]`, exactly the tags
 * `compareVersions` orders, with the `v`. The release workflow's tag check
 * (.github/workflows/release.yml) holds the same grammar;
 * tests/workflows.test.ts runs both on one table.
 */
export declare const RELEASE_TAG: RegExp;
/** -1, 0 or 1 for `a` before, equal to or after `b`; null when either is not a version (`dev`, a typo). */
export declare function compareVersions(a: string, b: string): -1 | 0 | 1 | null;
