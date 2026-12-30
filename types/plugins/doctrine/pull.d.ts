/**
 * pull.ts — `eris doctrine pull` and `eris doctrine path`: the org's hosted policy, fetched over the
 * gates client (docs/dev/GATES-CLIENT.md) on the `eris login` bearer of the org this directory acts
 * as, and the verified tree it is written to (org-tree.ts).
 *
 * `pull` refuses to replace a tree whose files were edited unless `--force`, so a pull another session runs
 * cannot discard edits waiting to be pushed. `path` verifies the tree
 * before it names it, so a path it prints is one the offline verbs can trust.
 */
import { type Outcome } from "../../packages/gates-contract/src/index";
import { type VerbContext } from "../../src/cli/plugin";
import { type GovernedTree } from "./governed";
/** What the network and the clock are in a test; the process's own when absent. */
export interface PullDeps {
    readonly home?: string;
    readonly cwd?: string;
    readonly fetch?: typeof globalThis.fetch;
    readonly now?: () => Date;
    /** The issue the caller's work is for, which decides the scope its policy is resolved at (governed.ts). */
    readonly issue?: string | undefined;
    /** Whether the caller judges `issue`'s receipts, so a policy kept for it governs (governed.ts). */
    readonly inFlight?: true | undefined;
    /** The Linear project the caller reads, by UUID. */
    readonly project?: string | undefined;
    /** Replace an edited tree instead of refusing (`pull --force`). */
    readonly force?: boolean;
    /** Skip opening/polling a passkey approval request on a widening refusal (`--no-wait`). */
    readonly noWait?: boolean | undefined;
    /** Print the passkey approval sign URL without launching a browser (`--no-open`). */
    readonly noOpen?: boolean | undefined;
    /** Poll interval in ms while waiting for a passkey approval (tests; default 2000). */
    readonly pollMs?: number | undefined;
    /** Sleep implementation for the approval poll loop (tests). */
    readonly sleep?: ((ms: number) => Promise<void>) | undefined;
    /** Whether stderr is treated as a TTY for browser auto-open (tests). */
    readonly isTTY?: (() => boolean) | undefined;
    /** Browser opener override for the passkey approval link (tests). */
    readonly openBrowser?: ((url: string, env: Readonly<Record<string, string>>) => Promise<void> | void) | undefined;
    /** Expected https origin for passkey approval sign_url (tests; defaults to GATES_APPROVE_URL's origin). */
    readonly signUrlOrigin?: string | undefined;
    /** Platform override for browser auto-open suppression (tests; defaults to process.platform). */
    readonly platform?: NodeJS.Platform | undefined;
}
export declare const PULL_USAGE = "Usage: eris doctrine pull [--force] [--output json]\n\nFetch the org's policy (GET /v1/gates/policy and /settings, gates-contract/v1.5)\non the 'eris login' bearer of the org this directory acts as (ERIS_ORG, else\nrepo.org in eris.yaml, else the default org), check its bundle_sha, and write\n~/.eris/doctrine/<orgId>/{manifest.json,doctrine.md,profiles.yaml,loops/*.md},\nplus overrides.yaml when the org scopes policy per team, project, repo or SRN,\nand mandated.yaml when it sets a floor.\nThe new tree is verified on disk before it replaces the old one, so a failed\npull leaves the previous copy in place. A tree you edited is not replaced\n(doctrine-pull-would-discard): 'eris doctrine push' saves the edits, or --force\ndiscards them. Prints '<orgId>\\t<bundle_sha>'; JSON:\n{ org, bundle_sha, dir }.\n";
export declare const PATH_USAGE = "Usage: eris doctrine path\n\nPrint the pulled doctrine.md of the org this directory acts as, through the\norg's link (~/.eris/doctrine/<orgId>/doctrine.md), after verifying the tree\noffline. No pulled policy exits 3 (doctrine-file-missing); a tree edited since\nthe pull exits 3 (doctrine-local-modified). Pass the path to the offline verbs:\neris doctrine check --file \"$(eris doctrine path)\".\n";
/** What a pull wrote: the org, the bundle it verified, and the tree it swapped in. */
export interface Pulled {
    readonly org: string;
    readonly bundle_sha: string;
    readonly dir: string;
}
/** The org this directory acts as, its login bearer and the home its trees live under. */
export interface ResolvedOrg {
    readonly org: string;
    readonly home: string;
    readonly bearer: {
        readonly url: string;
        readonly token: string;
    };
}
/** The org bearer: the org this directory acts as, or the slugged failure that names the login to run. `why` ends the sentence "so there is no org policy to ..." */
export declare function resolveOrg(ctx: VerbContext, deps: PullDeps, why: string): Promise<Outcome<ResolvedOrg>>;
/** Pull the org this directory acts as: its bundle fetched, verified and swapped in, or the failure. */
export declare function pullOrg(ctx: VerbContext, deps?: PullDeps): Promise<Outcome<Pulled>>;
/** `eris doctrine pull`. */
export declare function runPull(args: string[], ctx: VerbContext, deps?: PullDeps): Promise<number>;
/**
 * The pull a build runs after a successful `eris login`, so the org has its doctrine without a second
 * command. A failure is one WARN naming its slug, never the login's exit: the token is written either way.
 */
export declare function seedAfterLogin(deps?: PullDeps): (ctx: VerbContext) => Promise<void>;
/**
 * The files the offline verbs read when no flag or build default names one: the governing policy of the
 * org this directory acts as, through the org's link when that is the org default. `{}` when no org
 * resolves or none is pulled; an edited tree is `doctrine-local-modified`, never read.
 */
export declare function pulledDefaults(ctx: VerbContext, deps?: PullDeps): Promise<Outcome<{
    doctrineFile?: string;
    profilesFile?: string;
}>>;
/**
 * The org's pulled tree as another verb group reads it (the gate verbs, composed in plugins/index.ts):
 * the doctrine and profiles files of the policy that governs `deps.issue`, `deps.project` or the
 * checkout, and the org policy's sha. Null when no org resolves or none is pulled; an edited tree is
 * `doctrine-local-modified`, and a scope that cannot be resolved `doctrine-scope-unresolved`.
 */
export declare function pulledTree(ctx: VerbContext, deps?: PullDeps): Promise<Outcome<GovernedTree | null>>;
/** `eris doctrine path`. */
export declare function runPath(args: string[], ctx: VerbContext, deps?: PullDeps): Promise<number>;
/**
 * The org's verified tree as the loop verbs read it (composed in plugins/index.ts): pulled first when
 * this machine has none, or when `claimSha` (the claim reply's view of the org's policy) names another
 * bundle; read as it is otherwise. An edited tree is refused (`doctrine-local-modified`), never pulled
 * over and never pushed: saving it is the operator's act. A pull that lands a bundle newer than the
 * claim's is used as it is. The loops are the governing policy's: an override that carries its own
 * (`deps.issue` decides which) replaces the org's.
 */
export declare function freshTree(ctx: VerbContext, claimSha: string | undefined, deps?: PullDeps): Promise<Outcome<{
    org: string;
    dir: string;
    bundleSha: string;
    loops: string[];
}>>;
