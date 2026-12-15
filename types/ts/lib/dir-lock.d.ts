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
/**
 * Take the lock at <path> (its parent directory must exist). One stale lock is
 * broken per call; a live lock is only ever waited on. Resolves null when the
 * attempts run out. Throws on a failure that is not "held" (a missing parent,
 * permissions), because waiting does not cure it.
 */
export declare function acquireDirLock(path: string, o?: DirLockOptions): Promise<DirLock | null>;
/** Release a lock this writer took. Never throws; a lock that was broken as stale while held is left to its successor. */
export declare function releaseDirLock(lock: DirLock): void;
