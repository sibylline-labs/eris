/**
 * org-tree.ts — an org's pulled policy bundle on this machine:
 * `~/.eris/doctrine/<orgId>/{manifest.json,doctrine.md,profiles.yaml,overrides.yaml,mandated.yaml,loops/<slug>.md}`
 * (docs/dev/GATES-CLIENT.md#the-pulled-tree).
 *
 * Invariants:
 *  - `<orgId>` is a symlink to a complete, verified tree `.<orgId>.<bundle_sha>.<pid>.<hex>/`; a pull
 *    swaps it with one `rename`, so a reader sees the old tree or the new one, never neither.
 *  - A tree is written, then read back through `verifyTree`, before the swap: the files on disk
 *    reproduce the server's `bundle_sha`, or nothing is swapped in.
 *  - `verifyTree` reads only the tree: the file set and each file's sha256 against `manifest.json`,
 *    then `computeGatesBundleSha` over the decoded bundle and the manifest's settings.
 *  - The org id is a bare ULID (`isOrgId`), so it is one safe path segment, before any path is joined.
 *  - The manifest's bytes and the files' bytes are a shared format: another eris build reading the
 *    same `~/.eris/doctrine` verifies a tree this one wrote.
 *  - Two pulls at once each stage their own directory; the link always names one complete tree. A
 *    swap never removes the tree it replaced at once: a reader that resolved the link just before
 *    still reads it whole. Trees the link no longer names are removed once older than `GRACE_MS`, by
 *    whichever pull swaps next, so an abandoned staging directory does not accumulate either.
 *  - A pull never replaces a tree whose files differ from its manifest unless asked (`force`): the
 *    edits are the operator's, and the pull that discards them cannot be told from the one that
 *    saves them (`treeIsEdited`).
 */
import * as Schema from "effect/Schema";
import { type ContractFailure, GatesOrgBundle, type Outcome, type PulledPolicy } from "../../packages/gates-contract/src/index";
export declare const DoctrineManifest: Schema.Struct<{
    readonly contract: Schema.Literal<"gates-contract/v1.5">;
    readonly org: Schema.String;
    readonly bundle_sha: Schema.String;
    readonly settings: Schema.Struct<{
        readonly skills_repo: Schema.optionalKey<Schema.String>;
        readonly staleness: Schema.Literals<readonly ["soft", "hard"]>;
        readonly ci: Schema.Struct<{
            readonly check_profile_in_ci: Schema.Literals<readonly ["on", "off"]>;
            readonly untracked_prs: Schema.Literals<readonly ["block", "warn", "allow"]>;
            readonly bot_allowlist: Schema.$Array<Schema.String>;
        }>;
        readonly spend_cap_calls: Schema.optionalKey<Schema.Number>;
        readonly approval_ttl_seconds: Schema.optionalKey<Schema.Number>;
    }>;
    /** Each materialized file's sha256, by its path relative to the tree. */
    readonly files: Schema.$Record<Schema.String, Schema.String>;
    readonly pulled_at: Schema.String;
}>;
export type DoctrineManifest = typeof DoctrineManifest.Type;
/** A verified tree: where it is (resolved once, so every read sees one tree) and its manifest. */
export interface OrgTree {
    readonly org: string;
    readonly dir: string;
    readonly manifest: DoctrineManifest;
}
/** How long a tree the link no longer names stays on disk, so a reader that resolved it before the swap can finish. */
export declare const GRACE_MS: number;
export declare const doctrineRoot: (home: string) => string;
/** The org's tree as a path (a symlink when pulled). */
export declare const orgPath: (home: string, org: string) => string;
export declare function localModified(org: string, what: string): ContractFailure;
/** Verify a tree offline against its manifest: the manifest when it holds, else `doctrine-local-modified`. */
export declare function verifyTree(dir: string, org: string): Promise<Outcome<DoctrineManifest>>;
/** An edited tree's bundle: the manifest it was pulled on, the bundle its files hold, and that bundle's sha over the manifest's settings. */
export interface LocalBundle {
    readonly manifest: DoctrineManifest;
    readonly bundle: GatesOrgBundle;
    readonly bundle_sha: string;
}
/**
 * Read an edited tree for a push, trusting none of its file hashes: the manifest (for the base `bundle_sha`
 * and the settings), then every file, decoded strictly against `GatesOrgBundle` so unknown policy or profile
 * keys are refused rather than stripped and discarded on re-materialization. A file a bundle would not carry
 * is refused rather than dropped, because the swap after a push removes the old tree and everything in it.
 */
export declare function readLocalBundle(dir: string, org: string): Promise<Outcome<LocalBundle>>;
/** The org's verified tree, null when it has none; `doctrine-local-modified` when it was edited. */
export declare function orgTree(home: string, org: string): Promise<Outcome<OrgTree | null>>;
/** Whether the org's linked tree exists and differs from its manifest: edits a pull would discard. A missing or dangling link holds none. */
export declare function treeIsEdited(home: string, org: string): Promise<boolean>;
/**
 * Write a pulled bundle as a new tree, verify it, and swap the org's link onto it. A tree that does
 * not reproduce `bundle_sha` is removed and refused (`gate-contract-mismatch`); the old tree stays.
 * The old tree's contents are never read here; `pullOrg` decides whether an edited one may be replaced.
 */
export declare function materialize(home: string, org: string, pulled: PulledPolicy, now: Date): Promise<Outcome<string>>;
/** The doctrine file through the org's link, as `doctrine path` prints it. */
export declare const linkedDoctrineFile: (home: string, org: string) => string;
/** Whether `file` lies inside the doctrine store: a pulled tree is changed in the org's Gates settings, never edited in place. */
export declare function inDoctrineStore(home: string, file: string): boolean;
