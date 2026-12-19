/**
 * install.ts — `eris skills install [<skill>...]`: write the named skills, or
 * every skill this build publishes, to the paths `npx skills add <repo> -g`
 * writes (src/runtime/skills.ts, docs/SKILLS.md).
 *
 * The skills come from the install root (a compiled binary's asset home holds
 * the ones its build carried), then this package's checkout, so a distribution
 * run from source installs core's skills too. Every name and every target is
 * checked before anything is written: an unknown name or a target holding
 * something else refuses the whole command with nothing changed.
 */
import type { VerbHandler } from "../../../main";
export declare const runSkillsInstall: VerbHandler;
