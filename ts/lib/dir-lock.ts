/**
 * dir-lock.ts — the one advisory lock under `.clones.lock` (the clone map) and
 * `.harness-links.lock` (the harness ledger and install store).
 *
 * `flock(1)` does not exist on macOS, so the lock is a directory, and the holder
 * is NAMED INSIDE it: `<lock>/owner-<nonce>`, one entry, written into a staging
 * directory first and installed with a single `rename` onto the lock path. A
 * rename onto an absent or EMPTY directory succeeds, onto a non-empty one fails
 * (ENOTEMPTY; EEXIST on some platforms), so exactly one writer holds the lock
 * and it is never visible half-made.
 *
 * Breaking a stale lock is `unlink(<lock>/owner-<observed nonce>)`. The entry's
 * name is the identity of the lock that was observed stale, nonces are never
 * reused, and nothing rewrites an entry, so the unlink can only remove that very
 * holder: if the lock was released, or broken and re-taken, the name is gone and
 * the unlink fails (ENOENT) having removed nothing. That is what a time-based
 * break needs and `rmdir(<lock>)` after a `stat` cannot give: a break that is
 * unable to remove a lock it did not observe stale, with no second lock to guard
 * the break and no recursion about who breaks that one. The emptied directory is
 * a free lock (the next writer renames over it) and is tidied best-effort.
 *
 * Release is the same unlink of the holder's own entry, so a holder that was
 * broken as stale cannot release its successor's lock.
 *
 * What is left is the race every time-based break has: a holder alive but slower
 * than STALE_MS is broken under its feet. Staleness is the entry's mtime, so a
 * test ages a lock with `utimes`.
 *
 * A directory with no holder entry is a free lock: it is what a writer killed
 * between its unlink and its tidy leaves. The older protocol held a lock as
 * exactly that (an empty `mkdir`), so a writer on it is not protected from a
 * writer on this one.
 *
 * A writer killed between staging and rename leaves `<lock>.<nonce>.stage`,
 * which the next acquire removes once it is older than STALE_MS.
 */

import { randomBytes } from "node:crypto";
import { mkdirSync, readdirSync, renameSync, rmdirSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";

/** A lock whose holder entry is older than this belongs to a killed writer (Bash: `find -mmin +1`). */
const STALE_MS = 60_000;
const OWNER = "owner-";

export interface DirLockOptions {
  /** Attempts before giving up (Bash: 50). */
  attempts?: number;
  /** Delay between attempts in ms (Bash: 100). */
  delayMs?: number;
  /** Tests only: awaited between observing a stale holder and breaking it, the
   *  window in which another writer can break that lock and take a fresh one. */
  beforeBreak?: () => Promise<void>;
}

/** A held lock: pass it back to `releaseDirLock`. */
export interface DirLock {
  readonly path: string;
  readonly nonce: string;
}

const ownerEntry = (nonce: string): string => `${OWNER}${nonce}`;

/** Install a staged one-entry directory at <path>; false when the lock is held. */
function tryTake(path: string, nonce: string): boolean {
  const stage = `${path}.${nonce}.stage`;
  mkdirSync(stage);
  try {
    writeFileSync(join(stage, ownerEntry(nonce)), `${process.pid}\n`, { flag: "wx" });
    renameSync(stage, path);
    return true;
  } catch (err) {
    try {
      unlinkSync(join(stage, ownerEntry(nonce)));
    } catch {
      // never written
    }
    try {
      rmdirSync(stage);
    } catch {
      // never made
    }
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOTEMPTY" || code === "EEXIST" || code === "ENOTDIR") return false; // ENOTDIR: a file sits at the lock path
    throw err;
  }
}

/** Remove `<path>.<nonce>.stage` directories older than STALE_MS: staging is a few synchronous calls, so an old one belongs to a killed writer. */
function sweepStages(path: string): void {
  const dir = dirname(path);
  const prefix = `${basename(path)}.`;
  try {
    for (const name of readdirSync(dir)) {
      if (!name.startsWith(prefix) || !name.endsWith(".stage")) continue;
      const stage = join(dir, name);
      try {
        if (Date.now() - statSync(stage).mtimeMs <= STALE_MS) continue;
        for (const entry of readdirSync(stage)) unlinkSync(join(stage, entry));
        rmdirSync(stage);
      } catch {
        // removed by another writer, or not ours to remove
      }
    }
  } catch {
    // the parent is unreadable: the take below says so
  }
}

/** The holder entry of the lock at <path> when it is older than STALE_MS; null otherwise (free, live or gone). */
function staleHolder(path: string): string | null {
  try {
    const entry = readdirSync(path).find((n) => n.startsWith(OWNER));
    if (entry === undefined) return null;
    return Date.now() - statSync(join(path, entry)).mtimeMs > STALE_MS ? entry : null;
  } catch {
    return null;
  }
}

/** Remove the holder entry observed stale; true when this call removed it. */
function breakHolder(path: string, entry: string): boolean {
  try {
    unlinkSync(join(path, entry));
  } catch {
    return false; // released, or broken and re-taken, since it was observed
  }
  tidy(path);
  return true;
}

/** Remove the lock directory when it is empty; a lock someone has taken since is not empty and stays. */
function tidy(path: string): void {
  try {
    rmdirSync(path);
  } catch {
    // taken again, or already gone
  }
}

/**
 * Take the lock at <path> (its parent directory must exist). One stale lock is
 * broken per call; a live lock is only ever waited on. Resolves null when the
 * attempts run out. Throws on a failure that is not "held" (a missing parent,
 * permissions), because waiting does not cure it.
 */
export async function acquireDirLock(path: string, o: DirLockOptions = {}): Promise<DirLock | null> {
  const nonce = randomBytes(8).toString("hex");
  sweepStages(path);
  let broke = false;
  for (let i = 0; i < (o.attempts ?? 50); i++) {
    if (tryTake(path, nonce)) return { path, nonce };
    if (!broke) {
      const entry = staleHolder(path);
      if (entry !== null) {
        await o.beforeBreak?.();
        if (breakHolder(path, entry)) {
          broke = true;
          continue;
        }
      }
    }
    await new Promise((r) => setTimeout(r, o.delayMs ?? 100));
  }
  return null;
}

/** Release a lock this writer took. Never throws; a lock that was broken as stale while held is left to its successor. */
export function releaseDirLock(lock: DirLock): void {
  try {
    unlinkSync(join(lock.path, ownerEntry(lock.nonce)));
  } catch {
    return;
  }
  tidy(lock.path);
}
