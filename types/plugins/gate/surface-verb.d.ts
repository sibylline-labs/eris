/**
 * surface-verb.ts — `eris surface lock | unlock | digest`: the command line, read from the plugin's rows,
 * handed to the engines (surface-lock.ts, surface-digest.ts) over the gates client. One thrown
 * `GateFailure` is caught once here and written as its slugged block, as `eris gate` does.
 *
 *   surface lock <name> --reason <why> --authorized <grant>                 stdout: the receipt's comment id, or '-' (already locked)
 *   surface unlock <name> (--authorized <grant> | --mandate <handle>) ...   the same, lifting the lock
 *   surface digest [--since 24h]                                            one row per surface, then one '@digest' line
 */
import { type VerbHandler } from "../../src/cli/plugin";
import { type GateDeps } from "./gate";
import { type GateDefaults } from "./index";
/** The `eris surface` group: dispatch, then one place that renders a failure. */
export declare function surfaceHandler(defaults?: GateDefaults, deps?: GateDeps): VerbHandler;
