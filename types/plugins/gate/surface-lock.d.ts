/**
 * surface-lock.ts — the per-surface kill switch behind `eris surface lock | unlock`: a lock is a
 * `surface-lock` receipt on the surface's ledger issue (`ledger:` in the registry), recorded through the
 * gates client like any gate receipt, and `lockState` (ledger.ts) reads the latest one fail-closed.
 *
 * Locking and lifting are both control writes, so both need a human `--authorized` grant: a `doctrine:`
 * grant, or none, is refused before anything is read or sent.
 */
import { type GateActor } from "../../packages/gates-contract/src/index";
import type { ReceiptLink } from "./index";
import { type WriteRun } from "./record";
/** A surface of the registry at `registry` (relative to `cwd`) and the ledger that holds its lock, or a usage refusal. */
export declare function surfaceLedger(cwd: string, registry: string, name: string): {
    readonly file: string;
    readonly ledger: string;
};
export interface SetLockInput {
    readonly name: string;
    readonly to: "locked" | "open";
    readonly reason: string;
    readonly authorized: string | undefined;
    readonly registry: string;
    readonly actor: string;
    readonly actorInfo?: GateActor | undefined;
    readonly receiptLink?: ReceiptLink | null | undefined;
}
export type SetLock = {
    readonly kind: "noop";
    readonly ledger: string;
} | {
    readonly kind: "recorded";
    readonly ledger: string;
    readonly commentId: string;
    readonly recordSha256?: string | undefined;
    readonly linkUrl?: string | undefined;
    readonly linkMismatch?: true | undefined;
};
/** Locks or lifts one surface. A surface already in the target state records nothing (`noop`). */
export declare function setLock(run: WriteRun, input: SetLockInput): Promise<SetLock>;
