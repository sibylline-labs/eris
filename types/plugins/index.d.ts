/**
 * plugins/index.ts — the plugins this build compiles in.
 *
 * src/main.ts composes this list with core's registry. Adding a plugin to the
 * build is an import and an entry here; nothing under src/ changes. Order is
 * the order of the plugin groups in `eris --help`. docs/dev/PLUGINS.md.
 */
import type { ErisPlugin } from "../src/cli/plugin";
import { type AcpDefaults } from "./acp";
import { type AskDefaults } from "./ask";
import { type LoopDefaults } from "./loop";
/** `eris ask` names its asker as a gate receipt names its actor, and reads its timeout and budget from the org's pulled doctrine. */
export declare const ASK_DEFAULTS: AskDefaults;
/** The loop verbs read loop bodies only from the org's pulled, verified tree, pulled again when a claim names a newer bundle. */
export declare const LOOP_DEFAULTS: LoopDefaults;
/** `eris acp` reads the org's pulled, verified tree for its doctrine and profiles, never pulling one itself, and the Workbench worker's known checkouts for `eris-tpm`. */
export declare const ACP_DEFAULTS: AcpDefaults;
export declare const PLUGINS: readonly ErisPlugin[];
