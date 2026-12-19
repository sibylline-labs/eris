/**
 * home.ts — the install root: the directory eris reads its own repo files from
 * (the docs a failure block's `docs:` line names). `main.ts` makes it the
 * command's `erisDir`; `erisHome()` (ts/lib/eris-fail.ts) falls back to it.
 *
 * Two ways to run, one answer each:
 *
 *   - From a checkout (the `eris` shim → `bun src/main.ts`): the checkout, two
 *     directories above this file. A distribution run from source is a checkout
 *     of its own: its entry names its root (`runProgram({ installRoot })`,
 *     `adoptSourceRoot`), so the files it reads are its own, not those of the
 *     eris package in its node_modules. A failure block's `docs:` line names a doc
 *     under that root when it holds the doc, else under the eris package's (the
 *     order `build()` takes docs in, `docsRoot`).
 *   - As a compiled binary (`build()`, src/build.ts): the files ride inside the binary
 *     as the build-generated `eris:assets` module, and are written once per build
 *     to `${ERIS_CACHE_DIR:-${XDG_CACHE_HOME:-~/.cache}/eris}/<build id>/`, which is
 *     the root. The build id is a content hash of the assets and the source, so a
 *     build never reuses another build's files.
 *
 * The build's identity (release repository, `--version` line, docs base) follows
 * the same split: a binary's is baked by `build()` and always wins; a run from
 * source reports the one its entry adopted (`runProgram({ identity })`,
 * `adoptSourceIdentity`), else this repository's.
 *
 * Only the build defines `__ERIS_BUILD_ID__`, so `typeof` tells the two apart; a
 * plain `bun` run never reaches the `eris:assets` import, which only the build's
 * plugin can resolve.
 *
 * The write is race-safe, because one binary can start many processes at once:
 * a marker file names a finished home; otherwise the files go to a private
 * `<home>.tmp-<pid>-<rand>` beside it, which is renamed into place. A rename
 * that loses to a peer (EEXIST / ENOTEMPTY) removes its own temp dir and uses
 * the winner's. Nothing is ever executed from the home.
 *
 * A cache base eris cannot write is `HomeUnwritableError`, which `main` turns
 * into the `eris-cache-unwritable` block. It does not stop a command line that
 * reads no file from the home (see `readsNoAssets` in main.ts): that one carries
 * on with the home's path, which then names a directory that does not exist.
 */
type Env = Record<string, string | undefined>;
/** The compiled binary's build id; null when running from a checkout. */
export declare const BUILD_ID: string | null;
/** The GitHub repository (`owner/name`) this repository's releases are published to: a build's or a run's, unless its distribution names its own. */
export declare const DEFAULT_RELEASE_REPO = "sibylline-labs/eris";
/**
 * This build's version, from the first source that has one: the tag a build was
 * given (`build({ tag })`); else the package's own version, which the release
 * stamps into package.json before it publishes to npm, as `v<version>`; else
 * `dev` (an untagged build, a checkout, and a git dependency, all `0.0.0`).
 */
export declare function versionOf(bakedTag: string | undefined, packageVersion: string | undefined): string;
/** This build's version (`versionOf`): `eris --version` prints it and `eris update` compares releases with it. */
export declare const VERSION: string;
/** Where a failure block's second `docs:` line points: this repository's public docs. */
export declare const DEFAULT_DOCS_BASE = "https://github.com/sibylline-labs/eris/blob/main";
/** True inside a binary built by `build()` (src/build.ts). */
export declare const isCompiled: boolean;
/**
 * Who a distribution is: what `build()` bakes into its binary (src/build.ts) and
 * what its entry hands `runProgram({ identity })` for a run from source. Each
 * field left out is this repository's.
 */
export interface DistributionIdentity {
    /** `owner/name` the distribution's own releases are published to: `eris --version` names it and `eris update` reads it. */
    readonly releaseRepo?: string;
    /** One printable line `eris --version` prints after the version line: the core a distribution was built on, say. */
    readonly versionExtra?: string;
    /** An https URL (no query, fragment or space) a failure block's second `docs:` line appends the doc path to. */
    readonly docsBase?: string;
}
/** A `DistributionIdentity` checked and filled in. */
export interface Identity {
    readonly releaseRepo: string;
    readonly versionExtra: string | null;
    readonly docsBase: string;
}
/** `id` checked and filled in with this repository's defaults; the one rule `build()` and `runProgram` both apply. */
export declare function resolveIdentity(id?: DistributionIdentity): Identity;
/**
 * A distribution's identity, for a run from source (`runProgram({ identity })`,
 * src/main.ts): what `identity()` answers with in place of this repository's.
 * Checked as `build()` checks it, so a source run never reports what its binary
 * could not; a compiled binary checks it too, then keeps its baked identity.
 */
export declare function adoptSourceIdentity(id: DistributionIdentity): void;
/** This process's identity: a binary's baked one, else the one its entry adopted, else this repository's. */
export declare function identity(): Identity;
/** Where this build's own releases are published (`identity().releaseRepo`): what `eris update` reads. */
export declare function releaseRepo(): string;
/** The file whose presence marks a home as completely written. */
export declare const HOME_MARKER = ".eris-home-complete";
/** The checkout this source file sits in. Meaningless inside a binary. */
export declare function checkoutRoot(): string;
/** `${ERIS_CACHE_DIR:-${XDG_CACHE_HOME:-~/.cache}/eris}` — the parent of every build's home. */
export declare function cacheBase(env: Env): string;
/** Complete homes kept in the cache base, the active build's included. */
export declare const KEEP_HOMES = 5;
/** A home used within this long is never evicted: a peer may be writing or running from it. */
export declare const EVICT_GRACE_MS: number;
export interface EvictionOptions {
    readonly keep?: number;
    readonly graceMs?: number;
}
/**
 * `<base>/<buildId>/`, holding `assets` (relative path → text) and the marker.
 * Returns the home. Writes nothing but the marker's mtime when the marker is already there.
 * Marks the home used, and after writing a new one evicts the cache's old homes (`evictHomes`).
 */
export declare function materializeHome(base: string, buildId: string, assets: Readonly<Record<string, string>>, eviction?: EvictionOptions): string;
/**
 * A distribution's own root, for a run from source (`runProgram({ installRoot })`,
 * src/main.ts): `installRoot()` answers with it in place of `checkoutRoot()`.
 * A compiled binary ignores it, because its asset home is its root.
 */
export declare function adoptSourceRoot(dir: string): void;
/** The binary's asset home could not be written: the cache base is read-only, full, or not a directory. */
export declare class HomeUnwritableError extends Error {
    /** The cache base, `${ERIS_CACHE_DIR:-${XDG_CACHE_HOME:-~/.cache}/eris}`. */
    readonly base: string;
    /** Where the home would have been: `<base>/<build id>`. */
    readonly home: string;
    readonly reason: string;
    constructor(
    /** The cache base, `${ERIS_CACHE_DIR:-${XDG_CACHE_HOME:-~/.cache}/eris}`. */
    base: string, 
    /** Where the home would have been: `<base>/<build id>`. */
    home: string, reason: string);
}
/**
 * The install root for this process, materializing a binary's home on first
 * call. Throws `HomeUnwritableError` when the home cannot be written.
 */
export declare function resolveInstallRoot(env: Env): Promise<string>;
/**
 * Carry on without a written home: `installRoot()` answers with the path the
 * home would have had, so a block rendered afterwards still names one. For a
 * command line that reads nothing from it, after `resolveInstallRoot` threw.
 */
export declare function adoptUnwrittenHome(home: string): void;
/** Whether the install root was adopted without its files being written (`eris-cache-unwritable`). */
export declare function installRootIsUnwritten(): boolean;
/** The install root without materializing: a binary's must already be resolved by `main`. */
export declare function installRoot(): string;
/**
 * The first of `roots` that holds the repo-relative doc `rel` (an `#anchor` is
 * ignored) as a file. `build()` takes each doc the source names from its doc
 * roots by this rule, and `docsRoot` names a run from source's by it, so a
 * binary and the source run point at the same copy.
 */
export declare function firstDocRoot(roots: readonly string[], rel: string): string | undefined;
/**
 * The root a failure block's local `docs:` line names `rel` under, given the
 * `home` it was handed. When `home` is the install root of a run from source, that
 * is the install root, then this package's root, as `build()` falls back for the
 * binary: a distribution carries only the docs it owns, and a line naming a core
 * doc under its root would name a file that is not there. A compiled binary's home
 * already holds every doc its source names; an `ERIS_DIR` or any other `home` is
 * the caller's say, and a doc that neither root holds keeps `home`.
 */
export declare function docsRoot(home: string, rel: string): string;
export {};
