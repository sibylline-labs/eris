/**
 * replace.ts — put a new binary where the running one is, and take it back if
 * the new one does not run.
 *
 * Every file it makes sits in the target's own directory, never a system temp
 * dir: a rename is only atomic inside one filesystem, and a binary that is
 * about to be executed should not be staged in a directory anyone can write.
 *
 *   1. `stage`: the download streams into `.eris-update-<pid>-<random>` beside the
 *      target, with the target's mode, and is removed if anything fails.
 *   2. `replace`: hard-links the target to `<target>.old` (a copy where the
 *      filesystem has no links), then renames the staged file over the target.
 *      The rename is atomic, so the target path names a whole binary at every
 *      moment, and replacing the file a process is running from is safe on
 *      macOS and Linux (the running image keeps its inode).
 *   3. The caller runs the new binary (`smoke`). If it fails, `<target>.old` is
 *      renamed back; if it passes, `.old` is removed.
 *
 * An interrupt (Ctrl-C, a TERM, a hangup) in step 1 removes the partial file, and
 * in steps 2-3 puts the old binary back (`onInterrupt`), so a killed update never
 * leaves a stray file or a binary nobody has run.
 */
export declare const oldPath: (target: string) => string;
/**
 * Run `cleanup` if this process is interrupted, then die by that signal as it
 * would have without us. Returns the function that stands the guard down.
 */
export declare function onInterrupt(cleanup: () => void): () => void;
/** Refuse now, before any download, when the target's directory cannot be written. */
export declare function checkWritable(target: string): void;
/** The staged file's path, once `fill` has written all of it through `write`. */
export declare function stage(target: string, fill: (write: (chunk: Uint8Array) => void) => Promise<void>): Promise<string>;
/** Remove a staged file that will not be used. */
export declare function discard(path: string): void;
/** Keep the running binary as `<target>.old`, and rename `staged` over `target`. */
export declare function replace(target: string, staged: string): void;
/** Remove `<target>.old` once the new binary has answered. */
export declare function forgetOld(target: string): void;
/** Put `<target>.old` back. Returns the reason it could not, else null. */
export declare function restore(target: string): string | null;
