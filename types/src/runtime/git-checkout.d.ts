/**
 * Whether `dir` is the root of a git checkout, by structure rather than by the
 * mere presence of a `.git` entry: a `.git` directory holding a `HEAD` file, or
 * a `.git` file whose first line starts `gitdir:` (a worktree or submodule
 * pointer). A stray empty or bogus `.git` is not a checkout, so an upward walk
 * for a manifest never stops on one.
 *
 * Only ENOENT and ENOTDIR mean "no marker here". Any other error (EACCES, EIO,
 * ELOOP, ...) leaves it unknown whether `dir` is a checkout root, and a walk that
 * crossed it could take an enclosing repo's manifest as this one's, so the
 * probe reports it as `unknown` for the caller to refuse.
 */
export type GitCheckoutProbe = {
    readonly kind: "root";
} | {
    readonly kind: "not-root";
} | {
    readonly kind: "unknown";
    readonly path: string;
    readonly code: string;
};
export declare function probeGitCheckoutRoot(dir: string): GitCheckoutProbe;
