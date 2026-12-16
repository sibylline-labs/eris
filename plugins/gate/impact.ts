/**
 * impact.ts — what a change owes by the external doors it reaches, read through the build's
 * `GateDefaults.changeImpact` (absent in the public build: nothing here applies).
 *
 * The build reports facts about the diff; this module holds an issue's receipts to them:
 *   - a class below the computed floor needs a human grant (`record` refuses it, `check` fails it);
 *   - a door the change adds is written as an `ingress:` line on a floor gate's receipt, because the
 *     diff is gone once it merges and `first-contact` is owed at the later `deployed` check.
 */

import { FLOOR_GATES, type GateReceipt, isHumanGrant, U_CLASSES, type UClass } from "eris/gates-contract";
import { precondition } from "./failure";
import type { ChangeImpact } from "./index";
import { evidenceLines, INGRESS_LINE } from "./shape";

export const isFloorGate = (gate: string): boolean => (FLOOR_GATES as readonly string[]).includes(gate);

const below = (cls: UClass, floor: UClass): boolean => U_CLASSES.indexOf(cls) < U_CLASSES.indexOf(floor);

/** One line of a build's text: a newline in it can forge neither an evidence line nor a failure-block line. */
const oneLine = (s: string): string => s.replace(/\s+/g, " ").trim();

const why = (impact: ChangeImpact): string => (impact.reason !== undefined ? ` (${oneLine(impact.reason)})` : "");

/** The doors the receipts declare with an `ingress: <name>` line. */
function declaredIngress(receipts: ReadonlyArray<GateReceipt>): ReadonlySet<string> {
  const texts = receipts.flatMap((r) => r.evidence.flatMap((e) => (e.kind === "text" ? [e.content] : [])));
  return new Set(evidenceLines(texts).filter((l) => INGRESS_LINE.test(l)).map((l) => l.slice(l.indexOf(":") + 1).trim()));
}

/** Refuse an `--impact` below the change's floor unless the receipt carries a human grant. */
export function refuseBelowFloor(cls: UClass | undefined, impact: ChangeImpact | null, authorized: string | undefined): void {
  const floor = impact?.floor;
  if (impact === null || cls === undefined || floor === undefined || !below(cls, floor) || isHumanGrant(authorized?.trim())) return;
  precondition(
    "gate-impact-below-floor",
    `--impact ${cls} is below the ${floor} this change computes to${why(impact)}; nothing was recorded`,
    `Record --impact ${floor} or higher, or pass the human grant that accepts the lower class: --authorized "<name> asked: <request>".`,
  );
}

/** The `ingress: <door>` evidence a floor gate's receipt adds for the doors `given` does not already name. */
export function ingressEvidence(impact: ChangeImpact | null, given: ReadonlyArray<string>): string[] {
  const named = new Set(evidenceLines(given));
  return [...new Set((impact?.ingress ?? []).map((door) => `ingress: ${oneLine(door)}`))].filter((l) => !named.has(l));
}

export interface ImpactVerdict {
  readonly status: "pass" | "refused" | "below" | "undeclared";
  /** The class the floor requirements are read at: the issue's own, or the computed floor when that is higher and ungranted. */
  readonly held: UClass | undefined;
  readonly failing: ReadonlyArray<string>;
}

/** Hold an issue's class and declared doors to what its change computes to. `classed` are the receipts that state a class. */
export function judgeImpact(impact: ChangeImpact, cls: UClass | undefined, classed: ReadonlyArray<GateReceipt>, receipts: ReadonlyArray<GateReceipt>): ImpactVerdict {
  const refused = impact.refusals.map((r) => `refused: ${oneLine(r)}`);
  const granted = classed.some((r) => r.user_impact === cls && isHumanGrant(r.authorized));
  const floor = impact.floor;
  const under = cls !== undefined && floor !== undefined && below(cls, floor) && !granted;
  const named = declaredIngress(receipts);
  const undeclared = impact.ingress.map(oneLine).filter((door) => !named.has(door));
  return {
    status: refused.length > 0 ? "refused" : under ? "below" : undeclared.length > 0 ? "undeclared" : "pass",
    held: under ? floor : cls,
    failing: [
      ...refused,
      ...(under ? [`the issue's class ${cls} is below the computed ${floor}${why(impact)} with no human grant`] : []),
      ...(undeclared.length > 0 ? [`the change adds external door(s) no receipt declares: ${undeclared.join(", ")}`] : []),
    ],
  };
}
