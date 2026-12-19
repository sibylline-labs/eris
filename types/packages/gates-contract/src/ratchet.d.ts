/**
 * ratchet.ts — the monotone bar's `ratchet` dimension: pure classification of the shrink-only JSON
 * baselines a repo declares in its root `eris.yaml` (`ratchets: [<path>, ...]`). One row per changed
 * leaf, `ratchet\t<file>#<json pointer>\t<field>\t<tighter|wider>\t<detail>`:
 *
 *   - a number going down is tighter, up is wider (`value`);
 *   - a key holding a number added is wider, removed is tighter (`key`);
 *   - a string-array member added is wider, removed is tighter (`member`);
 *   - the file deleted is wider, first added is tighter (`file`);
 *   - a path dropped from `ratchets:` is wider, newly declared is tighter (`declaration`).
 *
 * Any other change (a string, a boolean, a mixed array, a type change, a non-number key removed) reads
 * wider: what the rules do not name as tighter fails closed. Zero filesystem or git I/O; the reader
 * lives in the gate plugin.
 */
import type { Dim } from "./monotone";
/** A declared ratchet file on one side: absent, or its parsed JSON. */
export type RatchetFile = {
    readonly kind: "absent";
} | {
    readonly kind: "json";
    readonly value: unknown;
};
export interface RatchetSide {
    /** The repo-relative paths the root `eris.yaml` lists under `ratchets:` (empty when none). */
    readonly declared: readonly string[];
    /** Every path declared on either side, read on this side. */
    readonly files: ReadonlyMap<string, RatchetFile>;
}
/** The changed rows of every ratchet declared on either side (`same` leaves print nothing, so none are returned). */
export declare function classifyRatchets(base: RatchetSide, head: RatchetSide): Dim[];
