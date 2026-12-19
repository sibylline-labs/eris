/**
 * pull.ts — `eris doctrine pull` and `eris doctrine path`: the org's hosted policy, fetched over the
 * gates client (docs/dev/GATES-CLIENT.md) on the `eris login` bearer of the org this directory acts
 * as, and the verified tree it is written to (org-tree.ts).
 *
 * `pull` never reads the old tree, so it is the fix for an edited one. `path` verifies the tree
 * before it names it, so a path it prints is one the offline verbs can trust.
 */
import { type Outcome } from "../../packages/gates-contract/src/index";
import { type VerbContext } from "../../src/cli/plugin";
/** What the network and the clock are in a test; the process's own when absent. */
export interface PullDeps {
    readonly home?: string;
    readonly cwd?: string;
    readonly fetch?: typeof globalThis.fetch;
    readonly now?: () => Date;
}
export declare const PULL_USAGE = "Usage: eris doctrine pull [--output json]\n\nFetch the org's policy (GET /v1/gates/policy and /settings, gates-contract/v1.5)\non the 'eris login' bearer of the org this directory acts as (ERIS_ORG, else\nrepo.org in eris.yaml, else the default org), check its bundle_sha, and write\n~/.eris/doctrine/<orgId>/{manifest.json,doctrine.md,profiles.yaml,loops/*.md},\nplus overrides.yaml when the org scopes policy per repo or SRN.\nThe new tree is verified on disk before it replaces the old one, so a failed\npull leaves the previous copy in place. Prints '<orgId>\\t<bundle_sha>'; JSON:\n{ org, bundle_sha, dir }.\n";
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
 * The files the offline verbs read when no flag or build default names one: the pulled, verified tree
 * of the org this directory acts as, through the org's link. `{}` when no org resolves or none is
 * pulled; an edited tree is `doctrine-local-modified`, never read.
 */
export declare function pulledDefaults(ctx: VerbContext, deps?: PullDeps): Promise<Outcome<{
    doctrineFile?: string;
    profilesFile?: string;
}>>;
/**
 * The org's pulled tree as another verb group reads it (the gate verbs, composed in plugins/index.ts):
 * the verified tree's own doctrine and profiles files and the bundle sha they hash to. Null when no org
 * resolves or none is pulled; an edited tree is `doctrine-local-modified`.
 */
export declare function pulledTree(ctx: VerbContext, deps?: PullDeps): Promise<Outcome<{
    doctrineFile: string;
    profilesFile: string;
    bundleSha: string;
} | null>>;
/** `eris doctrine path`. */
export declare function runPath(args: string[], ctx: VerbContext, deps?: PullDeps): Promise<number>;
/**
 * The org's verified tree as the loop verbs read it (composed in plugins/index.ts): pulled first when
 * this machine has none, or when `claimSha` (the claim reply's view of the org's policy) names another
 * bundle; read as it is otherwise. An edited tree is refused (`doctrine-local-modified`), never pulled
 * over and never pushed: saving it is the operator's act. A pull that lands a bundle newer than the
 * claim's is used as it is.
 */
export declare function freshTree(ctx: VerbContext, claimSha: string | undefined, deps?: PullDeps): Promise<Outcome<{
    org: string;
    dir: string;
    bundleSha: string;
    loops: string[];
}>>;
