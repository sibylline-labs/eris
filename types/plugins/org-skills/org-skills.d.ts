/**
 * org-skills.ts — `eris org-skills install` (docs/ORG-SKILLS.md).
 *
 * Resolve the org this directory acts as, read its Gates `skills_repo` on the `eris login` bearer,
 * fetch that repository with the user's own `git` into `~/.eris/skills/<orgId>/`, check it with
 * `eris skills lint`'s contract, and link it into `$HOME` (or, with `--project`, this repository's
 * `.claude/`). A `$HOME` linked to another org refuses unless `--switch-global` says to re-point it.
 */
import { type Runner } from "../../src/cli/gateway";
import { type VerbContext } from "../../src/cli/gateway";
export interface OrgSkillsDeps {
    readonly cwd?: string | undefined;
    readonly fetchImpl?: typeof globalThis.fetch | undefined;
    readonly runner?: Runner | undefined;
    readonly now?: (() => Date) | undefined;
}
export declare function runInstall(args: string[], ctx: VerbContext, deps?: OrgSkillsDeps): Promise<number> | number;
/** `eris org-skills <command>`. */
export declare function runOrgSkills(args: string[], ctx: VerbContext, deps?: OrgSkillsDeps): Promise<number>;
