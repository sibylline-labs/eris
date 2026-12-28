/**
 * Pure read-time projections over Socrates living docs (`canon`, `lbd`, `ka`, `practices`, `retro`,
 * `one_pager`): compact rendering (active statements + amendments, metadata and superseded entries
 * omitted), one-line index rendering for progressive disclosure, and deterministic entry filtering
 * by ref (`--get`), section (`--section`), or keyword query (`--query`).
 *
 * Pure and Web-API-only: shared by the `eris socrates consult` CLI and Cloudflare Workers
 * (`apps/socrates`, `apps/mcp`). Never invents content and never hides `## Open conflicts`.
 */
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
/** Parse a Socrates living doc into structured active entries, open conflicts, and superseded count. */
export declare function parseConsultDoc(markdown: string): ParsedConsultDoc;
/**
 * Project one living doc according to `options` (`compact`, `index`, or `raw`, with optional
 * `--get` / `--section` / `--query` filters).
 */
export declare function renderConsultDoc(markdown: string, options: ConsultViewOptions): ConsultViewResult;
