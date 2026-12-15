/**
 * Linear label refs to label ids for `eris demeter triggers create`. A trigger and the
 * bus hold ids only, never names.
 *
 * Invariants:
 *  - A ref names exactly one non-group label of the chosen team's catalog (team and workspace
 *    labels): by id, else by name ignoring case. Anything else stops the create, so a `labels_none`
 *    that did not resolve never becomes a trigger that fires more widely.
 *  - An id in both lists stops it too: that trigger could never fire.
 */
import * as Effect from "effect/Effect";
import { type ErisError } from "@sibylline-labs/hera/cli";
import { DemeterAdapter } from "./service";
export interface ResolvedLabel {
    readonly id: string;
    readonly name: string;
}
export interface ResolvedLabels {
    readonly any: ReadonlyArray<ResolvedLabel>;
    readonly none: ReadonlyArray<ResolvedLabel>;
}
/** Resolve both lists against `team`'s labels (its id, key or name). */
export declare const resolveLabels: (team: string, refs: {
    readonly any: ReadonlyArray<string>;
    readonly none: ReadonlyArray<string>;
}) => Effect.Effect<{
    any: readonly ResolvedLabel[];
    none: readonly ResolvedLabel[];
}, ErisError, DemeterAdapter>;
