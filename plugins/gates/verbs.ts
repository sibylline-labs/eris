/** verbs.ts — the argv helpers over this plugin's own rows. */

import { bindRows, type SubIn } from "../../src/cli/gateway";
import plugin from "./index";

export const { readVerbArgs, usageLine, groupArgs } = bindRows(plugin.rows);
/** A command path this plugin's rows declare. */
export type VerbPath = keyof typeof plugin.rows & string;
export type SubOf<G extends VerbPath> = SubIn<typeof plugin.rows, G>;
