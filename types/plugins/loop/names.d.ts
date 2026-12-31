/**
 * names.ts — `eris loop`'s operand caps, patterns and normalisers. Every operand is normalised before
 * any claim, request or spawn; a refusal is `loop-usage` (exit 2).
 *
 * Invariants:
 *  - a slug never holds `/`, `\` or `..` (checked before anything is stripped), so it is one safe path
 *    segment and one session-name word;
 *  - `sessionName` is the name `SESSION_RE` reads back, so stop, status and the live check find a
 *    loop by its issue;
 *  - `loopOf` also reads a build's legacy prefixes (`LoopDefaults.legacy`), passed by every caller, so a
 *    loop started under an older name is still found by its issue; nothing is ever named with one.
 */
/** The loop that manages a project's issues and lands their pull requests; it is idle between wakes. */
export declare const TPM_SLUG = "tpm";
/** A loop body's cap. The prompt is one argv word; macOS caps argv plus environ at 1 MiB. */
export declare const BODY_MAX_BYTES: number;
export declare const CONTEXT_MAX = 1024;
export declare const CALLER_MAX = 128;
export declare const SLUG_MAX = 64;
/** A hand-back's cap: what the tracker's comment route takes. */
export declare const HAND_BACK_MAX = 65536;
export declare const ISSUE_RE: RegExp;
export declare const CLAIM_ID_RE: RegExp;
/** A `claude --model` value: an alias or a full model name, never starting with `-` (claude would read a flag). */
export declare const MODEL_RE: RegExp;
/** A loop's session name, `eris-loop-<slug>-<issue>`: captures the slug and the issue. */
export declare const SESSION_RE: RegExp;
export declare const DEFAULT_RESUME_PROMPT = "Continue from where you left off in your worktree without repeating completed work.";
/** Collapse every whitespace run to one space and trim: one line. */
export declare const oneLine: (raw: string) => string;
export declare function normaliseSlug(raw: string): string;
export declare function normaliseIssue(raw: string): string;
export declare function normaliseContext(raw: string | undefined): string | undefined;
export declare function normaliseReportTo(raw: string | undefined): string | undefined;
export declare function normaliseCaller(raw: string | undefined): string | undefined;
/** `--caller-session`: the bus session id the hand-back wakes. */
export declare function normaliseCallerSession(raw: string | undefined): string | undefined;
/** `--model` is required: without it the session would inherit whatever model the machine's settings name. */
export declare function normaliseModel(raw: string | undefined): string;
export declare function normaliseResumePrompt(raw: string | undefined): string;
/** `--cwd`: an absolute, existing directory that is not `$HOME` (an untrusted workspace there fails the session). */
export declare function checkCwd(raw: string, home: string): string;
/** The main checkout a repo dir belongs to: a worktree's `.git` file names `<main>/.git/worktrees/<n>`; anything else is its own. */
export declare function mainCheckout(repo: string): string;
/**
 * The directory a loop session starts in: `repo.session_root` in `<repo>`'s manifest, else `repo`.
 * A relative value resolves against the repo's main checkout (so `..` names one dir from a worktree
 * too), `~/` against `home`. The root must exist, must be the main checkout or an ancestor of it, and
 * must sit below `home` (never `home` or above it): a repo's manifest cannot move a session out of its
 * own tree.
 */
export declare function sessionRoot(repo: string, home: string): string;
/** The loop's session name: `eris-loop-<slug>-<issue lower>`. */
export declare const sessionName: (slug: string, issue: string) => string;
/**
 * The slug and issue (upper-case) a session name carries, or null for a session that is not a loop's.
 * Reads `eris-loop-<slug>-<issue>` and `<prefix><slug>-<issue>` for each legacy prefix (`[]` for none).
 */
export declare function loopOf(name: string, legacyPrefixes: ReadonlyArray<string>): {
    readonly slug: string;
    readonly issue: string;
} | null;
