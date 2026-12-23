/**
 * verb-subscribe.ts — `eris bus subscribe <subject|glob|!subject>... [--preset tpm|tpm-intake] [--where|--exclude <clause>]...
 * [--type|--exclude-type <t,...>]... [--from-now] [--session <pid>] [--session-key <key>]`: expand the flags into canonical filter terms (`subscription-filter.ts`), then register each term, in order, on the first session in this
 * process's ancestry (or `--session`'s) under exactly `--session-key` (or the keyless one). stdout
 * is `<pid>\t<pattern>` per pattern for the session it bound to; the daemon then pushes every stored
 * unhandled match (the newest 100) and every new one to that session. The first refusal stops the
 * run: patterns bound before it stay bound.
 */

import * as Schema from "effect/Schema";
import { ErisError, HeraCli, fn } from "@sibylline-labs/hera/cli";
import { readVerbArgs, usageLine } from "./verbs";
import type { VerbContext } from "../../src/cli/gateway";
import { PatternArg, SESSION_FLAGS_HELP, SessionArg, SessionKeyArg, busSession, sessionFlags, sessionTarget, warnHub } from "./verb-common";
import { heraCtx } from "../../src/cli/gateway";
import { warn } from "../../src/cli/gateway";
import { PRESETS, formatTerm, isPreset, parseTerm } from "./subscription-filter";

const HELP = `Usage: ${usageLine("bus subscribe")}

Subscribe a session to one or more subjects or globs, in order; the first refusal
stops the run and terms bound before it stay bound. A subject is exact
(linear:issue:ABC-1, logfire:project:<slug>, executor:app:<slug>, executor:event:<app>.<event>, demeter:run:<ulid>, demeter:template:<ulid>, gates:policy:<slug>, ci:run:<id>); a glob is a gh:, linear:,
logfire:, yak:, executor:, demeter:, gates: or ci: prefix ending in its only * (linear:issue:*, logfire:alert:*, executor:*, demeter:*, gates:*, ci:*). The session then receives every stored event that matches and
has not been acked (the newest 100), and every new one, until its connection
closes. Prints <pid><TAB><term> per term for the session it bound to.

Quiet by default: pass --from-now, and subscribe narrowly. Without --from-now the
stored backlog (up to the newest 100 matches per subscribe) replays into the
session, and a warning on stderr counts it. Every delivered event costs the receiving session a full-context turn. For an interactive session, one
linear:issue:<KEY> --from-now (the issue you report to) is enough to be woken by
a loop's hand-back; a repo-wide gh:pr:<owner/repo>#* or logfire:alert:* glob is
almost never right. A TPM session adds --preset tpm (an intake queue, tpm-intake).

What a subject delivers (every action of each type, unless a filter drops it):
  linear:issue:<KEY>   the issue's changes and comments
  linear:project:<s>   every issue, comment and document change in the project
  gh:pr:<repo>#<n>     the PR, its reviews and comments, and every check_suite and
                       workflow_run on it (a burst per push)
  logfire:alert:*      every alert fired, cleared or errored
  executor:app:<slug>  every event emitted by that Executor app
  executor:event:<app>.<event>  one declared Executor app event
  demeter:run:<ulid>   a Demeter cloud run's lifecycle and export events
  demeter:template:<ulid>  a Demeter warm template build's completion or failure
  gates:policy:<slug>  a Doctrine policy change (org for the org-wide Doctrine)
  ci:run:<id>          one CI run's queued, running, passed, failed or cancelled events

Filters (kept with the session and applied by eris bus run before any push; an
event a filter drops is marked handled for this session, so it never wakes it
and never shows in pending; removing the filter does not bring it back):
  !<subject|glob>        never deliver what it selects (beats every subject)
  --where <clause>       deliver only events where the clause holds (several --where
                         all must hold)
  --exclude <clause>     never deliver events where the clause holds; append
                         |unless:<clause> to exempt (repeatable)
  --type <t,...>         --where type=<t,...>
  --exclude-type <t,...> --exclude type=<t,...>
  --preset tpm           drop machine comments (passing gate receipts, doctrine
                         broadcasts, claim notices, close ledgers, deploy waits;
                         a FAIL or BLOCKING verdict still wakes), check_suite and
                         workflow_run, ci.run progress (and passed or cancelled
                         unless the session holds a gh:pr: or ci:run: subject; a
                         failed run still wakes), agent-session chatter, PR churn
                         and draft PR opens, bot PR comments, and Linear updates
                         that only changed tracker fields or moved within backlog,
                         started or canceled
  --preset tpm-intake    tpm, narrowed for a project intake queue: an issue update
                         wakes only on a project move, urgent or high priority, or
                         a move into triage, Todo or Done; a Linear comment only
                         when it is a hand-back, a review, a person's, or a failing
                         or blocking verdict; a PR comment only from a person, the
                         merge train or a review request
A clause is <field>=<v>[,<v>...] joined by & (all must hold); the value none holds
when the event states no value. For example:
  --exclude 'type=gh.pull_request&action=opened&draft=true'
  --where priority=1,2
Fields: type, action, actor_trust, and the facts actor_kind (human, bot),
comment_kind, gate_verdict, state_type, from_state_type, changed, priority (0-4),
merged, draft, blocking, conclusion, review_state, review_request, status, door,
via, exported, has_pr (facts.<name> or the bare name). A field or value
outside bus-envelope@1's vocabulary is refused. Remove a filter with
'eris bus unwatch <term>' as status prints it.

Flags:
  --from-now     Skip the stored backlog: mark every stored event the pattern
                 matches as handled for this session, so only events that
                 arrive after the subscribe are delivered (and shown by
                 pending)
${SESSION_FLAGS_HELP}

Exit status: 0 subscribed; 2 the arguments were refused (a bad filter or preset
included); 3 no daemon running (bus-not-running), no session (bus-no-session),
the pattern refused (bus-bad-pattern) or the session holds 32 terms (bus-limit).
See docs/BUS.md.
`;

const SubscribeArgs = Schema.Struct({ patterns: Schema.Array(PatternArg), session: SessionArg, sessionKey: SessionKeyArg, fromNow: Schema.optionalKey(Schema.Boolean) });

/** The positional terms (as typed when they do not parse, for the daemon to refuse), then each filter flag's term, canonical, deduped; or the first flag term refused. */
export function termsOf(pos: readonly string[], flags: { readonly where?: readonly string[]; readonly exclude?: readonly string[]; readonly type?: readonly string[]; readonly excludeType?: readonly string[]; readonly preset?: readonly string[] }): { readonly terms: string[] } | { readonly refused: string } {
  const terms: string[] = [];
  // A positional term the daemon refuses keeps its exit 3 bus-bad-pattern; a canonical one is sent canonical.
  for (const raw of pos) {
    const term = parseTerm(raw);
    const written = term === null ? raw : formatTerm(term);
    if (!terms.includes(written)) terms.push(written);
  }
  const typed = [
    ...(flags.preset ?? []).flatMap((name) => (isPreset(name) ? [...PRESETS[name]] : [`preset:${name}`])),
    ...(flags.where ?? []).map((w) => `where:${w}`),
    ...(flags.exclude ?? []).map((x) => `exclude:${x}`),
    ...(flags.type ?? []).map((ty) => `where:type=${ty}`),
    ...(flags.excludeType ?? []).map((ty) => `exclude:type=${ty}`),
  ];
  for (const raw of typed) {
    const term = parseTerm(raw);
    if (term === null) return { refused: raw };
    const written = formatTerm(term);
    if (!terms.includes(written)) terms.push(written);
  }
  return { terms };
}

export async function runBusSubscribe(args: string[], ctx: VerbContext): Promise<number> {
  const a = readVerbArgs("bus subscribe", args, ctx, { help: HELP });
  if (a === null) return 0;
  const expanded = termsOf(a.pos, {
    where: a.flags["--where"],
    exclude: a.flags["--exclude"],
    type: a.flags["--type"],
    excludeType: a.flags["--exclude-type"],
    preset: a.flags["--preset"],
  });
  const patterns = "refused" in expanded ? [] : expanded.terms;
  const verb = HeraCli.verb({
    name: "eris bus subscribe",
    slug: "bus-usage",
    args: SubscribeArgs,
    handler: (args, hctx) =>
      fn("BusCli.subscribe")(function* () {
        if ("refused" in expanded) {
          return yield* ErisError.usage("bus-usage", {
            what: `'${expanded.refused}' is not a subject, glob, !subject, or a filter over a bus-envelope@1 field and value (presets: ${Object.keys(PRESETS).join(", ")})`,
            fix: "Run 'eris bus subscribe --help' for the fields and values a filter takes.",
            docs: "docs/ERRORS.md#bus-usage",
          });
        }
        if (args.patterns.length === 0) {
          return yield* ErisError.usage("bus-usage", {
            what: "pass one or more <subject|glob|!subject> terms or filter flags",
            fix: `Run '${usageLine("bus subscribe")}'.`,
            docs: "docs/ERRORS.md#bus-usage",
          });
        }
        const send = yield* busSession(ctx);
        const target = sessionTarget(args);
        let warned = false;
        let replayed = 0;
        for (const pattern of args.patterns) {
          const reply = yield* send({ op: "subscribe", ...target, pattern, ...(args.fromNow === true ? { from_now: true } : {}) }, "subscribed");
          if (!warned) warnHub(reply, ctx.stderr);
          warned ||= reply.hub_terminal !== undefined || reply.stale_ms !== undefined;
          replayed += reply.replayed ?? 0;
          hctx.stdout(`${reply.pid}\t${reply.pattern}\n`);
        }
        if (replayed > 0) warn(`replayed ${replayed} stored event(s) into this session, each a full-context turn; pass --from-now to skip the backlog`, ctx.stderr);
      })(),
  });
  return verb.run({ patterns, ...sessionFlags({ "--session": a.flags["--session"], "--session-key": a.flags["--session-key"] }, ctx.env), ...(a.flags["--from-now"] === true ? { fromNow: true } : {}) }, heraCtx(ctx));
}
