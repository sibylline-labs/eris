/**
 * ts-verb.ts — the steps between argv and a verb's dispatcher, for a verb the
 * router runs in TypeScript:
 *
 *   1. the global `--output` / `--json` parse
 *   2. help as JSON: under the json format, a help request, a bare group or
 *      the bare program prints the path's help document from the rows, before
 *      the allow-list, so a verb with no JSON rendering still describes itself
 *   3. the machine-surface allow-list, which an unknown command word skips: its
 *      group's dispatcher (or the router's) refuses it as unknown
 *   4. the entitlement lock, for a plugin group whose product is not bought
 *   5. the verb, with the flag stripped
 *
 * A verb stops early by throwing `CliExit` after writing its diagnostic, the
 * TS counterpart of `eris::die` / `eris::fail` exiting the shell.
 *
 * A `session` (src/cli/compose.ts) supplies the composed rows, allow-list, its
 * fix text and the locks, and is handed on to the verb; without one, steps 1
 * to 4 read core's registry alone.
 *
 * Everything past step 4 is imported lazily, so a package the checkout's
 * node_modules cannot resolve surfaces from inside step 4. It ends the command
 * as the `eris-deps-not-installed` block, never a bare resolution
 * error. Nothing on this path or above it may import a third-party package, or
 * the block could not be reached.
 */
import type { CliContext, VerbHandler } from "../main";
import { CliExit } from "./args";
import { type Session } from "./compose";
export { CliExit };
/** `command -v <name>` over PATH, for an executable file. */
export declare function onPath(name: string, env: Record<string, string | undefined>): string | undefined;
/**
 * The failure block for a thrown value that is bun failing to resolve a
 * PACKAGE, else null. A missing relative module is a defect in the checkout's
 * own source and stays a crash: telling an operator to `bun install` for it
 * would send them away from the bug. It reads the error's structured fields,
 * never its message text.
 *
 * It names the fix and does not run it: an inline `bun install` is unbounded
 * and reaches the network mid-command, the same reason `eris yak` refuses to
 * run one.
 */
export declare function missingDependencyBlock(e: unknown, erisDir: string): string | null;
export declare function runTsVerb(verb: string, argv: readonly string[], ctx: CliContext, handlers: Readonly<Record<string, () => Promise<VerbHandler>>>, session?: Session): Promise<number>;
