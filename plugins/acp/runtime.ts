/**
 * runtime.ts — the coding agent `eris acp` runs a session on: OpenCode, through `opencode acp`.
 *
 * A worker started by the desktop runs with a short PATH, so the install directories the OpenCode
 * installers use are searched after it.
 */

import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import * as Effect from "effect/Effect";
import { ErisError, fn } from "@sibylline-labs/hera/cli";
import { readEnv } from "../../src/cli/gateway";

type Env = Readonly<Record<string, string | undefined>>;

export interface AcpRuntime {
  readonly name: "opencode";
  readonly label: "OpenCode";
  readonly path: string;
  readonly argv: readonly string[];
}

/** The runtime on this machine, or `acp-runtime-missing`. */
export const findRuntime = fn("Acp.findRuntime")(function* (env: Env) {
  const home = readEnv(env, "HOME") ?? homedir();
  const dirs = [readEnv(env, "PATH") ?? "", join(home, ".opencode", "bin"), join(home, ".bun", "bin"), join(home, ".local", "bin"), "/opt/homebrew/bin", "/usr/local/bin"];
  const path = yield* Effect.sync(() => Bun.which("opencode", { PATH: dirs.filter((d) => d !== "").join(delimiter) }));
  if (path === null) {
    return yield* ErisError.precondition("acp-runtime-missing", {
      what: "no coding agent to run sessions on: 'opencode' is not on PATH or in its usual install directories",
      fix: "Install OpenCode (https://opencode.ai/docs), run 'opencode auth login', then re-run.",
      docs: "docs/ERRORS.md#acp-runtime-missing",
    });
  }
  return { name: "opencode", label: "OpenCode", path, argv: [path, "acp"] } satisfies AcpRuntime;
});
