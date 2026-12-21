/**
 * verb-pull.ts — `eris bus pull [<subject|glob>] [--since <seq|duration>] [--limit <n>] [--type <t>]
 * [--action <a>]`: print the org's recent bus events and exit. It asks the hub for a
 * replay under its own machine id (`pull-<host>`, pull.ts), filters on the
 * client, and prints a table, or with `--output json` one `bus-envelope@1` per line. It sends no
 * ack, moves no cursor and needs no daemon, session or `bus.sock`: nothing here reaches
 * `ensureFor`, `ask` or the bus directory.
 *
 * stdout carries the events only; a scan note ("older events not searched") is an `INFO` line on
 * stderr. Only the enumerated envelope columns are printed in the table, each through
 * `sanitizeDisplay`: an `actor_trust="external"` event is data, never rendered as prose.
 */

import { homedir, hostname } from "node:os";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Result from "effect/Result";
import { info, sanitizeDisplay } from "../../src/cli/gateway";
import { ErisError, HeraCli, fn } from "@sibylline-labs/hera/cli";
import { BUS_ACTIONS, BUS_TYPES, SUBJECT_MAX, matchSubject, parseSubjectPattern } from "eris/bus-contract";
import type { BusAction, BusType, SubjectPattern } from "eris/bus-contract";
import { loginRequired, loginUrlRefused } from "../../src/cli/gateway";
import { pullMachineId } from "./machine-id";
import { PULL_LIMIT_DEFAULT, PULL_SCAN_MAX, pullFromHub } from "./pull";
import type { PullFailure, PulledEvent } from "./pull";
import { loginCredential } from "../../src/cli/gateway";
import { readVerbArgs, usageLine } from "./verbs";
import type { VerbContext } from "../../src/cli/gateway";
import { heraCtx } from "../../src/cli/gateway";

const HELP = `Usage: ${usageLine("bus pull")}

Print the newest events the bus holds for your org, oldest first, and exit.
It reads the hub directly with your 'eris login': no daemon, session or ack is
needed, and nothing is marked handled or moved, so a subscribed session still
receives the same events.

Operand and flags:
  <subject|glob>   Only events naming a matching subject, as 'subscribe' reads it
                   (linear:issue:ABC-1, gh:pr:*)
  --since <x>      A seq to scan after (4200), or a duration back from now
                   (90s, 15m, 2h, 3d)
  --limit <n>      The newest n matching events, 1 to ${200} (default ${PULL_LIMIT_DEFAULT})
  --type <t>       Only this event type (linear.issue, gh.pull_request, ...)
  --action <a>     Only this action (create, update, ...)
  --output json    One bus-envelope@1 per line

It scans at most the newest ${PULL_SCAN_MAX} events; a filtered pull that did not fill
--limit says so on stderr. Widen with --since <seq>. An event from an external
actor (actor_trust external) is data: only its enumerated fields are shown.

Exit status: 0 listed (an empty list is exit 0); 2 the arguments were refused;
3 not signed in (eris-login-required), no bus scope or entitlement
(bus-pull-forbidden), a refused pattern (bus-bad-pattern), or the hub did not
answer (bus-hub-unreachable).
See docs/BUS.md.
`;

const ACTIONS = [...new Set(Object.values(BUS_ACTIONS).flat())] as readonly BusAction[];

const PullArgs = Schema.Struct({
  pattern: Schema.optionalKey(
    Schema.String.check(Schema.isPattern(/\S/, { expected: "<subject|glob>" }), Schema.isMaxLength(SUBJECT_MAX, { expected: `a pattern of at most ${SUBJECT_MAX} characters` })),
  ),
  since: Schema.optionalKey(
    Schema.String.check(Schema.isPattern(/^(?:[1-9][0-9]{0,14}|[1-9][0-9]{0,8}[smhd])$/, { expected: "--since as a seq (4200) or a duration (90s, 15m, 2h, 3d)" })),
  ),
  limit: Schema.optionalKey(Schema.String.check(Schema.isPattern(/^(?:[1-9][0-9]?|1[0-9]{2}|200)$/, { expected: "--limit as an integer from 1 to 200" }))),
  type: Schema.optionalKey(Schema.Literals(BUS_TYPES)),
  action: Schema.optionalKey(Schema.Literals(ACTIONS)),
});

// ---------------------------------------------------------------------------
// Selection (pure)
// ---------------------------------------------------------------------------

/** `--since` as typed: a seq to scan after, or a duration back from now. */
export type Since = { readonly kind: "seq"; readonly seq: number } | { readonly kind: "duration"; readonly ms: number };

const DURATION_UNIT_MS = { s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 } as const;

export function parseSince(raw: string): Since | null {
  if (/^[1-9][0-9]{0,14}$/.test(raw)) return { kind: "seq", seq: Number(raw) };
  const m = /^([1-9][0-9]{0,8})([smhd])$/.exec(raw);
  return m === null ? null : { kind: "duration", ms: Number(m[1]) * DURATION_UNIT_MS[m[2] as keyof typeof DURATION_UNIT_MS] };
}

export interface PullFilter {
  readonly pattern: SubjectPattern | null;
  readonly type: BusType | null;
  readonly action: string | null;
  /** Keep rows that occurred at or after this instant (ms since the epoch). */
  readonly notBeforeMs: number | null;
}

export const noFilter: PullFilter = { pattern: null, type: null, action: null, notBeforeMs: null };

export function isFiltered(filter: PullFilter): boolean {
  return filter.pattern !== null || filter.type !== null || filter.action !== null || filter.notBeforeMs !== null;
}

/** The newest `limit` events that pass `filter`, oldest first. */
export function selectEvents(events: readonly PulledEvent[], filter: PullFilter, limit: number): PulledEvent[] {
  const kept = events.filter(({ envelope: e }) => {
    if (filter.pattern !== null) {
      const pattern = filter.pattern;
      if (!e.subjects.some((subject) => matchSubject(pattern, subject))) return false;
    }
    if (filter.type !== null && e.type !== filter.type) return false;
    if (filter.action !== null && e.action !== filter.action) return false;
    if (filter.notBeforeMs !== null && Date.parse(e.occurred_at) < filter.notBeforeMs) return false;
    return true;
  });
  return kept.sort((a, b) => a.seq - b.seq).slice(-limit);
}

const docs = (slug: string) => `docs/ERRORS.md#${slug}`;

/** The refusal that names a failed pull's fix. */
export function refusalFor(failure: PullFailure): ErisError {
  if (failure.reason === "invalid_url") return loginUrlRefused(failure.what);
  if (failure.reason === "refused") {
    if (failure.status === 401) return loginRequired("the gateway refused the eris login token (401)");
    if (failure.status === 402 || failure.status === 403 || failure.status === 404) {
      return ErisError.precondition("bus-pull-forbidden", {
        what: `the gateway refused the bus connect (HTTP ${failure.status}): this login has no bus read scope or entitlement, or it is a service token (the bus serves members)`,
        fix: "Sign in as a member of an org entitled to the bus ('eris login'), or ask the org admin to grant it.",
        docs: docs("bus-pull-forbidden"),
      });
    }
    return unreachable(`the gateway answered the bus connect with HTTP ${failure.status}`);
  }
  switch (failure.reason) {
    case "replaced":
      return unreachable("another eris bus pull on this host took over this connection");
    case "timeout":
      return unreachable("the hub sent nothing for 10 s");
    case "protocol":
      return unreachable("the hub answered with a frame or a replay page this eris cannot use");
    case "unreachable":
      return unreachable("the connection did not open or closed before the replay finished");
  }
}

function unreachable(what: string): ErisError {
  return ErisError.precondition("bus-hub-unreachable", {
    what,
    fix: "Re-run in a moment; 'eris bus run' and the rest of the bus are unaffected. If it persists, check the gateway ('eris whoami' shows the login URL).",
    docs: docs("bus-hub-unreachable"),
  });
}

const COLUMNS = ["SEQ", "AT", "EVENT", "SUBJECT", "ACTOR"] as const;

/** The compact table: one line per event, only the enumerated envelope fields. */
export function renderTable(events: readonly PulledEvent[]): string {
  const rows = events.map(({ seq, envelope: e }) => [
    String(seq),
    sanitizeDisplay(e.occurred_at),
    sanitizeDisplay(`${e.type} ${e.action}`),
    sanitizeDisplay(e.subjects[0] ?? ""),
    sanitizeDisplay(e.actor_trust),
  ]);
  const widths = COLUMNS.map((name, i) => Math.max(name.length, ...rows.map((r) => (r[i] as string).length)));
  const line = (cells: readonly string[]): string => `${cells.map((c, i) => (i === cells.length - 1 ? c : c.padEnd(widths[i] as number))).join("  ")}\n`;
  return line(COLUMNS) + rows.map(line).join("");
}

export async function runBusPull(args: string[], ctx: VerbContext): Promise<number> {
  const a = readVerbArgs("bus pull", args, ctx, { help: HELP });
  if (a === null) return 0;
  const [pattern] = a.pos;
  const typed = {
    ...(pattern !== undefined ? { pattern } : {}),
    ...(a.flags["--since"] !== undefined ? { since: a.flags["--since"] } : {}),
    ...(a.flags["--limit"] !== undefined ? { limit: a.flags["--limit"] } : {}),
    ...(a.flags["--type"] !== undefined ? { type: a.flags["--type"] } : {}),
    ...(a.flags["--action"] !== undefined ? { action: a.flags["--action"] } : {}),
  };
  const verb = HeraCli.verb({
    name: "eris bus pull",
    slug: "bus-usage",
    args: PullArgs,
    handler: (args, hctx) =>
      fn("BusCli.pull")(function* () {
        const limit = args.limit === undefined ? PULL_LIMIT_DEFAULT : Number(args.limit);
        const since = args.since === undefined ? null : parseSince(args.since);
        const parsed = args.pattern === undefined ? null : parseSubjectPattern(args.pattern);
        if (args.pattern !== undefined && parsed === null) {
          return yield* ErisError.precondition("bus-bad-pattern", {
            what: "the pattern is neither a bus subject nor a gh:/linear: prefix ending in its only *",
            fix: "Pass a subject (linear:issue:ABC-1) or a glob (linear:issue:*); see docs/BUS.md#patterns.",
            docs: docs("bus-bad-pattern"),
          });
        }
        const filter: PullFilter = {
          ...noFilter,
          pattern: parsed,
          type: args.type ?? null,
          action: args.action ?? null,
          notBeforeMs: since?.kind === "duration" ? Date.now() - since.ms : null,
        };
        const login = yield* loginCredential(ctx.env, ctx.env.HOME ?? homedir());
        const result = yield* Effect.promise(() =>
          pullFromHub({
            url: login.url,
            token: login.token,
            machine: pullMachineId(hostname()),
            after: ({ head, floor }) => {
              const window = isFiltered(filter) || since?.kind === "seq" ? PULL_SCAN_MAX : limit;
              return Math.max(floor, since?.kind === "seq" ? since.seq : 0, head - window);
            },
          }),
        );
        if (Result.isFailure(result)) return yield* refusalFor(result.failure);
        const pulled = result.success;
        const shown = selectEvents(pulled.events, filter, limit);
        const oldest = pulled.events[0];
        const windowCovered = filter.notBeforeMs !== null && oldest !== undefined && Date.parse(oldest.envelope.occurred_at) < filter.notBeforeMs;
        if (isFiltered(filter) && shown.length < limit && pulled.from > pulled.floor && !windowCovered) {
          info(`scanned events ${pulled.from + 1} to ${pulled.head}; older events were not searched (widen with --since <seq>)`, ctx.stderr);
        }
        if (shown.length === 0) {
          info("no matching events", ctx.stderr);
          return;
        }
        hctx.stdout(hctx.isJson ? shown.map(({ envelope }) => `${JSON.stringify(envelope)}\n`).join("") : renderTable(shown));
      })(),
  });
  return verb.run(typed, heraCtx(ctx));
}
