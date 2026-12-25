/**
 * completion.ts — `eris completion <shell>`: emit a shell tab-completion
 * script. The script is generated from the verb registry
 * (./completion/emit.ts); `bash` is ./completion/bash.ts, `zsh`
 * ./completion/zsh.ts.
 *
 * It runs on every shell start (`source <(eris completion bash)`), so its
 * import graph is the registry and nothing else: no other verb, and no Bash.
 */
import type { CliContext } from "../../main";
import type { Session } from "../compose";
export declare function runCompletion(args: string[], ctx: CliContext & {
    session?: Session;
}): Promise<number>;
