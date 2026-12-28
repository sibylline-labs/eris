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

/** An absent field and an empty list are the same fact: neither holds anything. */
function show(value: unknown): string | null {
  if (value === undefined || value === null || (Array.isArray(value) && value.length === 0)) return null;
  if (typeof value === "string") return value;
  return Array.isArray(value) && value.every((v) => typeof v === "string") ? value.join(",") : JSON.stringify(value);
}

export const changesOf = (before: Facts, after: Facts): ReadonlyArray<Change> =>
  [...new Set([...before.keys(), ...after.keys()])]
    .map((field) => ({ field, from: show(before.get(field)), to: show(after.get(field)) }))
    .filter((c) => c.from !== c.to);

export const changeLine = (c: Change): string => `${c.field}: ${c.from ?? "(none)"} -> ${c.to ?? "(none)"}`;
export const changeRow = (c: Change): string[] => [c.field, c.from ?? "-", c.to ?? "-"];
export const NO_CHANGE = "no change: nothing was sent";
