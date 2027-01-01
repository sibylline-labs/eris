/**
 * ledger.ts — what the unlock decision reads and writes off a surface's ledger issue (`ledger:` in
 * the registry): whether the surface is locked, how much of its change budget is spent, which heads
 * an `unlocked-<action>` announcement names, and `announceUnlocked` for `--unlock <action> --announce`.
 *
 * A lock is a `surface-lock` receipt on the ledger, and the latest one decides. It reads fail-closed:
 * the lock reader never judges the receipt's artifact, only an `AMENDED` receipt carrying a human grant
 * lifts it, and a payload that names the gate and ledger but does not decode is a lock nothing lifts.
 *
 * Announcements are idempotent two ways: a passing receipt since the ledger's baseline already
 * carrying an `issue:`/`head:` line for this head (or a head bound to it) is skipped, and the comment
 * id is derived from `(ledger, action, head, baseline)` via a name-based v5 UUID so two concurrent
 * announces collapse at the store's replay rule instead of both spending the budget.
 */
import { type GateActor, type GateReceipt, type GatesEndpoint, type ListedReceipt, type ReceiptListingRead, type RetryOpts, type UNLOCK_ACTIONS } from "../../packages/gates-contract/src/index";
import { type Git } from "./git";
import type { ReceiptLink } from "./index";
import { type NoticeSink } from "./notice";
/** The gate a lock or its lift is recorded under, on the surface's ledger. */
export declare const SURFACE_LOCK_GATE = "surface-lock";
export type UnlockAction = (typeof UNLOCK_ACTIONS)[number];
/** The receipts an unlocked action records on the ledger; each one spends the change budget. */
export declare const UNLOCKED_GATES: Readonly<Record<UnlockAction, string>>;
export interface LockState {
    readonly locked: boolean;
    /** The store's timestamp of the deciding receipt; absent when the surface was never locked. */
    readonly at?: string | undefined;
    readonly actor?: string | undefined;
    readonly reason?: string | undefined;
}
export interface LockStateOptions {
    /** The surface name being checked (required to verify a v3 `surface:unlock` `MandateStamp`). */
    readonly surface?: string | undefined;
    /** The org's prose cutover instant (`prose_cutover_at` from the ledger listing): at or after it, un-stamped prose fails closed (stays locked). */
    readonly proseCutoverAt?: string | undefined;
    /** Require a matching direct-root v3 `surface:unlock` `MandateStamp` regardless of `proseCutoverAt`. */
    readonly requireMandate?: boolean | undefined;
    /** Require a direct human passkey root (`id === root_id`) on a v3 `surface:unlock` stamp (default: `true`). */
    readonly directRootOnly?: boolean | undefined;
}
/** Whether `ledger`'s surface is locked: its latest `surface-lock` receipt by the store's UTC epoch ns; none is open; unparseable timestamps fail closed as locked. */
export declare function lockState(ledger: string, receipts: ReadonlyArray<ListedReceipt>, opts?: LockStateOptions): LockState;
/** Fail closed (`gate-contract-mismatch`, exit 3) on an open machine-managed surface ledger with invalid receipt markers or undecodable rows. */
export declare function assertOpenLedgerIntegrity(ledger: string, surface: string, listing: ReceiptListingRead, action?: "open" | "digest" | "unlock"): void;
/** `Nov-09` (this year) or `Nov-09-2025`, the form a human reads a date in. */
export declare function monDd(iso: string, now: Date): string;
/** `unlocked-<action>` receipts on the ledger created after the baseline: the budget spent (unparseable timestamps and undecodable `unlocked-*` rows fail closed by counting). */
export declare function countUnlocked(ledger: string, receipts: ReadonlyArray<ListedReceipt>, since: string): number;
export interface BudgetSlotResult {
    readonly spent: number;
    readonly withinBudget: boolean;
    /** 1-based deterministic rank of the earliest matching own receipt by store `(createdAt ns, comment_id)` order, when present and timestamped. */
    readonly rank?: number | undefined;
}
/**
 * Deterministic store-order budget ranking for `ownReceipts` among all post-baseline `unlocked-*`
 * spending receipts on `ledger`: orders by store `createdAt` UTC epoch ns ascending, tie-breaking
 * by code-point `comment_id` ascending. Fails closed (`withinBudget: false`) when `budget <= 0`,
 * `since` is unparseable, `ownReceipts` is empty or undated, or an unparseable-timestamp row or
 * duplicate `(createdAt, comment_id)` tie pushes the best own slot past `budget`.
 */
export declare function budgetSlotStatus(ledger: string, receipts: ReadonlyArray<ListedReceipt>, since: string, budget: number, ownReceipts: ReadonlyArray<ListedReceipt>): BudgetSlotResult;
/** `issue`'s `unlocked-<action>` announcements on `ledger` created after `since`, one entry of heads per receipt. */
export declare function announcedHeads(receipts: ReadonlyArray<ListedReceipt>, ledger: string, action: UnlockAction, issue: string, since: string): string[][];
/** A name-based (v5) UUID: the same `name` always yields the same comment id. */
export declare function commentIdFor(name: string): string;
export interface AnnouncedSurface {
    readonly name: string;
    readonly ledger: string;
    readonly budget: number;
    /** The store's timestamp of the ledger's `audit-surfaces` baseline: the budget counts from it. */
    readonly baselineAt: string;
}
/** A surface whose kill-switch lock must be re-read during announcement without spending its budget (e.g. `reachOnly` or `governedSurfaces`). */
export interface LockCheckSurface {
    readonly name: string;
    readonly ledger: string;
}
export interface AnnounceInput {
    readonly ep: GatesEndpoint;
    readonly action: UnlockAction;
    readonly issue: string;
    readonly head: string;
    readonly surfaces: ReadonlyArray<AnnouncedSurface>;
    /** Additional surfaces with ledgers (e.g. reach-only or governed surfaces) whose locks must be re-read before writing and before returning `recorded`, without spending their budget. */
    readonly lockSurfaces?: ReadonlyArray<LockCheckSurface> | undefined;
    /** Every bar gate that passed, with the latest receipt that passed it, and each earlier review it carried. */
    readonly bar: ReadonlyArray<{
        readonly gate: string;
        readonly id: string | undefined;
        readonly receipt: GateReceipt | undefined;
    }>;
    readonly posture: string;
    /** The PR's registry, the artifact every announcement binds. */
    readonly registryFile: string;
    readonly actor: string;
    readonly actorInfo?: GateActor | undefined;
    readonly cwd: string;
    /** The repo root, where an earlier announcement's head is checked for binding to `head`. */
    readonly top: string;
    readonly g: Git;
    readonly now: Date;
    readonly readRetry: RetryOpts;
    readonly writeRetry: RetryOpts;
    readonly receiptLink?: ReceiptLink | null | undefined;
    /** Where the announcement is also raised as an ask; absent raises none. */
    readonly notice?: Omit<NoticeSink, "ep"> | undefined;
    readonly out: (line: string) => void;
    readonly warn: (line: string) => void;
}
export interface BudgetExhaustedSurface {
    readonly name: string;
    readonly ledger: string;
    readonly spent: number;
    readonly budget: number;
    /** 1-based deterministic store-order rank when an own announcement exists past `budget`. */
    readonly rank?: number | undefined;
}
export type Announced = {
    readonly kind: "recorded";
} | {
    readonly kind: "locked";
    readonly names: ReadonlyArray<string>;
    readonly partial?: true | undefined;
} | {
    readonly kind: "budget-exhausted";
    readonly surfaces: ReadonlyArray<BudgetExhaustedSurface>;
    readonly partial?: true | undefined;
};
/** All passing `gate` receipts in `existing` created after `since` that announce `issue` at `head` or a head bound to it. */
export declare function matchingAnnouncements(existing: ReadonlyArray<ListedReceipt>, gate: string, issue: string, ledger: string, head: string, g: Git, top: string, since: string | undefined): Promise<ListedReceipt[]>;
/**
 * Records the announcement of an unlocked action. Re-reads each distinct ledger (including any
 * additional `lockSurfaces` such as reach-only or governed surfaces with ledgers) before writing:
 * a lock recorded since the decision was read turns it into `locked`, undecodable structured rows
 * or `invalid > 0` broken receipt markers on open ledgers fail closed (`gate-contract-mismatch`),
 * and a change budget exhausted on any unannounced surface (or an already-recorded announcement
 * ranked past `budget`) turns it into `budget-exhausted` before anything is written. After each
 * ledger write the cached listing is refreshed so surfaces sharing a ledger never act on stale
 * data, concurrent budget overshoots fail closed deterministically by store `(createdAt, id)`
 * order so at most `budget` writers receive `recorded`, and all surface locks and budget slots are
 * re-verified after writes before returning `recorded`.
 */
export declare function announceUnlocked(input: AnnounceInput): Promise<Announced>;
