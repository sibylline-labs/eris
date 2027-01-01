/**
 * tier-one.ts — whether a doctrine posture may turn a review off for this change. A posture's `off` on a
 * gate in `TIER_ONE_GATES` holds only for a change shown to touch no tier-1 surface, so `gate check`
 * asks here before it skips one, and before it accepts a skip a posture granted earlier.
 *
 * Invariants:
 *  - The mechanism is held, never a posture's name: every posture is judged alike.
 *  - The registry is read at the merge-base, the base's tip and the head, so a branch cannot unregister the
 *    surface it changes. The head's can only add a crossing: one the base lacks never clears a change.
 *  - An estate (a root `eris.config.ts`, `eris.yaml` or `pragma.ts` on any of those sides) whose base has no
 *    registry cannot say what is tier-1, so its changes are held, all but gate notes and the registry itself.
 *    A repo that is no estate is not.
 *  - What cannot be read is held: no checkout, no base, a git failure, a registry that does not decode, a
 *    registry the caller names that no side has.
 *  - Without an explicit head both the commits and the working tree count, so neither hides the other.
 *  - A registry the caller names is read beside the default one, never in its place.
 *  - No committed change is not held (a merged branch, a run that edits no file), but it is `empty`, never
 *    clear: it proves nothing about a branch checked from somewhere else, and the caller says so.
 */
import * as Effect from "effect/Effect";
import type { CheckInput } from "./check";
/** The gates no posture may turn off on a tier-1 change. */
export declare const TIER_ONE_GATES: ReadonlyArray<string>;
/**
 * Why the two reviews cannot be turned off for a change: it touches a registered surface, its base and head have
 * several merge-bases (`ambiguous`: one of them may show a crossing another hides), nothing says which paths are
 * tier-1, or it cannot be read. `empty` holds nothing.
 */
export interface TierOneHold {
    readonly kind: "crossed" | "ambiguous" | "unregistered" | "unread" | "empty";
    readonly why: string;
}
/** Why the change keeps `TIER_ONE_GATES` whatever the posture says, or null when a posture may turn them off. */
export declare const tierOneHold: (input: Pick<CheckInput, "cwd" | "registry" | "head" | "g">) => Effect.Effect<TierOneHold | null, never, never>;
