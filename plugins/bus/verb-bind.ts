/**
 * verb-bind.ts — `eris bus bind --channel-session <id> [--runtime <r>] [--cwd <dir>] [--agent <a>] [--repo
 * <owner/name>] [--issue <KEY>] [--lane <slug>] [--caller-session <id>] [--session <pid>]
 * [--session-key <key>]`: bind a runtime session to the org's bus
 * channel through this machine's daemon. The daemon attaches it on the hub socket now and on every
 * reconnect until 24 h after its last bind, stores the frames addressed to it, and, for a Claude Code
 * session, wakes it with `claude --bg --resume` while it is parked. The `eris-bus`
 * plugin's hook runs it on every prompt; a repeat refreshes the binding.
 *
 * Invariants:
 *  - stdout is the session id, one line; every diagnostic goes to stderr.
 *  - A `claude-code` session id is a full lowercase UUID, refused (exit 2) before any socket opens:
 *    a short id opens a picker in a forked copy when resumed.
 *  - `--session` / `--session-key` name the attached local session that frames are pushed to; without
 *    them nothing is pushed (the hooks drain with `eris bus pending`).
 */

import { resolve } from "node:path";
import * as Schema from "effect/Schema";
import { HeraCli, fn } from "@sibylline-labs/hera/cli";
import { BUS_SESSION_RUNTIMES, BusAgentName, BusIssueKey, BusLaneSlug, BusRepo, BusSessionId } from "eris/bus-contract";
import { CHANNEL_CWD_MAX, keyField } from "./local-wire";
import { ClaudeSessionId } from "./wake";
import { readVerbArgs, usageLine } from "./verbs";
import type { VerbContext } from "../../src/cli/gateway";
import { SessionArg, SessionKeyArg, ancestryFor, ask } from "./verb-common";
import { heraCtx } from "../../src/cli/gateway";

const HELP = `Usage: ${usageLine("bus bind")}

Bind a runtime session to your org's bus channel through this machine's
daemon. The daemon attaches it on the hub now and after every reconnect, until
24 h after its last bind; it stores each channel message addressed to the
session (session:<id>, and the agent:, repo:, issue: and lane: subjects it
joins) for 'eris bus pending --channel-session <id>', and wakes a parked
Claude Code session with 'claude --bg --resume <id>' when a queue or steer
message arrives. Binding again refreshes it. Prints the session id.

The eris-bus plugin's hook runs this on every prompt; you
rarely need it by hand.

Flags:
  --channel-session <id>   Required. The session's id: a Claude Code session's
                           full UUID, an OpenCode ses_... id
  --runtime <runtime>      claude-code (default), opencode or sdk
  --cwd <dir>              Where the session runs (a resume starts there);
                           default the current directory
  --agent <name>           Join agent:<name>
  --repo <owner/name>      Join repo:<owner/name>
  --issue <KEY>            Join issue:<KEY>
  --lane <slug>            Join lane:<slug>
  --caller-session <id>    The session that launched this one: the only one,
                           besides you, that may wake it
  --session <pid>          Push each message to the session attached under
                           this PID (with --session-key, that keyed session)
  --session-key <key>

Exit status: 0 bound; 2 the arguments were refused; 3 no daemon could be
started (bus-not-running), --session names no attached session
(bus-no-session), or the daemon is older than this eris (bus-protocol).
See docs/BUS.md#bind.
`;

const AbsoluteDir = Schema.String.check(Schema.isPattern(/^\/[^\u0000-\u001f]*$/, { expected: "--cwd as an absolute path" }), Schema.isMaxLength(CHANNEL_CWD_MAX));

const BindArgs = Schema.Struct({
  channelSession: BusSessionId,
  runtime: Schema.Literals(BUS_SESSION_RUNTIMES),
  cwd: AbsoluteDir,
  agent: Schema.optionalKey(BusAgentName),
  repo: Schema.optionalKey(BusRepo),
  issue: Schema.optionalKey(BusIssueKey),
  lane: Schema.optionalKey(BusLaneSlug),
  callerSession: Schema.optionalKey(BusSessionId),
  session: SessionArg,
  sessionKey: SessionKeyArg,
}).check(
  Schema.makeFilter((a: { readonly runtime: string; readonly channelSession: string }) => a.runtime !== "claude-code" || Schema.is(ClaudeSessionId)(a.channelSession), {
    expected: "--channel-session as a Claude Code session's full lowercase UUID",
  }),
);

/** The flags a bind carries, omitting the absent ones (the args struct refuses an explicit undefined). */
function bindInput(flags: Readonly<Record<string, string | undefined>>, cwd: string): Record<string, string> {
  const pick: Array<[string, string | undefined]> = [
    ["channelSession", flags["--channel-session"]],
    ["runtime", flags["--runtime"] ?? "claude-code"],
    ["cwd", flags["--cwd"] === undefined ? cwd : resolve(cwd, flags["--cwd"])],
    ["agent", flags["--agent"]],
    ["repo", flags["--repo"]],
    ["issue", flags["--issue"]],
    ["lane", flags["--lane"]],
    ["callerSession", flags["--caller-session"]],
    ["session", flags["--session"]],
    ["sessionKey", flags["--session-key"]],
  ];
  return Object.fromEntries(pick.filter((kv): kv is [string, string] => kv[1] !== undefined));
}

export async function runBusBind(args: string[], ctx: VerbContext): Promise<number> {
  const a = readVerbArgs("bus bind", args, ctx, { help: HELP });
  if (a === null) return 0;
  const verb = HeraCli.verb({
    name: "eris bus bind",
    slug: "bus-usage",
    args: BindArgs,
    handler: (args, hctx) =>
      fn("BusCli.bind")(function* () {
        const local = args.session !== undefined || args.sessionKey !== undefined;
        const reply = yield* ask(
          ctx,
          {
            op: "channel_bind",
            session: args.channelSession,
            runtime: args.runtime,
            cwd: args.cwd,
            ...(args.agent === undefined ? {} : { agent: args.agent }),
            ...(args.repo === undefined ? {} : { repo: args.repo }),
            ...(args.issue === undefined ? {} : { issue: args.issue }),
            ...(args.lane === undefined ? {} : { lane: args.lane }),
            ...(args.callerSession === undefined ? {} : { caller_session: args.callerSession }),
            ...(local ? { ancestry: ancestryFor(args.session), ...keyField(args.sessionKey) } : {}),
          },
          "channel_bound",
        );
        hctx.stdout(`${reply.session}\n`);
      })(),
  });
  return verb.run(bindInput(a.flags, process.cwd()), heraCtx(ctx));
}
