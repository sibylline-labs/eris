/**
 * routing.ts — what a session's words and the runtime's catalogue mean to the policy funnels: the
 * operator's own text out of a prompt, the model a short name picks, and the `Auto (Doctrine)` entry.
 *
 * Invariants:
 *  - the label is fixed: a host caches the catalogue when it discovers the agent, so a posture's name
 *    in it would go stale;
 *  - only the prompt's last text block is the operator's. A host puts its own instructions before it,
 *    and a word in those must never read as a request;
 *  - a name that matches no model in the catalogue picks nothing.
 */
import { ConfigOption, type PromptParams } from "./contract";
export declare const AUTO_MODEL = "auto";
export declare const AUTO_LABEL = "Auto (Doctrine)";
/** The select options a runtime answered, or null when there are none to read. */
export declare function configOptionsOf(result: unknown): ReadonlyArray<ConfigOption> | null;
export declare const modelOption: (options: ReadonlyArray<ConfigOption>) => ConfigOption | undefined;
export declare const effortOption: (options: ReadonlyArray<ConfigOption>) => ConfigOption | undefined;
/** The options as the host sees them: `Auto (Doctrine)` first in the model list, current unless the operator picked a model. */
export declare function hostOptions(options: ReadonlyArray<ConfigOption>, picked: string | undefined): ReadonlyArray<ConfigOption>;
/** Markdown's backslash escapes removed: a host escapes the operator's text before it sends it. */
export declare const unescapeMarkdown: (text: string) => string;
/** The operator's words: the last text block, unescaped, without the tags an attached issue or project arrives as. */
export declare function operatorText(prompt: PromptParams): string;
/**
 * The catalogue's model for `asked`: an exact id, else the id whose last segment is `asked`, else the
 * newest whose last segment has `asked` as whole words. A tie goes to `current`'s provider.
 */
export declare function matchModel(asked: string | undefined, catalogue: ReadonlyArray<string>, current: string | undefined): string | undefined;
/** The path-shaped words of `text`, for a surface match before any file has changed. */
export declare const pathsIn: (text: string) => string[];
