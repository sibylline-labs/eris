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
/** Refuse an `--impact` below the change's floor unless the receipt carries a human grant. */
export declare function refuseBelowFloor(cls: UClass | undefined, impact: ChangeImpact | null, authorized: string | undefined): void;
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
/** The replacement declarations across each gate's latest receipt (`e.kind === "text"`). */
export declare function declaredReplaces(receipts: ReadonlyArray<GateReceipt>): DeclaredReplaces;
/** Active replacement targets declared across each gate's latest receipt (anything other than `replaces: none <reason>`). */
export declare function activeReplaces(receipts: ReadonlyArray<GateReceipt>): ReadonlySet<string>;
/**
 * The `replaces: <ref>` evidence a floor gate's receipt adds for replacements `changeImpact`
 * reports that neither `given` nor `prior` already declare. Suppressed when `given` (or `prior`,
 * with no active replacements) explicitly declares `replaces: none <reason>`.
 */
export declare function replacesEvidence(impact: ChangeImpact | null, given: ReadonlyArray<string>, prior?: ReadonlyArray<GateReceipt>): string[];
/** Replacements reported by `changeImpact` that no receipt declares (nor clears with `replaces: none <reason>`). */
export declare function undeclaredReplaces(impact: ChangeImpact, receipts: ReadonlyArray<GateReceipt>): string[];
export interface ImpactVerdict {
    readonly status: "pass" | "refused" | "below" | "undeclared";
    /** The class the floor requirements are read at: the issue's own, or the computed floor when that is higher and ungranted. */
    readonly held: UClass | undefined;
    readonly failing: ReadonlyArray<string>;
}
/** Hold an issue's class and declared doors to what its change computes to. `classed` are the receipts carrying class/grant state (ordered oldest first per gate, or pre-filtered to each gate's latest). */
export declare function judgeImpact(impact: ChangeImpact, cls: UClass | undefined, classed: ReadonlyArray<GateReceipt>, receipts: ReadonlyArray<GateReceipt>): ImpactVerdict;
