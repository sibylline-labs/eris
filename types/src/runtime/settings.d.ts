/**
 * settings.ts — `~/.eris/settings.json`, the operator's standing environment.
 *
 *   {
 *     "source": ["~/creds/.dev-credentials"],
 *     "env":    { "API_TOKEN": "${API_EDITOR_TOKEN}" },
 *     "unset":  ["READ_ONLY_TOKEN"]
 *   }
 *
 * The three keys are the file form of
 * `set -a; source <file>; set +a; env -u <NAME> NAME=value … eris`:
 *
 *   - `source` — files of `KEY=value` lines (`export` prefix, `#` comments, single
 *     or double quotes, `$VAR` / `${VAR}` outside single quotes), read in order,
 *     a later file winning. They are PARSED, never executed: a command
 *     substitution stays literal text.
 *   - `env` — entries over the sourced values, each value `${VAR}`-expanded
 *     against the environment as it will be (caller first, then the settings
 *     resolved so far). An unset reference expands to "", as in a shell.
 *   - `unset` — names removed from the result, the caller's own value INCLUDED:
 *     it exists to drop a variable a shell profile exports.
 *
 * `source` and `env` fill only variables the caller left UNSET; a variable in the
 * environment wins, an empty one included. The router applies the result to its
 * own process before routing, so a TS verb and every child it spawns see the
 * same values.
 *
 * Fail-open: a missing settings file is silence; an unreadable or malformed one,
 * a missing source file, an unparseable line, a non-string value and a DENIED name
 * are each one stderr warning and skipped — never a refusal. Warnings name files,
 * line numbers and keys, never a value. Denied: `BUN_CONFIG_VERBOSE_FETCH` (bun
 * would print bearers and secret bodies, see the `eris` shim) and the router's
 * own `_ERIS_*` handover.
 */
type Env = Record<string, string | undefined>;
type Warn = (msg: string) => void;
export interface Settings {
    source: string[];
    env: Record<string, string>;
    unset: string[];
}
export declare function settingsPath(env: Env): string;
/** `$VAR` and `${VAR}` against `lookup`; an unset name expands to "". */
export declare function expand(value: string, lookup: (name: string) => string | undefined): string;
/** The validated settings document, or an empty one when there is none to use. */
export declare function readSettings(path: string, warn: Warn): Settings;
/** One sourced file's assignments, in order. Values are expanded by the caller's
 *  `lookup` as each line is read, so a line can use one assigned above it. */
export declare function parseEnvFile(text: string, path: string, lookup: (name: string) => string | undefined, warn: Warn): [string, string][];
/** Apply the settings file to `env`, in place. */
export declare function applySettings(env: Env, warn: Warn): void;
export {};
