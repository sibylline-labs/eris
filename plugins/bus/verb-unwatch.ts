/**
 * verb-unwatch.ts — `eris bus unwatch <subject|glob>... | --all [--session <pid>] [--session-key <key>]`
 *: remove one or more patterns (or all patterns with `--all`) from both the live
 * attached session in `sessions` and `session_patterns` in `bus.sqlite`, leaving `handled` acks
 * intact. stdout is `<pid>\t<pattern>` per removed pattern (or `<pid>\t--all\t<count>` when `--all`
 * removes > 0; 0 lines when `--all` removes 0 or a named pattern was already absent).
 */

import * as Schema from "effect/Schema";
import { ErisError, HeraCli, fn } from "@sibylline-labs/hera/cli";
import { readVerbArgs, usageLine } from "./verbs";
import type { VerbContext } from "../../src/cli/gateway";
import { PatternArg, SESSION_FLAGS_HELP, SessionArg, SessionKeyArg, busSession, sessionFlags, sessionTarget, warnHub } from "./verb-common";
import { heraCtx } from "../../src/cli/gateway";

const HELP = `Usage: ${usageLine("bus unwatch")}

Remove one or more subscribed terms (subjects, !subjects or filters, as
'eris bus status' lists them; or all with --all) from a session's live attachment
and persisted store without losing acked events. A session that is not attached
right now has its stored terms removed. Idempotent when a term is already absent;
removing a filter does not bring back the events it dropped. Prints <pid><TAB><pattern> per
removed pattern, or <pid><TAB>--all<TAB><count> when --all removes one or more
patterns (nothing when 0 were removed).

Flags:
  --all          Remove every pattern held by this session (mutually exclusive
                 with positional patterns)
${SESSION_FLAGS_HELP}

Exit status: 0 unwatched (or already absent); 2 the arguments were refused
(both patterns and --all, neither, or bad session flags); 3 no daemon running
(bus-not-running), no session (bus-no-session), or the pattern refused
(bus-bad-pattern).
See docs/BUS.md.
`;

const UnwatchArgs = Schema.Struct({
  patterns: Schema.Array(PatternArg),
  all: Schema.optionalKey(Schema.Boolean),
  session: SessionArg,
  sessionKey: SessionKeyArg,
});

export async function runBusUnwatch(args: string[], ctx: VerbContext): Promise<number> {
  const a = readVerbArgs("bus unwatch", args, ctx, { help: HELP });
  if (a === null) return 0;
  const patterns = [...new Set(a.pos)];
  const verb = HeraCli.verb({
    name: "eris bus unwatch",
    slug: "bus-usage",
    args: UnwatchArgs,
    handler: (args, hctx) =>
      fn("BusCli.unwatch")(function* () {
        if (args.all === true && args.patterns.length > 0) {
          return yield* ErisError.usage("bus-usage", {
            what: "pass either <subject|glob> patterns or --all, not both",
            fix: `Run '${usageLine("bus unwatch")}'.`,
            docs: "docs/ERRORS.md#bus-usage",
          });
        }
        if (args.all !== true && args.patterns.length === 0) {
          return yield* ErisError.usage("bus-usage", {
            what: "pass one or more <subject|glob> patterns, or --all",
            fix: `Run '${usageLine("bus unwatch")}'.`,
            docs: "docs/ERRORS.md#bus-usage",
          });
        }
        const target = sessionTarget(args);
        const send = yield* busSession(ctx);
        if (args.all === true) {
          const reply = yield* send({ op: "unwatch", ...target, all: true }, "unwatched");
          warnHub(reply, ctx.stderr);
          if (reply.removed.length > 0) hctx.stdout(`${reply.pid}\t--all\t${reply.removed.length}\n`);
          return;
        }
        let warned = false;
        for (const pattern of args.patterns) {
          const reply = yield* send({ op: "unwatch", ...target, pattern }, "unwatched");
          if (!warned) warnHub(reply, ctx.stderr);
          warned ||= reply.hub_terminal !== undefined || reply.stale_ms !== undefined;
          for (const removed of reply.removed) hctx.stdout(`${reply.pid}\t${removed}\n`);
        }
      })(),
  });
  return verb.run(
    {
      patterns,
      ...sessionFlags({ "--session": a.flags["--session"], "--session-key": a.flags["--session-key"] }, ctx.env),
      ...(a.flags["--all"] === true ? { all: true } : {}),
    },
    heraCtx(ctx),
  );
}
