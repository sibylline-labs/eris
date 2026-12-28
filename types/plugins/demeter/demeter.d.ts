/**
 * demeter.ts — `eris demeter <command>`: bind GitHub, manage templates,
 * triggers and connectors (connectors.ts), dispatch, list, read and cancel cloud agent runs, and attach OpenCode to one.
 *
 * Exit status: 0 only when the server answered a 2xx that decodes; 2 `demeter-usage` (bad arguments,
 * nothing sent); 3 a refusal or failure, with empty stdout. `attach` returns OpenCode's own status
 * once it has started. No call is retried.
 */
import { type DemeterDeps } from "./call";
import type { VerbContext } from "../../src/cli/gateway";
export type { DemeterDeps } from "./call";
/** The start-run body has no issue or profile field, so both lead the prompt. */
export declare function composePrompt(a: {
    readonly issue?: string;
    readonly profile?: string;
    readonly prompt?: string;
}): string;
export declare function runDemeter(args: string[], ctx: VerbContext, deps?: DemeterDeps): Promise<number>;
