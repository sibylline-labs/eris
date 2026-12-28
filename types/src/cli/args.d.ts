/**
 * args.ts — the one way a TS verb reads its argv: from its row in
 * src/cli/registry.ts. A verb names its row; the parser accepts exactly the
 * row's flags and operands, and the handler's argument type is derived from
 * the row's literal declaration, so a flag the row does not declare can be
 * neither passed nor read.
 *
 * The grammar, the same for every verb:
 *
 *   - `-h` / `--help` anywhere before `--` asks for help; it wins over any refusal.
 *   - `--flag` (a boolean), `--flag value` or `--flag=value` (a value flag). A
 *     value that looks like a flag (`--issue --yes`) is refused: pass it joined
 *     (`--issue=--yes`) if it really is one. A boolean given `=x` is refused.
 *   - A repeatable value flag collects its values in order; any other value
 *     flag given twice is refused rather than one value silently dropped.
 *   - A `deferredValue` flag (a `--from <file>`) takes the next operand
 *     instead: a declared flag may sit between, and a dash-led word directly
 *     after it is its value.
 *   - `-y`-style aliases come from the row (`Flag.alias`).
 *   - `--` ends the flags: every later word is an operand, dash or not.
 *   - `-` alone and a negative number (`-5`) are operands.
 *   - Operands fill the row's `pos` in order; a word past the last is refused.
 *     A missing operand is not: the verb names what is missing in its own words.
 *
 * Every refusal carries the row's usage line. The ast-grep rule
 * `adhoc-argv-parse` (rules/) keeps flag parsing in this file. Ahead of the
 * verb's parse, every command line passes the global `--output` / `--json`
 * pre-pass (`parseGlobal`, below).
 */
import { type OutputFormat } from "./output";
import { type Flag, type FlagName, type Row, VERBS, type VerbPath } from "./registry";
/** A verb stops early by throwing this after writing its diagnostic (re-exported
 *  by src/cli/ts-verb.ts, where the router catches it). */
export declare class CliExit extends Error {
    readonly code: number;
    constructor(code: number);
}
export declare class GlobalFlagError extends Error {
    readonly block: string;
    constructor(block: string);
}
/**
 * Where the argv's verb and sub-verb sit once the global flags are stripped —
 * the same walk as `output::parse_global`, but it never fails: a malformed
 * `--output` is reported by whichever implementation the verb routes to.
 */
export declare function locateVerb(argv: readonly string[]): string[];
/** The longest registered path the non-flag words of `words` start with; `""` (the top level) for none. */
export declare function resolveHelpPath(words: readonly string[], rows?: Readonly<Record<string, Row>>): string;
/**
 * `output::parse_global`. Throws `GlobalFlagError` carrying the exact block.
 *
 * `--output text|json` and `--json` (an alias of `--output json`) are read
 * anywhere before `--`. `--json` with `--output text` is refused. Given the
 * composed `rows`, a `--json` is left in the argv when the row the command
 * line names declares `--json` itself, unless the line asks for help: it is
 * then the row's flag, moved to the end of the flags so a group dispatcher
 * still sees its sub first. `ownJson` says that happened on a row that renders
 * JSON, so the caller reads JSON although the format is text; a row without a
 * rendering may use the name for something else (how to read a value).
 * `unknownCommand` says the words name no command in `rows`.
 *
 * `--` ends the global flags. Bash dropped it; a TS verb asks to keep it
 * (`keepTerminator`) so its own parse still sees where the flags end. A `--`
 * ahead of the verb is dropped either way.
 */
export declare function parseGlobal(argv: readonly string[], home: string, opts?: {
    keepTerminator?: boolean;
    rows?: Readonly<Record<string, Row>>;
}): {
    format: OutputFormat;
    argv: string[];
    ownJson?: true;
    unknownCommand?: true;
};
type RowOf<P extends VerbPath> = (typeof VERBS)[P];
type FlagsOfRow<R> = [R] extends [{
    readonly flags: readonly (infer F)[];
}] ? F : never;
type ValueOf<F> = F extends {
    readonly repeatable: true;
} ? string[] : F extends {
    readonly takesValue: true;
} ? string | undefined : boolean;
/** A row's flags, keyed by the declared name: a boolean, a value (absent:
 *  `undefined`), or a repeatable flag's values (absent: `[]`). Derived from the
 *  row's literal type, a core verb's or a plugin's (src/cli/plugin.ts). */
export type RowFlagValues<R> = {
    readonly [F in FlagsOfRow<R> as F extends {
        readonly name: infer N extends FlagName;
    } ? N : never]: ValueOf<F>;
};
/** A core verb's flags. */
export type FlagValues<P extends VerbPath> = RowFlagValues<RowOf<P>>;
export interface RowArgs<R> {
    readonly flags: RowFlagValues<R>;
    /** The operands, in order, at most as many as the row declares. */
    readonly pos: readonly string[];
}
export type VerbArgs<P extends VerbPath> = RowArgs<RowOf<P>>;
/** The direct subs of a group, from the registry. */
export type SubOf<G extends VerbPath> = {
    [K in VerbPath]: K extends `${G} ${infer S}` ? (S extends `${string} ${string}` ? never : S) : never;
}[VerbPath];
/** Why an argv was refused. `token` and `next` are the words as typed and may be
 *  a pasted secret: print `argErrorWhat`, or `shownWord` of them, never the word.
 *  `at` is the word's index in the argv, `after` the value flag last seen before it. */
export type ArgError = {
    readonly kind: "unknown-flag";
    readonly token: string;
    readonly at?: number;
} | {
    readonly kind: "missing-value";
    readonly flag: string;
    readonly next: string | undefined;
    readonly inline: boolean;
} | {
    readonly kind: "unexpected-value";
    readonly flag: string;
} | {
    readonly kind: "repeated-flag";
    readonly flag: string;
} | {
    readonly kind: "unexpected-arg";
    readonly token: string;
    readonly at?: number;
    readonly after?: string;
};
export type Parsed<P extends VerbPath> = {
    readonly kind: "help";
} | ({
    readonly kind: "ok";
} & VerbArgs<P>) | {
    readonly kind: "error";
    readonly error: ArgError;
};
/** Whether a help token appears before any `--` terminator, anywhere in the argv. */
export declare function asksForHelp(argv: readonly string[]): boolean;
/** The row-driven parse, for a row given directly. Pure. */
export declare function parseRow(row: Row, argv: readonly string[]): Parsed<VerbPath>;
/** `eris <path> <usage>`: the row's own line, else one generated from it. */
export declare function usageLine(path: string, row?: Row): string;
/** The refusal's one-line `what`, lower-case, without the usage. */
export declare function argErrorWhat(e: ArgError): string;
/** The refusal as eris prints it: `ERROR <line>` for most, the documented
 *  `flag-value-missing` block for a value flag with no value. */
export declare function argErrorText(path: string, e: ArgError, home: string, row?: Row): string;
/** `--project <id|name>`, or the bare name of a flag that takes no value. */
export declare const flagLabel: (f: Flag) => string;
/** The help a row generates: its usage line, summary, flags, and its example when it has one. */
export declare function helpText(path: string, row?: Row): string;
/** One flag of a help document. `arg` names a value flag's value. */
export interface HelpJsonFlag {
    readonly name: FlagName;
    readonly arg?: string;
    readonly summary?: string;
    readonly repeatable?: true;
    readonly alias?: string;
}
/** The help document every path prints under `--help --json`: one schema across the tree. */
export interface HelpJson {
    readonly schema: "eris-help/1";
    /** The command path, `""` for the top level. */
    readonly path: string;
    readonly usage: string;
    readonly summary: string;
    /** The path's direct subs; the composed groups at the top level. */
    readonly commands: readonly {
        readonly name: string;
        readonly summary: string;
    }[];
    readonly flags: readonly HelpJsonFlag[];
    /** Present only when the row names one (`Row.outputSchema`). */
    readonly output_schema?: string;
}
/**
 * The help document of `path` (`""`, the top level, has no row) over the
 * composed `rows`. A group with subs and no usage of its own reads
 * `eris <path> <command>`.
 */
export declare function helpJson(path: string, row: Row | undefined, rows: Readonly<Record<string, Row>>): HelpJson;
/**
 * The path whose help document a JSON-format command line asks for, or null
 * when it asks for none: a help token before `--`, a group named with nothing
 * after it, or no command at all. A word that names no command (an unknown
 * group, or an unknown sub of a group) asks for none, so it is refused as
 * it is without `--json`.
 */
export declare function jsonHelpPath(argv: readonly string[], rows: Readonly<Record<string, Row>>): string | null;
export interface ArgSinks {
    readonly erisDir: string;
    readonly stdout: {
        write(chunk: string): unknown;
    };
    readonly stderr: {
        write(chunk: string): unknown;
    };
}
export interface ReadOptions {
    /** The verb's own help text; the row's generated help when absent. */
    readonly help?: string;
    /** A verb whose refusal is a documented, slugged block renders the kinds it
     *  owns here and stops; returning falls through to `argErrorText`. */
    readonly refuse?: (e: ArgError, what: string) => void;
}
/** Write `e`'s uniform refusal and stop with exit 1. A row core's registry
 *  does not hold (a plugin's) is passed with its path. */
export declare function refuseArg(path: VerbPath, e: ArgError, io: ArgSinks): never;
export declare function refuseArg(path: string, e: ArgError, io: ArgSinks, row: Row): never;
/**
 * Parse for a verb handler. Help: written to stdout, `null` returned (the verb
 * returns 0). A refusal: written to stderr, then `CliExit(1)`.
 */
export declare function readVerbArgs<P extends VerbPath>(path: P, argv: readonly string[], io: ArgSinks, opts?: ReadOptions): VerbArgs<P> | null;
/** `readVerbArgs` for a row given directly: a plugin's (src/cli/plugin.ts). */
export declare function readRowArgs<R extends Row>(path: string, row: R, argv: readonly string[], io: ArgSinks, opts?: ReadOptions): RowArgs<R> | null;
export type GroupArgs<G extends VerbPath> = {
    readonly kind: "bare";
} | {
    readonly kind: "help";
} | {
    readonly kind: "sub";
    readonly sub: SubOf<G>;
    readonly rest: string[];
} | {
    readonly kind: "unknown";
    readonly sub: string;
};
/**
 * A group dispatcher's first word: none (`bare`), `-h`/`--help` (`help`), one
 * of the group's subs from the registry, or anything else (`unknown`, refused
 * by the dispatcher in its own words). The refused word arrives as `shownWord`
 * gives it, so a dispatcher may print it: a mistyped sub as typed, anything
 * that may be a secret by its length. A leading `--` is skipped: a sub name
 * never starts with a dash.
 */
export declare function groupArgs<G extends VerbPath>(group: G, argv: readonly string[]): GroupArgs<G>;
/** `groupArgs` over a given set of rows: a plugin's (src/cli/plugin.ts). */
export declare function groupArgsIn(reg: Readonly<Record<string, Row>>, group: string, argv: readonly string[]): GroupArgs<never> | {
    readonly kind: "sub";
    readonly sub: string;
    readonly rest: string[];
};
export {};
