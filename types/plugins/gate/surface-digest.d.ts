/**
 * surface-digest.ts — `eris surface digest`: the roll-up of unlocked one-way actions the TPM pulse
 * prints. One row per registry surface: the `unlocked-<action>` receipts on its ledger inside the
 * window, and whether it is locked.
 */
import { type GatesEndpoint, type RetryOpts, type SurfacesFile } from "../../packages/gates-contract/src/index";
import { type UnlockAction } from "./ledger";
export interface DigestRow {
    readonly name: string;
    readonly ledger: string | undefined;
    readonly counts: Readonly<Record<UnlockAction, number>>;
    readonly lock: "locked" | "open" | "-";
}
export interface Digest {
    readonly rows: ReadonlyArray<DigestRow>;
    /** The one line the pulse prints. */
    readonly line: string;
}
/** The registry's surfaces against their ledgers, for receipts created at or after `now - sinceMs`. */
export declare function surfaceDigest(ep: GatesEndpoint, retry: RetryOpts, registry: SurfacesFile, sinceMs: number, now: Date): Promise<Digest>;
