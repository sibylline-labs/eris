/**
 * workbench-sessions.ts — the local registry of Linear Workbench sessions (`~/.eris/workbench/sessions/`),
 * and what `eris acp` and `eris loop` read from it and from the worker and the loop claim ledger.
 *
 * `eris acp` writes a record when a Workbench session opens and removes it when the session closes;
 * `eris loop` reads them, so status lists them, open attaches Rex to their checkout and reap keeps
 * their worktree.
 *
 * Invariants:
 *  - a record is written whole (temp file + rename), owner-only (dir 0700, file 0600); one that does
 *    not decode reads as absent;
 *  - a record idle for `SESSION_IDLE_MS` is expired: reads skip it and `pruneWorkbenchSessions`
 *    removes it, so an archive the worker never reports still ends;
 *  - nothing here spawns a process: a caller passes `exec`, which runs an argv under its own deadline
 *    and returns null when it did not finish;
 *  - the claim ledger is read, never written, and only its primary directory (`~/.eris/loop/claims`).
 */

import { createHash, randomBytes } from "node:crypto";
import { chmodSync, closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, writeSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { type EnvLike, readEnv } from "./env";

/** How long a session may sit untouched before its record expires. */
export const SESSION_IDLE_MS = 7 * 24 * 60 * 60 * 1000;

export const WORKER_BIN = "linear-local-coding-worker";

export interface WorkbenchSession {
  /** The ACP session id the runtime gave the session. */
  readonly session_id: string;
  /** The agent's role: `loop`, `tpm` or `review`. */
  readonly role: string;
  /** The issue the session works, once its first prompt names one. */
  readonly issue: string | null;
  /** The directory the session opened in. */
  readonly cwd: string;
  /** The coding agent running the session. */
  readonly runtime: string;
  readonly created_at: string;
  readonly updated_at: string;
}

const rec = (v: unknown): Record<string, unknown> | null => (v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const str = (o: Record<string, unknown>, k: string): string | null => (typeof o[k] === "string" ? (o[k] as string) : null);

/** A record read from disk as a session, or null when any field is missing or mistyped. */
function decodeSession(raw: unknown): WorkbenchSession | null {
  const o = rec(raw);
  if (o === null) return null;
  const [session_id, role, cwd, runtime, created_at, updated_at] = ["session_id", "role", "cwd", "runtime", "created_at", "updated_at"].map((k) => str(o, k));
  const issue = o.issue === null ? null : str(o, "issue");
  if (session_id === null || role === null || cwd === null || runtime === null || created_at === null || updated_at === null || (issue === null && o.issue !== null)) return null;
  return { session_id, role, issue, cwd, runtime, created_at, updated_at };
}

export const sessionsDir = (home: string): string => join(home, ".eris", "workbench", "sessions");

const SAFE_ID = /^[A-Za-z0-9_-]{1,128}$/;
const fileOf = (dir: string, id: string): string => join(dir, `${SAFE_ID.test(id) ? id : createHash("sha256").update(id).digest("hex").slice(0, 32)}.json`);

const isoOf = (ms: number): string => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "+00:00");
const msOf = (iso: string): number => {
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? 0 : ms;
};

/** Write `rec` whole and owner-only; a directory that cannot be written is silent: the registry is advisory. */
export function writeWorkbenchSession(home: string, rec: WorkbenchSession): boolean {
  const dir = sessionsDir(home);
  const tmp = join(dir, `.session-${randomBytes(6).toString("hex")}.json`);
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    chmodSync(dir, 0o700);
    const fd = openSync(tmp, "wx", 0o600);
    try {
      writeSync(fd, JSON.stringify(rec));
    } finally {
      closeSync(fd);
    }
    renameSync(tmp, fileOf(dir, rec.session_id));
    return true;
  } catch {
    rmSync(tmp, { force: true });
    return false;
  }
}

/** Every record on disk, expired ones included. */
function readAll(home: string): ReadonlyArray<WorkbenchSession> {
  const dir = sessionsDir(home);
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  return names
    .filter((n) => n.endsWith(".json") && !n.startsWith("."))
    .flatMap((n) => {
      try {
        const d = decodeSession(JSON.parse(readFileSync(join(dir, n), "utf8")));
        return d === null ? [] : [d];
      } catch {
        return [];
      }
    });
}

/** The sessions not yet expired at `nowMs`, newest first. */
export function readWorkbenchSessions(home: string, nowMs: number): ReadonlyArray<WorkbenchSession> {
  return readAll(home)
    .filter((s) => nowMs - msOf(s.updated_at) < SESSION_IDLE_MS)
    .sort((a, b) => msOf(b.updated_at) - msOf(a.updated_at) || (a.session_id < b.session_id ? 1 : -1));
}

/** Remove every expired record; how many went. */
export function pruneWorkbenchSessions(home: string, nowMs: number): number {
  const dir = sessionsDir(home);
  const expired = readAll(home).filter((s) => nowMs - msOf(s.updated_at) >= SESSION_IDLE_MS);
  for (const s of expired) rmSync(fileOf(dir, s.session_id), { force: true });
  return expired.length;
}

/** Remove one session's record. */
export function removeWorkbenchSession(home: string, sessionId: string): void {
  rmSync(fileOf(sessionsDir(home), sessionId), { force: true });
}

/** Remove every record whose role is in `roles` (all roles when none is named); how many went. */
export function clearWorkbenchSessions(home: string, roles?: ReadonlyArray<string>): number {
  const dir = sessionsDir(home);
  const gone = readAll(home).filter((s) => roles === undefined || roles.includes(s.role));
  for (const s of gone) rmSync(fileOf(dir, s.session_id), { force: true });
  return gone.length;
}

/** Record that a session opened (or was loaded again): its first time keeps `created_at`, its issue survives. */
export function openWorkbenchSession(home: string, input: { sessionId: string; role: string; cwd: string; runtime: string; nowMs: number }): void {
  const prior = readAll(home).find((s) => s.session_id === input.sessionId);
  writeWorkbenchSession(home, {
    session_id: input.sessionId,
    role: input.role,
    issue: prior?.issue ?? null,
    cwd: input.cwd,
    runtime: input.runtime,
    created_at: prior?.created_at ?? isoOf(input.nowMs),
    updated_at: isoOf(input.nowMs),
  });
}

/** Refresh a session's `updated_at`, and set its issue when it names one; false when it has no record. */
export function touchWorkbenchSession(home: string, sessionId: string, nowMs: number, issue?: string): boolean {
  const prior = readAll(home).find((s) => s.session_id === sessionId);
  if (prior === undefined) return false;
  return writeWorkbenchSession(home, { ...prior, issue: prior.issue ?? issue ?? null, updated_at: isoOf(nowMs) });
}

/** The sessions `ref` names: a session id (or an id prefix of 8 or more characters), or an issue key in any case. */
export function matchWorkbenchSessions(sessions: ReadonlyArray<WorkbenchSession>, ref: string): ReadonlyArray<WorkbenchSession> {
  const r = ref.trim();
  if (r === "") return [];
  return sessions.filter((s) => s.session_id === r || (r.length >= 8 && s.session_id.startsWith(r)) || (s.issue !== null && s.issue.toLowerCase() === r.toLowerCase()));
}

// ----------------------------------------------------------------------------------- the worker

/** The worker's CLI on this machine, or null: PATH first, then where the desktop app installs it. */
export function findWorker(env: EnvLike): string | null {
  const home = readEnv(env, "HOME") ?? homedir();
  const onPath = Bun.which(WORKER_BIN, { PATH: readEnv(env, "PATH") ?? "" });
  if (onPath !== null) return onPath;
  const app = join("Linear Coding Worker.app", "Contents", "MacOS", WORKER_BIN);
  return [join(home, "Applications", app), join("/Applications", app)].find((p) => existsSync(p)) ?? null;
}

/** Runs an argv under the caller's deadline; null when it did not finish. */
export type Exec = (argv: readonly string[]) => Promise<{ readonly code: number; readonly stdout: string } | null>;

/**
 * The checkout `linear-local-coding-worker sessions checkout <id>` names for a session, or null when the
 * worker is absent, did not answer, does not know the session, or named a path that is not absolute.
 */
export async function workerCheckout(exec: Exec, bin: string, sessionId: string): Promise<string | null> {
  const r = await exec([bin, "sessions", "checkout", sessionId]);
  if (r === null || r.code !== 0) return null;
  for (const line of r.stdout.split("\n")) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      continue;
    }
    const o = rec(parsed);
    if (o === null || typeof o.found !== "boolean") continue;
    const path = o.found ? (str(o, "path") ?? str(o, "checkoutPath")) : null;
    return path !== null && path.startsWith("/") ? path : null;
  }
  return null;
}

// ------------------------------------------------------------------------- the loop claim ledger

export interface RexCoordsRecord {
  readonly server: string;
  readonly session_id: string;
  readonly window_id: string;
  readonly block_id: string;
}
export interface HeldLoopClaim {
  readonly issue: string;
  readonly claim_id: string;
  readonly loop: string;
  readonly session_id: string | null;
  readonly claimed_at: string;
  readonly rex?: RexCoordsRecord;
}

/** The claim this machine's loop ledger holds for `issue`, or null. */
export function heldLoopClaim(home: string, issue: string): HeldLoopClaim | null {
  try {
    const o = rec(JSON.parse(readFileSync(join(home, ".eris", "loop", "claims", `${issue}.json`), "utf8")));
    if (o === null) return null;
    const [i, claim_id, loop, claimed_at] = ["issue", "claim_id", "loop", "claimed_at"].map((k) => str(o, k));
    const session_id = o.session_id === null ? null : str(o, "session_id");
    if (i === null || claim_id === null || loop === null || claimed_at === null || (session_id === null && o.session_id !== null)) return null;
    const r = rec(o.rex);
    const coords = r === null ? null : (["server", "session_id", "window_id", "block_id"] as const).map((k) => str(r, k));
    const rex = coords !== null && coords.every((c) => c !== null) ? { server: coords[0]!, session_id: coords[1]!, window_id: coords[2]!, block_id: coords[3]! } : undefined;
    return { issue: i, claim_id, loop, session_id, claimed_at, ...(rex !== undefined ? { rex } : {}) };
  } catch {
    return null;
  }
}

/**
 * Whether a Rex block still runs: `gone` when Rex says there is no such block or the program has exited,
 * `unknown` when Rex did not answer, else `live`.
 */
export async function rexBlockAlive(exec: Exec, bin: string, rex: RexCoordsRecord): Promise<"live" | "gone" | "unknown"> {
  const r = await exec([bin, "-S", rex.server, "--autostart=false", "block", "call", "-s", rex.session_id, "-b", rex.block_id, "process"]);
  if (r === null) return "unknown";
  if (r.code !== 0) return /not found/i.test(r.stdout) ? "gone" : "unknown";
  try {
    const last = (JSON.parse(r.stdout) as { last_exit?: unknown }).last_exit;
    return last !== undefined && last !== null ? "gone" : "live";
  } catch {
    return "unknown";
  }
}

export const CLAIM_ACTIVE_SLUG = "loop-claim-active";

/** The text a Workbench loop is refused with while a loop holds its issue. */
export const claimActiveText = (c: HeldLoopClaim): string =>
  `${CLAIM_ACTIVE_SLUG}: ${c.issue} is held by a loop on this machine (claim ${c.claim_id.slice(0, 8)}, session ${c.session_id ?? "not yet bound"}, since ${c.claimed_at}). ` +
  `Attach to it with 'eris loop open ${c.issue}', or take over: 'eris loop stop ${c.issue}' (a finished loop's claim is freed by 'eris loop reap'), then send this again.`;
