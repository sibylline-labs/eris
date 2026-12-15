/**
 * runtime.ts — the coding agent `eris acp` runs a session on: OpenCode (`opencode acp`), or Claude Code
 * through the ACP adapter the user installs (`claude-agent-acp`, from `@agentclientprotocol/claude-agent-acp`).
 *
 * The adapter is never shipped with eris: it pulls in Anthropic's agent SDK, under Anthropic's own terms.
 * eris only finds it on this machine and points it at the local `claude` with `CLAUDE_CODE_EXECUTABLE`.
 *
 * A worker started by the desktop runs with a short PATH, so the install directories the installers use
 * are searched after it.
 *
 * Invariants:
 *  - a runtime someone named (the flag or the doctrine) is the one that runs; when it is not installed,
 *    that is `acp-runtime-missing`, never a quiet switch to the other;
 *  - with none named, OpenCode is preferred, then Claude Code.
 */
import * as Effect from "effect/Effect";
import { ErisError } from "@sibylline-labs/hera/cli";
import { type RoutingRuntime } from "../../packages/gates-contract/src/index";
type Env = Readonly<Record<string, string | undefined>>;
export interface AcpRuntime {
    readonly name: RoutingRuntime;
    readonly label: string;
    readonly path: string;
    readonly argv: readonly string[];
    /** Variables the runtime needs on top of the caller's environment. */
    readonly env: Readonly<Record<string, string>>;
}
/** The npm package that provides the Claude Code adapter. */
export declare const CLAUDE_ADAPTER_PACKAGE = "@agentclientprotocol/claude-agent-acp";
/** The runtime `named` asks for, else the first installed; `acp-runtime-missing` when there is none to run. */
export declare const findRuntime: (env: Readonly<Record<string, string | undefined>>, named?: "claude" | "opencode" | undefined) => Effect.Effect<AcpRuntime, ErisError, never>;
/** Every installed runtime, for a status report. */
export declare function installedRuntimes(env: Env): ReadonlyArray<{
    readonly name: RoutingRuntime;
    readonly path: string;
}>;
export {};
