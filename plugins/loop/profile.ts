/**
 * profile.ts — derive the effective work profile for a loop launch whose body pins `spine`
 * (such as `follow-up`), from the issue's `understand-scope` `--impact` receipts and the active
 * doctrine posture's `escalate_on` list.
 *
 * Invariants:
 *  - Only inspects receipts when the loop body pins `spine` and the active posture's `escalate_on`
 *    names at least one user-impact class (`U0`–`U3`).
 *  - Uses `decodePayload` (accepting `gate-receipt@v2`/`v3` and normalising legacy `v1`) and
 *    orders receipts oldest-first by server `createdAt`, ignoring lowerings from guarded classes
 *    without a human grant so an ungranted lowering cannot dodge escalation.
 *  - Resolves the profile through `resolveExecutionPolicy` (`eris/gates-contract`), keeping the
 *    loop's `spine` pin as the base so `profile_default: deep` alone does not override `spine`
 *    when no `escalate_on` trigger matched.
 *  - Never aborts a launch on unreadable doctrine or receipt listings: returns `null` (warning
 *    with the stable failure slug on a receipt-read failure, never raw error text).
 */

import { join } from "node:path";
import {
  activePosture,
  BUNDLE_DOCTRINE_FILE,
  decodePayload,
  type GateEscalation,
  type GatesEndpoint,
  GUARDED_CLASSES,
  isHumanGrant,
  type ListedReceipt,
  listReceipts,
  type Posture,
  readDoctrineFile,
  resolveExecutionPolicy,
  type RoutingProfile,
  U_CLASSES,
  type UClass,
} from "eris/gates-contract";
import { endpoint, type Run } from "./deps";
import { LoopFailure } from "./failure";
import type { LoopTree } from "./index";

const SPINE_PIN_RE = /\bloop-pin\b[^.\n]*\bspine\b|\bon the \*{0,2}spine\*{0,2} profile\b|\bprofile:\s*spine\b/i;
const ESCALATABLE_U_CLASSES = U_CLASSES.filter((u): u is Exclude<UClass, "U0"> => u !== "U0");

/** Whether a loop body pins the `spine` work profile (e.g. `follow-up`). */
export const pinsSpine = (body: string): boolean => SPINE_PIN_RE.test(body);

/** The user-impact classes named in a posture's `escalate_on` list, in canonical order. */
export function uClassTriggers(posture: Pick<Posture, "policy"> | undefined): Exclude<UClass, "U0">[] {
  const list: ReadonlyArray<GateEscalation> = posture?.policy?.escalate_on ?? [];
  return ESCALATABLE_U_CLASSES.filter((u) => list.includes(u));
}

/**
 * The effective user-impact class across an issue's `understand-scope` receipts, ordered
 * oldest-first by server `createdAt`. A higher class always raises; lowering from a guarded class
 * (`U2`/`U3`) requires a human grant (`isHumanGrant`).
 */
export function effectiveScopeImpact(issue: string, records: ReadonlyArray<ListedReceipt>): UClass | undefined {
  const scoped: Array<{ readonly at: string; readonly idx: number; readonly cls: UClass; readonly authorized: string | undefined }> = [];
  records.forEach((row, idx) => {
    const parsed = decodePayload(row.version, row.payload);
    if (parsed.kind !== "receipt") return;
    const r = parsed.receipt;
    if (r.issue !== issue || r.gate !== "understand-scope" || r.user_impact === undefined) return;
    scoped.push({ at: row.createdAt, idx, cls: r.user_impact, authorized: r.authorized });
  });
  scoped.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : a.idx - b.idx));
  let cls: UClass | undefined;
  for (const item of scoped) {
    const higher = cls === undefined || U_CLASSES.indexOf(item.cls) >= U_CLASSES.indexOf(cls);
    const guarded = cls !== undefined && (GUARDED_CLASSES as readonly UClass[]).includes(cls);
    if (higher || !guarded || isHumanGrant(item.authorized)) cls = item.cls;
  }
  return cls;
}

export interface DerivedLoopProfile {
  readonly profile: RoutingProfile;
  readonly uClass: UClass;
  readonly escalated: boolean;
  readonly posture: string;
  readonly triggers: ReadonlyArray<UClass>;
  /** The prompt header line value (without the leading `Profile: ` prefix). */
  readonly line: string;
}

/**
 * Pure derivation of the effective work profile for a loop launch from the active posture and the
 * issue's receipt listing. Returns `null` when the posture has no `U*` escalation triggers or the
 * issue has no `understand-scope` receipt carrying `--impact`.
 */
export function resolveLoopProfile(issue: string, posture: Posture | undefined, records: ReadonlyArray<ListedReceipt>): DerivedLoopProfile | null {
  if (posture === undefined || posture.policy === null) return null;
  const triggers = uClassTriggers(posture);
  if (triggers.length === 0) return null;
  const uClass = effectiveScopeImpact(issue, records);
  if (uClass === undefined) return null;
  const escalated = uClass !== "U0" && triggers.includes(uClass);
  const resolved = resolveExecutionPolicy({
    policy: { ...posture.policy, profile_default: "spine" },
    role: "loop",
    uClass,
    escalated,
  });
  const line = escalated
    ? `${resolved.profile} — understand-scope ${uClass} matches doctrine escalate_on (${uClass}) in ${posture.slug}; do not pin spine.`
    : `${resolved.profile} — understand-scope ${uClass} does not match doctrine escalate_on (${triggers.join(", ")}) in ${posture.slug}; spine pin holds.`;
  return { profile: resolved.profile, uClass, escalated, posture: posture.slug, triggers, line };
}

/**
 * Derive the effective profile for `issue` when `body` pins `spine` and the tree's active doctrine
 * posture puts any user-impact class in `escalate_on`. Performs no network call otherwise.
 */
export async function deriveLoopProfile(
  run: Run,
  input: { readonly body: string; readonly tree: LoopTree; readonly issue: string; readonly cwd: string; readonly ep?: GatesEndpoint | undefined },
): Promise<DerivedLoopProfile | null> {
  if (!pinsSpine(input.body)) return null;
  const doc = readDoctrineFile(join(input.tree.dir, BUNDLE_DOCTRINE_FILE));
  if (!doc.ok || doc.value === null || doc.value.problems.length > 0) return null;
  const posture = activePosture(doc.value);
  if (posture === undefined || posture.policy === null || uClassTriggers(posture).length === 0) return null;
  let ep = input.ep;
  if (ep === undefined) {
    try {
      ep = await endpoint(run, input.cwd);
    } catch (e) {
      if (e instanceof LoopFailure) {
        run.warn(`eris loop: could not derive effective profile for ${input.issue}: ${e.failure.slug}`);
        return null;
      }
      throw e;
    }
  }
  const listing = await listReceipts(ep, input.issue);
  if (!listing.ok) {
    run.warn(`eris loop: could not read receipts for ${input.issue} to derive effective profile: ${listing.failure.slug}`);
    return null;
  }
  return resolveLoopProfile(input.issue, posture, listing.value.receipts);
}
