/**
 * verb-register.ts — `eris bus register --agent <name> [--lane <slug>] [--channel-session <id>] [--runtime <r>]
 * [--cwd <dir>]`: bind the calling runtime session to the org's bus channel as an agent
 * (`agent:<name>`), found from the env so a skill step needs no session id. The daemon keeps
 * the agent and lane across the session's later plain binds (a Claude Code hook binds every prompt,
 * OpenCode every turn), which inherit every identity field they omit.
 *
 * The session is `--channel-session`, else `ERIS_SESSION_ID` (runtime `sdk`), else the session of the runtime
 * this runs in (`runtimeSession`, as `eris bus subscribe` finds it): `CLAUDE_CODE_SESSION_ID` or `OPENCODE_SESSION_ID`;
 * `--runtime` overrides the runtime (`claude-code` for `--channel-session`, as `eris bus bind`).
 *
 * Invariants:
 *  - stdout is the session id, one line; every diagnostic goes to stderr.
 *  - No session in the flags or env is refused (exit 2) before any socket opens: a guess would tag
 *    another session as the agent.
 *  - The bind carries only the session, runtime, cwd, agent and lane, so the repo, issue and caller
 *    a runtime bound with are kept.
 */
import type { VerbContext } from "../../src/cli/gateway";
export declare function runBusRegister(args: string[], ctx: VerbContext): Promise<number>;
