/**
 * bundle-versions.ts — the org's Gates policy bundle, as an ordered list of shapes.
 *
 * A client hashes the bundle it decoded, so one that lacks a field drops it (or refuses a nested
 * shape) and `bundle_sha` no longer matches. The bundle version names the shape a value needs, so
 * that client can say what it is missing.
 *
 * Invariants:
 *  - A shape never changes once it is on the default branch. A new field is a new version, appended
 *    to `GATES_BUNDLE_VERSIONS`.
 *  - From v4 onward, a version only adds optional keys, at any depth. Any other change (a new
 *    literal, a widened key pattern, a changed bound, a new union branch, a removed key) breaks
 *    older lax decoders and needs a new `GATES_POLICY_CONTRACT_VERSION`.
 *  - A stated version only explains a refusal. A value is accepted by a strict decode, and a bundle
 *    by its recomputed `bundle_sha`.
 */
import * as Schema from "effect/Schema";
import { GatesOrgBundle } from "./bundle";
export interface GatesBundleShape {
    readonly version: number;
    readonly schema: Schema.Decoder<Partial<GatesOrgBundle>>;
    /** The first published eris that reads this version, or null while none does. */
    readonly min_eris: string | null;
}
/** Every bundle shape, oldest first. The last one is `GatesOrgBundle`. */
export declare const GATES_BUNDLE_VERSIONS: readonly [GatesBundleShape, ...GatesBundleShape[]];
/** The newest bundle version this build reads. */
export declare const GATES_BUNDLE_VERSION: number;
/** The refusal code a Gates server answers a save with when the stored policy bundle is ahead of it. */
export declare const GATES_BUNDLE_VERSION_UNSUPPORTED: "bundle_version_unsupported";
/**
 * The lowest version whose shape holds every key `bundle` sets, so an org that leaves newer fields
 * unset still reads on older clients. A save that raises it strands clients below its `min_eris`.
 */
export declare const gatesBundleVersionOf: (bundle: GatesOrgBundle) => number;
/** The fields a policy reply carries beside `bundle`: the version it needs, and the eris that reads it when one is published. */
export declare function gatesBundleNeeds(bundle: GatesOrgBundle): {
    readonly bundle_version: number;
    readonly min_eris?: string;
};
export type OpenedGatesOrgBundle = 
/** Every key is known. A client still checks `bundle_sha` over `bundle` and `settings`. */
{
    readonly _tag: "current";
    readonly bundle: GatesOrgBundle;
}
/**
 * The value needs a newer build. `known` is the part this build reads: never hash it, save it, or
 * treat it as the org's whole bundle.
 */
 | {
    readonly _tag: "ahead";
    readonly needs: number;
    readonly supports: number;
    readonly known: GatesOrgBundle;
} | {
    readonly _tag: "invalid";
};
/** Read a `raw` org bundle from a reply or a stored row, with the `bundle_version` stated beside it. */
export declare function openGatesOrgBundle(raw: unknown, stated?: number | null): OpenedGatesOrgBundle;
