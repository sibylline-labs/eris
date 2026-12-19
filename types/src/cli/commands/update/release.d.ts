/**
 * release.ts — `eris update [--check] [--to <tag>]` for a distribution that
 * publishes compiled binaries to GitHub releases: replace this binary with a
 * release of the repository it was built from (`releaseRepo()`, baked in by
 * `build()`), so a distribution's binary never takes another's for its own.
 * Core's own `update` only prints the npm commands (../update.ts); a
 * distribution opts into this verb with `RELEASE_UPDATE` (./opt-in.ts).
 *
 *   1. Refuse, before any request, what cannot be updated in place: a source
 *      checkout, a platform with no release binary, a bad `ERIS_UPDATE_API`, a
 *      directory that cannot be written.
 *   2. Ask the releases API for the latest release (or `--to`'s tag). A
 *      prerelease is installed only when named; `--to` may also go backwards.
 *   3. Read the release's `SHA256SUMS`, download this platform's `eris-<os>-<arch>`
 *      into a temp file beside the binary, hash it as it streams, and refuse a
 *      mismatch.
 *   4. Rename it over the binary (keeping `<binary>.old`), run it once
 *      (`--output json --version` must report the release's tag) and restore the
 *      old one if it does not. Success removes `.old`.
 *
 * Exit codes: 0 done or already current; 1 refused (a failure block). With
 * `--check`, 0 current, 10 an update is available, 1 could not tell. The record
 * under `--output json` is `{current, latest, update_available, updated}`.
 *
 * The network and the file work are in ./update/. Everything the verb learns
 * about its surroundings comes from an `UpdateHost`, so a test runs the real
 * thing against a loopback server and a stand-in binary.
 */
import type { VerbHandler } from "../../../main";
import { type Runner } from "../../../runtime/process";
export { allowedRedirect, parseApiBase } from "./github";
export { compareVersions } from "./semver";
export interface UpdateHost {
    /** Whether this is a binary `build()` compiled, as opposed to a source checkout. */
    readonly compiled: boolean;
    /** The running binary's path. */
    readonly execPath: string;
    readonly platform: string;
    readonly arch: string;
    /** This build's tag (`dev` when it has none). */
    readonly version: string;
    /** `owner/name` of the repository its releases are published to. */
    readonly releaseRepo: string;
    /** Runs the new binary. */
    readonly runner: Runner;
    /** How long the API may stay silent, in ms. */
    readonly apiTimeoutMs: number;
    /** How long a download may stay silent between two chunks, in ms. */
    readonly downloadTimeoutMs: number;
}
/** This process. */
export declare function defaultHost(): UpdateHost;
export interface UpdateRecord {
    current: string;
    latest: string;
    update_available: boolean;
    updated: boolean;
}
/** The verb on a given host. */
export declare function createUpdateHandler(host: UpdateHost): VerbHandler;
export declare const runReleaseUpdate: VerbHandler;
