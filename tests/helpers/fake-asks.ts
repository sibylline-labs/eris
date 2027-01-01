/**
 * `FakeAsks`, the in-memory `AsksAdapter`: what the ask tests run against without a service. It answers as
 * the hosted asks service does (tests/asks-adapter.test.ts runs one suite over both layers): create assigns a
 * ULID-shaped id, `open`, null `recommend`/`answer` when unset, and appends the
 * principal as the asker chain's last hop; get of an unknown id is
 * `ask-not-found`; withdraw of a non-open ask is `ask-closed`, and of a one-way
 * ask by a non-user principal `ask-human-required`; every record it returns is
 * decoded against `ask@1`, so a one-way ask answered by timeout cannot be
 * stored.
 *
 * The handle's `answer` plays the service's side (a Slack press) for tests.
 */

import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import { ErisError, ErrorSlug, RateLimitedError } from "@sibylline-labs/hera/cli";
import {
  ASK_SCHEMA,
  Ask,
  AskCreate,
  AskMetrics,
  type AskState,
  askBudgetExceeded,
  askClosed,
  askHumanRequired,
  askNotFound,
  asksContractMismatch,
  normalizeQuestion,
  type AskAnswer,
  type AskCounters,
  type AskerHop,
  type AskQuery,
  type AsksError,
} from "../../plugins/ask/contract";
import { AsksAdapter, type AsksAdapterShape } from "../../plugins/ask/service";
import { clusterKey, timeoutHoursOf } from "./ask-cluster";

export interface FakeAsksOptions {
  /** The verified principal the store appends to every asker chain (default a user, `operator`). A one-way ask is withdrawn only by a `user`. */
  readonly principal?: AskerHop;
  /** Every call after the first `rateLimitAfter` fails with `RateLimitedError`. */
  readonly rateLimitAfter?: number;
  /** Records present before the first call. */
  readonly seed?: ReadonlyArray<Ask>;
}

interface StoredItem {
  readonly ask: Ask;
  readonly session: string | null;
}

interface State {
  readonly items: ReadonlyArray<StoredItem>;
  readonly calls: number;
  readonly seq: number;
}

export interface FakeAsks {
  readonly layer: Layer.Layer<AsksAdapter>;
  /** the service's answer path: an open ask becomes `answered`. Fails as the store would (unknown id, not open, a one-way timeout). */
  readonly answer: (id: string, answer: AskAnswer) => Effect.Effect<Ask, ErisError>;
  /** Every stored record, oldest first. */
  readonly asks: () => ReadonlyArray<Ask>;
}

const decodeAsk = (u: unknown): Effect.Effect<Ask, ErisError> =>
  Effect.mapError(Schema.decodeUnknownEffect(Ask)(u), (e) => asksContractMismatch(`ask@1 refused the record: ${e.message}`));

const decodeMetrics = (u: unknown): Effect.Effect<AskMetrics, ErisError> =>
  Effect.mapError(Schema.decodeUnknownEffect(AskMetrics)(u), (e) => asksContractMismatch(`ask@1 metrics refused: ${e.message}`));

const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
/** A ULID-shaped id: the sequence in Crockford base32, zero-padded to 26. */
const ulidOf = (n: number) => {
  let out = "";
  for (let v = n; v > 0; v = Math.floor(v / 32)) out = CROCKFORD[v % 32] + out;
  return `01${out.padStart(24, "0")}`;
};

/** `2026-01-01T00:00:<n>Z`, strictly increasing by sequence. */
const at = (n: number) => new Date(Date.UTC(2026, 0, 1) + n * 1000).toISOString();

const HOUR_MS = 3_600_000;
const METRICS_SCAN_MAX = 5000;

const percentile = (sorted: readonly number[], p: number): number => sorted[Math.max(Math.ceil((p / 100) * sorted.length), 1) - 1]!;

function countersOf(rows: ReadonlyArray<Ask>): AskCounters {
  const c = {
    asked: 0,
    duplicates: 0,
    open: 0,
    answered: 0,
    withdrawn: 0,
    held: 0,
    via: { slack: 0, cli: 0, dash: 0, timeout: 0 },
    answer_ms: null as { p50: number; p90: number; max: number } | null,
  };
  const waits: number[] = [];
  for (const ask of rows) {
    c.asked += 1;
    c.duplicates += ask.duplicates ?? 0;
    c[ask.state] += 1;
    if (ask.state === "answered" && ask.answer !== null) {
      c.via[ask.answer.via] += 1;
      waits.push(Date.parse(ask.answer.at) - Date.parse(ask.created_at));
    }
  }
  if (waits.length > 0) {
    waits.sort((a, b) => a - b);
    c.answer_ms = { p50: percentile(waits, 50), p90: percentile(waits, 90), max: waits[waits.length - 1]! };
  }
  return c;
}

export function makeFakeAsks(opts: FakeAsksOptions = {}): FakeAsks {
  const state = Ref.makeUnsafe<State>({
    items: (opts.seed ?? []).map((ask) => ({ ask, session: null })),
    calls: 0,
    seq: 0,
  });
  const principal: AskerHop = opts.principal ?? { kind: "user", name: "operator" };

  const tick: Effect.Effect<void, AsksError> = Effect.flatMap(
    Ref.modify(state, (s) => [s.calls + 1, { ...s, calls: s.calls + 1 }] as const),
    (calls) =>
      opts.rateLimitAfter !== undefined && calls > opts.rateLimitAfter
        ? Effect.fail(new RateLimitedError({
              slug: ErrorSlug.make("http-rate-limited"),
              status: 429,
              url: "memory://asks",
              method: "GET",
              retryAfterSeconds: 7,
              retryAfterMs: 7000,
            }))
        : Effect.void,
  );

  const find = (id: string): Effect.Effect<Ask, ErisError> =>
    Effect.flatMap(Ref.get(state), (s) => {
      const hit = s.items.find((x) => x.ask.id === id);
      return hit === undefined ? Effect.fail(askNotFound(id)) : Effect.succeed(hit.ask);
    });

  const replace = (next: Ask): Effect.Effect<Ask> =>
    Effect.as(
      Ref.update(state, (s) => ({ ...s, items: s.items.map((x) => (x.ask.id === next.id ? { ...x, ask: next } : x)) })),
      next,
    );

  /** Moves an open ask to `to` (with `answer` when answered); a non-open one is `ask-closed`. */
  const close = (id: string, to: Exclude<AskState, "open">, answer?: AskAnswer): Effect.Effect<Ask, ErisError> =>
    Effect.flatMap(find(id), (cur) =>
      cur.state !== "open" && !(cur.state === "held" && to === "withdrawn")
        ? Effect.fail(askClosed(id, cur.state))
        : to === "withdrawn" && cur.door === "one-way" && principal.kind !== "user"
          ? Effect.fail(askHumanRequired(id))
          : Effect.flatMap(decodeAsk({ ...cur, state: to, answer: answer ?? null }), replace),
    );

  const shape: AsksAdapterShape = {
    create: (req) =>
      Effect.andThen(tick, () =>
        Effect.flatMap(
          Effect.mapError(Schema.decodeUnknownEffect(AskCreate)(req), (e) => asksContractMismatch(`the asks API refused the create: ${e.message}`)),
          (valid) =>
            Effect.flatMap(Ref.get(state), (curState) => {
              const key = clusterKey({
                ...valid,
                question: normalizeQuestion(valid.question),
                recommend: valid.recommend ?? null,
                timeout_hours: valid.timeout_hours ?? null,
              });
              const head = curState.items.find(
                ({ ask }) =>
                  ask.state === "open" &&
                  clusterKey({ ...ask, question: normalizeQuestion(ask.question), timeout_hours: timeoutHoursOf(ask) }) === key &&
                  (ask.blocking || !valid.blocking) &&
                  (ask.door === "one-way" || valid.door === "two-way"),
              );
              if (head !== undefined) {
                return Effect.flatMap(decodeAsk({ ...head.ask, duplicates: (head.ask.duplicates ?? 0) + 1 }), replace);
              }
              if (valid.session !== undefined) {
                const open = curState.items.filter((x) => x.ask.state === "open" && x.session === valid.session?.key).map((x) => x.ask);
                if (open.length >= valid.session.budget) {
                  return Effect.fail(
                    askBudgetExceeded(
                      valid.session.budget,
                      open.slice(0, 20).map((a) => ({ id: a.id, issue: a.binds.issue, question: a.question.slice(0, 120) })),
                    ),
                  );
                }
              }
              return Effect.flatMap(
                Ref.modify(state, (s) => [s.seq + 1, { ...s, seq: s.seq + 1 }] as const),
                (n) => {
                  const createdAt = at(n);
                  const timeoutAt =
                    valid.timeout_hours === undefined ? null : new Date(Date.parse(createdAt) + valid.timeout_hours * HOUR_MS).toISOString();
                  return Effect.flatMap(
                    decodeAsk({
                      question: valid.question,
                      options: valid.options,
                      free_text: valid.free_text,
                      recommend: valid.recommend ?? null,
                      blocking: valid.blocking,
                      door: valid.door,
                      binds: valid.binds,
                      asker: [...valid.asker, principal],
                      context_links: valid.context_links,
                      ...(valid.sign_url !== undefined ? { sign_url: valid.sign_url } : {}),
                      schema: ASK_SCHEMA,
                      id: ulidOf(n),
                      state: "open",
                      answer: null,
                      created_at: createdAt,
                      timeout_at: timeoutAt,
                      duplicates: 0,
                    }),
                    (ask) =>
                      Effect.as(
                        Ref.update(state, (s) => ({ ...s, items: [...s.items, { ask, session: valid.session?.key ?? null }] })),
                        ask,
                      ),
                  );
                },
              );
            }),
        ),
      ),
    get: (id) => Effect.andThen(tick, () => find(id)),
    list: (q: AskQuery) =>
      Effect.andThen(tick, () =>
        Effect.map(Ref.get(state), (s) =>
          s.items
            .map((x) => x.ask)
            .filter(
              (a) =>
                (q.issue === undefined || a.binds.issue === q.issue) &&
                (q.state === undefined || a.state === q.state) &&
                (q.blocking === undefined || a.blocking === q.blocking),
            )
        ),
      ),
    // The fake keeps no Linear thread, so the note is not stored.
    withdraw: (id, _note) => Effect.andThen(tick, () => close(id, "withdrawn")),
    metrics: (since) =>
      Effect.andThen(tick, () =>
        Effect.flatMap(Ref.get(state), (s) => {
          const all = s.items.map((x) => x.ask).filter((a) => a.created_at >= since);
          const rows = all.slice(0, METRICS_SCAN_MAX);
          const byIssue = new Map<string, Ask[]>();
          for (const row of rows) {
            const list = byIssue.get(row.binds.issue) ?? [];
            list.push(row);
            byIssue.set(row.binds.issue, list);
          }
          const issues = [...byIssue.keys()].sort().map((issue) => ({ issue, ...countersOf(byIssue.get(issue) ?? []) }));
          return decodeMetrics({ since, truncated: all.length > METRICS_SCAN_MAX, issues, totals: countersOf(rows) });
        }),
      ),
  };

  return {
    layer: Layer.succeed(AsksAdapter, shape),
    answer: (id, answer) => close(id, "answered", answer),
    asks: () => Effect.runSync(Ref.get(state)).items.map((x) => x.ask),
  };
}
