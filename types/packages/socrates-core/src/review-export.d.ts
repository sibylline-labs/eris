/**
 * Compiles the active entries of Canon and a project's Load-Bearing Decisions into review criteria: one
 * delimited block for a `REVIEW.md`, or `{name, instructions}` records for a review tool's own criteria.
 *
 * Pure and deterministic: the output depends on the docs' text only (doc order, no clock, no model).
 * An entry is active when it sits under any `##` section but `## Superseded` and `## Open conflicts`
 * (Canon split into domain sections keeps its entries in force) and its `superseded-by:` is `-` or absent.
 * Entry text is data: it cannot open or close the block's markers.
 */
export declare const REVIEW_BEGIN = "<!-- socrates-review:begin -->";
export declare const REVIEW_END = "<!-- socrates-review:end -->";
/** The longest statement text one entry carries; a longer one is cut and says so. */
export declare const REVIEW_ENTRY_MAX_CHARS = 2000;
/** The longest `REVIEW.md` block; entries past it are counted as omitted, never cut part-way. */
export declare const REVIEW_SECTION_MAX_CHARS = 100000;
/** Linear's limit on one review criterion's instructions. */
export declare const REVIEW_CRITERION_MAX_CHARS = 10000;
export interface ReviewEntry {
    title: string;
    /** The entry's `hash:`, when it has one. */
    hash?: string;
    /** The entry's nested lines that are not metadata, amendments included. */
    statement: string[];
}
export interface ReviewSources {
    canon: readonly ReviewEntry[];
    decisions: readonly ReviewEntry[];
}
export interface ReviewCriterion {
    name: string;
    instructions: string;
}
export interface ReviewCompileOptions {
    /**
     * Public-repo mode: excludes org-wide Canon (compiling project Load-Bearing Decisions only),
     * omits entry hashes and deterministically scrubs private links, tracker keys and internal labels.
     */
    readonly public?: boolean;
}
/** Deterministically strip private links, tracker keys, register/requirements labels, internal paths and hashes from review prose. */
export declare function scrubReviewText(text: string): string;
/** Scrub one entry for public-repo export: drops its hash and scrubs title and statements. Null when nothing remains of the title. */
export declare function scrubReviewEntry(entry: ReviewEntry): ReviewEntry | null;
/** The active entries of one living doc, in document order, or null when it has no section in force to read. */
export declare function activeEntries(markdown: string): ReviewEntry[] | null;
/** The block between the markers, markers included, ending in a newline; `omitted` counts entries past the cap. */
export declare function compileReviewSection(sources: ReviewSources, options?: ReviewCompileOptions): {
    section: string;
    omitted: number;
};
/** The same entries as named criteria, split between entries so none passes the instructions limit. */
export declare function reviewCriteria(sources: ReviewSources, options?: ReviewCompileOptions): ReviewCriterion[];
/**
 * Put `section` into a `REVIEW.md`: over its one marker pair, or appended when it has none. Every byte
 * outside the markers is kept, and a CRLF file stays CRLF. Null when the markers are unpaired, repeated
 * or out of order, since replacing across them could delete a person's text.
 */
export declare function spliceReviewSection(existing: string, section: string): string | null;
