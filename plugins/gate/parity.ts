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

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, resolve } from "node:path";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import { ErisError, fn } from "@sibylline-labs/hera/cli";
import type { ContractFailure } from "eris/gates-contract";
import {
  fromOutcome,
  info,
  nodeRunner,
  ok,
  readArgs,
  renderFailureBlock,
  resolveConcurrency,
  runPool,
  sanitizeDisplay,
  warn,
  withoutBearers,
  type Runner,
  type RunResult,
  type VerbContext,
  type VerbHandler,
} from "../../src/cli/gateway";
import { GateFailure } from "./failure";
import type { GateDeps } from "./gate";
import { DEFAULT_GATE_SUBCOMMAND_ROWS, type GateDefaults } from "./index";
import { readFileFor } from "./record";
import { PARITY_MODES } from "./shape";

export type ParityMode = (typeof PARITY_MODES)[number];
export type ParityInputMode = "stdin" | "arg";

export const DEFAULT_PARITY_TIMEOUT_S = 30;
const MAX_LCS_CELLS = 1_000_000;
const MAX_LEAF_CHARS = 200;
const MAX_STDOUT_DELTAS_PER_RECORD = 10;
const MAX_STDOUT_RECORDS = 20;
const MAX_ARTIFACT_DELTAS_PER_RECORD = 50;
const MAX_ARTIFACT_RECORDS = 100;

/** Lines carrying markdown headers, collapsible markers, or comment boundaries that migrations commonly drop. */
const DELIMITER_LINE = /^\s*(?:\+{3,}|>{3,}|-{3,}|<\/?(?:details|summary)\b|#{1,6}\s|<!--)/i;

const ROW = "gate parity" as const;
const USAGE_LINE = `eris ${ROW} ${DEFAULT_GATE_SUBCOMMAND_ROWS[ROW].usage}`;

const PARITY_USAGE = `Usage: ${USAGE_LINE}

Run an ephemeral migration-time differential comparison between --old and --new
over every record in --corpus, print a deterministic diff summary, and optionally
write a ready-to-record markdown artifact to --out (no permanent shadow tests).

  --old          Command producing incumbent output for each record (required);
                 run without a shell, so wrap shell syntax in sh -c '<line>'
  --new          Command producing replacement output for each record (required)
  --corpus       Path to JSONL or line-delimited corpus file (required)
  --mode         identical (exit 3 on any diff) or redesign (exit 0 with diff
                 report for explicit decision-cited waivers) (required)
  --normalize    Optional command that normalizes each output via stdin before diff
  --out          Write a ready-to-record markdown parity artifact to this path
  --input-mode   How each record is fed to --old/--new: stdin (default) or arg
  --timeout      Per-command timeout in seconds (default ${DEFAULT_PARITY_TIMEOUT_S})

stdout: TSV summary ('parity\\t<pass|diff>\\tmode=...\\tcorpus=...\\tmatched=...\\tdiffs=...')
plus concise diff lines, or one JSON object with --output json.
`;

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

/** Run `eff` for the gate handler: its value, or its `ErisError` thrown as a `GateFailure`. */
async function runForGate<A>(eff: Effect.Effect<A, ErisError>): Promise<A> {
  const exit = await Effect.runPromiseExit(eff);
  if (Exit.isSuccess(exit)) return exit.value;
  const err = Cause.findErrorOption(exit.cause);
  if (err._tag !== "Some") throw Cause.squash(exit.cause);
  const e = err.value;
  throw new GateFailure({
    slug: String(e.slug),
    what: e.what,
    fix: e.fix ?? "",
    docs: e.docs ?? `docs/ERRORS.md#${String(e.slug)}`,
    exit: e.exitCode === 1 ? 1 : e.exitCode === 2 ? 2 : 3,
  });
}

function parityUsageError(what: string): ErisError {
  return ErisError.usage("gate-usage", { what, fix: `usage: ${USAGE_LINE}`, docs: "docs/ERRORS.md#gate-usage" });
}

/** What a shell acts on anywhere outside quotes (POSIX 2.2), beside `$`, and a newline between words. */
const SHELL_UNQUOTED: ReadonlySet<string> = new Set(["|", "&", ";", "<", ">", "(", ")", "`", "*", "?", "["]);
/** What a shell acts on at the start of a word: home expansion and a comment. */
const SHELL_WORD_START: ReadonlySet<string> = new Set(["~", "#"]);
/** What after a `$` makes it an expansion, inside double quotes as well as outside; before anything else it is literal. */
const SHELL_EXPANSION = /[A-Za-z0-9_{(@*#?$!-]/;

/** The character a shell reads at `i`, past any backslash-newline, which it removes before it reads on. */
function shellCharAt(raw: string, i: number): string {
  while (raw[i] === "\\" && raw[i + 1] === "\n") i += 2;
  return raw[i] ?? "";
}

/** Why a command that relies on a shell is refused, and how to write it. */
function needsShell(flag: string, syntax: string): { readonly ok: false; readonly reason: string } {
  return {
    ok: false,
    reason: `${flag}: holds shell syntax '${syntax}', and the command runs without a shell; wrap it as sh -c '<line>', or single-quote it to pass it as text`,
  };
}

/**
 * Tokenize a command string into argv without invoking a shell: POSIX single/double quotes,
 * backslash escapes and line continuations. Refuses empty commands, unclosed quotes, trailing
 * escapes, and syntax only a shell would act on (`gate-usage`).
 */
export function splitCommand(raw: string, flag: string): { readonly ok: true; readonly argv: string[] } | { readonly ok: false; readonly reason: string } {
  const argv: string[] = [];
  let cur = "";
  let hasToken = false;
  let quote: "'" | '"' | null = null;
  const end = raw.trimEnd().length;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]!;
    if (quote !== "'") {
      if (ch === "\\" && raw[i + 1] === "\n") {
        i++;
        continue;
      }
      if (ch === "$") {
        const next = shellCharAt(raw, i + 1);
        if (SHELL_EXPANSION.test(next) || (quote === null && (next === "'" || next === '"'))) return needsShell(flag, `$${next}`);
      }
      if (ch === "`") return needsShell(flag, ch);
    }
    if (quote === "'") {
      if (ch === "'") quote = null;
      else cur += ch;
      continue;
    }
    if (quote === '"') {
      if (ch === '"') {
        quote = null;
      } else if (ch === "\\") {
        if (i + 1 >= raw.length) return { ok: false, reason: `${flag}: unclosed double quote` };
        const next = raw[i + 1]!;
        if (next === '"' || next === "\\" || next === "$" || next === "`") {
          cur += next;
          i++;
        } else {
          cur += ch;
        }
      } else {
        cur += ch;
      }
      continue;
    }
    if (SHELL_UNQUOTED.has(ch) || (!hasToken && SHELL_WORD_START.has(ch))) return needsShell(flag, ch);
    if (ch === "\n" && i < end && (hasToken || argv.length > 0)) return needsShell(flag, "\\n");
    if (ch === " " || ch === "\t" || ch === "\n" || ch === "\r") {
      if (hasToken) {
        argv.push(cur);
        cur = "";
        hasToken = false;
      }
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      hasToken = true;
      continue;
    }
    if (ch === "\\") {
      if (i + 1 >= raw.length) return { ok: false, reason: `${flag}: trailing backslash escape` };
      cur += raw[++i]!;
      hasToken = true;
      continue;
    }
    cur += ch;
    hasToken = true;
  }
  if (quote !== null) return { ok: false, reason: `${flag}: unclosed ${quote === "'" ? "single" : "double"} quote` };
  if (hasToken) argv.push(cur);
  if (argv.length === 0) return { ok: false, reason: `${flag}: command is blank` };
  return { ok: true, argv };
}

/** Parse a JSONL or line-delimited corpus into non-empty record strings. */
export function parseCorpus(text: string): string[] {
  return text
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .split("\n")
    .filter((line) => line.trim() !== "");
}

function tryParseJson(raw: string): { readonly ok: true; readonly value: unknown } | { readonly ok: false } {
  const trimmed = raw.trim();
  if (trimmed === "") return { ok: false };
  try {
    return { ok: true, value: JSON.parse(trimmed) as unknown };
  } catch {
    return { ok: false };
  }
}

function clip(s: string, max = MAX_LEAF_CHARS): string {
  const visible = s.replace(/\r/g, "\\r");
  return visible.length <= max ? visible : `${visible.slice(0, max - 1)}…`;
}

function formatJsonLeaf(v: unknown): string {
  return clip(JSON.stringify(v));
}

function childPath(parent: string, key: string): string {
  return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(key) ? `${parent}.${key}` : `${parent}[${JSON.stringify(key)}]`;
}

/** Deterministic structural diff of two parsed JSON values (object keys compared sorted). */
export function diffJson(oldVal: unknown, newVal: unknown, path = "$"): ParityDelta[] {
  if (oldVal === newVal) return [];
  if (
    oldVal === null ||
    newVal === null ||
    typeof oldVal !== "object" ||
    typeof newVal !== "object" ||
    Array.isArray(oldVal) !== Array.isArray(newVal)
  ) {
    return [{ kind: "changed", path, oldValue: formatJsonLeaf(oldVal), newValue: formatJsonLeaf(newVal) }];
  }
  const deltas: ParityDelta[] = [];
  if (Array.isArray(oldVal) && Array.isArray(newVal)) {
    const len = Math.max(oldVal.length, newVal.length);
    for (let i = 0; i < len; i++) {
      const p = `${path}[${i}]`;
      if (i >= oldVal.length) deltas.push({ kind: "added", path: p, newValue: formatJsonLeaf(newVal[i]) });
      else if (i >= newVal.length) deltas.push({ kind: "removed", path: p, oldValue: formatJsonLeaf(oldVal[i]) });
      else deltas.push(...diffJson(oldVal[i], newVal[i], p));
    }
    return deltas;
  }
  const a = oldVal as Record<string, unknown>;
  const b = newVal as Record<string, unknown>;
  const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])].sort((x, y) => (x < y ? -1 : x > y ? 1 : 0));
  for (const k of keys) {
    const p = childPath(path, k);
    const inA = Object.hasOwn(a, k);
    const inB = Object.hasOwn(b, k);
    if (!inA) deltas.push({ kind: "added", path: p, newValue: formatJsonLeaf(b[k]) });
    else if (!inB) deltas.push({ kind: "removed", path: p, oldValue: formatJsonLeaf(a[k]) });
    else deltas.push(...diffJson(a[k], b[k], p));
  }
  return deltas;
}

interface LineOp {
  readonly op: "eq" | "del" | "add";
  readonly oldLine?: number | undefined;
  readonly newLine?: number | undefined;
  readonly text: string;
}

function diffLines(oldLines: readonly string[], newLines: readonly string[]): LineOp[] {
  let prefix = 0;
  while (prefix < oldLines.length && prefix < newLines.length && oldLines[prefix] === newLines[prefix]) prefix++;
  let suffix = 0;
  while (
    suffix < oldLines.length - prefix &&
    suffix < newLines.length - prefix &&
    oldLines[oldLines.length - 1 - suffix] === newLines[newLines.length - 1 - suffix]
  ) {
    suffix++;
  }
  const ops: LineOp[] = [];
  for (let i = 0; i < prefix; i++) ops.push({ op: "eq", oldLine: i + 1, newLine: i + 1, text: oldLines[i]! });

  const aMid = oldLines.slice(prefix, oldLines.length - suffix);
  const bMid = newLines.slice(prefix, newLines.length - suffix);
  const m = aMid.length;
  const n = bMid.length;

  if (m === 0) {
    for (let j = 0; j < n; j++) ops.push({ op: "add", newLine: prefix + j + 1, text: bMid[j]! });
  } else if (n === 0) {
    for (let i = 0; i < m; i++) ops.push({ op: "del", oldLine: prefix + i + 1, text: aMid[i]! });
  } else if (m * n <= MAX_LCS_CELLS) {
    // Bottom-up LCS table; deterministic tie-breaking favors del before add.
    const stride = n + 1;
    const dp = new Int32Array((m + 1) * stride);
    for (let i = m - 1; i >= 0; i--) {
      for (let j = n - 1; j >= 0; j--) {
        dp[i * stride + j] =
          aMid[i] === bMid[j]
            ? dp[(i + 1) * stride + (j + 1)]! + 1
            : Math.max(dp[(i + 1) * stride + j]!, dp[i * stride + (j + 1)]!);
      }
    }
    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (aMid[i] === bMid[j]) {
        ops.push({ op: "eq", oldLine: prefix + i + 1, newLine: prefix + j + 1, text: aMid[i]! });
        i++;
        j++;
      } else if (dp[(i + 1) * stride + j]! >= dp[i * stride + (j + 1)]!) {
        ops.push({ op: "del", oldLine: prefix + i + 1, text: aMid[i]! });
        i++;
      } else {
        ops.push({ op: "add", newLine: prefix + j + 1, text: bMid[j]! });
        j++;
      }
    }
    while (i < m) {
      ops.push({ op: "del", oldLine: prefix + i + 1, text: aMid[i]! });
      i++;
    }
    while (j < n) {
      ops.push({ op: "add", newLine: prefix + j + 1, text: bMid[j]! });
      j++;
    }
  } else {
    // Positional fallback for very large text outputs to keep memory and runtime bounded.
    const len = Math.max(m, n);
    for (let k = 0; k < len; k++) {
      if (k < m && k < n && aMid[k] === bMid[k]) {
        ops.push({ op: "eq", oldLine: prefix + k + 1, newLine: prefix + k + 1, text: aMid[k]! });
      } else {
        if (k < m) ops.push({ op: "del", oldLine: prefix + k + 1, text: aMid[k]! });
        if (k < n) ops.push({ op: "add", newLine: prefix + k + 1, text: bMid[k]! });
      }
    }
  }

  for (let s = 0; s < suffix; s++) {
    const ai = oldLines.length - suffix + s;
    const bi = newLines.length - suffix + s;
    ops.push({ op: "eq", oldLine: ai + 1, newLine: bi + 1, text: oldLines[ai]! });
  }
  return ops;
}

/** Deterministic line and delimiter/header diff of two text outputs. */
export function diffText(oldText: string, newText: string): {
  readonly deltas: ParityDelta[];
  readonly delimiterChanges: string[];
  readonly unified: string[];
} {
  if (oldText === newText) return { deltas: [], delimiterChanges: [], unified: [] };
  const ops = diffLines(oldText.split("\n"), newText.split("\n"));
  const deltas: ParityDelta[] = [];
  const delimiterChanges: string[] = [];
  const unified: string[] = [];
  const changed = ops.map((o) => o.op !== "eq");

  for (let i = 0; i < ops.length; i++) {
    const op = ops[i]!;
    if (op.op === "eq") {
      const near = (i > 0 && changed[i - 1]) || (i + 1 < ops.length && changed[i + 1]);
      if (near) unified.push(` ${clip(op.text)}`);
      continue;
    }
    const lineText = clip(op.text);
    if (op.op === "del") {
      unified.push(`-${lineText}`);
      if (DELIMITER_LINE.test(op.text)) {
        const desc = `removed delimiter/header ${JSON.stringify(lineText)} (line ${op.oldLine})`;
        delimiterChanges.push(desc);
        deltas.push({ kind: "delimiter", path: `line ${op.oldLine}`, oldValue: lineText });
      } else {
        deltas.push({ kind: "removed", path: `line ${op.oldLine}`, oldValue: lineText });
      }
    } else {
      unified.push(`+${lineText}`);
      if (DELIMITER_LINE.test(op.text)) {
        const desc = `added delimiter/header ${JSON.stringify(lineText)} (line ${op.newLine})`;
        delimiterChanges.push(desc);
        deltas.push({ kind: "delimiter", path: `line ${op.newLine}`, newValue: lineText });
      } else {
        deltas.push({ kind: "added", path: `line ${op.newLine}`, newValue: lineText });
      }
    }
  }
  return { deltas, delimiterChanges, unified };
}

/** Compare two outputs: JSON structural diff when both parse as JSON, text/delimiter diff otherwise. */
export function compareOutputs(index: number, oldOut: string, newOut: string): ParityRecordResult {
  const oldJson = tryParseJson(oldOut);
  const newJson = tryParseJson(newOut);
  if (oldJson.ok && newJson.ok) {
    const deltas = diffJson(oldJson.value, newJson.value);
    return { index, kind: "json", matched: deltas.length === 0, deltas, delimiterChanges: [] };
  }
  const text = diffText(oldOut, newOut);
  return { index, kind: "text", matched: text.deltas.length === 0, deltas: text.deltas, delimiterChanges: text.delimiterChanges, unified: text.unified };
}

function failureDetail(res: Exclude<RunResult, { kind: "ok" }>): string {
  const stderr = sanitizeDisplay(res.stderr.toString("utf8").split("\n").find((l) => l.trim() !== "") ?? "").slice(0, 200);
  const tail = stderr !== "" ? ` (${stderr})` : "";
  switch (res.kind) {
    case "exit":
      return `exited with status ${res.code}${tail}`;
    case "signal":
      return `killed by signal ${res.signal}${tail}`;
    case "timeout":
      return `timed out after ${res.timeoutMs}ms${tail}`;
    case "spawn-failed":
      return `spawn failed (${res.errno}: ${sanitizeDisplay(res.message)})${tail}`;
  }
}

function summarizeRecord(r: ParityRecordResult): string {
  if (r.matched) return "matched";
  const parts: string[] = [];
  if (r.delimiterChanges.length > 0) parts.push(r.delimiterChanges[0]!);
  const first = r.deltas.find((d) => d.kind !== "delimiter") ?? r.deltas[0];
  if (first !== undefined && parts.length === 0) {
    parts.push(`${r.kind} ${first.path} ${first.kind}`);
  }
  if (r.deltas.length > 1) parts.push(`+${r.deltas.length - 1} more`);
  return parts.join("; ");
}

/** The records both sides were silent on, or null when there are none. */
function silentLine(report: ParityReport): string | null {
  return report.silent === 0 ? null : `${report.silent}/${report.total} record(s) matched only because both sides printed nothing`;
}

function summarizeDiffLine(report: ParityReport): string {
  if (report.diffs === 0) return `0 (${report.matched}/${report.total} matched)`;
  const sample = report.records
    .filter((r) => !r.matched)
    .slice(0, 3)
    .map((r) => `record #${r.index}: ${summarizeRecord(r)}`);
  const more = report.diffs > sample.length ? `; +${report.diffs - sample.length} more` : "";
  return `${report.diffs}/${report.total} records differ (${sample.join("; ")}${more})`;
}

/** Render a ready-to-record markdown artifact carrying `mode:`, `corpus:`, `diff:`, and (when 0 diffs) `waived: none`. */
export function renderParityMarkdown(report: ParityReport): string {
  const lines: string[] = [
    "# Parity Differential Report",
    "",
    `- mode: ${report.mode}`,
    `- corpus: ${report.total} inputs, ${report.corpus}`,
    `- diff: ${summarizeDiffLine(report)}`,
  ];
  if (report.diffs === 0) {
    lines.push("- waived: none");
  } else {
    lines.push(
      "",
      "> Before recording a redesign parity receipt, pass `--evidence` lines for `waived` (`<delta> -> <decision/issue reference>`), `tests-transferred`, and `e2e`.",
    );
  }
  const silent = silentLine(report);
  if (silent !== null) lines.push("", `> ${silent}.`);
  lines.push(
    "",
    "## Configuration",
    "",
    `- old: \`${report.oldCmd}\``,
    `- new: \`${report.newCmd}\``,
    `- normalize: \`${report.normalizeCmd ?? "none"}\``,
    `- input-mode: ${report.inputMode}`,
    "",
  );
  if (report.diffs === 0) {
    lines.push("## Results", "", `All ${report.total} corpus record(s) matched deterministically.`, "");
    return lines.join("\n");
  }
  lines.push("## Diffs", "");
  const differing = report.records.filter((r) => !r.matched);
  for (const r of differing.slice(0, MAX_ARTIFACT_RECORDS)) {
    lines.push(`### Record #${r.index} (${r.kind})`, "");
    for (const d of r.delimiterChanges.slice(0, 10)) lines.push(`- delimiter: ${d}`);
    if (r.kind === "json") {
      for (const d of r.deltas.slice(0, MAX_ARTIFACT_DELTAS_PER_RECORD)) {
        if (d.kind === "added") lines.push(`- added \`${d.path}\`: \`${d.newValue}\``);
        else if (d.kind === "removed") lines.push(`- removed \`${d.path}\`: \`${d.oldValue}\``);
        else lines.push(`- changed \`${d.path}\`: \`${d.oldValue}\` -> \`${d.newValue}\``);
      }
      if (r.deltas.length > MAX_ARTIFACT_DELTAS_PER_RECORD) {
        lines.push(`- ... (+${r.deltas.length - MAX_ARTIFACT_DELTAS_PER_RECORD} more deltas)`);
      }
    } else if (r.unified !== undefined && r.unified.length > 0) {
      lines.push("```diff");
      for (const u of r.unified.slice(0, MAX_ARTIFACT_DELTAS_PER_RECORD)) lines.push(u);
      if (r.unified.length > MAX_ARTIFACT_DELTAS_PER_RECORD) {
        lines.push(`... (+${r.unified.length - MAX_ARTIFACT_DELTAS_PER_RECORD} more diff lines)`);
      }
      lines.push("```");
    }
    lines.push("");
  }
  if (differing.length > MAX_ARTIFACT_RECORDS) {
    lines.push(`... (+${differing.length - MAX_ARTIFACT_RECORDS} more differing records)`, "");
  }
  return lines.join("\n");
}

function renderTextSummary(report: ParityReport): string {
  const lines = [
    `parity\t${report.status}\tmode=${report.mode}\tcorpus=${report.total}\tmatched=${report.matched}\tdiffs=${report.diffs}`,
  ];
  const differing = report.records.filter((r) => !r.matched);
  for (const r of differing.slice(0, MAX_STDOUT_RECORDS)) {
    lines.push(`record #${r.index}\t${r.kind}\t${summarizeRecord(r)}`);
    for (const d of r.deltas.slice(0, MAX_STDOUT_DELTAS_PER_RECORD)) {
      if (d.kind === "added") lines.push(`  + ${d.path}: ${d.newValue}`);
      else if (d.kind === "removed") lines.push(`  - ${d.path}: ${d.oldValue}`);
      else if (d.kind === "delimiter") lines.push(`  ! ${d.path}: ${d.oldValue !== undefined ? `removed ${d.oldValue}` : `added ${d.newValue}`}`);
      else lines.push(`  ~ ${d.path}: ${d.oldValue} -> ${d.newValue}`);
    }
    if (r.deltas.length > MAX_STDOUT_DELTAS_PER_RECORD) {
      lines.push(`  ... (+${r.deltas.length - MAX_STDOUT_DELTAS_PER_RECORD} more)`);
    }
  }
  if (differing.length > MAX_STDOUT_RECORDS) {
    lines.push(`... (+${differing.length - MAX_STDOUT_RECORDS} more differing records)`);
  }
  return `${lines.join("\n")}\n`;
}

type Printed = "nothing" | "blank" | "text";

const printedBy = (out: string): Printed => (out === "" ? "nothing" : out.trim() === "" ? "blank" : "text");

/** What each command printed for one record, then what was compared. */
interface RecordPrinted {
  readonly oldRaw: Printed;
  readonly newRaw: Printed;
  readonly oldOut: Printed;
  readonly newOut: Printed;
}

interface ComparedRecord {
  readonly result: ParityRecordResult;
  readonly printed: RecordPrinted;
}

/** Matched, with no visible character on either side. */
const isSilentMatch = ({ result, printed: p }: ComparedRecord): boolean =>
  result.matched && ((p.oldRaw !== "text" && p.newRaw !== "text") || (p.oldOut !== "text" && p.newOut !== "text"));

/**
 * The commands whose silence leaves the comparison showing nothing, or null: one that printed nothing
 * at all on every record, or both when every record is a silent match. Whitespace that differs from
 * the other side's output is a difference, and is left to the diff.
 */
function silentCommand(compared: readonly ComparedRecord[]): string | null {
  const never = (key: keyof RecordPrinted): boolean => compared.every((c) => c.printed[key] === "nothing");
  if (never("oldRaw")) return "--old";
  if (never("newRaw")) return "--new";
  if (never("oldOut")) return "--normalize on --old";
  if (never("newOut")) return "--normalize on --new";
  return compared.every(isSilentMatch) ? "each side" : null;
}

/** Execute `--old` vs `--new` across the corpus, returning the deterministic `ParityReport`. */
export const runParity = fn("Gate.runParity")(function* (input: RunParityInput) {
  const oldSplit = splitCommand(input.oldCmd, "--old");
  if (!oldSplit.ok) return yield* parityUsageError(oldSplit.reason);
  const newSplit = splitCommand(input.newCmd, "--new");
  if (!newSplit.ok) return yield* parityUsageError(newSplit.reason);
  let normArgv: string[] | undefined;
  if (input.normalizeCmd !== undefined) {
    const normSplit = splitCommand(input.normalizeCmd, "--normalize");
    if (!normSplit.ok) return yield* parityUsageError(normSplit.reason);
    normArgv = normSplit.argv;
  }

  let corpusBytes: Buffer;
  try {
    corpusBytes = readFileFor(input.cwd, input.corpusPath, "--corpus");
  } catch (e) {
    if (e instanceof GateFailure) {
      const f: ContractFailure = e.failure;
      return yield* ErisError.precondition(f.slug, { what: f.what, fix: f.fix, docs: f.docs });
    }
    throw e;
  }
  const items = parseCorpus(corpusBytes.toString("utf8"));
  if (items.length === 0) {
    return yield* ErisError.precondition("gate-parity-corpus-invalid", {
      what: `--corpus ${input.corpusPath}: contains 0 non-empty records`,
      fix: "Provide at least one JSON value or non-empty line in the corpus file.",
      docs: "docs/ERRORS.md#gate-parity-corpus-invalid",
    });
  }

  const childEnv = withoutBearers(input.env);
  const concurrency = resolveConcurrency(input.env.ERIS_BATCH_CONCURRENCY);

  const execOne = async (label: string, argv: readonly string[], stdin: string | Buffer | undefined): Promise<string | { readonly error: string }> => {
    const res = await input.runner.run(argv, {
      timeoutMs: input.timeoutMs,
      cwd: input.cwd,
      env: childEnv,
      ...(stdin !== undefined ? { input: stdin } : {}),
    });
    if (res.kind !== "ok") return { error: `${label} ${failureDetail(res)}` };
    return res.stdout.toString("utf8");
  };

  type Outcome =
    | { readonly ok: true; readonly compared: ComparedRecord }
    | { readonly ok: false; readonly error: string };

  const outcomes = yield* Effect.promise(() =>
    runPool(items, concurrency, async (item, idx): Promise<Outcome> => {
      const index = idx + 1;
      const oldArgv = input.inputMode === "arg" ? [...oldSplit.argv, item] : oldSplit.argv;
      const newArgv = input.inputMode === "arg" ? [...newSplit.argv, item] : newSplit.argv;
      const stdin = input.inputMode === "stdin" ? `${item}\n` : undefined;
      const [oldRaw, newRaw] = await Promise.all([
        execOne(`--old (record #${index})`, oldArgv, stdin),
        execOne(`--new (record #${index})`, newArgv, stdin),
      ]);
      if (typeof oldRaw !== "string") return { ok: false, error: oldRaw.error };
      if (typeof newRaw !== "string") return { ok: false, error: newRaw.error };
      let oldOut = oldRaw;
      let newOut = newRaw;
      if (normArgv !== undefined) {
        const [nOld, nNew] = await Promise.all([
          execOne(`--normalize on --old (record #${index})`, normArgv, oldRaw),
          execOne(`--normalize on --new (record #${index})`, normArgv, newRaw),
        ]);
        if (typeof nOld !== "string") return { ok: false, error: nOld.error };
        if (typeof nNew !== "string") return { ok: false, error: nNew.error };
        oldOut = nOld;
        newOut = nNew;
      }
      return {
        ok: true,
        compared: {
          result: compareOutputs(index, oldOut, newOut),
          printed: { oldRaw: printedBy(oldRaw), newRaw: printedBy(newRaw), oldOut: printedBy(oldOut), newOut: printedBy(newOut) },
        },
      };
    }),
  );

  const failed = outcomes.find((o): o is Extract<Outcome, { readonly ok: false }> => !o.ok);
  if (failed !== undefined) {
    return yield* ErisError.precondition("gate-parity-runner-failed", {
      what: `parity runner failed: ${failed.error}`,
      fix: "Verify --old, --new (and --normalize, if set) run cleanly on each corpus record and exit 0.",
      docs: "docs/ERRORS.md#gate-parity-runner-failed",
    });
  }

  const compared = outcomes.map((o) => (o as Extract<Outcome, { readonly ok: true }>).compared);
  const silentCmd = silentCommand(compared);
  if (silentCmd !== null) {
    return yield* ErisError.precondition("gate-parity-empty-output", {
      what: `${silentCmd} printed nothing on all ${compared.length} record(s), so the comparison shows nothing`,
      fix: "Run the command by hand on one corpus record and make it print what consumers see; if silence is the expected result, add a record that prints, or have the command print a marker.",
      docs: "docs/ERRORS.md#gate-parity-empty-output",
    });
  }
  const records = compared.map((o) => o.result);
  const matched = records.filter((r) => r.matched).length;
  const diffs = records.length - matched;
  const report: ParityReport = {
    mode: input.mode,
    corpus: input.corpusPath,
    oldCmd: input.oldCmd,
    newCmd: input.newCmd,
    ...(input.normalizeCmd !== undefined ? { normalizeCmd: input.normalizeCmd } : {}),
    inputMode: input.inputMode,
    total: records.length,
    matched,
    diffs,
    status: diffs === 0 ? "pass" : "diff",
    silent: compared.filter(isSilentMatch).length,
    ...(input.outPath !== undefined ? { out: input.outPath } : {}),
    records,
  };

  if (input.outPath !== undefined) {
    const dest = isAbsolute(input.outPath) ? input.outPath : resolve(input.cwd, input.outPath);
    try {
      mkdirSync(dirname(dest), { recursive: true });
      writeFileSync(dest, renderParityMarkdown(report), "utf8");
    } catch (e) {
      return yield* ErisError.precondition("gate-parity-output-unwritable", {
        what: `--out ${input.outPath}: cannot write parity artifact (${e instanceof Error ? e.message : "write failed"})`,
        fix: "Pass a writable file path to --out.",
        docs: "docs/ERRORS.md#gate-parity-output-unwritable",
      });
    }
  }

  return report;
});

function refuseUsage(ctx: VerbContext, what: string): number {
  ctx.stderr.write(renderFailureBlock({ slug: "gate-usage", what, fix: `usage: ${USAGE_LINE}`, docs: "docs/ERRORS.md#gate-usage" }, ctx.erisDir));
  return 1;
}

/** `eris gate parity`, with what the build supplies; `deps` is what a test substitutes. */
export function parityHandler(defaults: GateDefaults = {}, deps: ParityDeps = {}): VerbHandler {
  const parityEff = fn("Gate.parity")(function* (args: string[], ctx: VerbContext) {
    const a = readArgs(DEFAULT_GATE_SUBCOMMAND_ROWS, ROW, args, ctx, { help: PARITY_USAGE });
    if (a === null) return 0;
    const f = a.flags;
    const missing = (["--old", "--new", "--corpus", "--mode"] as const).filter((k) => f[k] === undefined);
    if (missing.length > 0) return refuseUsage(ctx, `${ROW}: missing ${missing.join(", ")}`);
    const mode = f["--mode"]!;
    if (!(PARITY_MODES as readonly string[]).includes(mode)) {
      return yield* parityUsageError(`${ROW}: --mode ${mode}: must be ${PARITY_MODES.join(" or ")}`);
    }
    const inputModeRaw = f["--input-mode"] ?? "stdin";
    if (inputModeRaw !== "stdin" && inputModeRaw !== "arg") {
      return yield* parityUsageError(`${ROW}: --input-mode ${inputModeRaw}: must be stdin or arg`);
    }
    const timeoutRaw = f["--timeout"];
    let timeoutS = DEFAULT_PARITY_TIMEOUT_S;
    if (timeoutRaw !== undefined) {
      if (!/^[1-9][0-9]{0,4}$/.test(timeoutRaw)) {
        return yield* parityUsageError(`${ROW}: --timeout ${timeoutRaw}: not a positive whole number of seconds`);
      }
      timeoutS = Number(timeoutRaw);
    }
    if (defaults.pulled !== undefined) {
      const req = { ...(deps.cwd !== undefined ? { cwd: deps.cwd } : {}), ...(deps.home !== undefined ? { home: deps.home } : {}) };
      yield* fromOutcome(yield* Effect.promise(() => defaults.pulled!(ctx, req)));
    }
    const cwd = deps.cwd ?? process.cwd();
    const report = yield* runParity({
      oldCmd: f["--old"]!,
      newCmd: f["--new"]!,
      corpusPath: f["--corpus"]!,
      mode: mode as ParityMode,
      ...(f["--normalize"] !== undefined ? { normalizeCmd: f["--normalize"] } : {}),
      ...(f["--out"] !== undefined ? { outPath: f["--out"] } : {}),
      inputMode: inputModeRaw,
      timeoutMs: timeoutS * 1000,
      cwd,
      env: ctx.env,
      runner: deps.runner ?? nodeRunner,
    });

    if (ctx.format === "json") {
      ctx.stdout.write(`${JSON.stringify(report)}\n`);
    } else {
      ctx.stdout.write(renderTextSummary(report));
    }
    if (report.out !== undefined) info(`wrote parity artifact: ${report.out}`, ctx.stderr);
    const silent = silentLine(report);
    if (silent !== null) warn(`gate parity: ${silent}`, ctx.stderr);
    if (report.diffs === 0) {
      ok(`parity pass (${report.matched}/${report.total} matched, mode ${report.mode})`, ctx.stderr);
      return 0;
    }
    if (report.mode === "redesign") {
      info(`parity found ${report.diffs}/${report.total} diff(s) in redesign mode; cite each waived delta when recording`, ctx.stderr);
      return 0;
    }
    return yield* ErisError.precondition("gate-parity-diff", {
      what: `parity mismatch in identical mode: ${summarizeDiffLine(report)}`,
      fix:
        "Fix the replacement so outputs match across the corpus, pass --normalize <cmd> for non-semantic noise (e.g. timestamps), " +
        "or switch to --mode redesign and cite each intentional delta when recording the parity receipt.",
      docs: "docs/ERRORS.md#gate-parity-diff",
    });
  });

  return (args, ctx) => runForGate(parityEff(args, ctx));
}
