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

import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { type EnvLike, readEnv } from "../runtime/env";
import { identity, VERSION } from "../runtime/home";
import { RELEASE_UPDATE_ROW } from "./commands/update/opt-in";
import { compareVersions } from "./commands/update/semver";
import type { Row } from "./registry";

/** A lookup's answer is good for this long. */
export const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
/** A lookup that failed is not repeated for this long. */
export const FAILURE_TTL_MS = 60 * 60 * 1000;
/** The deadline of the lookup an interactive run waits for after its verb. */
export const NOTICE_TIMEOUT_MS = 1500;
/** The deadline of the lookup `eris doctor` waits for. */
export const DOCTOR_TIMEOUT_MS = 5000;

const NPM_PACKAGE = "@sibylline-labs/eris";
const NPM_UPDATE_COMMAND = `bun add -g ${NPM_PACKAGE}@latest`;
const RELEASE_UPDATE_COMMAND = "eris update";
const REPLY_MAX_BYTES = 256 * 1024;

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

interface CacheFile {
  readonly source: UpdateSource;
  readonly subject: string;
  readonly latest: string | null;
  readonly checkedAt: string;
  readonly failedAt: string | null;
  readonly error: string | null;
}

/** Which release feed this build reads: the GitHub releases when its `update` verb replaces the binary in place, else npm. */
export function updateTarget(registry: Readonly<Record<string, Row>>): UpdateTarget {
  if (registry.update === RELEASE_UPDATE_ROW) return { source: "github", subject: identity().releaseRepo, command: RELEASE_UPDATE_COMMAND };
  return { source: "npm", subject: NPM_PACKAGE, command: NPM_UPDATE_COMMAND };
}

/** Why `current` is never compared with a release, or null when it is. */
export function skipReason(current: string, env: EnvLike): Skipped | null {
  if ((readEnv(env, "ERIS_NO_UPDATE_CHECK") ?? "") !== "") return "opted-out";
  if ((readEnv(env, "CI") ?? "") !== "") return "ci";
  if (current === "dev") return "dev-build";
  if (current.includes("-local.") || compareVersions(current, current) === null) return "local-build";
  return null;
}

export function cachePath(env: EnvLike): string {
  return join(readEnv(env, "HOME") || homedir(), ".eris", "update-check.json");
}

/** A release tag as `vX.Y.Z[-pre]`, or null for anything else: a cache or a reply is never trusted to reach a terminal. */
export function normalizeVersion(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const tag = raw.startsWith("v") ? raw : `v${raw}`;
  return compareVersions(tag, tag) === null ? null : tag;
}

function readCache(path: string, target: UpdateTarget): CacheFile | null {
  try {
    const raw: unknown = JSON.parse(readFileSync(path, "utf8"));
    if (typeof raw !== "object" || raw === null) return null;
    const o = raw as Record<string, unknown>;
    if (o.source !== target.source || o.subject !== target.subject || typeof o.checkedAt !== "string" || Number.isNaN(Date.parse(o.checkedAt))) return null;
    const failedAt = typeof o.failedAt === "string" && !Number.isNaN(Date.parse(o.failedAt)) ? o.failedAt : null;
    return {
      source: target.source,
      subject: target.subject,
      latest: normalizeVersion(o.latest),
      checkedAt: o.checkedAt,
      failedAt,
      error: typeof o.error === "string" ? o.error.slice(0, 200) : null,
    };
  } catch {
    return null;
  }
}

function writeCache(path: string, cache: CacheFile): void {
  try {
    mkdirSync(dirname(path), { recursive: true });
    // Beside the file, never a world-writable temp dir; a rename keeps a reader from seeing half a file.
    const staged = `${path}.${process.pid}`;
    writeFileSync(staged, `${JSON.stringify(cache)}\n`);
    renameSync(staged, path);
  } catch {
    // An unwritable home only means the next run looks again.
  }
}

/** `{ checkedAt }` older than `ttlMs` at `now`. */
const stale = (iso: string, ttlMs: number, now: Date): boolean => now.getTime() - Date.parse(iso) >= ttlMs;

export interface LookupDeps {
  readonly fetch?: typeof globalThis.fetch;
  readonly now?: () => Date;
}

/** The newest release of `target`, or why it could not be learned. */
export async function lookupLatest(
  target: UpdateTarget,
  env: EnvLike,
  timeoutMs: number,
  deps: LookupDeps = {},
): Promise<{ readonly latest: string } | { readonly error: string }> {
  const { httpAnswer, jsonOf } = await import("./gateway");
  const token = readEnv(env, "GH_TOKEN") || readEnv(env, "GITHUB_TOKEN");
  const url =
    target.source === "npm"
      ? `https://registry.npmjs.org/${target.subject.replace("/", "%2F")}/latest`
      : `https://api.github.com/repos/${target.subject}/releases/latest`;
  const headers: Record<string, string> = { accept: target.source === "npm" ? "application/json" : "application/vnd.github+json", "user-agent": "eris-update-check" };
  if (target.source === "github" && token) headers.authorization = `Bearer ${token}`;
  const got = await httpAnswer({ method: "GET", url, headers, timeoutMs, maxBytes: REPLY_MAX_BYTES, fetch: deps.fetch });
  if (got.kind === "timeout") return { error: `no answer within ${timeoutMs}ms` };
  if (got.kind === "unreachable") return { error: "unreachable" };
  if (got.status !== 200) return { error: `HTTP ${got.status}` };
  const body = jsonOf(got.text);
  const field = target.source === "npm" ? "version" : "tag_name";
  const latest = normalizeVersion(typeof body === "object" && body !== null ? (body as Record<string, unknown>)[field] : undefined);
  return latest === null ? { error: "the reply names no release" } : { latest };
}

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
export async function checkForUpdate(opts: CheckOptions): Promise<UpdateStatus> {
  const { target, env } = opts;
  const current = opts.current ?? VERSION;
  const now = (opts.deps?.now ?? (() => new Date()))();
  const base = { current, command: target.command, source: target.source };
  const skipped = skipReason(current, env);
  if (skipped !== null) return { ...base, latest: null, available: false, checkedAt: null, skipped, error: null };

  const path = cachePath(env);
  let cache = readCache(path, target);
  const due = cache === null || opts.force === true || stale(cache.failedAt ?? cache.checkedAt, cache.failedAt !== null ? FAILURE_TTL_MS : CACHE_TTL_MS, now);
  if (opts.lookup && due) {
    const found = await lookupLatest(target, env, opts.timeoutMs, opts.deps);
    cache =
      "latest" in found
        ? { source: target.source, subject: target.subject, latest: found.latest, checkedAt: now.toISOString(), failedAt: null, error: null }
        : { source: target.source, subject: target.subject, latest: cache?.latest ?? null, checkedAt: cache?.checkedAt ?? now.toISOString(), failedAt: now.toISOString(), error: found.error };
    writeCache(path, cache);
  }
  const latest = cache?.latest ?? null;
  const available = latest !== null && compareVersions(current, latest) === -1;
  return { ...base, latest, available, checkedAt: cache?.checkedAt ?? null, skipped: null, error: cache?.error ?? null };
}

/** The one line an interactive run prints to stderr. */
export function noticeLine(s: UpdateStatus): string {
  return `eris ${s.current} -> ${s.latest}: a newer release is available. Update with: ${s.command}\n`;
}

/** Verbs that never carry a notice: the ones a shell start or an update itself runs, and the one that reports it in full. */
const QUIET_VERBS = new Set(["", "-h", "--help", "--version", "completion", "update", "doctor"]);

export interface NoticeContext {
  readonly verb: string;
  readonly format: "text" | "json";
  readonly rc: number;
  readonly env: EnvLike;
  readonly stderr: { write(chunk: string): unknown; readonly isTTY?: boolean };
  readonly registry: Readonly<Record<string, Row>>;
  /** True when argv asked for help: usage text is not the place for a notice. */
  readonly help: boolean;
  /** This build's version; `VERSION` when absent. A test names one. */
  readonly current?: string;
}

/** Print the update notice after a verb, when this run is one that should carry it. Never throws, never changes the exit code. */
export async function printUpdateNotice(c: NoticeContext, deps: LookupDeps = {}): Promise<void> {
  try {
    if (c.format !== "text" || c.rc !== 0 || c.help || QUIET_VERBS.has(c.verb) || c.stderr.isTTY !== true) return;
    const s = await checkForUpdate({ target: updateTarget(c.registry), env: c.env, lookup: true, timeoutMs: NOTICE_TIMEOUT_MS, deps, ...(c.current !== undefined ? { current: c.current } : {}) });
    if (s.available) c.stderr.write(noticeLine(s));
  } catch {
    // A notice is a courtesy; no failure of it reaches the command.
  }
}
