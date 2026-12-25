/**
 * file.ts — reads a doctrine file for its postures and their `policy:` blocks.
 *
 * The grammar: `active: <slug>`, then `## <slug>` sections of a Name line and `- ` bullets. A
 * posture's policy is a fenced ```` ```yaml ```` block anywhere in its section whose YAML has a
 * top-level `policy:` key. A reader that ends a section's body at the first non-bullet line never
 * sees the fence, so it neither injects nor rewrites it.
 *
 * Every problem carries the 1-based line it came from.
 */
import { DoctrinePolicy } from "./policy";
export interface Posture {
    readonly slug: string;
    readonly name: string;
    readonly line: number;
    /** The `## <slug>` section's markdown text (trimmed, trailing newline), for posture snapshots. */
    readonly section: string;
    readonly policy: DoctrinePolicy | null;
    /** sha256 of the policy block's YAML text (the `<hash>` in `doctrine:<name>@<hash>`), or null with no policy. */
    readonly policy_sha256: string | null;
}
export interface DoctrineProblem {
    readonly line: number;
    readonly message: string;
}
export interface DoctrineRead {
    readonly active: string | null;
    readonly postures: readonly Posture[];
    readonly problems: readonly DoctrineProblem[];
}
export declare function readDoctrine(text: string): DoctrineRead;
/** A posture as a policy bundle carries it: its name line, its `- ` bullets, and its fence's raw `policy:` value. */
export interface BundlePosture {
    readonly slug: string;
    readonly name: string;
    readonly bullets: readonly string[];
    /** The fence's `policy:` value as YAML parsed it, undecoded; undefined when the section has none. */
    readonly policy: unknown;
    /** Any sibling top-level keys sitting beside `policy:` inside the same YAML fence. */
    readonly extraKeys: readonly string[];
}
export interface BundleSectionsRead {
    readonly active: string | null;
    readonly postures: readonly BundlePosture[];
    readonly problems: readonly DoctrineProblem[];
}
/**
 * Read a doctrine file the way a policy bundle holds it (bundle.ts `bundleFromFiles`): the bullets
 * are the `- ` lines straight after the name line, and the policy is left for the bundle's own
 * Schema to decode. Fence problems are the ones `readDoctrine` reports.
 */
export declare function readBundleSections(text: string): BundleSectionsRead;
