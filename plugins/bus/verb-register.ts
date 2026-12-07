/**
 * verb-register.ts — `eris bus register --agent <name> [--lane <slug>] [--channel-session <id>] [--runtime <r>]
 * [--cwd <dir>]`: bind the calling runtime session to the org's bus channel as an agent
 * (`agent:<name>`), found from the env so a skill step needs no session id. The daemon keeps
 * the agent and lane across the session's later plain binds (a Claude Code hook binds every prompt,
 * OpenCode every turn), which inherit every identity field they omit.
 *
 * The session is `--channel-session`, else `ERIS_SESSION_ID` (runtime `sdk`), else
 * `OPENCODE_SESSION_ID` (runtime `opencode`), else `CLAUDE_CODE_SESSION_ID` (runtime `claude-code`);
 * `--runtime` overrides the runtime (`claude-code` for `--channel-session`, as `eris bus bind`).
 *
 * Invariants:
 *  - stdout is the session id, one line; every diagnostic goes to stderr.
 *  - No session in the flags or env is refused (exit 2) before any socket opens: a guess would tag
 *    another session as the agent.
 *  - The bind carries only the session, runtime, cwd, agent and lane, so the repo, issue and caller
 *    a runtime bound with are kept.
 */

import { resolve } from "node:path";
import * as Schema from "effect/Schema";
import { ErisError, HeraCli, fn } from "@sibylline-labs/hera/cli";
import { readEnv } from "../../src/cli/gateway";
import { BUS_SESSION_RUNTIMES, BusAgentName, BusLaneSlug, BusSessionId } from "eris/bus-contract";
import { CHANNEL_CWD_MAX } from "./local-wire";
import { ClaudeSessionId } from "./wake";
import { readVerbArgs, usageLine } from "./verbs";
import type { VerbContext } from "../../src/cli/gateway";
import { ask } from "./verb-common";
import { heraCtx } from "../../src/cli/gateway";

const HELP = `Usage: ${usageLine("bus register")}

Register this runtime session on your org's bus channel as an agent, so a
message to agent:<name> (or lane:<slug>) reaches it. The session's later plain binds (the Claude
Code hook on every prompt, OpenCode on a turn) keep the agent and lane.
Prints the session id.

The session is --channel-session, else $ERIS_SESSION_ID (runtime sdk), else
$OPENCODE_SESSION_ID (runtime opencode), else $CLAUDE_CODE_SESSION_ID (runtime
claude-code).

Flags:
  --agent <name>           Required. Join agent:<name>
  --lane <slug>            Join lane:<slug>
  --channel-session <id>   The session to register instead of the env's
  --runtime <runtime>      claude-code, opencode or sdk (default: the env
                           variable's runtime; claude-code for --channel-session)
  --cwd <dir>              Where the session runs; default the current directory

Exit status: 0 registered; 2 the arguments were refused, or no session in the
flags or env (bus-usage); 3 no daemon could be started (bus-not-running), or
the daemon is older than this eris (bus-protocol).
See docs/BUS.md#register.
`;

const AbsoluteDir = Schema.String.check(Schema.isPattern(/^\/[^\u0000-\u001f]*$/, { expected: "--cwd as an absolute path" }), Schema.isMaxLength(CHANNEL_CWD_MAX));

const RegisterArgs = Schema.Struct({
  channelSession: Schema.optionalKey(BusSessionId),
  runtime: Schema.Literals(BUS_SESSION_RUNTIMES),
  cwd: AbsoluteDir,
  agent: BusAgentName,
  lane: Schema.optionalKey(BusLaneSlug),
}).check(
  Schema.makeFilter(
    (a: { readonly runtime: string; readonly channelSession?: string }) =>
      a.channelSession === undefined || a.runtime !== "claude-code" || Schema.is(ClaudeSessionId)(a.channelSession),
    { expected: "a claude-code session as a Claude Code session's full lowercase UUID" },
  ),
);

/** Where a runtime names its own session, in precedence order, with the runtime each implies. */
const SESSION_ENVS = [
  ["ERIS_SESSION_ID", "sdk"],
  ["OPENCODE_SESSION_ID", "opencode"],
  ["CLAUDE_CODE_SESSION_ID", "claude-code"],
] as const;

/** The session and runtime the flags or env name; none when neither does. */
function sessionOf(flags: Readonly<Record<string, string | undefined>>, env: Readonly<Record<string, string | undefined>>): { session?: string; runtime: string } {
  const flagged = flags["--channel-session"];
  if (flagged !== undefined) return { session: flagged, runtime: flags["--runtime"] ?? "claude-code" };
  for (const [name, runtime] of SESSION_ENVS) {
    const value = readEnv(env, name)?.trim();
    if (value !== undefined && value !== "") return { session: value, runtime: flags["--runtime"] ?? runtime };
  }
  return { runtime: flags["--runtime"] ?? "claude-code" };
}

/** The flags a register carries, omitting the absent ones (the args struct refuses an explicit undefined). */
function registerInput(flags: Readonly<Record<string, string | undefined>>, env: Readonly<Record<string, string | undefined>>, cwd: string): Record<string, string> {
  const { session, runtime } = sessionOf(flags, env);
  const pick: Array<[string, string | undefined]> = [
    ["channelSession", session],
    ["runtime", runtime],
    ["cwd", flags["--cwd"] === undefined ? cwd : resolve(cwd, flags["--cwd"])],
    ["agent", flags["--agent"]],
    ["lane", flags["--lane"]],
  ];
  return Object.fromEntries(pick.filter((kv): kv is [string, string] => kv[1] !== undefined));
}

export async function runBusRegister(args: string[], ctx: VerbContext): Promise<number> {
  const a = readVerbArgs("bus register", args, ctx, { help: HELP });
  if (a === null) return 0;
  const verb = HeraCli.verb({
    name: "eris bus register",
    slug: "bus-usage",
    args: RegisterArgs,
    handler: (args, hctx) =>
      fn("BusCli.register")(function* () {
        if (args.channelSession === undefined) {
          return yield* ErisError.usage("bus-usage", {
            what: "no session to register: --channel-session is absent and none of ERIS_SESSION_ID, OPENCODE_SESSION_ID or CLAUDE_CODE_SESSION_ID is set",
            fix: "Run this inside the agent session (Claude Code or OpenCode sets its id), or pass --channel-session <id> --runtime <runtime>.",
            docs: "docs/ERRORS.md#bus-usage",
          });
        }
        const reply = yield* ask(
          ctx,
          {
            op: "channel_bind",
            session: args.channelSession,
            runtime: args.runtime,
            cwd: args.cwd,
            agent: args.agent,
            ...(args.lane === undefined ? {} : { lane: args.lane }),
          },
          "channel_bound",
        );
        hctx.stdout(`${reply.session}\n`);
      })(),
  });
  return verb.run(registerInput(a.flags, ctx.env, process.cwd()), heraCtx(ctx));
}
