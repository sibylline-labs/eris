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

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { redact } from "eris/outbound-scan";
import { readEnv, runGit, type GitCtx } from "../../src/cli/gateway";

export const MAX_TRANSCRIPT_CHARS = 80_000;
export const MAX_TOOL_RESULT_CHARS = 3_000;
export const MAX_FILE_CHARS = 24_000;
export const MAX_DIFF_CHARS = 30_000;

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

function truncateText(text: string, maxChars: number, label: string): string {
  if (text.length <= maxChars) return text;
  const head = Math.floor(maxChars * 0.7);
  const tail = maxChars - head;
  const dropped = text.length - maxChars;
  return `${text.slice(0, head)}\n... [${dropped} chars of ${label} omitted] ...\n${text.slice(text.length - tail)}`;
}

function scrub(text: string, enabled: boolean): { readonly text: string; readonly count: number } {
  if (!enabled || text === "") return { text, count: 0 };
  const r = redact(text);
  return { text: r.text, count: r.total };
}

function renderContentBlocks(content: unknown, toolNames: Map<string, string>): string {
  if (typeof content === "string") return content.trim();
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const raw of content) {
    if (typeof raw !== "object" || raw === null) continue;
    const b = raw as Record<string, unknown>;
    const type = b.type;
    if (type === "text" && typeof b.text === "string") {
      const t = b.text.trim();
      if (t !== "") parts.push(t);
    } else if (type === "image") {
      parts.push("[image]");
    } else if (type === "tool_use" && typeof b.name === "string") {
      if (typeof b.id === "string") toolNames.set(b.id, b.name);
      const inp = b.input !== undefined ? truncateText(JSON.stringify(b.input), 600, "tool input") : "{}";
      parts.push(`[${b.name}] ${inp}`);
    } else if (type === "tool_result") {
      const id = typeof b.tool_use_id === "string" ? b.tool_use_id : "";
      const name = toolNames.get(id) ?? "tool";
      const label = `[${name} ${b.is_error === true ? "failed" : "result"}]`;
      const inner = renderContentBlocks(b.content ?? "", toolNames);
      parts.push(`${label}\n${truncateText(inner, MAX_TOOL_RESULT_CHARS, "tool output")}`);
    }
  }
  return parts.join("\n\n");
}

/** Parse a Claude Code JSONL transcript into ordered conversation turns. */
export function parseClaudeTranscript(rawJsonl: string): TranscriptTurn[] {
  const toolNames = new Map<string, string>();
  const turns: TranscriptTurn[] = [];
  const assistantById = new Map<string, number>();

  for (const line of rawJsonl.split("\n")) {
    const trimmed = line.trim();
    if (trimmed === "" || trimmed[0] !== "{") continue;
    let obj: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (typeof parsed !== "object" || parsed === null) continue;
      obj = parsed as Record<string, unknown>;
    } catch {
      continue;
    }
    const type = obj.type;
    if (type === "user") {
      if (obj.isMeta === true) continue;
      const msg = obj.message as Record<string, unknown> | undefined;
      const text = renderContentBlocks(msg?.content, toolNames);
      if (text !== "" && !text.startsWith("<local-command-")) {
        turns.push({ role: "user", text });
      }
    } else if (type === "assistant") {
      const msg = obj.message as Record<string, unknown> | undefined;
      if (msg?.model === "<synthetic>") continue;
      const text = renderContentBlocks(msg?.content, toolNames);
      if (text === "") continue;
      const id = typeof msg?.id === "string" ? msg.id : null;
      if (id !== null && assistantById.has(id)) {
        const idx = assistantById.get(id)!;
        const prev = turns[idx]!;
        // Streaming chunks for the same message.id accumulate distinct blocks.
        if (!prev.text.includes(text)) {
          turns[idx] = { role: "assistant", text: `${prev.text}\n\n${text}` };
        }
      } else {
        if (id !== null) assistantById.set(id, turns.length);
        turns.push({ role: "assistant", text });
      }
    }
  }
  return turns;
}

function formatTurns(turns: readonly TranscriptTurn[]): string {
  return turns.map((t) => `<${t.role}>\n${t.text}\n</${t.role}>`).join("\n\n");
}

/**
 * Load and format a Claude Code JSONL transcript, splitting at `prefixSplitTurns` (when > 0
 * and < turns.length) so the earlier prefix stays byte-stable for prompt caching.
 */
export function readTranscriptFile(
  path: string,
  opts: { readonly redactSecrets: boolean; readonly prefixSplitTurns?: number; readonly maxChars?: number },
): RenderedTranscript {
  const raw = readFileSync(path, "utf8");
  const allTurns = parseClaudeTranscript(raw);
  const maxChars = opts.maxChars ?? MAX_TRANSCRIPT_CHARS;

  // Keep turns within the char budget, preserving the oldest goal + most recent turns.
  let kept = allTurns;
  const full = formatTurns(allTurns);
  if (full.length > maxChars && allTurns.length > 4) {
    const first = allTurns[0]!;
    const tail: TranscriptTurn[] = [];
    let budget = maxChars - first.text.length - 160;
    for (let i = allTurns.length - 1; i >= 1; i--) {
      const t = allTurns[i]!;
      if (t.text.length + 32 > budget && tail.length > 0) break;
      tail.unshift(t);
      budget -= t.text.length + 32;
    }
    const omitted = allTurns.length - 1 - tail.length;
    kept = omitted > 0 ? [first, { role: "user", text: `[... ${omitted} earlier turns omitted for length ...]` }, ...tail] : [first, ...tail];
  }

  const splitAt = opts.prefixSplitTurns !== undefined && opts.prefixSplitTurns > 0 && opts.prefixSplitTurns < kept.length
    ? opts.prefixSplitTurns
    : kept.length > 2
      ? kept.length - 1
      : 0;

  let redactedCount = 0;
  let prefix: string | null = null;
  let recent: string;
  if (splitAt > 0) {
    const p = scrub(formatTurns(kept.slice(0, splitAt)), opts.redactSecrets);
    const r = scrub(formatTurns(kept.slice(splitAt)), opts.redactSecrets);
    prefix = p.text;
    recent = r.text;
    redactedCount = p.count + r.count;
  } else {
    const r = scrub(formatTurns(kept), opts.redactSecrets);
    recent = r.text;
    redactedCount = r.count;
  }

  return { path, turnCount: allTurns.length, prefix, recent, redactedCount };
}

/** Find a Claude Code transcript for an explicit session ID under `~/.claude/projects/`. */
export function findSessionTranscript(home: string, env: Readonly<Record<string, string | undefined>>, sessionId: string): string | null {
  const cleanId = sessionId.trim().replace(/^session:/, "");
  if (cleanId === "" || cleanId.includes("/") || cleanId.includes("\\") || cleanId.includes("..")) return null;
  const configDir = readEnv(env, "CLAUDE_CONFIG_DIR") || join(home, ".claude");
  const projectsDir = join(configDir, "projects");
  if (!existsSync(projectsDir)) return null;
  const target = `${cleanId}.jsonl`;
  let dirs: string[];
  try {
    dirs = readdirSync(projectsDir);
  } catch {
    return null;
  }
  let best: { path: string; mtimeMs: number } | null = null;
  for (const d of dirs) {
    const candidate = join(projectsDir, d, target);
    try {
      const st = statSync(candidate);
      if (st.isFile() && st.size > 0 && (best === null || st.mtimeMs > best.mtimeMs)) {
        best = { path: candidate, mtimeMs: st.mtimeMs };
      }
    } catch {
      // Not in this project directory.
    }
  }
  return best?.path ?? null;
}

/** Read and bound attached local files, optionally redacting secrets. */
export function readAttachedFiles(
  paths: readonly string[],
  opts: { readonly redactSecrets: boolean },
): { readonly files: ReadonlyArray<{ readonly path: string; readonly content: string }>; readonly redactedCount: number } {
  const files: Array<{ readonly path: string; readonly content: string }> = [];
  let redactedCount = 0;
  for (const p of paths) {
    const raw = readFileSync(p, "utf8");
    const bounded = truncateText(raw, MAX_FILE_CHARS, basename(p));
    const s = scrub(bounded, opts.redactSecrets);
    redactedCount += s.count;
    files.push({ path: p, content: s.text });
  }
  return { files, redactedCount };
}

/** Read the current repository's `git diff` (staged + unstaged) bounded and redacted. */
export async function readRepoDiff(
  g: GitCtx,
  cwd: string,
  opts: { readonly redactSecrets: boolean },
): Promise<{ readonly diff: string | null; readonly redactedCount: number }> {
  const [statRes, diffRes] = await Promise.all([
    runGit(g, cwd, ["diff", "HEAD", "--stat"]),
    runGit(g, cwd, ["diff", "HEAD"]),
  ]);
  const statText = statRes.kind === "ok" ? statRes.stdout.toString("utf8").trim() : "";
  let diffText = diffRes.kind === "ok" ? diffRes.stdout.toString("utf8").trim() : "";
  if (diffText === "") {
    // Unborn HEAD (brand-new repo): fall back to working tree diff.
    const wt = await runGit(g, cwd, ["diff"]);
    diffText = wt.kind === "ok" ? wt.stdout.toString("utf8").trim() : "";
  }
  const combined = [statText, diffText].filter((s) => s !== "").join("\n\n");
  if (combined === "") return { diff: null, redactedCount: 0 };
  const bounded = truncateText(combined, MAX_DIFF_CHARS, "git diff");
  const s = scrub(bounded, opts.redactSecrets);
  return { diff: s.text, redactedCount: s.count };
}

/** Scrub a plain context string if redaction is enabled. */
export function scrubContext(text: string | null | undefined, redactSecrets: boolean): { readonly text: string | null; readonly redactedCount: number } {
  if (text === undefined || text === null || text.trim() === "") return { text: null, redactedCount: 0 };
  const s = scrub(text, redactSecrets);
  return { text: s.text, redactedCount: s.count };
}
