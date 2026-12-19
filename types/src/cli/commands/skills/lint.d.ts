/**
 * lint.ts — `eris skills lint [<dir>]`: check every skill under `<dir>`
 * against its kind's contract (src/runtime/skills-lint.ts, docs/SKILLS.md).
 *
 * Findings are the payload, one `skill: rule: message` line each on stdout;
 * the count goes to stderr. Findings exit 1 in both renderings, so a CI job or
 * a hook can gate on the status alone.
 */
import type { VerbHandler } from "../../../main";
export declare const runSkillsLint: VerbHandler;
