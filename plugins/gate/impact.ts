/**
 * impact.ts — what a change owes by the external doors it reaches, read through the build's
 * `GateDefaults.changeImpact` (absent in the public build: nothing here applies).
 *
 * The build reports facts about the diff; this module holds an issue's receipts to them:
 *   - a class below the computed floor needs a human grant (`record` refuses it, `check` fails it);
 *   - a door the change adds is written as an `ingress:` line on a floor gate's receipt, because the
 *     diff is gone once it merges and `first-contact` is owed at the later `deployed` check.
 */

import { FLOOR_GATES, type GateReceipt, isHumanGrant, parseTimestampNs, sha256Hex, U_CLASSES, type UClass } from "eris/gates-contract";
import { precondition, stop } from "./failure";
import { lowerImpactGrantGap } from "./floor";
import type { ChangeImpact } from "./index";
import { evidenceLines, INGRESS_LINE, isReplacesNone, REPLACES_LINE } from "./shape";

export const isFloorGate = (gate: string): boolean => (FLOOR_GATES as readonly string[]).includes(gate);

const below = (cls: UClass, floor: UClass): boolean => U_CLASSES.indexOf(cls) < U_CLASSES.indexOf(floor);
const U_CLASS_SET: ReadonlySet<string> = new Set(U_CLASSES);
const IMPACT_FLOOR_WAIVED_LINE = /^impact-floor-waived:/i;

/** One line of a build's text: a newline in it can forge neither an evidence line nor a failure-block line. */
const oneLine = (s: string): string => s.replace(/\s+/g, " ").trim();

const why = (impact: ChangeImpact): string => (impact.reason !== undefined ? ` (${oneLine(impact.reason)})` : "");

/** Parse one `impact-floor-waived: <UClass>` line, or null when malformed. */
function parseWaivedFloorLine(line: string): UClass | null {
  const val = oneLine(line.slice(line.indexOf(":") + 1));
  return U_CLASS_SET.has(val) ? (val as UClass) : null;
}

/** Inline text evidence items whose content matches their recorded sha256 digest. */
function verifiedTextEvidence(r: GateReceipt): string[] {
  return r.evidence.flatMap((e) => (e.kind === "text" && sha256Hex(e.content) === e.sha256 ? [e.content] : []));
}

/** True when any inline text evidence item on `r` fails its recorded sha256 digest. */
function hasTamperedTextEvidence(r: GateReceipt): boolean {
  return r.evidence.some((e) => e.kind === "text" && sha256Hex(e.content) !== e.sha256);
}

/**
 * The lowest `impact-floor-waived: <UClass>` floor a receipt's verified text evidence explicitly
 * binds, or undefined when none is declared, any text evidence has a broken digest, or any
 * declaration is malformed (fail closed).
 */
function waivedFloorOf(r: GateReceipt): UClass | undefined {
  if (hasTamperedTextEvidence(r)) return undefined;
  const texts = verifiedTextEvidence(r);
  const lines = evidenceLines(texts).filter((l) => IMPACT_FLOOR_WAIVED_LINE.test(l));
  if (lines.length === 0) return undefined;
  let min: UClass | undefined;
  for (const l of lines) {
    const parsed = parseWaivedFloorLine(l);
    if (parsed === null) return undefined;
    if (min === undefined || below(parsed, min)) min = parsed;
  }
  return min;
}

/** Parse `ingress: <door>` declarations from already-cleaned evidence lines. */
export function parseIngressLines(lines: ReadonlyArray<string>): ReadonlySet<string> {
  const doors = new Set<string>();
  for (const l of lines) {
    if (!INGRESS_LINE.test(l)) continue;
    const door = oneLine(l.slice(l.indexOf(":") + 1));
    if (door !== "") doors.add(door);
  }
  return doors;
}

/** The doors declared by each gate's latest receipt (when `PASS` or `AMENDED`, ordered by server `created_at`) with a verified `ingress: <name>` text line. */
export function declaredIngress(
  receipts: ReadonlyArray<GateReceipt>,
  receiptAt: ReadonlyMap<GateReceipt, string>,
  opts?: { readonly issue?: string | undefined },
): ReadonlySet<string> {
  const scoped = opts?.issue === undefined ? receipts : receipts.filter((r) => r.issue === opts.issue);
  const texts = latestReceiptsByGate(scoped, receiptAt)
    .filter((r) => r.verdict === "PASS" || r.verdict === "AMENDED")
    .flatMap(verifiedTextEvidence);
  return parseIngressLines(evidenceLines(texts));
}

/**
 * Sticky ingress declarations across every receipt of an issue (`evidenceLines` normalized via
 * `parseIngressLines`): used at `deployed` / `first-contact` so a later empty or blocking receipt
 * cannot erase a pre-merge ingress obligation once the diff is gone.
 */
export function anyDeclaredIngress(
  receipts: ReadonlyArray<GateReceipt>,
  opts?: { readonly issue?: string | undefined },
): ReadonlySet<string> {
  const scoped = opts?.issue === undefined ? receipts : receipts.filter((r) => r.issue === opts.issue);
  const texts = scoped.flatMap((r) => r.evidence.flatMap((e) => (e.kind === "text" ? [e.content] : [])));
  return parseIngressLines(evidenceLines(texts));
}

/**
 * Refuse an `--impact` below the change's floor unless a non-skip receipt carries a human grant,
 * validate any caller-supplied `impact-floor-waived:` lines, and return the `impact-floor-waived: <floor>`
 * evidence line to attach when a human grant waives the computed floor.
 */
export function refuseBelowFloor(
  cls: UClass | undefined,
  impact: ChangeImpact | null,
  authorized: string | undefined,
  opts?: { readonly forSkip?: boolean | undefined; readonly hasMandate?: boolean | undefined; readonly given?: ReadonlyArray<string> | undefined },
): string[] {
  const floor = impact?.floor;
  const isWaiving = impact !== null && cls !== undefined && floor !== undefined && below(cls, floor);
  const humanGrant = opts?.forSkip !== true && (opts?.hasMandate === true || isHumanGrant(authorized?.trim()));
  const givenWaivers = evidenceLines(opts?.given ?? []).filter((l) => IMPACT_FLOOR_WAIVED_LINE.test(l));
  if (givenWaivers.length > 0) {
    if (!isWaiving || !humanGrant) {
      precondition(
        "gate-impact-below-floor",
        "impact-floor-waived: cannot be recorded without a human grant waiving a computed impact floor; nothing was recorded",
        "Remove impact-floor-waived: from --evidence, or record a below-floor --impact with a human --authorized grant.",
      );
    }
    for (const l of givenWaivers) {
      const parsed = parseWaivedFloorLine(l);
      if (parsed !== floor) {
        precondition(
          "gate-impact-below-floor",
          `impact-floor-waived: ${oneLine(l.slice(l.indexOf(":") + 1))} does not match the computed ${floor} floor; nothing was recorded`,
          `Omit impact-floor-waived: (eris records impact-floor-waived: ${floor} automatically) or pass impact-floor-waived: ${floor}.`,
        );
      }
    }
  }
  if (!isWaiving) return [];
  if (!humanGrant) {
    precondition(
      "gate-impact-below-floor",
      `--impact ${cls} is below the ${floor} this change computes to${why(impact!)}; nothing was recorded`,
      opts?.forSkip === true
        ? `Skip receipts cannot waive a computed impact floor; omit --impact, pass --impact ${floor} or higher, or record a PASS/AMENDED receipt with a human grant (or v3 gate:lower_impact mandate stamp past cutover).`
        : `Record --impact ${floor} or higher, or pass a human grant before prose cutover (--authorized "<name> asked: <request>") / a v3 gate:lower_impact mandate stamp past cutover.`,
    );
  }
  return givenWaivers.length > 0 ? [] : [`impact-floor-waived: ${floor}`];
}

/** The `ingress: <door>` evidence a floor gate's receipt adds for the doors `given` does not already name. */
export function ingressEvidence(impact: ChangeImpact | null, given: ReadonlyArray<string>): string[] {
  const named = parseIngressLines(evidenceLines(given));
  return [...new Set((impact?.ingress ?? []).map(oneLine).filter((door) => door !== ""))]
    .filter((door) => !named.has(door))
    .map((door) => `ingress: ${door}`);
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
 * Each gate's latest receipt, chosen strictly by server `created_at` UTC epoch ns from `receiptAt`
 * (ties go to the later item); fails closed (`gate-contract-mismatch`) on any missing or
 * unparseable server timestamp (never falling back to client-controlled `recorded_at`). When
 * `passingOnly` is true, only `PASS` and `AMENDED` receipts compete so `BLOCKING`/`SKIPPED` never
 * clear or erase an active declaration.
 */
function latestReceiptsByGate(
  receipts: ReadonlyArray<GateReceipt>,
  receiptAt: ReadonlyMap<GateReceipt, string>,
  opts?: { readonly passingOnly?: boolean },
): GateReceipt[] {
  const latest = new Map<string, { readonly receipt: GateReceipt; readonly ns: bigint }>();
  for (const r of receipts) {
    const rawTs = receiptAt?.get(r);
    const ns = rawTs === undefined ? null : parseTimestampNs(rawTs);
    if (ns === null) {
      stop({
        slug: "gate-contract-mismatch",
        what: `receipt for gate ${r.gate} is missing or has an unparseable server created_at timestamp`,
        fix: "Update eris ('eris update'), or inspect the receipt's timestamp.",
        docs: "docs/ERRORS.md#gate-contract-mismatch",
        exit: 3,
      });
    }
    if (opts?.passingOnly === true && r.verdict !== "PASS" && r.verdict !== "AMENDED") continue;
    const prev = latest.get(r.gate);
    if (prev === undefined || ns >= prev.ns) latest.set(r.gate, { receipt: r, ns });
  }
  return [...latest.values()].map((x) => x.receipt);
}

/**
 * Replacement declarations across receipts, ordered strictly by server `created_at` (`receiptAt`):
 * - `targets` reads each gate's latest `PASS`/`AMENDED` receipt so a later `BLOCKING`/`SKIPPED`
 *   never erases an active parity obligation;
 * - `noneDeclared` reads only gates whose overall latest receipt is `PASS`/`AMENDED` with verified
 *   text digests, so a retracted/blocked gate or tampered text never clears `@parity undeclared`.
 */
export function declaredReplaces(
  receipts: ReadonlyArray<GateReceipt>,
  receiptAt: ReadonlyMap<GateReceipt, string>,
  opts?: { readonly issue?: string | undefined },
): DeclaredReplaces {
  const scoped = opts?.issue === undefined ? receipts : receipts.filter((r) => r.issue === opts.issue);
  const targetTexts = latestReceiptsByGate(scoped, receiptAt, { passingOnly: true }).flatMap((r) =>
    r.evidence.flatMap((e) => (e.kind === "text" ? [e.content] : [])),
  );
  const noneTexts = latestReceiptsByGate(scoped, receiptAt)
    .filter((r) => r.verdict === "PASS" || r.verdict === "AMENDED")
    .flatMap(verifiedTextEvidence);
  const { targets } = parseReplacesLines(evidenceLines(targetTexts));
  const { noneDeclared } = parseReplacesLines(evidenceLines(noneTexts));
  return { targets, noneDeclared };
}

/** Active replacement targets declared across each gate's latest `PASS` / `AMENDED` receipt (anything other than `replaces: none <reason>`), ordered strictly by server `created_at` (`receiptAt`). */
export function activeReplaces(
  receipts: ReadonlyArray<GateReceipt>,
  receiptAt: ReadonlyMap<GateReceipt, string>,
  opts?: { readonly issue?: string | undefined },
): ReadonlySet<string> {
  return declaredReplaces(receipts, receiptAt, opts).targets;
}

/**
 * The `replaces: <ref>` evidence a floor gate's receipt adds for replacements `changeImpact`
 * reports that neither `given` nor another gate's receipt in `prior` declares. A floor gate's own
 * declarations do not count: the receipt being recorded supersedes them, and `undeclaredReplaces`
 * reads only the latest. Suppressed when `given` (or a gate off the floor, with no active
 * replacements on the issue) explicitly declares `replaces: none <reason>` on a `PASS`/`AMENDED` receipt.
 */
export function replacesEvidence(
  impact: ChangeImpact | null,
  given: ReadonlyArray<string>,
  prior: ReadonlyArray<GateReceipt> = [],
  receiptAt: ReadonlyMap<GateReceipt, string> = new Map(),
  opts?: { readonly issue?: string | undefined },
): string[] {
  const refs = [...new Set((impact?.replaces ?? []).map(oneLine).filter((r) => r !== ""))];
  if (refs.length === 0) return [];
  const givenDecl = parseReplacesLines(evidenceLines(given));
  if (givenDecl.noneDeclared && givenDecl.targets.size === 0) return [];
  const lasting = declaredReplaces(prior.filter((r) => !isFloorGate(r.gate)), receiptAt, opts);
  if (lasting.noneDeclared && givenDecl.targets.size === 0 && activeReplaces(prior, receiptAt, opts).size === 0) return [];
  const known = new Set([...lasting.targets, ...givenDecl.targets]);
  return refs.filter((ref) => !known.has(ref)).map((ref) => `replaces: ${ref}`);
}

/** Replacements reported by `changeImpact` that no passing receipt declares (nor clears with `replaces: none <reason>`), ordered strictly by server `created_at` (`receiptAt`). */
export function undeclaredReplaces(
  impact: ChangeImpact,
  receipts: ReadonlyArray<GateReceipt>,
  receiptAt: ReadonlyMap<GateReceipt, string>,
  opts?: { readonly issue?: string | undefined },
): string[] {
  const refs = [...new Set((impact.replaces ?? []).map(oneLine).filter((r) => r !== ""))];
  if (refs.length === 0) return [];
  const decl = declaredReplaces(receipts, receiptAt, opts);
  if (decl.noneDeclared && decl.targets.size === 0) return [];
  return refs.filter((ref) => !decl.targets.has(ref));
}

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
export function judgeImpact(
  impact: ChangeImpact,
  cls: UClass | undefined,
  classed: ReadonlyArray<GateReceipt>,
  receipts: ReadonlyArray<GateReceipt>,
  receiptAt: ReadonlyMap<GateReceipt, string>,
  opts?: JudgeImpactOptions,
): ImpactVerdict {
  const refused = impact.refusals.map((r) => `refused: ${oneLine(r)}`);
  const floor = impact.floor;
  const scopedClassed = opts?.issue === undefined ? classed : classed.filter((r) => r.issue === opts.issue);
  const scopedReceipts = opts?.issue === undefined ? receipts : receipts.filter((r) => r.issue === opts.issue);
  const latestByGate = latestReceiptsByGate(scopedClassed, receiptAt);
  const granted =
    cls !== undefined &&
    floor !== undefined &&
    latestByGate.some((r) => {
      if ((r.verdict !== "PASS" && r.verdict !== "AMENDED") || r.user_impact !== cls) return false;
      const waived = waivedFloorOf(r);
      if (waived === undefined || below(waived, floor)) return false;
      return (
        lowerImpactGrantGap(r, cls, {
          issue: opts?.issue,
          at: receiptAt?.get(r),
          proseCutoverAt: opts?.proseCutoverAt,
          requireMandate: opts?.requireMandate,
        }) === null
      );
    });
  const under = floor !== undefined && (cls === undefined || (below(cls, floor) && !granted));
  const named = declaredIngress(scopedReceipts, receiptAt);
  const undeclared = impact.ingress.map(oneLine).filter((door) => door !== "" && !named.has(door));
  return {
    status: refused.length > 0 ? "refused" : under ? "below" : undeclared.length > 0 ? "undeclared" : "pass",
    held: under ? floor : cls,
    failing: [
      ...refused,
      ...(under
        ? [
            cls === undefined
              ? `the issue has no user-impact class (below the computed ${floor}${why(impact)})`
              : `the issue's class ${cls} is below the computed ${floor}${why(impact)} with no human grant`,
          ]
        : []),
      ...(undeclared.length > 0 ? [`the change adds external door(s) no receipt declares: ${undeclared.join(", ")}`] : []),
    ],
  };
}
