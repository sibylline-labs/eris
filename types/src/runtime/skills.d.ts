/**
 * skills.ts — the agent skills an install root publishes, and installing one
 * for the user's coding agents (`eris skills install`, docs/SKILLS.md).
 *
 * A published skill is a directory `skills/<name>/` holding a `SKILL.md`, the
 * layout the skills CLI (`npx skills add`) discovers. `build()` (src/build.ts)
 * carries every published skill into the binary's asset home; a run from source
 * reads them from the checkout. Given several roots, the first that holds a name
 * wins, so a distribution's own skill shadows core's of the same name.
 *
 * Install writes the layout `npx skills add <repo> -g --skill <name>` writes:
 * the skill at `~/.agents/skills/<name>/`, the directory the skills CLI calls
 * universal (Codex, Cursor, Amp, Cline and others read it), and, when
 * `~/.claude` is a directory, Claude Code's `~/.claude/skills/<name>` as a
 * relative symlink to it. It does not write the skills CLI's own
 * `~/.agents/.skill-lock.json`: that file is the skills CLI's state.
 *
 * A target is replaced only when it is recognisably this skill: a directory whose
 * SKILL.md is named for it (at the canonical path, or a copy-mode install at the
 * Claude Code path), or a link at the Claude Code path that already resolves to the
 * canonical copy. Anything else, a parent that is not a directory included, is an
 * `OccupiedError`, raised before anything is written. The write is race-safe as
 * src/runtime/home.ts's is: the tree goes to a private dot directory beside the
 * target and is renamed into place.
 */
export interface PublishedSkill {
    readonly name: string;
    /** The directory holding the skill: `<root>/skills/<name>`. */
    readonly dir: string;
    /** Every file under `dir`, relative to it, sorted; dot entries skipped. */
    readonly files: readonly string[];
}
/** The skills `roots` publish, by name in name order; the first root holding a name wins. */
export declare function publishedSkills(roots: readonly string[]): Map<string, PublishedSkill>;
export type SkillState = "installed" | "updated" | "unchanged";
export type LinkState = "linked" | "replaced" | "unchanged";
export interface LinkResult {
    readonly agent: "claude-code";
    readonly path: string;
    readonly state: LinkState;
}
export interface SkillInstall {
    readonly name: string;
    readonly path: string;
    readonly state: SkillState;
    readonly links: readonly LinkResult[];
}
/** A target holds something this skill's install does not recognise as its own. */
export declare class OccupiedError extends Error {
    readonly path: string;
    readonly holds: string;
    constructor(path: string, holds: string);
}
/** A filesystem operation failed mid-install. */
export declare class InstallError extends Error {
    readonly path: string;
    readonly reason: string;
    constructor(path: string, reason: string);
}
/** Where `name` is installed under `home`: the canonical copy and Claude Code's link. */
export declare function targetsOf(home: string, name: string): {
    canonical: string;
    claudeDir: string;
    claudeLink: string;
};
/**
 * The relative target of Claude Code's link: from the link's real directory to the
 * canonical copy's. With `~/.claude` a plain directory it is `../../.agents/skills/<name>`,
 * the link `npx skills add -g` writes; a symlinked `~/.claude` gets the path that resolves
 * from where it really is.
 */
export declare const linkTarget: (link: string, canonical: string) => string;
/** Refuse, before anything is written, any target `skill` would not recognise as its own. */
export declare function checkTargets(home: string, skill: PublishedSkill): void;
/** Install `skill` under `home`. Call `checkTargets` for every skill first. */
export declare function installSkill(home: string, skill: PublishedSkill): SkillInstall;
