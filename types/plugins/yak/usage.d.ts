/**
 * usage.ts — the help lines of the flags an extension adds (./points.ts), laid out in the column
 * the verb's own prose uses.
 */
import { type Flag } from "../../src/cli/plugin";
/** Each flag as `  --name <value>` and its summary from `column`, wrapped. */
export declare function flagLines(flags: readonly Flag[], column: number): string;
