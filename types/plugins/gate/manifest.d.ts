/**
 * manifest.ts — the root manifest (`eris.config.ts` or `eris.yaml`) as a gate reads it: from the
 * working tree, or from a commit's tree.
 *
 * What it declares (ratchets, frontend roots, discover paths) decides what a gate checks, so a
 * manifest that is a symlink, a gitlink, unreadable, or one of two is refused, never read as absent.
 */
import { type ManifestFileName } from "../../src/cli/plugin";
import { type Git } from "./git";
export interface RootManifest {
    readonly name: ManifestFileName;
    readonly text: string;
}
/** Stops the caller's gate with its own slug. */
export type Refuse = (what: string) => never;
/** The working tree's root manifest, or null when there is none. */
export declare function headManifest(top: string, refuse: Refuse): RootManifest | null;
/** The root manifest committed at `rev`, or null when there is none. */
export declare function manifestAt(g: Git, top: string, rev: string, refuse: Refuse): Promise<RootManifest | null>;
