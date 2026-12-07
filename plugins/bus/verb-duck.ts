/**
 * verb-duck.ts — `eris bus duck --repo <owner/name> --title <title> [--active-within <dur>] [<text>]`:
 * publish one `duck.context` announcement on `repo:<owner/name>`, the passive channel a session reads
 * as context and never wakes for.
 *
 * Invariants:
 *  - The message is always `duck.context` delivered as `context`: a duck never wakes a session.
 *  - `--repo` is required and never defaulted from the working directory: a duck
 *    that reaches the wrong repo's sessions is worse than a refusal.
 *  - `bus-channel@1` has no TTL field, so the announcement's 4 h life is the `expires` line of its
 *    body, which a reader honours; the hub keeps the frame for its own 24 h.
 *
 * Publishing, screening and output are `publish.ts`'s, shared with `eris bus send`.
 */

import { readFileSync } from "node:fs";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { HeraCli, fn } from "@sibylline-labs/hera/cli";
import { HeraSchema } from "@sibylline-labs/hera/core";
import { BUS_CHANNEL_BODY_MAX_BYTES, BusRepo } from "eris/bus-contract";
import { readVerbArgs, usageLine } from "./verbs";
import type { VerbContext } from "../../src/cli/gateway";
import { heraCtx } from "../../src/cli/gateway";
import { ActiveWithinArg, activeWithinSeconds, invalid, publishChannel } from "./verb-publish";

/** How long a duck announcement stays current, in milliseconds. */
export const DUCK_TTL_MS = 4 * 60 * 60 * 1000;

const HELP = `Usage: ${usageLine("bus duck")}

Announce one failure that several sessions share, to every live session of a
repo, as passive context: the sessions read it and are never woken. The
announcement is the text argument, or stdin when there is none. It is
published as a duck.context message on repo:<owner/name> and stays current for
4 hours (its body carries an 'expires' line). Post a new one to update it.

Flags:
  --repo <owner/name>   Required. The repo whose sessions are told (lowercase)
  --title <title>       Required. One line naming the failure
  --id <publish id>     The id the hub dedupes on (default: a new UUID)
  --active-within <dur> Tell only the sessions active within <n>s, <n>m or <n>h
                        (at most 168h)
  --output json         One object with id, c_seq and delivered

The announcement and title together are at most ${BUS_CHANNEL_BODY_MAX_BYTES} UTF-8 bytes
and carry no credential (ghp_, sk_, sib_, obl_, ...): such a body is refused
before anything is sent.

Prints <c_seq><TAB><delivered>, as 'eris bus send' does.

Exit status: as 'eris bus send'.
See docs/BUS.md.
`;

const DuckArgs = Schema.Struct({
  repo: Schema.String,
  title: Schema.String,
  id: Schema.optionalKey(Schema.String),
  activeWithin: Schema.optionalKey(ActiveWithinArg),
  body: Schema.optionalKey(Schema.String),
});

const decodeRepo = HeraSchema.decodeResult(BusRepo);

/** The body a duck frame carries: the title, the moment it stops being current, then the text. */
export function duckBody(title: string, text: string, now: Date): string {
  const expires = new Date(now.getTime() + DUCK_TTL_MS).toISOString().replace(/\.\d{3}Z$/, "Z");
  return `Duck announcement: ${title}\nexpires ${expires}\n${text}`;
}

export interface BusDuckDeps {
  /** The text stdin would carry; tests inject it. */
  readonly stdin?: string;
  readonly now?: () => Date;
}

export async function runBusDuck(args: string[], ctx: VerbContext, deps: BusDuckDeps = {}): Promise<number> {
  const a = readVerbArgs("bus duck", args, ctx, { help: HELP });
  if (a === null) return 0;
  const [body] = a.pos;
  const typed = {
    ...(a.flags["--repo"] !== undefined ? { repo: a.flags["--repo"] } : {}),
    ...(a.flags["--title"] !== undefined ? { title: a.flags["--title"] } : {}),
    ...(a.flags["--id"] !== undefined ? { id: a.flags["--id"] } : {}),
    ...(a.flags["--active-within"] !== undefined ? { activeWithin: a.flags["--active-within"] } : {}),
    ...(body !== undefined ? { body } : {}),
  };
  const verb = HeraCli.verb({
    name: "eris bus duck",
    slug: "bus-send-invalid",
    args: DuckArgs,
    handler: (args, hctx) =>
      fn("BusCli.duck")(function* () {
        if (Result.isFailure(decodeRepo(args.repo))) return yield* invalid("--repo must be a lowercase owner/name");
        if (args.title.trim() === "" || /[\r\n]/.test(args.title)) return yield* invalid("--title must be one non-empty line");
        const text =
          args.body ?? (yield* Effect.try({ try: () => deps.stdin ?? readFileSync(0, "utf8"), catch: () => invalid("no text argument, and stdin could not be read") }));
        yield* publishChannel(ctx, hctx, {
          to: `repo:${args.repo}`,
          kind: "duck.context",
          delivery: "context",
          body: duckBody(args.title.trim(), text.trim(), (deps.now ?? (() => new Date()))()),
          id: args.id,
          activeWithinSeconds: args.activeWithin === undefined ? undefined : (activeWithinSeconds(args.activeWithin) ?? undefined),
        });
      })(),
  });
  return verb.run(typed, heraCtx(ctx));
}
