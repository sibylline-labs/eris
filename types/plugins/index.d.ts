/**
 * plugins/index.ts — the plugins this build compiles in.
 *
 * src/main.ts composes this list with core's registry. Adding a plugin to the
 * build is an import and an entry here; nothing under src/ changes. Order is
 * the order of the plugin groups in `eris --help`. docs/dev/PLUGINS.md.
 */
import type { ErisPlugin } from "../src/cli/plugin";
import { type LoopDefaults } from "./loop";
/** The loop verbs read loop bodies only from the org's pulled, verified tree, pulled again when a claim names a newer bundle. */
export declare const LOOP_DEFAULTS: LoopDefaults;
export declare const PLUGINS: readonly ErisPlugin[];
