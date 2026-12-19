/**
 * emit.ts — the bash and zsh completion scripts.
 *
 * The command tree is generated from the registry it is handed: groups,
 * subs, nested subs, each path's long flags, which flags take a value and
 * which of those values are file names (`file` on the flag's row), and each
 * row's positional slots (`complete`): literal words, file names, or a
 * completion domain, whose helper text is emitted once and whose function the
 * slot calls with the words typed in the earlier slots. A verb added to
 * src/cli/registry.ts, or declared by a plugin, completes with no other edit.
 * Composition has checked every slot word and helper (./domain.ts).
 *
 * The rest is the tab-press engine, which is shell by nature and is emitted
 * as text. Its contract (docs/COMPLETION.md):
 *   - a tab press never runs eris and never touches the network;
 *   - bash-3.2-clean (macOS /bin/bash) and shared verbatim by the zsh route,
 *     which loads it through bashcompinit.
 *
 * This runs on every shell start (`source <(eris completion bash)`): it
 * imports the registry and nothing else, so no other verb's source, Bash or
 * TS, is on its path.
 */
import { type Row } from "../../registry";
export type Shell = "bash" | "zsh";
type Registry = Readonly<Record<string, Row>>;
/** The full script for `shell`, generated from `reg`. Deterministic: the
 *  same registry emits the same bytes. */
export declare function emitScript(shell: Shell, reg?: Registry): string;
export {};
