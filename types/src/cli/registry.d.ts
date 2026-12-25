/**
 * registry.ts — every eris verb, once.
 *
 * A row is keyed by its command path: a group (`"completion"`), a group and a
 * sub (`"completion bash"`), or a nested sub (`"group sub nested"`). A group
 * row names its implementation; a sub row inherits its parent's unless it names
 * its own. The one implementation is `ts`, which runs in-process; a row from
 * untyped code naming any other is refused at composition (src/cli/compose.ts).
 * `flags` are the long flags the verb accepts, `--help`
 * aside (every verb takes it); `pos` its positional operands. `json` marks a
 * surface that accepts the global `--output json`.
 *
 * Read by: the argv parser (src/cli/args.ts — a TS verb's flags and operands
 * are exactly its row's, and its handler's argument type is derived from the
 * row), the router (`TABLE`, src/cli/router.ts), the `--output json`
 * allow-list (src/cli/output.ts),
 * and the completion emitter (src/cli/commands/completion/emit.ts), which
 * generates the shell tab-completion tree from these rows.
 *
 * This module is on the path of every command line, the shell-start
 * completion run included: it imports nothing.
 */
export type Impl = "ts";
export type FlagName = `--${string}`;
export interface Flag {
    readonly name: FlagName;
    readonly takesValue: boolean;
    /** Whether tab completion waits for a value after this flag. Absent, it follows
     *  `takesValue`; the parser reads `takesValue` alone, so this never changes parsing. */
    readonly completeValue?: boolean;
    /** A value flag that may be given more than once; its values are kept in order. */
    readonly repeatable?: boolean;
    /** A one-letter spelling the parser also accepts (`-y` for `--yes`). */
    readonly alias?: `-${string}`;
    /** A value flag whose value is the next operand rather than the next word: a
     *  declared flag may sit between (`--from --yes f`), and a dash-led word
     *  directly after it is the value (`--from -f`). */
    readonly deferredValue?: boolean;
    /** A value flag whose value is a file name: tab completion offers file names
     *  after it. Read from the composed rows, so a plugin declares its own. */
    readonly file?: boolean;
    /** What the flag does, in one line: the help and `eris-help/1` text. */
    readonly summary: string;
    /** What help calls a value flag's value (`id|name` prints `<id|name>`); `value` when absent. */
    readonly valueName?: string;
}
export interface Row {
    readonly summary: string;
    /** Required on a group row; a sub row inherits its parent's. */
    readonly impl?: Impl;
    readonly flags?: readonly Flag[];
    readonly json?: boolean;
    /** The positional operands of a TS leaf, in order: `name`, `name?` (optional),
     *  `name...` (every remaining word). A leaf without `pos` takes none, and a
     *  word past the last is refused (src/cli/args.ts). */
    readonly pos?: readonly string[];
    /** The usage line after `eris <path> `, quoted in every argument refusal and
     *  heading the generated help. Absent: generated from `pos` and `flags`. */
    readonly usage?: string;
    /** Said in the extra-word refusal, e.g. "quote the statement". */
    readonly extraHint?: string;
    /** One full command line, `eris <path> ...`, printed under `Example:` in the generated help. */
    readonly example?: string;
    /** Where the verb's `--output json` shape is documented: the help document's `output_schema`. */
    readonly outputSchema?: string;
    /** Tab completion for the positional operands, one entry per slot, in
     *  order: the words a slot offers. A word is a literal, `@file` (file
     *  names: the slot offers nothing else), or a `CompletionDomain`. A slot
     *  past the last entry completes nothing. Checked at composition. */
    readonly complete?: readonly (readonly SlotWord[])[];
}
/**
 * A slot whose words only a shell function can list at tab-press time: names
 * the distribution keeps in a file, say. `helper` is shell text, bash-3.2
 * clean (the zsh route loads the same body), holding exactly one function
 * definition, `__eris_dom_<name>` for `@<name>`. That function is called with
 * the words typed in the earlier positional slots and prints its words;
 * `compgen -W` expands them, so it must print shell-safe words only. Functions
 * it calls go in `library`, one definition per text, each `__eris_dom_…`;
 * domains that share a library hand over the same texts, emitted once.
 *
 * The texts bypass the emitter's word checks, so composition checks them
 * instead (src/cli/commands/completion/domain.ts). They are trusted like a
 * plugin's handler code: the check keeps a mistake from breaking or running
 * code in every shell that sources `eris completion`, not a hostile author out.
 */
export interface CompletionDomain {
    /** `@` then lower-case letters, digits, `_`; `@file` is built in. */
    readonly domain: `@${string}`;
    readonly helper: string;
    readonly library?: readonly string[];
}
export type SlotWord = string | CompletionDomain;
/** Every verb, as declared: the literal types the parser derives a handler's
 *  argument type from. `REGISTRY` is the same object for code that walks it.
 *  Core declares `completion`, `update`, `docs` and `skills`; every other group is a plugin's
 *  (plugins/index.ts, composed by src/cli/compose.ts). */
export declare const VERBS: {
    readonly completion: {
        readonly impl: "ts";
        readonly summary: "Emit shell tab-completion script (bash, zsh)";
    };
    readonly "completion bash": {
        readonly summary: "Emit the bash completion script";
    };
    readonly "completion zsh": {
        readonly summary: "Emit the zsh completion script";
    };
    readonly update: {
        readonly impl: "ts";
        readonly summary: "Print how to get the latest eris release (npx, bunx)";
        readonly json: true;
    };
    readonly docs: {
        readonly impl: "ts";
        readonly summary: "Print the verb reference: every command, its flags and summary";
        readonly json: true;
    };
    readonly skills: {
        readonly impl: "ts";
        readonly summary: "Install the agent skills this build publishes, and lint skills against their kind";
    };
    readonly "skills install": {
        readonly summary: "Install published skills for your coding agents (every skill when none is named)";
        readonly pos: readonly ["skill..."];
        readonly json: true;
        readonly example: "eris skills install eris-socrates";
    };
    readonly "skills lint": {
        readonly summary: "Check every skill under a directory against its kind's contract";
        readonly pos: readonly ["dir?"];
        readonly json: true;
        readonly example: "eris skills lint .";
    };
};
export type VerbPath = keyof typeof VERBS;
export declare const REGISTRY: Readonly<Record<string, Row>>;
/** The argv shapes that are not verbs: the bare program, the top-level
 *  help and the version. */
export declare const ARGV_SHAPES: Readonly<Record<string, Impl>>;
/** The argv shapes that render JSON under the global `--output`. */
export declare const ARGV_SHAPE_JSON: readonly string[];
/** The argv shapes, beyond a `--help`, that print from the binary alone and
 *  read nothing from the install root. The bare program is not one: a
 *  distribution's menu may read it. */
export declare const ARGV_SHAPES_NO_ASSETS: readonly string[];
export declare function groupOf(path: string): string;
/** A row's implementation: its own, else its nearest ancestor's. */
export declare function implOf(path: string, reg?: Readonly<Record<string, Row>>): Impl;
/** The direct subs of a row, in key order. */
export declare function subsOf(path: string, reg?: Readonly<Record<string, Row>>): string[];
/** The group row and every row under it. */
export declare function rowsOfGroup(group: string, reg?: Readonly<Record<string, Row>>): string[];
export declare function flagsOf(path: string, reg?: Readonly<Record<string, Row>>): readonly Flag[];
/**
 * The router's table. A row per group plus the argv shapes; a `"group sub"`
 * row only where it changes the answer or names a TS sub: the router reads at
 * most two words, so a nested row never reaches it.
 */
export declare function deriveTable(reg?: Readonly<Record<string, Row>>): Record<string, Impl>;
/** The `--output json` allow-list: a group maps to `true` (every sub) or to
 *  the subs that qualify. The check reads a command line's first two words, so
 *  a nested json row (`yak config get`) admits its sub (`config`), and the
 *  nested verb that has no rendering is the handler's to refuse. */
export declare function deriveJsonSurfaces(reg?: Readonly<Record<string, Row>>): Record<string, true | readonly string[]>;
