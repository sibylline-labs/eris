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

import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import * as Effect from "effect/Effect";
import { ErisError, fn } from "@sibylline-labs/hera/cli";
import { ROUTING_RUNTIMES, type RoutingRuntime } from "eris/gates-contract";
import { readEnv } from "../../src/cli/gateway";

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
export const CLAUDE_ADAPTER_PACKAGE = "@agentclientprotocol/claude-agent-acp";

interface Known {
  readonly label: string;
  readonly bin: string;
  readonly install: string;
}

const KNOWN: Readonly<Record<RoutingRuntime, Known>> = {
  opencode: { label: "OpenCode", bin: "opencode", install: "Install OpenCode (https://opencode.ai/docs), run 'opencode auth login', then re-run." },
  claude: {
    label: "Claude Code",
    bin: "claude-agent-acp",
    install: `Install Claude Code and its ACP adapter ('npm install -g ${CLAUDE_ADAPTER_PACKAGE}'), sign in with 'claude', then re-run.`,
  },
};

/** Where to look for a binary: PATH, then the directories installers put them in. */
function searchPath(env: Env): string {
  const home = readEnv(env, "HOME") ?? homedir();
  const dirs = [readEnv(env, "PATH") ?? "", join(home, ".opencode", "bin"), join(home, ".bun", "bin"), join(home, ".local", "bin"), join(home, ".npm-global", "bin"), "/opt/homebrew/bin", "/usr/local/bin"];
  return dirs.filter((d) => d !== "").join(delimiter);
}

const which = (bin: string, env: Env): string | null => Bun.which(bin, { PATH: searchPath(env) });

function build(name: RoutingRuntime, path: string, env: Env): AcpRuntime {
  if (name === "opencode") return { name, label: KNOWN.opencode.label, path, argv: [path, "acp"], env: {} };
  const set = readEnv(env, "CLAUDE_CODE_EXECUTABLE");
  const claude = set !== undefined && set !== "" ? set : which("claude", env);
  return { name, label: KNOWN.claude.label, path, argv: [path], env: claude === null ? {} : { CLAUDE_CODE_EXECUTABLE: claude } };
}

/** The order runtimes are tried in when nobody named one. */
const PREFERENCE: readonly RoutingRuntime[] = ["opencode", "claude"];

const missing = (what: string, fix: string) => ErisError.precondition("acp-runtime-missing", { what, fix, docs: "docs/ERRORS.md#acp-runtime-missing" });

/** The runtime `named` asks for, else the first installed; `acp-runtime-missing` when there is none to run. */
export const findRuntime = fn("Acp.findRuntime")(function* (env: Env, named?: RoutingRuntime | undefined) {
  if (named !== undefined) {
    const path = yield* Effect.sync(() => which(KNOWN[named].bin, env));
    if (path === null) return yield* missing(`${KNOWN[named].label} was asked for, and '${KNOWN[named].bin}' is not on PATH or in its usual install directories`, KNOWN[named].install);
    return build(named, path, env);
  }
  for (const name of PREFERENCE) {
    const path = yield* Effect.sync(() => which(KNOWN[name].bin, env));
    if (path !== null) return build(name, path, env);
  }
  return yield* missing("no coding agent to run sessions on: neither 'opencode' nor 'claude-agent-acp' is on PATH or in their usual install directories", `${KNOWN.opencode.install} Or: ${KNOWN.claude.install}`);
});

/** Every installed runtime, for a status report. */
export function installedRuntimes(env: Env): ReadonlyArray<{ readonly name: RoutingRuntime; readonly path: string }> {
  return ROUTING_RUNTIMES.flatMap((name) => {
    const path = which(KNOWN[name].bin, env);
    return path === null ? [] : [{ name, path }];
  });
}
