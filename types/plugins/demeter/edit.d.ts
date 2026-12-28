/**
 * edit.ts: what an in-place edit changes, worked out from the record as read and stated before anything is sent.
 * An edit is a whole-record PUT, so its change is a comparison of the two records, never a list of the flags passed.
 */
/** One field as it stands and as the edit leaves it; null when it holds nothing. */
export interface Change {
    readonly field: string;
    readonly from: string | null;
    readonly to: string | null;
}
/** What `--dry-run` answers. `secret` is there for a connector alone. */
export interface DryRun {
    readonly dry_run: true;
    readonly changes: ReadonlyArray<Change>;
    readonly secret?: "none" | "kept" | "needed" | "deleted";
}
export type Facts = ReadonlyMap<string, unknown>;
export declare const changesOf: (before: Facts, after: Facts) => ReadonlyArray<Change>;
export declare const changeLine: (c: Change) => string;
export declare const changeRow: (c: Change) => string[];
export declare const NO_CHANGE = "no change: nothing was sent";
