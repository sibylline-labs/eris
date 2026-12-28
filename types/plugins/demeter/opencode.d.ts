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
import * as Redacted from "effect/Redacted";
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
/**
 * Attach to a run's session with its minted password.
 *
 * @pragma:calls
 *   calls: srn:entrypoint:olympus-gateway/demeter-attach
 *   gated_by: srn:service:olympus-demeter-proxy
 */
export declare const liveOpencode: OpencodeLauncher;
