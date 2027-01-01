/**
 * surface-lock.ts — the per-surface kill switch behind `eris surface lock | unlock`: a lock is a
 * `surface-lock` receipt on the surface's ledger issue (`ledger:` in the registry), recorded through the
 * gates client like any gate receipt, and `lockState` (ledger.ts) reads the latest one fail-closed.
 *
 * Locking is a human write (`--authorized`). Lifting a lock accepts a direct-root passkey mandate
 * (`--mandate <handle>`, stamped by the gateway as a v3 `surface:unlock` receipt) or, before the org's
 * prose cutover and when Mandate is inactive, a human `--authorized` grant: a `doctrine:` grant, or
 * neither, is refused before anything is read or sent.
 */
import type * as Redacted from "effect/Redacted";
import { type GateActor, type MandateHandle } from "../../packages/gates-contract/src/index";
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
    readonly authorized?: string | undefined;
    /** Validated, redacted passkey mandate handle for `surface:unlock` (`to: "open"` only); `--authorized` beside it rides as non-authoritative evidence context (omitting `receipt.authorized`). */
    readonly mandate?: Redacted.Redacted<MandateHandle> | undefined;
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
    /** True when the lift was sent with a mandate handle and stamped by the store as v3. */
    readonly mandateStamped?: true | undefined;
    readonly linkUrl?: string | undefined;
    readonly linkMismatch?: true | undefined;
};
/** Locks or lifts one surface. A surface already in the target state records nothing (`noop`). */
export declare function setLock(run: WriteRun, input: SetLockInput): Promise<SetLock>;
