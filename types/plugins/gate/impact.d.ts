/**
 * impact.ts — what a change owes by the external doors it reaches, read through the build's
 * `GateDefaults.changeImpact` (absent in the public build: nothing here applies).
 *
 * The build reports facts about the diff; this module holds an issue's receipts to them:
 *   - a class below the computed floor needs a human grant (`record` refuses it, `check` fails it);
 *   - a door the change adds is written as an `ingress:` line on a floor gate's receipt, because the
 *     diff is gone once it merges and `first-contact` is owed at the later `deployed` check.
 */
import { type GateReceipt, type UClass } from "../../packages/gates-contract/src/index";
import type { ChangeImpact } from "./index";
export declare const isFloorGate: (gate: string) => boolean;
/** Parse `ingress: <door>` declarations from already-cleaned evidence lines. */
export declare function parseIngressLines(lines: ReadonlyArray<string>): ReadonlySet<string>;
/** The doors declared by each gate's latest receipt (when `PASS` or `AMENDED`, ordered by server `created_at`) with a verified `ingress: <name>` text line. */
export declare function declaredIngress(receipts: ReadonlyArray<GateReceipt>, receiptAt: ReadonlyMap<GateReceipt, string>, opts?: {
    readonly issue?: string | undefined;
}): ReadonlySet<string>;
/**
 * Sticky ingress declarations across every receipt of an issue (`evidenceLines` normalized via
 * `parseIngressLines`): used at `deployed` / `first-contact` so a later empty or blocking receipt
 * cannot erase a pre-merge ingress obligation once the diff is gone.
 */
export declare function anyDeclaredIngress(receipts: ReadonlyArray<GateReceipt>, opts?: {
    readonly issue?: string | undefined;
}): ReadonlySet<string>;
/**
 * Refuse an `--impact` below the change's floor unless a non-skip receipt carries a human grant,
 * validate any caller-supplied `impact-floor-waived:` lines, and return the `impact-floor-waived: <floor>`
 * evidence line to attach when a human grant waives the computed floor.
 */
export declare function refuseBelowFloor(cls: UClass | undefined, impact: ChangeImpact | null, authorized: string | undefined, opts?: {
    readonly forSkip?: boolean | undefined;
    readonly hasMandate?: boolean | undefined;
    readonly given?: ReadonlyArray<string> | undefined;
}): string[];
/** The `ingress: <door>` evidence a floor gate's receipt adds for the doors `given` does not already name. */
export declare function ingressEvidence(impact: ChangeImpact | null, given: ReadonlyArray<string>): string[];
export interface DeclaredReplaces {
    /** Active replacement targets declared across receipts (excluding `replaces: none <reason>`). */
    readonly targets: ReadonlySet<string>;
    /** True when at least one receipt carries an explicit `replaces: none <reason>` declaration. */
    readonly noneDeclared: boolean;
}
/** Parse `replaces:` declarations from already-cleaned evidence lines. */
export declare function parseReplacesLines(lines: ReadonlyArray<string>): DeclaredReplaces;
/**
 * Replacement declarations across receipts, ordered strictly by server `created_at` (`receiptAt`):
 * - `targets` reads each gate's latest `PASS`/`AMENDED` receipt so a later `BLOCKING`/`SKIPPED`
 *   never erases an active parity obligation;
 * - `noneDeclared` reads only gates whose overall latest receipt is `PASS`/`AMENDED` with verified
 *   text digests, so a retracted/blocked gate or tampered text never clears `@parity undeclared`.
 */
export declare function declaredReplaces(receipts: ReadonlyArray<GateReceipt>, receiptAt: ReadonlyMap<GateReceipt, string>, opts?: {
    readonly issue?: string | undefined;
}): DeclaredReplaces;
/** Active replacement targets declared across each gate's latest `PASS` / `AMENDED` receipt (anything other than `replaces: none <reason>`), ordered strictly by server `created_at` (`receiptAt`). */
export declare function activeReplaces(receipts: ReadonlyArray<GateReceipt>, receiptAt: ReadonlyMap<GateReceipt, string>, opts?: {
    readonly issue?: string | undefined;
}): ReadonlySet<string>;
/**
 * The `replaces: <ref>` evidence a floor gate's receipt adds for replacements `changeImpact`
 * reports that neither `given` nor another gate's receipt in `prior` declares. A floor gate's own
 * declarations do not count: the receipt being recorded supersedes them, and `undeclaredReplaces`
 * reads only the latest. Suppressed when `given` (or a gate off the floor, with no active
 * replacements on the issue) explicitly declares `replaces: none <reason>` on a `PASS`/`AMENDED` receipt.
 */
export declare function replacesEvidence(impact: ChangeImpact | null, given: ReadonlyArray<string>, prior?: ReadonlyArray<GateReceipt>, receiptAt?: ReadonlyMap<GateReceipt, string>, opts?: {
    readonly issue?: string | undefined;
}): string[];
/** Replacements reported by `changeImpact` that no passing receipt declares (nor clears with `replaces: none <reason>`), ordered strictly by server `created_at` (`receiptAt`). */
export declare function undeclaredReplaces(impact: ChangeImpact, receipts: ReadonlyArray<GateReceipt>, receiptAt: ReadonlyMap<GateReceipt, string>, opts?: {
    readonly issue?: string | undefined;
}): string[];
export interface ImpactVerdict {
    readonly status: "pass" | "refused" | "below" | "undeclared";
    /** The class the floor requirements are read at: the issue's own, or the computed floor when that is higher (or unset) and ungranted. */
    readonly held: UClass | undefined;
    readonly failing: ReadonlyArray<string>;
}
export interface JudgeImpactOptions {
    /** Expected issue key (verified against `receipt.issue` and v3 `gate:lower_impact` scope). */
    readonly issue?: string | undefined;
    /** The org's prose cutover instant (`prose_cutover_at`): at or after it, un-stamped prose floor waivers fail closed. */
    readonly proseCutoverAt?: string | undefined;
    /** Require a matching v3 `gate:lower_impact` `MandateStamp` regardless of `proseCutoverAt`. */
    readonly requireMandate?: boolean | undefined;
}
/** Hold an issue's class and declared doors to what its change computes to. Receipts are ordered strictly by server `created_at` via `receiptAt` (missing/unparseable timestamps fail closed). */
export declare function judgeImpact(impact: ChangeImpact, cls: UClass | undefined, classed: ReadonlyArray<GateReceipt>, receipts: ReadonlyArray<GateReceipt>, receiptAt: ReadonlyMap<GateReceipt, string>, opts?: JudgeImpactOptions): ImpactVerdict;
