/**
 * impact.ts — what a change owes by the external doors it reaches, read through the build's
 * `GateDefaults.changeImpact` (absent in the public build: nothing here applies).
 *
 * The build reports facts about the diff; this module holds an issue's receipts to them:
 *   - a class below the computed floor needs a human grant (`record` refuses it, `check` fails it);
 *   - a door the change adds is written as an `ingress:` line on a floor gate's receipt, because the
 *     diff is gone once it merges and `first-contact` is owed at the later `deployed` check.
 */

import { FLOOR_GATES, type GateReceipt, isHumanGrant, parseTimestampNs, U_CLASSES, type UClass } from "eris/gates-contract";
import { precondition, stop } from "./failure";
import type { ChangeImpact } from "./index";
import { evidenceLines, INGRESS_LINE, isReplacesNone, REPLACES_LINE } from "./shape";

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

export interface DeclaredReplaces {
  /** Active replacement targets declared across receipts (excluding `replaces: none <reason>`). */
  readonly targets: ReadonlySet<string>;
  /** True when at least one receipt carries an explicit `replaces: none <reason>` declaration. */
  readonly noneDeclared: boolean;
}

/** Parse `replaces:` declarations from already-cleaned evidence lines. */
export function parseReplacesLines(lines: ReadonlyArray<string>): DeclaredReplaces {
  const targets = new Set<string>();
  let noneDeclared = false;
  for (const l of lines) {
    if (!REPLACES_LINE.test(l)) continue;
    const val = oneLine(l.slice(l.indexOf(":") + 1));
    if (val === "") continue;
    if (isReplacesNone(val)) noneDeclared = true;
    else targets.add(val);
  }
  return { targets, noneDeclared };
}

/**
 * Each gate's latest receipt, chosen by `recorded_at` UTC epoch ns (ties go to the later item);
 * fails closed (`gate-contract-mismatch`) on an unparseable `recorded_at`.
 * Callers holding server `created_at` timestamps select per-gate winners from the listing
 * first so server time stays authoritative.
 */
function latestReceiptsByGate(receipts: ReadonlyArray<GateReceipt>): GateReceipt[] {
  const latest = new Map<string, { readonly receipt: GateReceipt; readonly ns: bigint }>();
  for (const r of receipts) {
    const ns = parseTimestampNs(r.recorded_at);
    if (ns === null) {
      stop({
        slug: "gate-contract-mismatch",
        what: `receipt for gate ${r.gate} has an unparseable recorded_at timestamp`,
        fix: "Update eris ('eris update'), or inspect the receipt's recorded_at timestamp.",
        docs: "docs/ERRORS.md#gate-contract-mismatch",
        exit: 3,
      });
    }
    const prev = latest.get(r.gate);
    if (prev === undefined || ns >= prev.ns) latest.set(r.gate, { receipt: r, ns });
  }
  return [...latest.values()].map((x) => x.receipt);
}

/** The replacement declarations across each gate's latest receipt (`e.kind === "text"`). */
export function declaredReplaces(receipts: ReadonlyArray<GateReceipt>): DeclaredReplaces {
  const texts = latestReceiptsByGate(receipts).flatMap((r) => r.evidence.flatMap((e) => (e.kind === "text" ? [e.content] : [])));
  return parseReplacesLines(evidenceLines(texts));
}

/** Active replacement targets declared across each gate's latest receipt (anything other than `replaces: none <reason>`). */
export function activeReplaces(receipts: ReadonlyArray<GateReceipt>): ReadonlySet<string> {
  return declaredReplaces(receipts).targets;
}

/**
 * The `replaces: <ref>` evidence a floor gate's receipt adds for replacements `changeImpact`
 * reports that neither `given` nor `prior` already declare. Suppressed when `given` (or `prior`,
 * with no active replacements) explicitly declares `replaces: none <reason>`.
 */
export function replacesEvidence(
  impact: ChangeImpact | null,
  given: ReadonlyArray<string>,
  prior: ReadonlyArray<GateReceipt> = [],
): string[] {
  const refs = [...new Set((impact?.replaces ?? []).map(oneLine).filter((r) => r !== ""))];
  if (refs.length === 0) return [];
  const givenDecl = parseReplacesLines(evidenceLines(given));
  if (givenDecl.noneDeclared && givenDecl.targets.size === 0) return [];
  const priorDecl = declaredReplaces(prior);
  if (priorDecl.noneDeclared && givenDecl.targets.size === 0 && priorDecl.targets.size === 0) return [];
  const known = new Set([...priorDecl.targets, ...givenDecl.targets]);
  return refs.filter((ref) => !known.has(ref)).map((ref) => `replaces: ${ref}`);
}

/** Replacements reported by `changeImpact` that no receipt declares (nor clears with `replaces: none <reason>`). */
export function undeclaredReplaces(impact: ChangeImpact, receipts: ReadonlyArray<GateReceipt>): string[] {
  const refs = [...new Set((impact.replaces ?? []).map(oneLine).filter((r) => r !== ""))];
  if (refs.length === 0) return [];
  const decl = declaredReplaces(receipts);
  if (decl.noneDeclared && decl.targets.size === 0) return [];
  return refs.filter((ref) => !decl.targets.has(ref));
}

export interface ImpactVerdict {
  readonly status: "pass" | "refused" | "below" | "undeclared";
  /** The class the floor requirements are read at: the issue's own, or the computed floor when that is higher and ungranted. */
  readonly held: UClass | undefined;
  readonly failing: ReadonlyArray<string>;
}

/** Hold an issue's class and declared doors to what its change computes to. `classed` are the receipts carrying class/grant state (ordered oldest first per gate, or pre-filtered to each gate's latest). */
export function judgeImpact(impact: ChangeImpact, cls: UClass | undefined, classed: ReadonlyArray<GateReceipt>, receipts: ReadonlyArray<GateReceipt>): ImpactVerdict {
  const refused = impact.refusals.map((r) => `refused: ${oneLine(r)}`);
  const latestByGate = new Map<string, GateReceipt>();
  for (const r of classed) latestByGate.set(r.gate, r);
  const granted = [...latestByGate.values()].some((r) => (r.verdict === "PASS" || r.verdict === "AMENDED") && r.user_impact === cls && isHumanGrant(r.authorized));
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
