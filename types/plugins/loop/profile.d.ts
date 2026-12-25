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
import { type GatesEndpoint, type ListedReceipt, type Posture, type RoutingProfile, type UClass } from "../../packages/gates-contract/src/index";
import { type Run } from "./deps";
import type { LoopTree } from "./index";
/** Whether a loop body pins the `spine` work profile (e.g. `follow-up`). */
export declare const pinsSpine: (body: string) => boolean;
/** The user-impact classes named in a posture's `escalate_on` list, in canonical order. */
export declare function uClassTriggers(posture: Pick<Posture, "policy"> | undefined): Exclude<UClass, "U0">[];
/**
 * The effective user-impact class across an issue's `understand-scope` receipts, ordered
 * oldest-first by server `createdAt`. A higher class always raises; lowering from a guarded class
 * (`U2`/`U3`) requires a human grant (`isHumanGrant`).
 */
export declare function effectiveScopeImpact(issue: string, records: ReadonlyArray<ListedReceipt>): UClass | undefined;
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
export declare function resolveLoopProfile(issue: string, posture: Posture | undefined, records: ReadonlyArray<ListedReceipt>): DerivedLoopProfile | null;
/**
 * Derive the effective profile for `issue` when `body` pins `spine` and the tree's active doctrine
 * posture puts any user-impact class in `escalate_on`. Performs no network call otherwise.
 */
export declare function deriveLoopProfile(run: Run, input: {
    readonly body: string;
    readonly tree: LoopTree;
    readonly issue: string;
    readonly cwd: string;
    readonly ep?: GatesEndpoint | undefined;
}): Promise<DerivedLoopProfile | null>;
