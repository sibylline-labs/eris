/**
 * transcript.ts — read and sanitize conversation transcripts, local files, and git diffs
 * for `eris advisor`.
 *
 * Invariants:
 *  - Every outbound text piece passes through `redact` from `eris/outbound-scan` unless
 *    the caller explicitly passed `--no-redact`.
 *  - Every piece is bounded in character size so a single huge tool result or diff cannot
 *    blow the advisor model's context window or timeout budget.
 *  - Transcript discovery prefers an explicit `--transcript` path, then an explicit
 *    `--session` ID (or `CLAUDE_CODE_SESSION_ID`), matching `~/.claude/projects/<dir>/<id>.jsonl`
 *    deterministically without guessing across unrelated repos.
 *  - Transcript turns are returned split at `prefixSplitTurns` so repeated consultations
 *    on the same session preserve an identical prefix for Anthropic prompt caching.
 */
import { type GitCtx } from "../../src/cli/gateway";
export declare const MAX_TRANSCRIPT_CHARS = 80000;
export declare const MAX_TOOL_RESULT_CHARS = 3000;
export declare const MAX_FILE_CHARS = 24000;
export declare const MAX_DIFF_CHARS = 30000;
export interface TranscriptTurn {
    readonly role: "user" | "assistant";
    readonly text: string;
}
export interface RenderedTranscript {
    readonly path: string;
    readonly turnCount: number;
    readonly prefix: string | null;
    readonly recent: string;
    readonly redactedCount: number;
}
/** Parse a Claude Code JSONL transcript into ordered conversation turns. */
export declare function parseClaudeTranscript(rawJsonl: string): TranscriptTurn[];
/**
 * Load and format a Claude Code JSONL transcript, splitting at `prefixSplitTurns` (when > 0
 * and < turns.length) so the earlier prefix stays byte-stable for prompt caching.
 */
export declare function readTranscriptFile(path: string, opts: {
    readonly redactSecrets: boolean;
    readonly prefixSplitTurns?: number;
    readonly maxChars?: number;
}): RenderedTranscript;
/** Find a Claude Code transcript for an explicit session ID under `~/.claude/projects/`. */
export declare function findSessionTranscript(home: string, env: Readonly<Record<string, string | undefined>>, sessionId: string): string | null;
/** Read and bound attached local files, optionally redacting secrets. */
export declare function readAttachedFiles(paths: readonly string[], opts: {
    readonly redactSecrets: boolean;
}): {
    readonly files: ReadonlyArray<{
        readonly path: string;
        readonly content: string;
    }>;
    readonly redactedCount: number;
};
/** Read the current repository's `git diff` (staged + unstaged) bounded and redacted. */
export declare function readRepoDiff(g: GitCtx, cwd: string, opts: {
    readonly redactSecrets: boolean;
}): Promise<{
    readonly diff: string | null;
    readonly redactedCount: number;
}>;
/** Scrub a plain context string if redaction is enabled. */
export declare function scrubContext(text: string | null | undefined, redactSecrets: boolean): {
    readonly text: string | null;
    readonly redactedCount: number;
};
