/**
 * floor.ts — the user-impact class `eris gate check` holds an issue to. The requirement lists are
 * `USER_IMPACT_FLOOR` in eris/gates-contract, raised by the active posture through `requirementsFor`;
 * nothing here restates them.
 *
 * The agent proposes the class on its receipts (`--impact`). Folded oldest first, a higher class
 * always raises; a lower one lowers only from U0/U1, or on a receipt authorized by a server-stamped
 * v3 `gate:lower_impact` `MandateStamp` (or, before `proseCutoverAt`, a prose human grant
 * `isHumanGrant(authorized)`). The tracker's authorship cannot tell a human from an agent, so the
 * grant or mandate stamp is the only signal.
 */

import {
  GATE_RECEIPT_SCHEMA_V3,
  GUARDED_CLASSES,
  type GateReceipt,
  hasValidLowerImpactStamp,
  isAtOrAfterCutover,
  isHumanGrant,
  U_CLASSES,
  type UClass,
} from "eris/gates-contract";

const rank = (u: UClass): number => U_CLASSES.indexOf(u);
const guarded = (u: UClass): boolean => (GUARDED_CLASSES as readonly UClass[]).includes(u);

export type LowerImpactGrantGap = "no-human-grant" | "prose-grant-retired" | "mandate-scope-mismatch";

export interface LowerImpactGrantOptions {
  /** Expected issue key (verified against `receipt.issue` and v3 `gate:lower_impact` scope). */
  readonly issue?: string | undefined;
  /** The receipt's store `created_at` timestamp (absent fails closed when `proseCutoverAt` is set). */
  readonly at?: string | undefined;
  /** The org's prose cutover instant (`prose_cutover_at`): at or after it, un-stamped prose fails closed. */
  readonly proseCutoverAt?: string | undefined;
  /** Require a matching v3 `gate:lower_impact` `MandateStamp` regardless of `proseCutoverAt`. */
  readonly requireMandate?: boolean | undefined;
}

/**
 * Why `receipt` does not authorize lowering a user-impact class or computed floor to `target`, or `null`
 * when it does: a server-stamped v3 `gate:lower_impact` `MandateStamp` matching `(target, issue)`
 * (a v3 receipt carrying a mismatched or non-passing `mandate` stamp always fails closed and never falls
 * back to prose), or (strictly before `proseCutoverAt` with a known store `created_at` and without
 * `requireMandate`) a prose human grant.
 */
export function lowerImpactGrantGap(
  receipt: GateReceipt,
  target: UClass,
  opts?: LowerImpactGrantOptions,
): LowerImpactGrantGap | null {
  if (opts?.issue !== undefined && receipt.issue !== opts.issue) return "mandate-scope-mismatch";
  if (receipt.schema === GATE_RECEIPT_SCHEMA_V3 && receipt.mandate !== undefined) {
    return hasValidLowerImpactStamp(receipt, target, opts?.issue) ? null : "mandate-scope-mismatch";
  }
  if (receipt.verdict !== "PASS" && receipt.verdict !== "AMENDED") return "no-human-grant";
  if (opts?.requireMandate === true) return "prose-grant-retired";
  if (opts?.proseCutoverAt !== undefined) {
    if (opts.at === undefined || isAtOrAfterCutover(opts.at, opts.proseCutoverAt)) return "prose-grant-retired";
  }
  return isHumanGrant(receipt.authorized) ? null : "no-human-grant";
}

export interface EffectiveClassOptions {
  /** Expected issue key (verified against `receipt.issue` and v3 `gate:lower_impact` scope). */
  readonly issue?: string | undefined;
  /** Map from each receipt to its store `created_at` timestamp (required for pre-cutover prose when `proseCutoverAt` is set). */
  readonly receiptAt?: ReadonlyMap<GateReceipt, string> | undefined;
  /** The org's prose cutover instant (`prose_cutover_at`): at or after it, un-stamped prose fails closed. */
  readonly proseCutoverAt?: string | undefined;
  /** Require a matching v3 `gate:lower_impact` `MandateStamp` regardless of `proseCutoverAt`. */
  readonly requireMandate?: boolean | undefined;
}

export interface IgnoredLowering {
  readonly gate: string;
  readonly from: UClass;
  readonly to: UClass;
  readonly reason: LowerImpactGrantGap;
}

/** The issue's effective class from its receipts, oldest first, and the lowerings refused for want of a valid passing receipt, human grant, or v3 `gate:lower_impact` mandate stamp. */
export function effectiveClass(
  receipts: ReadonlyArray<GateReceipt>,
  opts?: EffectiveClassOptions,
): { cls: UClass | undefined; ignored: IgnoredLowering[] } {
  let cls: UClass | undefined;
  const ignored: IgnoredLowering[] = [];
  for (const r of receipts) {
    if (opts?.issue !== undefined && r.issue !== opts.issue) continue;
    const next = r.user_impact;
    if (next === undefined) continue;
    const passing = r.verdict === "PASS" || r.verdict === "AMENDED";
    if (cls === undefined) {
      if (r.verdict !== "BLOCKING" || guarded(next)) cls = next;
      continue;
    }
    if (rank(next) >= rank(cls)) {
      cls = next;
      continue;
    }
    if (!passing) {
      ignored.push({ gate: r.gate, from: cls, to: next, reason: "no-human-grant" });
      continue;
    }
    if (!guarded(cls)) {
      cls = next;
      continue;
    }
    const gap = lowerImpactGrantGap(r, next, {
      issue: opts?.issue,
      at: opts?.receiptAt?.get(r),
      proseCutoverAt: opts?.proseCutoverAt,
      requireMandate: opts?.requireMandate,
    });
    if (gap === null) cls = next;
    else ignored.push({ gate: r.gate, from: cls, to: next, reason: gap });
  }
  return { cls, ignored };
}
