/**
 * skills-lint.ts — the skill-kind contract check (`eris skills lint`,
 * docs/SKILLS.md#eris-skills-lint).
 *
 * Every `<root>/skills/*\/SKILL.md` and `<root>/.claude/skills/*\/SKILL.md`
 * declares one `kind:` in its frontmatter, and each kind carries a contract:
 *
 *   - `tool`: ships a non-empty `scripts/`.
 *   - `rubric`: at most `RUBRIC_MAX_LINES` lines, preloaded in the `skills:`
 *     frontmatter of an agent or skill (its producer), and named by a `gate`
 *     skill (its judge).
 *   - `reference`: no numbered procedure outside fenced code.
 *   - `workflow`: over `WORKFLOW_INLINE_MAX_LINES` lines, its stages live in a
 *     `references/` holding at least one `.md`.
 *   - `gate`, `mode`: no structural contract.
 *
 * This is a port of a Python lint, and stays finding-for-finding identical to
 * it: the same rule ids, messages and order. Where the two languages differ, the
 * Python semantics are reproduced here: `str.splitlines()` separators,
 * `str.strip()` whitespace, Unicode `\d` and `\w`, and the universal-newline
 * read that turns `\r\n` and a lone `\r` into `\n`.
 */
export declare const SKILL_KINDS: readonly ["tool", "gate", "rubric", "workflow", "reference", "mode"];
export type SkillKind = (typeof SKILL_KINDS)[number];
export interface SkillFinding {
    readonly skill: string;
    readonly rule: string;
    readonly message: string;
}
export type SkillKindRead = {
    readonly kind: SkillKind;
    readonly error: null;
} | {
    readonly kind: null;
    readonly error: "kind-missing" | "kind-duplicate" | "kind-unknown";
};
export declare const RUBRIC_MAX_LINES = 60;
export declare const WORKFLOW_INLINE_MAX_LINES = 200;
export declare const SKILL_ROOTS: readonly ["skills", ".claude/skills"];
export declare const AGENT_ROOTS: readonly ["agents", ".claude/agents"];
/** The top-level `kind:` a SKILL.md's frontmatter declares, or why it declares none. */
export declare function readSkillKind(text: string): SkillKindRead;
/** Every kind-contract violation under `root`'s skill roots, and how many skills were read. */
export declare function lintSkills(root: string): {
    readonly skills: number;
    readonly findings: readonly SkillFinding[];
};
