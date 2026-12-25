/**
 * domain.ts — the completion domains a row's slots carry (`CompletionDomain`,
 * src/cli/registry.ts): the function a domain names, and the check composition
 * (src/cli/compose.ts) runs on a slot's words and on every helper text before
 * the emitter (./emit.ts) writes them into the script.
 *
 * The script is sourced by every shell that loads eris completion (bash, and
 * zsh through bashcompinit), and a helper sits between core's own definitions
 * in it. Sourcing must define the helper's one function and run nothing, so the
 * check must find where that function ends exactly as both shells do. It does
 * not model shell quoting: it accepts a subset whose framing bash and zsh agree
 * on and refuses everything else, naming the line:
 *
 *   - the text is exactly one definition, `__eris_dom_<name>() {`, whose body
 *     closes at its final `}`, then a newline: nothing before it, nothing after;
 *   - printable ASCII, tab and newline only; no comment, no backtick, no heredoc
 *     or here-string, no `$'…'`, `$"…"` or `$[…]`, no function defined inside;
 *   - a backslash only inside quotes, and only before a letter or digit;
 *   - `${ }` holds a name and its operators only (no quote, nesting or `( )`);
 *   - `{` and `}` as words only where both shells read them as a group's braces:
 *     `{` in command position, `}` after `;` or a newline, closing one the scan
 *     opened (zsh reads a lone `}` as a closing brace anywhere on a line);
 *   - inside `$( )`, no `case` and no unbalanced parenthesis inside a quote,
 *     which older bash can read as the substitution's end.
 *
 * A helper that is valid shell may still be refused; rewrite it into the
 * subset. Pure and import-free, because composition runs on every command line.
 */
import type { CompletionDomain, SlotWord } from "../../registry";
/** A literal slot word: the emitted script embeds it inside double quotes and a case label. */
export declare const WORD: RegExp;
/** The function the emitted slot calls for `domain`. */
export declare function domainFunction(domain: string): string;
/** Every helper text a domain carries: its library, then its own function. */
export declare function helperTexts(d: CompletionDomain): readonly string[];
/** Why `word` cannot stand in a slot, else null. Its helper texts are `scanHelper`'s. */
export declare function slotWordRefusal(word: SlotWord): string | null;
/** The one function a helper text defines, or why it cannot be emitted. */
export type HelperScan = {
    readonly ok: true;
    readonly function: string;
} | {
    readonly ok: false;
    readonly why: string;
};
/** The one function `text` defines, or why it cannot be emitted as a helper. */
export declare function scanHelper(text: string): HelperScan;
