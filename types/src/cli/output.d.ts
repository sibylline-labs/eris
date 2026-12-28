/**
 * output.ts — the output contract's checks: which surfaces accept
 * `--output json`, the refusal for one that does not, and how a value is
 * echoed into a diagnostic. The global `--output` parse itself is argv
 * parsing, in src/cli/args.ts.
 *
 * The refusal blocks are the contract in docs/OUTPUT-CONTRACT.md §2–§4;
 * `tests/cli-router.test.ts` holds them against the earlier Bash
 * implementation's answers, recorded in
 * its `BASH_ANSWERS` table.
 */
export type OutputFormat = "text" | "json";
/** A value echoed into a diagnostic: C0 controls except tab and newline, plus
 *  DEL (so CR too), removed; every trailing newline dropped; each embedded
 *  newline shown as a literal `\n`, so the value never starts a second line of
 *  the machine-parsed failure block. */
export declare function sanitizeDisplay(s: string): string;
/**
 * A word of the command line as a refusal may repeat it. A value pasted without
 * its quotes arrives as an operand or a command name, before any secret scan
 * has run, so a word is shown only when it is plain (a mistyped command or
 * flag) or at most two characters long. Any other word is named by its length;
 * a plain flag name keeps its name and loses only its value.
 */
export declare function shownWord(raw: string): string;
/**
 * The surfaces with a machine rendering: a group maps to `true` (every sub)
 * or to the subs that qualify. Derived from the registry's `json` rows;
 * `unsupportedJsonBlock` is its only reader.
 */
export declare const JSON_SURFACES: Readonly<Record<string, true | readonly string[]>>;
/** The column a json surface's shape starts at in the refusal's fix text. */
export declare const FIX_COLUMN = 43;
/** One line of the refusal's fix text: `  eris <path>`, then from `FIX_COLUMN` what it prints. */
export declare function jsonFixLine(path: string, shape: string): string;
/** The refusal's fix text: this header and core's own json surfaces, then each
 *  plugin's lines (src/cli/compose.ts): the plugin's own `jsonFix`, else a
 *  line per json row. A json row or argv shape added to core is named here too
 *  (tests/cli-router.test.ts holds the two together). */
export declare const UNSUPPORTED_FIX_SURFACES: string;
/** The fix text with `lines` (each ending in a newline) after the header. The
 *  last newline is dropped: a trailing one renders as an empty `fix:` line. */
export declare function unsupportedFix(lines?: readonly string[]): string;
export declare const UNSUPPORTED_FIX: string;
/** `output::assert_supported`. Returns the refusal block, or null. A composed
 *  build passes its own allow-list and fix text (src/cli/compose.ts). */
export declare function unsupportedJsonBlock(group: string | undefined, sub: string | undefined, format: OutputFormat, home: string, surfaces?: Readonly<Record<string, true | readonly string[]>>, fix?: string): string | null;
