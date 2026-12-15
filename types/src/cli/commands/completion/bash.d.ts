/**
 * bash.ts — `eris completion bash`: the bash completion script on stdout.
 */
import type { CliContext } from "../../../main";
import type { Session } from "../../compose";
export declare function runBash(args: string[], ctx: CliContext & {
    session?: Session;
}): number;
