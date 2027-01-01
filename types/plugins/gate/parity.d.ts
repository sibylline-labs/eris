/**
 * parity.ts — `eris gate parity`: ephemeral migration-time differential runner.
 *
 * Feeds each record of a JSONL (or line-delimited) corpus to `--old` and `--new` commands via stdin
 * (or trailing argv operand under `--input-mode arg`), optionally normalizes both outputs through
 * `--normalize`, compares outputs deterministically (JSON structural diff when both parse as JSON,
 * line and delimiter/header diff otherwise), prints a concise summary (or JSON with `--output json`),
 * and optionally writes a ready-to-record markdown artifact to `--out`.
 *
 * Invariants:
 *  - Every subprocess runs through `Runner` (`src/runtime/process.ts`) with argv arrays only (never a
 *    shell), bearer-stripped env (`withoutBearers`), bounded concurrency (`runPool`), and a hard
 *    per-command deadline (`--timeout`, default 30 s).
 *  - Any non-ok `RunResult` (non-zero exit, timeout, signal, spawn error) fails closed as
 *    `gate-parity-runner-failed` (exit 3), so two broken commands never pass as 0 diffs.
 *  - A command that needs a shell (an operator, a redirect, an expansion, a glob) is refused as
 *    `gate-usage` before anything runs: as plain arguments it would run some other command.
 *  - An empty corpus fails closed as `gate-parity-corpus-invalid` (exit 3).
 *  - A side that prints nothing on every record fails closed as `gate-parity-empty-output` (exit 3)
 *    and writes no artifact: two silent commands match without showing anything.
 *  - `--out` is written before exiting 3 on an `identical`-mode mismatch (`gate-parity-diff`), so the
 *    caller can inspect the diff report without committing any permanent shadow test.
 */
import * as Effect from "effect/Effect";
import { ErisError } from "@sibylline-labs/hera/cli";
import { type Runner, type VerbHandler } from "../../src/cli/gateway";
import type { GateDeps } from "./gate";
import { type GateDefaults } from "./index";
import { PARITY_MODES } from "./shape";
export type ParityMode = (typeof PARITY_MODES)[number];
export type ParityInputMode = "stdin" | "arg";
export declare const DEFAULT_PARITY_TIMEOUT_S = 30;
export interface ParityDelta {
    readonly kind: "added" | "removed" | "changed" | "delimiter";
    readonly path: string;
    readonly oldValue?: string | undefined;
    readonly newValue?: string | undefined;
}
export interface ParityRecordResult {
    readonly index: number;
    readonly kind: "json" | "text";
    readonly matched: boolean;
    readonly deltas: readonly ParityDelta[];
    readonly delimiterChanges: readonly string[];
    readonly unified?: readonly string[] | undefined;
}
export interface ParityReport {
    readonly mode: ParityMode;
    readonly corpus: string;
    readonly oldCmd: string;
    readonly newCmd: string;
    readonly normalizeCmd?: string | undefined;
    readonly inputMode: ParityInputMode;
    readonly total: number;
    readonly matched: number;
    readonly diffs: number;
    readonly status: "pass" | "diff";
    /** Records on which both sides printed nothing: matched, but evidence of nothing beyond that. */
    readonly silent: number;
    readonly out?: string | undefined;
    readonly records: readonly ParityRecordResult[];
}
export interface ParityDeps extends GateDeps {
    readonly runner?: Runner | undefined;
}
export interface RunParityInput {
    readonly oldCmd: string;
    readonly newCmd: string;
    readonly corpusPath: string;
    readonly mode: ParityMode;
    readonly normalizeCmd?: string | undefined;
    readonly outPath?: string | undefined;
    readonly inputMode: ParityInputMode;
    readonly timeoutMs: number;
    readonly cwd: string;
    readonly env: Readonly<Record<string, string | undefined>>;
    readonly runner: Runner;
}
/**
 * Tokenize a command string into argv without invoking a shell: POSIX single/double quotes,
 * backslash escapes and line continuations. Refuses empty commands, unclosed quotes, trailing
 * escapes, and syntax only a shell would act on (`gate-usage`).
 */
export declare function splitCommand(raw: string, flag: string): {
    readonly ok: true;
    readonly argv: string[];
} | {
    readonly ok: false;
    readonly reason: string;
};
/** Parse a JSONL or line-delimited corpus into non-empty record strings. */
export declare function parseCorpus(text: string): string[];
/** Deterministic structural diff of two parsed JSON values (object keys compared sorted). */
export declare function diffJson(oldVal: unknown, newVal: unknown, path?: string): ParityDelta[];
/** Deterministic line and delimiter/header diff of two text outputs. */
export declare function diffText(oldText: string, newText: string): {
    readonly deltas: ParityDelta[];
    readonly delimiterChanges: string[];
    readonly unified: string[];
};
/** Compare two outputs: JSON structural diff when both parse as JSON, text/delimiter diff otherwise. */
export declare function compareOutputs(index: number, oldOut: string, newOut: string): ParityRecordResult;
/** Render a ready-to-record markdown artifact carrying `mode:`, `corpus:`, `diff:`, and (when 0 diffs) `waived: none`. */
export declare function renderParityMarkdown(report: ParityReport): string;
/** Execute `--old` vs `--new` across the corpus, returning the deterministic `ParityReport`. */
export declare const runParity: (input: RunParityInput) => Effect.Effect<ParityReport, ErisError, never>;
/** `eris gate parity`, with what the build supplies; `deps` is what a test substitutes. */
export declare function parityHandler(defaults?: GateDefaults, deps?: ParityDeps): VerbHandler;
