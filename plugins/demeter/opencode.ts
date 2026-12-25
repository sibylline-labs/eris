/**
 * Hands the terminal to OpenCode for `eris demeter attach`.
 *
 * Invariants:
 *  - The attach password reaches the child as `OPENCODE_PASSWORD` only: never argv, never a message.
 *  - No directory operand. OpenCode 2.3.2 `chdir`s into it locally, so a path inside the sandbox
 *    (`/workspace/repo`) cannot be passed. The child runs from a fresh empty directory instead: the
 *    client asks the server for that path, the server does not hold it, and the client takes the
 *    server's own directory, which is the run's repo. It also keeps the operator's project config
 *    out of the session.
 *  - eris's own credentials in the caller's env stay behind: the child needs only the attach password.
 *  - The child owns the terminal: stdio is inherited, with no deadline and no capture pipe.
 */

import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as Redacted from "effect/Redacted";
import { childEnv, withoutBearers } from "../../src/cli/gateway";

export interface OpencodeSpec {
  readonly argv: readonly [string, ...string[]];
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly password: Redacted.Redacted<string>;
}

export interface OpencodeLauncher {
  /** Whether `opencode` resolves on `env`'s PATH: asked before a password is minted. */
  readonly available: (env: OpencodeSpec["env"]) => boolean;
  /** Run to completion; the child's exit status, 1 when a signal ended it, `null` when it never started. */
  readonly run: (spec: OpencodeSpec) => number | null;
}

// a child that owns the terminal, which Hera's piped Runner cannot run
/**
 * Attach to a run's session with its minted password.
 *
 * @pragma:calls
 *   calls: srn:entrypoint:olympus-gateway/demeter-attach
 *   gated_by: srn:service:olympus-demeter-proxy
 */
export const liveOpencode: OpencodeLauncher = {
  available: (env) => Bun.which("opencode", { PATH: env.PATH ?? "" }) !== null,
  run: (spec) => {
    const dir = mkdtempSync(join(tmpdir(), "eris-demeter-attach-"));
    try {
      const [command, ...args] = spec.argv;
      const r = spawnSync(command, args, {
        stdio: "inherit",
        cwd: dir,
        // The Demeter attach password, not a mandate handle: its one unwrap, into the child's env.
        // ast-grep-ignore: mandate-handle-confined
        env: { ...childEnv(withoutBearers(spec.env)), PWD: dir, OPENCODE_PASSWORD: Redacted.value(spec.password) },
      });
      return r.error !== undefined ? null : (r.status ?? 1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
};
