/**
 * Readable entry IDs (`ACME-P3`, the third entry under prefix `ACME-P`), allocated from the doc body alone: the
 * next ID is one more than the highest already present, so allocation needs no state beyond the doc. Two writers
 * allocating from the same body get the same ID; the caller serialises writes per doc.
 */
export declare class EntryIdError extends Error {
    readonly prefix: string;
    constructor(prefix: string);
}
/** A project key in a readable entry ID: an uppercase letter followed by uppercase letters or digits (`ACME`, `V2`). */
export declare const ENTRY_PROJECT_KEY = "[A-Z][A-Z0-9]*";
/**
 * Every ID under `prefix` in `body`, deduplicated and in numeric order. Numbers are canonical: `ACME-P03` is not
 * an ID. A longer stem does not match: `ACME-PX1` is not under `ACME-P`.
 */
export declare function entryIds(body: string, prefix: string): string[];
/** The next ID under `prefix`: one more than the highest present, or `<prefix>1` for a body that has none. */
export declare function nextEntryId(body: string, prefix: string): string;
