/**
 * init.ts — `eris gates init`: scaffold a repo's Gates CI check. From the repo
 * root it writes `repo.org` into eris.yaml, a starter `.claude/surfaces.yml` and
 * `.github/workflows/gates.yml` (text in `_init-templates.ts`), and with `--apply-ruleset` creates the
 * ruleset that requires the `gates` check on the default branch (`gh api`, through the runner).
 *
 * Everything that can refuse runs before the first write: the org, the existing eris.yaml, the remote
 * and the ruleset listing. A write then happens only where the file is absent (an existing eris.yaml
 * gains the one key through the YAML document, so comments and layout survive). A file that already
 * has other bytes is `kept`, never overwritten; a second run prints no `wrote`.
 */
import { type Runner, type VerbContext } from "../../src/cli/gateway";
export interface InitDeps {
    readonly cwd?: string | undefined;
    readonly runner?: Runner | undefined;
    /** The answer to the workbench question; a terminal prompt on stderr when absent. */
    readonly confirm?: ((question: string) => Promise<boolean>) | undefined;
}
/** `eris gates init`; `deps` lets a test pick the directory and the process runner. */
export declare function runGatesInit(args: string[], ctx: VerbContext, deps?: InitDeps): Promise<number>;
