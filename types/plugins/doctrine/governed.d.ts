/**
 * governed.ts — the policy that governs where a verb's work runs, as files: what every verb that reads
 * the org's pulled tree reads it through (docs/DOCTRINE.md#scoped-policy).
 *
 * Invariants:
 *  - The org's own tree is the answer only when nothing scoped may govern (`governingScopes`): no floor,
 *    no override on this checkout's repository, and no `linear:` override when an issue is named. That
 *    answer is offline.
 *  - Otherwise the gateway resolves (`GET /v1/gates/policy/resolve`): one resolver decides precedence
 *    and the floor, and this build holds no copy of it. A policy that cannot be resolved is
 *    `doctrine-scope-unresolved`, naming the scopes, never the org default.
 *  - git runs with no eris bearer in its env.
 *  - The resolved files are derived output under the doctrine store, written again on every read, so an
 *    edit to one never takes effect.
 */
import { type Outcome } from "../../packages/gates-contract/src/index";
import { type VerbContext } from "../../src/cli/plugin";
import { type OrgTree } from "./org-tree";
/** The issue a launched session is bound to, read when the verb names none. */
export declare const ISSUE_ENV = "ERIS_ISSUE";
/** Where the work runs, and what a test replaces. */
export interface GovernedAt {
    readonly home: string;
    readonly cwd: string;
    readonly issue?: string | undefined;
    /** The Linear project the verb reads, by UUID. */
    readonly project?: string | undefined;
    readonly fetch?: typeof globalThis.fetch | undefined;
}
/** The governing policy's files, and the directory and slugs its loops are read from. */
export interface GovernedTree {
    readonly doctrineFile: string;
    readonly profilesFile: string;
    /** The org policy's sha: a resolved policy has none of its own. */
    readonly bundleSha: string;
    /** How the gateway chose it, for a receipt to carry; absent when the org default governs offline. */
    readonly resolution?: {
        readonly scope: string;
        readonly mode?: "complete" | "layer";
        readonly clamped_count: number;
    };
    /** Whether `file` is in the doctrine store: a `--doctrine` naming one reads the governing policy instead. */
    readonly owns: (file: string) => boolean;
    readonly dir: string;
    readonly loops: string[];
}
/** The policy that governs work at `at` for `tree`'s org. */
export declare function governedTree(ctx: VerbContext, tree: OrgTree, at: GovernedAt): Promise<Outcome<GovernedTree>>;
