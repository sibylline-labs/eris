/**
 * Pure read-time projections over Socrates living docs (`canon`, `lbd`, `ka`, `practices`, `retro`,
 * `one_pager`): compact rendering (active statements + amendments, metadata and superseded entries
 * omitted), one-line index rendering for progressive disclosure, and deterministic entry filtering
 * by ref (`--get`), section (`--section`), or keyword query (`--query`).
 *
 * Pure and Web-API-only: shared by the `eris socrates consult` CLI and Cloudflare Workers
 * (`apps/socrates`, `apps/mcp`). Never invents content and never hides `## Open conflicts`.
 */

import { blocks, canonicalizeLinear, sections } from "./doc-surgery";

export type ConsultViewMode = "compact" | "index" | "raw";

export interface ConsultEntry {
  /** Readable entry ID when present (for example `ACME-P3` or a register key). */
  id?: string;
  /** 8-hex content hash when present. */
  hash?: string;
  /** Old entry IDs this entry folded (its `folds:` field), so a citation of one still resolves here. */
  folds?: string[];
  /** Primary citation handle: `id ?? hash` (empty string when neither is present). */
  ref: string;
  /** Entry title with leading ID handle removed when present. */
  title: string;
  /** Nearest `##` heading without the `## ` prefix, or `""` for sectionless docs (`retro`). */
  section: string;
  /** Non-metadata nested lines (rule statement plus `Resolved on ...` amendments). */
  statements: string[];
  /** Canonicalised raw block lines joined with `\n`, preserved for `--raw` targeted fetches. */
  raw: string;
}

export interface ParsedConsultDoc {
  /** True when the markdown is a structured Socrates entry doc rather than freeform prose (`one_pager`). */
  structured: boolean;
  /** Active (non-superseded) entries in document order. */
  entries: ConsultEntry[];
  /** Active entries under `## Open conflicts`, kept separate so contested decisions are never hidden. */
  openConflicts: ConsultEntry[];
  /** Count of entries omitted because they sit under `## Superseded` or carry a non-empty `superseded-by:`. */
  supersededCount: number;
}

export interface ConsultFilter {
  /** Exact case-insensitive entry IDs, 8-hex hashes, or IDs an entry folded (its `folds:` field). */
  refs?: readonly string[];
  /** Whitespace-tokenized case-insensitive AND search across ref, title, section, and statements. */
  query?: string;
  /** Case-insensitive substring match against `entry.section`. */
  sections?: readonly string[];
}

export interface ConsultViewOptions extends ConsultFilter {
  mode: ConsultViewMode;
}

export interface ConsultViewResult {
  /** Rendered markdown for this doc (empty string when a filter matched zero entries in this doc). */
  markdown: string;
  /** Active entries included in `markdown` (empty for prose docs or unmatched filters). */
  entries: ConsultEntry[];
  /** Open conflicts included in `markdown`. */
  openConflicts: ConsultEntry[];
  /** Normalized (lowercased) refs from `options.refs` that matched at least one entry in this doc. */
  matchedRefs: string[];
  /** Total active entries before filtering. */
  totalEntries: number;
  /** Count of superseded entries omitted. */
  supersededCount: number;
  /** True when rendered as structured entries rather than verbatim prose. */
  structured: boolean;
}

const SUPERSEDED_SECTION_RE = /^superseded$/i;
const CONFLICTS_SECTION_RE = /^open conflicts$/i;
const STRUCTURED_SECTION_RE = /^(?:current|superseded|open conflicts)$/i;

const NESTED_BULLET_RE = /^[ \t]+[-*+][ \t]+/;
const ANCHOR_OR_COMMENT_RE = /^\s*<(?:a id=|!--)/;
const FIELD_RE = /^(scope|sources?|date|reviewed|superseded-by|hash|demoted-from|folds):[ \t]*(.*)$/i;
const DATE_RE = /^\d{4}-[A-Z]{3}-\d{2}(?:[ \t]+\[cycle \d+\])?$/;
const HASH_RE = /^[0-9a-f]{8}$/i;

/** Matches entry handles (`ACME-P3`) and multi-segment register keys (`ABC-1`, `ABC-ABC-1`). */
const ENTRY_ID_PATTERN = "(?:[A-Z][A-Z0-9]*(?:-[A-Z][A-Z0-9]*)*-[1-9][0-9]*|[A-Z][A-Z0-9]*-[A-Z]+[1-9][0-9]*)";
const BACKTICK_ID_RE = new RegExp(`^\`(${ENTRY_ID_PATTERN})\`[ \\t]+(.*)$`);
const BOLD_ID_RE = new RegExp(`^\\*\\*(${ENTRY_ID_PATTERN})[ \\t]*[·:—-][ \\t]*(.*)$`);
const PLAIN_ID_RE = new RegExp(`^(${ENTRY_ID_PATTERN})(?::[ \\t]*|[ \\t]+(?=\\())(.*)$`);
const REGISTER_ROW_RE = new RegExp(`^\\|\\s*\\\\?\`(${ENTRY_ID_PATTERN})\\\\?\`\\s*\\|\\s*(.*?)\\s*(?:\\|.*)?$`);

function splitTitleId(rawTitle: string): { id?: string; title: string } {
  const trimmed = rawTitle.trim();
  const bt = BACKTICK_ID_RE.exec(trimmed);
  if (bt) return { id: bt[1]!, title: bt[2]!.trim() || bt[1]! };

  const bold = BOLD_ID_RE.exec(trimmed);
  if (bold) {
    let rest = bold[2]!.trim();
    // If the entire title was wrapped in a single `**...**`, unwrap the trailing `**`;
    // if inner inline code broke bold into segments (`**ID · foo** `code` **bar**`), keep `**` balanced.
    const boldMarkers = rest.match(/\*\*/g)?.length ?? 0;
    if (boldMarkers === 1 && rest.endsWith("**")) rest = rest.slice(0, -2).trim();
    else if (boldMarkers % 2 === 1) rest = `**${rest}`;
    return { id: bold[1]!, title: rest || bold[1]! };
  }

  const plain = PLAIN_ID_RE.exec(trimmed);
  if (plain) return { id: plain[1]!, title: plain[2]!.trim() || plain[1]! };

  return { title: trimmed };
}

/** The entry IDs a `folds:` value names: the backticked IDs, or bare comma-separated IDs, before any `, with the amendments ...` tail. */
function foldedIds(value: string): string[] {
  const head = value.split(/,\s*with\b/i)[0]!;
  const ticked = [...head.matchAll(/`([^`]+)`/g)].map((m) => m[1]!.trim());
  const candidates = ticked.length > 0 ? ticked : head.split(/[,\s]+/);
  const idRe = new RegExp(`^${ENTRY_ID_PATTERN}$`);
  return candidates.filter((c) => idRe.test(c));
}

interface ParsedBlock {
  entry: ConsultEntry;
  superseded: boolean;
  hasMetadataOrStatement: boolean;
}

function parseBlock(blockLines: string[], section: string): ParsedBlock | null {
  const kept = blockLines.filter((l) => !ANCHOR_OR_COMMENT_RE.test(l));
  if (kept.length === 0) return null;
  const [head, ...nested] = kept;
  const { id, title } = splitTitleId(head!.replace(/^[-*+][ \t]+/, ""));
  let hash: string | undefined;
  let folds: string[] = [];
  let superseded = false;
  let sawMetadata = false;
  const statements: string[] = [];

  for (const line of nested) {
    const isNestedBullet = NESTED_BULLET_RE.test(line);
    const text = isNestedBullet ? line.replace(NESTED_BULLET_RE, "").trim() : line.trim();
    if (text === "") continue;
    const field = isNestedBullet ? FIELD_RE.exec(text) : null;
    if (field) {
      sawMetadata = true;
      const key = field[1]!.toLowerCase();
      const value = field[2]!.trim();
      if (key === "superseded-by") superseded = value !== "" && value !== "-" && value.toLowerCase() !== "none";
      else if (key === "hash" && HASH_RE.test(value)) hash = value.toLowerCase();
      else if (key === "folds") folds = [...folds, ...foldedIds(value)];
    } else if (isNestedBullet && DATE_RE.test(text)) {
      sawMetadata = true;
    } else {
      statements.push(text);
    }
  }

  const ref = id ?? hash ?? "";
  return {
    entry: {
      ...(id === undefined ? {} : { id }),
      ...(hash === undefined ? {} : { hash }),
      ...(folds.length === 0 ? {} : { folds }),
      ref,
      title,
      section,
      statements,
      raw: blockLines.join("\n"),
    },
    superseded,
    hasMetadataOrStatement: sawMetadata || statements.length > 0 || id !== undefined,
  };
}

function parseRange(lines: string[], start: number, end: number, section: string): ParsedBlock[] {
  const out: ParsedBlock[] = [];
  for (const b of blocks(lines, start, end)) {
    const parsed = parseBlock(lines.slice(b.start, b.end), section);
    if (parsed !== null) out.push(parsed);
  }
  for (let i = start; i < end; i++) {
    const row = REGISTER_ROW_RE.exec(lines[i]!.trim());
    if (!row) continue;
    const id = row[1]!;
    const statement = row[2]!.trim();
    if (statement === "" || /^-+$/.test(statement)) continue;
    out.push({
      entry: { id, ref: id, title: id, section, statements: [statement], raw: lines[i]!.trim() },
      superseded: false,
      hasMetadataOrStatement: true,
    });
  }
  return out;
}

/** Parse a Socrates living doc into structured active entries, open conflicts, and superseded count. */
export function parseConsultDoc(markdown: string): ParsedConsultDoc {
  const canonical = canonicalizeLinear(markdown);
  const lines = canonical.split("\n");
  const secs = sections(lines);

  const entries: ConsultEntry[] = [];
  const openConflicts: ConsultEntry[] = [];
  let supersededCount = 0;
  let structuredSignal = false;

  const collect = (parsed: ParsedBlock[], sectionName: string) => {
    const isSupersededSec = SUPERSEDED_SECTION_RE.test(sectionName);
    const isConflictsSec = CONFLICTS_SECTION_RE.test(sectionName);
    for (const item of parsed) {
      if (item.hasMetadataOrStatement) structuredSignal = true;
      if (isSupersededSec || item.superseded) {
        supersededCount++;
      } else if (isConflictsSec) {
        openConflicts.push(item.entry);
      } else {
        entries.push(item.entry);
      }
    }
  };

  if (secs.length === 0) {
    collect(parseRange(lines, 0, lines.length, ""), "");
  } else {
    // Entries before the first `##` heading, if any.
    if (secs[0]!.header > 0) collect(parseRange(lines, 0, secs[0]!.header, ""), "");
    for (const sec of secs) {
      const heading = sec.name.replace(/^##\s+/, "").trim();
      if (STRUCTURED_SECTION_RE.test(heading)) structuredSignal = true;
      collect(parseRange(lines, sec.start, sec.end, heading), heading);
    }
  }

  if (!structuredSignal) {
    return { structured: false, entries: [], openConflicts: [], supersededCount: 0 };
  }
  return { structured: true, entries, openConflicts, supersededCount };
}

function refTag(entry: ConsultEntry): string {
  if (entry.id && entry.hash) return `[${entry.id} | ${entry.hash}] `;
  if (entry.id) return `[${entry.id}] `;
  if (entry.hash) return `[${entry.hash}] `;
  return "";
}

function renderEntryCompact(entry: ConsultEntry): string {
  const head = `- ${refTag(entry)}${entry.title}`;
  if (entry.statements.length === 0) return head;
  return [head, ...entry.statements.map((s) => `  - ${s}`)].join("\n");
}

function renderEntryIndex(entry: ConsultEntry): string {
  return `- ${refTag(entry)}${entry.title}`;
}

function renderGrouped(entries: readonly ConsultEntry[], renderOne: (entry: ConsultEntry) => string, forceSectionHeadings: boolean): string {
  if (entries.length === 0) return "";
  const distinctSections = new Set(entries.map((e) => e.section));
  const showSections = forceSectionHeadings || distinctSections.size > 1 || (distinctSections.size === 1 && !distinctSections.has("") && !distinctSections.has("Current"));
  if (!showSections) {
    const heading = distinctSections.has("Current") ? "## Current\n\n" : "";
    return `${heading}${entries.map(renderOne).join("\n")}`;
  }
  const out: string[] = [];
  let currentSection: string | undefined;
  for (const entry of entries) {
    if (entry.section !== currentSection) {
      if (out.length > 0) out.push("");
      if (entry.section !== "") {
        out.push(`## ${entry.section}`);
        out.push("");
      }
      currentSection = entry.section;
    }
    out.push(renderOne(entry));
  }
  return out.join("\n");
}

function hasFilter(filter: ConsultFilter): boolean {
  return (
    (filter.refs !== undefined && filter.refs.length > 0) ||
    (filter.sections !== undefined && filter.sections.length > 0) ||
    (filter.query !== undefined && filter.query.trim() !== "")
  );
}

function queryTokens(query: string): string[] {
  return query
    .toLowerCase()
    .split(/\s+/)
    .map((t) => t.trim())
    .filter((t) => t.length > 0);
}

function matchesFilter(entry: ConsultEntry, refs: ReadonlySet<string>, sectionNeedles: readonly string[], tokens: readonly string[]): boolean {
  if (refs.size > 0) {
    const idHit = entry.id !== undefined && refs.has(entry.id.toLowerCase());
    const hashHit = entry.hash !== undefined && refs.has(entry.hash.toLowerCase());
    const foldHit = entry.folds?.some((f) => refs.has(f.toLowerCase())) === true;
    if (!idHit && !hashHit && !foldHit) return false;
  }
  if (sectionNeedles.length > 0) {
    const sec = entry.section.toLowerCase();
    if (!sectionNeedles.some((needle) => sec.includes(needle))) return false;
  }
  if (tokens.length > 0) {
    const haystack = [entry.id ?? "", entry.hash ?? "", entry.section, entry.title, ...entry.statements].join("\n").toLowerCase();
    if (!tokens.every((token) => haystack.includes(token))) return false;
  }
  return true;
}

/**
 * Project one living doc according to `options` (`compact`, `index`, or `raw`, with optional
 * `--get` / `--section` / `--query` filters).
 */
export function renderConsultDoc(markdown: string, options: ConsultViewOptions): ConsultViewResult {
  const filtering = hasFilter(options);
  if (options.mode === "raw" && !filtering) {
    const body = markdown === "" || markdown.endsWith("\n") ? markdown : `${markdown}\n`;
    return { markdown: body, entries: [], openConflicts: [], matchedRefs: [], totalEntries: 0, supersededCount: 0, structured: false };
  }

  const parsed = parseConsultDoc(markdown);
  if (!parsed.structured) {
    if (filtering) {
      // Unstructured prose docs (such as 1-Pager) match only when `--query` is used alone and all tokens appear.
      const refs = options.refs ?? [];
      const secs = options.sections ?? [];
      const tokens = options.query ? queryTokens(options.query) : [];
      const proseHit = refs.length === 0 && secs.length === 0 && tokens.length > 0 && tokens.every((t) => markdown.toLowerCase().includes(t));
      const body = proseHit ? (markdown === "" || markdown.endsWith("\n") ? markdown : `${markdown}\n`) : "";
      return { markdown: body, entries: [], openConflicts: [], matchedRefs: [], totalEntries: 0, supersededCount: 0, structured: false };
    }
    const body = markdown === "" || markdown.endsWith("\n") ? markdown : `${markdown}\n`;
    return { markdown: body, entries: [], openConflicts: [], matchedRefs: [], totalEntries: 0, supersededCount: 0, structured: false };
  }

  const refSet = new Set((options.refs ?? []).map((r) => r.trim().toLowerCase()).filter((r) => r !== ""));
  const sectionNeedles = (options.sections ?? []).map((s) => s.trim().toLowerCase()).filter((s) => s !== "");
  const tokens = options.query ? queryTokens(options.query) : [];

  const matchedEntries = filtering
    ? parsed.entries.filter((e) => matchesFilter(e, refSet, sectionNeedles, tokens))
    : parsed.entries;
  const matchedConflicts = filtering
    ? parsed.openConflicts.filter((e) => matchesFilter(e, refSet, sectionNeedles, tokens))
    : parsed.openConflicts;

  const matchedRefsSet = new Set<string>();
  if (refSet.size > 0) {
    for (const e of [...matchedEntries, ...matchedConflicts]) {
      if (e.id && refSet.has(e.id.toLowerCase())) matchedRefsSet.add(e.id.toLowerCase());
      if (e.hash && refSet.has(e.hash.toLowerCase())) matchedRefsSet.add(e.hash.toLowerCase());
      for (const f of e.folds ?? []) if (refSet.has(f.toLowerCase())) matchedRefsSet.add(f.toLowerCase());
    }
  }

  if (filtering && matchedEntries.length === 0 && matchedConflicts.length === 0) {
    return {
      markdown: "",
      entries: [],
      openConflicts: [],
      matchedRefs: [],
      totalEntries: parsed.entries.length,
      supersededCount: parsed.supersededCount,
      structured: true,
    };
  }

  const renderOne =
    options.mode === "raw"
      ? (e: ConsultEntry) => e.raw
      : options.mode === "index"
        ? renderEntryIndex
        : renderEntryCompact;

  const parts: string[] = [];
  const mainBody = renderGrouped(matchedEntries, renderOne, false);
  if (mainBody !== "") parts.push(mainBody);
  else if (!filtering && matchedConflicts.length === 0) parts.push("## Current\n\n(no entries yet)");

  if (matchedConflicts.length > 0) {
    parts.push(`## Open conflicts\n\n${matchedConflicts.map(renderOne).join("\n")}`);
  }

  const rendered = `${parts.join("\n\n")}\n`;
  return {
    markdown: rendered,
    entries: matchedEntries,
    openConflicts: matchedConflicts,
    matchedRefs: [...matchedRefsSet],
    totalEntries: parsed.entries.length,
    supersededCount: parsed.supersededCount,
    structured: true,
  };
}
