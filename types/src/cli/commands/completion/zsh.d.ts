/**
 * zsh.ts — `eris completion zsh`: the zsh completion script on stdout.
 */
import type { CliContext } from "../../../main";
import type { Session } from "../../compose";
export declare function runZsh(args: string[], ctx: CliContext & {
    session?: Session;
}): number;
