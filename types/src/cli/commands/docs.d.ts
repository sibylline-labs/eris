/**
 * docs.ts — `eris docs`: the verb reference of this build, read from the
 * composed rows (core's and every plugin's), so it can never list a verb the
 * build lacks or miss one it has.
 *
 * `--output json` (or the global `--json`) prints one record,
 * `{schema: "eris-docs/1", version, commands}`: `commands` is the top-level help
 * document, then one `eris-help/1` document (docs/OUTPUT-CONTRACT.md §3.2) per
 * composed row, in registry order. Text prints each row's usage line, summary and
 * flags. Nothing is read from the install root and nothing is fetched.
 */
import type { VerbHandler } from "../../main";
import { type HelpJson } from "../args";
import { type Row } from "../registry";
export interface DocsJson {
    readonly schema: "eris-docs/1";
    readonly version: string;
    readonly commands: readonly HelpJson[];
}
/** The reference over `rows`: the top level, then each row in registry order. */
export declare function docsJson(rows: Readonly<Record<string, Row>>): DocsJson;
export declare const runDocs: VerbHandler;
