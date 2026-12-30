/**
 * whoami.ts — `eris whoami`: the org this directory acts as, why that org, and
 * where its bearer comes from, without the bearer. Loaded only when it
 * dispatches (the manifest is ./index.ts).
 *
 * The org comes from `resolveOrgSelection` (`ERIS_ORG`, else `repo.org` in the
 * nearest `eris.yaml` that names one, else the default org) and the bearer
 * from `resolveOrgBearer`, the resolver every org-bound command uses, so what
 * this prints is what `eris yak` would send.
 *
 * Invariants:
 *   - No token is ever written to stdout or stderr, in text or JSON: only the
 *     org ids, the token's source (`env` or `config`) and the url.
 *   - A selection that would fail closed in another command fails here too,
 *     with the same slug and fix, and exits 1.
 */
import { type VerbContext } from "../../src/cli/plugin";
export declare const WHOAMI_USAGE = "Usage: eris whoami\n\nPrint the org this directory acts as and why (ERIS_ORG, a repo's eris.yaml\nrepo.org, or this machine's default org \u2014 plus repo.tracker_org when set for\ntracker and governance verbs), where its token comes from and the\nurl it goes to, every org this machine is signed in to, and what the org\nitself reports for you: your role, its tier, its Linear connection and its\nentitlements. --output json prints that report as the server sent it. Never prints a token. Exits 1, with the fix, when the\nselected org cannot be used here or its endpoint does not answer.\n";
export interface WhoamiDeps {
    home?: string;
    cwd?: string;
    fetchImpl?: typeof fetch;
    timeoutMs?: number;
}
export declare function runWhoami(args: string[], ctx: VerbContext, deps?: WhoamiDeps): Promise<number>;
