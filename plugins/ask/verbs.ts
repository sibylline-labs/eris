/** verbs.ts — the argv helpers over this plugin's own rows. */

import { bindRows } from "../../src/cli/gateway";
import { ASK_ROWS } from "./index";

export const { readVerbArgs, usageLine, groupArgs } = bindRows(ASK_ROWS);
