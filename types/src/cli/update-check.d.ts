/**
 * update-check.ts — the passive "a newer eris exists" check (docs/UPDATE.md).
 *
 * One answer, `UpdateStatus`, serves two surfaces: the one-line notice an
 * interactive run prints to stderr after its verb finishes, and the
 * `install.update-available` check in `eris doctor`.
 *
 * The latest release is looked up at most once per `CACHE_TTL_MS` and kept in
 * `~/.eris/update-check.json`, so a run inside the window reads one small file
 * and touches no network. An npm build asks the npm registry; a build whose
 * `update` verb is the in-place release verb (`RELEASE_UPDATE`) asks the GitHub
 * releases of `releaseRepo()`. A lookup runs after the verb has written its
 * output, under a short deadline, and a failure is remembered for
 * `FAILURE_TTL_MS`, so an offline machine pays the deadline once an hour, never
 * on every command.
 *
 * Nothing here runs for a source checkout or a local build (no release to compare
 * with), under `CI`, with `ERIS_NO_UPDATE_CHECK` set, or when stderr is not a
 * terminal. `--output json` never prints a notice.
 *
 * Everything past the cache read is imported or run only when a lookup is due,
 * so a command inside the window loads nothing extra.
 */
import { type EnvLike } from "../runtime/env";
import type { Row } from "./registry";
/** A lookup's answer is good for this long. */
export declare const CACHE_TTL_MS: number;
/** A lookup that failed is not repeated for this long. */
export declare const FAILURE_TTL_MS: number;
/** The deadline of the lookup an interactive run waits for after its verb. */
export declare const NOTICE_TIMEOUT_MS = 1500;
/** The deadline of the lookup `eris doctor` waits for. */
export declare const DOCTOR_TIMEOUT_MS = 5000;
export type UpdateSource = "npm" | "github";
export interface UpdateTarget {
    readonly source: UpdateSource;
    /** What the latest release is looked up under: the package name, or `owner/name`. */
    readonly subject: string;
    /** The command that updates this build. */
    readonly command: string;
}
/** Why no comparison was made: the build has no release to compare with, or the operator opted out. */
export type Skipped = "dev-build" | "local-build" | "opted-out" | "ci";
export interface UpdateStatus {
    readonly current: string;
    /** The newest release known, `vX.Y.Z`; null when none was learned. */
    readonly latest: string | null;
    readonly available: boolean;
    readonly command: string;
    readonly source: UpdateSource;
    /** When `latest` was looked up, ISO; null when never. */
    readonly checkedAt: string | null;
    readonly skipped: Skipped | null;
    /** Why the last lookup failed, when it did. */
    readonly error: string | null;
}
/** Which release feed this build reads: the GitHub releases when its `update` verb replaces the binary in place, else npm. */
export declare function updateTarget(registry: Readonly<Record<string, Row>>): UpdateTarget;
/** Why `current` is never compared with a release, or null when it is. */
export declare function skipReason(current: string, env: EnvLike): Skipped | null;
export declare function cachePath(env: EnvLike): string;
/** A release tag as `vX.Y.Z[-pre]`, or null for anything else: a cache or a reply is never trusted to reach a terminal. */
export declare function normalizeVersion(raw: unknown): string | null;
export interface LookupDeps {
    readonly fetch?: typeof globalThis.fetch;
    readonly now?: () => Date;
}
/** The newest release of `target`, or why it could not be learned. */
export declare function lookupLatest(target: UpdateTarget, env: EnvLike, timeoutMs: number, deps?: LookupDeps): Promise<{
    readonly latest: string;
} | {
    readonly error: string;
}>;
export interface CheckOptions {
    readonly target: UpdateTarget;
    readonly env: EnvLike;
    /** Look up when the cache is stale (or `force`); false answers from the cache alone. */
    readonly lookup: boolean;
    readonly timeoutMs: number;
    /** Look up even inside the cache window. */
    readonly force?: boolean;
    readonly current?: string;
    readonly deps?: LookupDeps;
}
/** The update status of this build, from the cache and, when due, one lookup. Never throws. */
export declare function checkForUpdate(opts: CheckOptions): Promise<UpdateStatus>;
/** The one line an interactive run prints to stderr. */
export declare function noticeLine(s: UpdateStatus): string;
export interface NoticeContext {
    readonly verb: string;
    readonly format: "text" | "json";
    readonly rc: number;
    readonly env: EnvLike;
    readonly stderr: {
        write(chunk: string): unknown;
        readonly isTTY?: boolean;
    };
    readonly registry: Readonly<Record<string, Row>>;
    /** True when argv asked for help: usage text is not the place for a notice. */
    readonly help: boolean;
    /** This build's version; `VERSION` when absent. A test names one. */
    readonly current?: string;
}
/** Print the update notice after a verb, when this run is one that should carry it. Never throws, never changes the exit code. */
export declare function printUpdateNotice(c: NoticeContext, deps?: LookupDeps): Promise<void>;
