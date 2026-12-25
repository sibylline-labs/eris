/**
 * Keyword plus Levenshtein matching of an entry statement against existing entries: the deterministic dedupe
 * baseline that runs when no semantic matcher is available.
 *
 * A port of the Eris Yaks matcher, with the same normalisation, stopwords, length cap, bands, band-major ranking
 * and lowest-id tie-break, so both products classify the same pair of texts the same way. Pure: nothing here
 * touches storage, the clock or the network, and every function is total on its inputs.
 */
export type NormalizedText = {
    /** Lowercased, punctuation-stripped, whitespace-collapsed, but not stopword-filtered: Levenshtein needs the
     *  connecting words' characters to measure structural similarity. */
    normalized: string;
    /** The same tokens, pruned of stopwords and tokens shorter than 3 characters, for keyword overlap, where a
     *  function word carries no signal and would inflate overlap between unrelated texts. */
    tokens: Set<string>;
};
/**
 * Lowercase, strip punctuation, collapse whitespace, drop stopwords and short tokens. Splitting on any run of
 * non-letter, non-digit characters (Unicode-aware) does the stripping and collapsing in one pass, so
 * `"Device  disconnected!! (again)"` and `"device disconnected again"` tokenize identically.
 */
export declare function normalize(text: string): NormalizedText;
/**
 * Overlap coefficient (`|A ∩ B| / min(|A|, |B|)`), not Jaccard: a terse restatement whose tokens are a subset of a
 * longer entry's should score close to 1, not be diluted by the longer text's extra vocabulary. Either token set
 * empty scores 0, never NaN.
 */
export declare function keywordScore(a: string, b: string): number;
/**
 * The normalized string is truncated to this length before the O(n·m) edit-distance table runs, so a
 * pathological input costs a coarser score, never unbounded CPU on the single-threaded caller.
 */
export declare const LEVENSHTEIN_MAX_INPUT_LENGTH = 256;
/**
 * Edit distance between two texts after `normalize()` and the length cap. Normalizing first keeps this signal
 * comparable to `keywordScore`: both ignore case and punctuation.
 */
export declare function levenshtein(a: string, b: string): number;
/** `1 - distance / maxLength`, in `[0, 1]`; two texts that normalize to the empty string score 1, not NaN. */
export declare function levenshteinSimilarity(a: string, b: string): number;
export type MatchConfig = {
    keyword_strong: number;
    keyword_possible: number;
    levenshtein_strong: number;
    levenshtein_possible: number;
};
/** The Eris Yaks defaults. Callers with an org policy pass their own thresholds. */
export declare const MATCH_DEFAULTS: MatchConfig;
export type MatchKind = "strong" | "possible" | "none";
export type MatchResult = {
    kind: MatchKind;
    /** The winning entry's id, or null when nothing reached the possible band. */
    id: string | null;
    /** The actual scores and which rule fired, as prose a reviewer reads directly. */
    why: string;
};
/** What matching reads from an existing entry: its identity and its text. */
export type MatchCandidate = {
    id: string;
    text: string;
};
/**
 * The single best-matching entry, or `none` when nothing crosses the possible band.
 *
 * A candidate's band is an OR across the two signals: a paraphrase with no shared vocabulary can match on
 * Levenshtein alone, and the same keywords rearranged can match on keyword overlap alone.
 *
 * Ranking is band-major: a strong candidate beats a possible one whatever their raw scores, because a lower-band
 * winner joins the wrong entry. Within a band, ties break by score, then by lowest id, never by input order.
 */
export declare function classifyMatch(text: string, candidates: readonly MatchCandidate[], thresholds: MatchConfig): MatchResult;
