/**
 * The asks API's contract suite: the same cases run
 * against `FakeAsks` (makeFakeAsks) and the live layer (`gatewayAsks`) over a
 * loopback asks API (tests/helpers/asks-gateway.ts, written from the asks
 * service's behaviour, not the client), so `eris ask` tested on
 * the fake tests what the service does.
 */

import { afterEach, describe, expect, it } from "bun:test";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import type * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { RateLimitedError } from "@sibylline-labs/hera/cli";
import { HeraTest } from "@sibylline-labs/hera/testing";
import {
  Ask,
  AskCreate,
  AsksAdapter,
  gatewayAsks,
  loginBearer,
  toErisError,
  type AskAnswer,
  type AsksAdapterShape,
  type AsksError,
} from "../plugins/ask/adapter";
import { ASKS_DASH_ORIGIN, answerAsk, asksGatewayAnswer, asksGatewayState, wireAsk, type WireAsk } from "./helpers/asks-gateway";
import { makeFakeAsks } from "./helpers/fake-asks";
import { startRegistry, type Registry } from "./helpers/loopback";

interface Harness {
  readonly layer: Layer.Layer<AsksAdapter>;
  readonly answer: (id: string, a: AskAnswer) => void;
}

interface Setup {
  readonly rateLimited?: boolean;
  readonly seed?: WireAsk[];
  /** The verified principal the store appends (default a user). */
  readonly principal?: { kind: string; name: string };
}

const registries: Registry[] = [];
afterEach(async () => {
  for (const r of registries.splice(0)) await r.close();
});

const fake = async (s: Setup): Promise<Harness> => {
  const f = makeFakeAsks({
    ...(s.rateLimited === true ? { rateLimitAfter: 0 } : {}),
    ...(s.principal !== undefined ? { principal: s.principal } : {}),
    seed: (s.seed ?? []).map((w) => Schema.decodeUnknownSync(Ask)(w)),
  });
  return {
    layer: f.layer,
    answer: (id, a) => void Effect.runSync(f.answer(id, a)),
  };
};

const live = async (s: Setup): Promise<Harness> => {
  const state = asksGatewayState("tok_live", s.seed ?? []);
  state.rateLimited = s.rateLimited === true;
  if (s.principal !== undefined) state.principal = s.principal;
  const reg = await startRegistry(asksGatewayAnswer(state));
  registries.push(reg);
  return {
    layer: gatewayAsks({ baseUrl: reg.url, auth: loginBearer("tok_live") }),
    answer: (id, a) => answerAsk(state, id, a),
  };
};

const run = <A>(layer: Layer.Layer<AsksAdapter>, f: (a: AsksAdapterShape) => Effect.Effect<A, AsksError>) =>
  HeraTest.runTestExit(Effect.flatMap(AsksAdapter.current, f), layer);

function failure<A>(exit: Exit.Exit<A, AsksError>): AsksError {
  expect(Exit.isFailure(exit)).toBe(true);
  const err = Exit.isFailure(exit) ? Cause.findErrorOption(exit.cause) : Option.none();
  expect(Option.isSome(err)).toBe(true);
  return (err as Option.Some<AsksError>).value;
}

function value<A>(exit: Exit.Exit<A, AsksError>): A {
  if (Exit.isFailure(exit)) throw new Error(`expected success, got ${String(exit.cause)}`);
  return exit.value;
}

const slugOf = (e: AsksError): string => toErisError(e).slug;

const CREATE = Schema.decodeSync(AskCreate)({
  question: "Re-sync the role on every sign-in?",
  options: [
    { id: "yes", label: "Yes, re-sync" },
    { id: "no", label: "No, keep it independent" },
  ],
  free_text: false,
  recommend: "yes",
  blocking: true,
  door: "one-way",
  binds: { issue: "ABC-1", pr: 12 },
  asker: [{ kind: "session", name: "abc-1-loop" }],
  context_links: ["https://claude.ai/code/session_01X"],
});

const { recommend: _recommend, ...noRecommend } = CREATE;
const FREE_TEXT = Schema.decodeSync(AskCreate)({
  ...noRecommend,
  question: "Which role, in your words?",
  options: [],
  free_text: true,
  door: "two-way",
});

const signUrl = (last: string): string => `${ASKS_DASH_ORIGIN}/mandate/requests/${last.padStart(26, "0")}`;

/** `CREATE` with every decision-identity field set. */
const DECISION = {
  ...CREATE,
  door: "two-way",
  timeout_hours: 8,
  sign_url: signUrl("1"),
  binds: { issue: "ABC-1", pr: 12, repo: "acme/app", head_sha: "aaaaaaa" },
} as unknown as AskCreate;

/** `DECISION` with `over` applied; an `undefined` value drops the key, as a caller who never set it. */
const decision = (over: object): AskCreate =>
  Object.fromEntries(Object.entries({ ...DECISION, ...over }).filter(([, v]) => v !== undefined)) as unknown as AskCreate;

const UNKNOWN_ULID = "01ZZZZZZZZZZZZZZZZZZZZZZZZ";

/** A one-way record already carrying a timeout answer: what ask@1 must refuse. */
const ONE_WAY_TIMEOUT: WireAsk = {
  schema: "ask@1",
  id: "01AAAAAAAAAAAAAAAAAAAAAAAA",
  question: "q",
  options: [
    { id: "a", label: "A" },
    { id: "b", label: "B" },
  ],
  free_text: false,
  recommend: "a",
  blocking: true,
  door: "one-way",
  binds: { issue: "ABC-9" },
  asker: [{ kind: "user", name: "ana" }],
  context_links: [],
  state: "answered",
  created_at: "2026-01-01T00:00:00.000Z",
  answer: { option: "a", by: "doctrine", at: "2026-01-02T00:00:00.000Z", via: "timeout" },
};

for (const [name, make] of [
  ["FakeAsks", fake],
  ["gatewayAsks (loopback)", live],
] as const) {
  describe(`AsksAdapter contract: ${name}`, () => {
    // admits: create/get/list wire round-trip differs between fake and live; wire behaviour, no checker sees it
    it("create returns an open record with an id, then get and list read it back", async () => {
      const h = await make({});
      const created = value(await run(h.layer, (a) => a.create(CREATE)));
      expect(created.state).toBe("open");
      expect(created.id).not.toBe("");
      expect(created.door).toBe("one-way");
      expect(created.schema).toBe("ask@1");
      expect(created.recommend).toBe("yes");
      expect(created.answer).toBeNull();
      expect(created.asker[0]).toEqual({ kind: "session", name: "abc-1-loop" });
      expect(created.asker.length).toBe(2);
      const got = value(await run(h.layer, (a) => a.get(created.id)));
      expect(got.id).toBe(created.id);
      const listed = value(await run(h.layer, (a) => a.list({ issue: "ABC-1", state: "open", blocking: true })));
      expect(listed.map((x) => x.id)).toEqual([created.id]);
      expect(value(await run(h.layer, (a) => a.list({ issue: "ABC-2" })))).toEqual([]);
    });

    // admits: the free-text arm (options []) refused by the options filter or the server; a runtime decode
    it("free text: no options is a valid create", async () => {
      const h = await make({});
      const created = value(await run(h.layer, (a) => a.create(FREE_TEXT)));
      expect([created.options, created.free_text, created.recommend]).toEqual([[], true, null]);
    });

    // admits: a one-option ask reaching the service; a cross-field rule the client and server both hold at runtime
    it("a single option is refused (options are empty or at least two)", async () => {
      const h = await make({});
      const one = { ...CREATE, options: [{ id: "only", label: "Only" }], recommend: "only" } as unknown as typeof CREATE;
      expect(slugOf(failure(await run(h.layer, (a) => a.create(one))))).toBe("asks-contract-mismatch");
    });

    // admits: the answered state or answer body lost between store and client; wire behaviour
    it("an answer by the store is read back as answered with its answer", async () => {
      const h = await make({});
      const created = value(await run(h.layer, (a) => a.create(CREATE)));
      h.answer(created.id, { option: "no", by: "@ana", at: "2026-11-02T18:00:00.000Z", via: "slack" });
      const got = value(await run(h.layer, (a) => a.get(created.id)));
      expect(got.state).toBe("answered");
      expect(got.answer).toEqual({ option: "no", by: "@ana", at: "2026-11-02T18:00:00.000Z", via: "slack" });
    });

    // admits: a repeated withdraw reading as success (exit 0) to a loop; status mapping, runtime only
    it("withdraw moves an open ask to withdrawn; a second withdraw is ask-closed", async () => {
      const h = await make({});
      const created = value(await run(h.layer, (a) => a.create(CREATE)));
      expect(value(await run(h.layer, (a) => a.withdraw(created.id))).state).toBe("withdrawn");
      expect(slugOf(failure(await run(h.layer, (a) => a.withdraw(created.id))))).toBe("ask-closed");
    });

    // admits: a withdraw overwriting an answer; server state transition, runtime only
    it("withdraw of an answered ask is ask-closed (the answer stands)", async () => {
      const h = await make({});
      const created = value(await run(h.layer, (a) => a.create(CREATE)));
      h.answer(created.id, { option: "yes", by: "@ana", at: "2026-11-02T18:00:00.000Z", via: "slack" });
      expect(slugOf(failure(await run(h.layer, (a) => a.withdraw(created.id))))).toBe("ask-closed");
      expect(value(await run(h.layer, (a) => a.get(created.id))).state).toBe("answered");
    });

    // admits: a 404 mapped to the wrong slug; status mapping, runtime only
    it("get of an unknown id is ask-not-found", async () => {
      const h = await make({});
      expect(slugOf(failure(await run(h.layer, (a) => a.get(UNKNOWN_ULID))))).toBe("ask-not-found");
    });

    // admits: a one-way ask withdrawn by a service, or the refusal flattened into forbidden; runtime authority
    it("a one-way ask withdrawn by a non-user principal is ask-human-required; a two-way one withdraws", async () => {
      const h = await make({ principal: { kind: "service", name: "ci" } });
      const oneWay = value(await run(h.layer, (a) => a.create(CREATE)));
      expect(slugOf(failure(await run(h.layer, (a) => a.withdraw(oneWay.id))))).toBe("ask-human-required");
      expect(value(await run(h.layer, (a) => a.get(oneWay.id))).state).toBe("open");
      const twoWay = value(await run(h.layer, (a) => a.create(FREE_TEXT)));
      expect(value(await run(h.layer, (a) => a.withdraw(twoWay.id))).state).toBe("withdrawn");
    });

    // admits: a rate limit retried or flattened before the edge; runtime error typing
    it("a 429 stays a typed RateLimitedError until the edge", async () => {
      const h = await make({ rateLimited: true });
      const err = failure(await run(h.layer, (a) => a.list({})));
      expect(RateLimitedError.is(err)).toBe(true);
      expect(slugOf(err)).toBe("asks-rate-limited");
    });

    // admits: timeout_hours accepted on a one-way ask or without recommend, or out of 4..720h bounds
    it("timeout_hours stamps timeout_at on a two-way ask with recommend; refused on one-way, without recommend, or out of bounds", async () => {
      const h = await make({});
      const twoWay = value(
        await run(h.layer, (a) => a.create({ ...CREATE, door: "two-way", timeout_hours: 24 } as unknown as AskCreate)),
      ) as Record<string, unknown>;
      expect(typeof twoWay.timeout_at).toBe("string");
      expect(Date.parse(String(twoWay.timeout_at)) - Date.parse(String(twoWay.created_at))).toBe(24 * 3_600_000);
      expect(twoWay.duplicates).toBe(0);
      for (const bad of [
        { ...CREATE, door: "one-way", timeout_hours: 24 },
        { ...FREE_TEXT, timeout_hours: 24 },
        { ...CREATE, door: "two-way", timeout_hours: 3 },
        { ...CREATE, door: "two-way", timeout_hours: 721 },
      ]) {
        expect(slugOf(failure(await run(h.layer, (a) => a.create(bad as unknown as AskCreate))))).toBe("asks-contract-mismatch");
      }
    });

    // admits: integration: digest stored on ask@1, splitting de-dup clusters, or accepting an invalid cadence
    it("digest is delivery-only (accepted for off/hourly/daily, omitted from record, excluded from de-dup) and rejects invalid values", async () => {
      const h = await make({});
      const hourly = value(
        await run(h.layer, (a) => a.create({ ...FREE_TEXT, blocking: false, question: "Digest me?", digest: "hourly" } as unknown as AskCreate)),
      ) as Record<string, unknown>;
      expect("digest" in hourly).toBe(false);
      const daily = value(
        await run(h.layer, (a) => a.create({ ...FREE_TEXT, blocking: false, question: "Digest me?", digest: "daily" } as unknown as AskCreate)),
      ) as Record<string, unknown>;
      expect([daily.id, daily.duplicates]).toEqual([hourly.id, 1]);
      const off = value(
        await run(h.layer, (a) => a.create({ ...FREE_TEXT, blocking: false, question: "Digest me?", digest: "off" } as unknown as AskCreate)),
      ) as Record<string, unknown>;
      expect([off.id, off.duplicates]).toEqual([hourly.id, 2]);
      expect(
        slugOf(failure(await run(h.layer, (a) => a.create({ ...FREE_TEXT, blocking: false, digest: "weekly" } as unknown as AskCreate)))),
      ).toBe("asks-contract-mismatch");
    });

    // admits: integration: a repeat stored as a second ask or spending session budget, a repeat joined past a full budget, or a stronger repeat folded into a weaker ask
    it("a repeat joins the open ask (+N) without spending budget unless stronger, and is refused once the session is at budget", async () => {
      const h = await make({});
      const session = { key: "sess-1", budget: 2 };
      const repeat = { ...FREE_TEXT, question: "  ship the migration   NOW?!. ", blocking: false, session } as unknown as AskCreate;
      const first = value(
        await run(h.layer, (a) =>
          a.create({ ...FREE_TEXT, question: "Ship the migration now?", blocking: false, session } as unknown as AskCreate),
        ),
      );
      const joined = value(await run(h.layer, (a) => a.create(repeat))) as Record<string, unknown>;
      expect([joined.id, joined.duplicates]).toEqual([first.id, 1]);
      // the join left the second slot free
      value(await run(h.layer, (a) => a.create({ ...FREE_TEXT, question: "Another question?", session } as unknown as AskCreate)));
      expect(String(toErisError(failure(await run(h.layer, (a) => a.create(repeat)))).slug)).toBe("ask-budget-exceeded");
      expect((value(await run(h.layer, (a) => a.get(first.id))) as Record<string, unknown>).duplicates).toBe(1);
      const stronger = value(
        await run(h.layer, (a) =>
          a.create({ ...FREE_TEXT, question: "Ship the migration now?", blocking: true } as unknown as AskCreate),
        ),
      ) as Record<string, unknown>;
      expect(stronger.id).not.toBe(first.id);
      expect(stronger.duplicates).toBe(0);
    });

    // admits: integration: a double folding a different decision into an open ask, so a client test passes on behaviour the service lacks
    it("the same issue and question with a different decision identity is a distinct ask", async () => {
      const h = await make({});
      const variants: ReadonlyArray<readonly [string, object]> = [
        ["issue", { binds: { ...DECISION.binds, issue: "ABC-2" } }],
        ["pr", { binds: { ...DECISION.binds, pr: 13 } }],
        ["no pr", { binds: { issue: "ABC-1" } }],
        ["repo", { binds: { ...DECISION.binds, repo: "acme/other" } }],
        ["head_sha", { binds: { ...DECISION.binds, head_sha: "bbbbbbb" } }],
        ["option id", { options: [{ id: "yes", label: "Yes, re-sync" }, { id: "later", label: "No, keep it independent" }] }],
        ["option label", { options: [{ id: "yes", label: "Yes, now" }, { id: "no", label: "No, keep it independent" }] }],
        ["free text", { options: [], free_text: true, recommend: undefined, timeout_hours: undefined }],
        ["recommend", { recommend: "no" }],
        ["timeout_hours", { timeout_hours: 24 }],
        ["no timeout_hours", { timeout_hours: undefined }],
        ["sign_url", { sign_url: signUrl("2") }],
        ["no sign_url", { sign_url: undefined }],
      ];
      const ids = new Set([value(await run(h.layer, (a) => a.create(DECISION))).id]);
      for (const [label, over] of variants) {
        const made = value(await run(h.layer, (a) => a.create(decision(over))));
        expect([label, made.duplicates, ids.has(made.id)]).toEqual([label, 0, false]);
        ids.add(made.id);
      }
    });

    // admits: integration: an over-narrow key (option order, asker, links, the wall-clock timeout_at) silently disabling de-dup in a double
    it("the same decision identity joins across option order, asker, context links and a weaker blocking or door", async () => {
      const h = await make({});
      const head = value(await run(h.layer, (a) => a.create(DECISION)));
      const repeat = value(
        await run(h.layer, (a) =>
          a.create(
            decision({
              options: [...DECISION.options].reverse(),
              asker: [{ kind: "session", name: "another-loop" }],
              context_links: ["https://claude.ai/code/session_02Y"],
              blocking: false,
            }),
          ),
        ),
      );
      expect([repeat.id, repeat.duplicates]).toEqual([head.id, 1]);
      const oneWay = value(await run(h.layer, (a) => a.create(decision({ question: "Deploy?", door: "one-way", timeout_hours: undefined }))));
      const twoWay = value(await run(h.layer, (a) => a.create(decision({ question: "Deploy?", timeout_hours: undefined }))));
      expect([twoWay.id, twoWay.duplicates]).toEqual([oneWay.id, 1]);
    });

    // admits: integration: a double folding a repeat into a weaker or already closed ask, so a one-way door or a fresh question is lost
    it("a one-way repeat of a two-way ask, and a repeat of an answered ask, are distinct asks", async () => {
      const h = await make({});
      const ask = decision({ timeout_hours: undefined });
      const twoWay = value(await run(h.layer, (a) => a.create(ask)));
      const oneWay = value(await run(h.layer, (a) => a.create({ ...ask, door: "one-way" })));
      expect([oneWay.id === twoWay.id, oneWay.duplicates]).toEqual([false, 0]);
      h.answer(twoWay.id, { option: "yes", by: "@ana", at: "2026-11-02T18:00:00.000Z", via: "slack" });
      h.answer(oneWay.id, { option: "yes", by: "@ana", at: "2026-11-02T18:00:00.000Z", via: "slack" });
      const again = value(await run(h.layer, (a) => a.create(ask)));
      expect([[twoWay.id, oneWay.id].includes(again.id), again.state]).toEqual([false, "open"]);
    });

    // admits: an over-budget session still creating asks, or 409 ask_budget_exceeded not mapped to ask-budget-exceeded with open list
    it("a session over its open-ask budget fails with ask-budget-exceeded listing the open asks; answering frees a slot", async () => {
      const h = await make({});
      const session = { key: "sess-budget", budget: 2 };
      const a1 = value(await run(h.layer, (a) => a.create({ ...FREE_TEXT, question: "First question?", session } as unknown as AskCreate)));
      const a2 = value(await run(h.layer, (a) => a.create({ ...FREE_TEXT, question: "Second question?", session } as unknown as AskCreate)));
      const err = toErisError(
        failure(await run(h.layer, (a) => a.create({ ...FREE_TEXT, question: "Third question?", session } as unknown as AskCreate))),
      );
      expect(String(err.slug)).toBe("ask-budget-exceeded");
      expect(err.message).toContain(`${a1.id} ABC-1 First question?`);
      expect(err.message).toContain(`${a2.id} ABC-1 Second question?`);
      h.answer(a1.id, { text: "ok", by: "@ana", at: "2026-01-01T01:00:00.000Z", via: "slack" });
      const a3 = value(await run(h.layer, (a) => a.create({ ...FREE_TEXT, question: "Third question?", session } as unknown as AskCreate)));
      expect(a3.state).toBe("open");
    });

    // admits: GET /v1/asks/metrics wire decode or fake parity drifting on per-issue counters and answer_ms percentiles
    it("metrics(since) decodes per-issue and total counts, duplicates, via channels and answer_ms percentiles", async () => {
      const h = await make({});
      const a1 = value(await run(h.layer, (a) => a.create({ ...CREATE, door: "two-way", question: "Q1?" })));
      await run(h.layer, (a) => a.create({ ...CREATE, door: "two-way", question: "  q1?! " }));
      const a2 = value(await run(h.layer, (a) => a.create({ ...CREATE, door: "two-way", question: "Q2?" })));
      const a3 = value(
        await run(h.layer, (a) => a.create(Schema.decodeSync(AskCreate)({ ...FREE_TEXT, binds: { issue: "ABC-2" }, question: "Q3?" }))),
      );
      h.answer(a1.id, { option: "yes", by: "@ana", at: new Date(Date.parse(a1.created_at) + 3_600_000).toISOString(), via: "slack" });
      h.answer(a2.id, { option: "yes", by: "asks", at: new Date(Date.parse(a2.created_at) + 7_200_000).toISOString(), via: "timeout" });
      await run(h.layer, (a) => a.withdraw(a3.id));
      const m = value(await run(h.layer, (a) => a.metrics("2026-01-01T00:00:00.000Z")));
      expect(m as unknown).toEqual({
        since: "2026-01-01T00:00:00.000Z",
        truncated: false,
        issues: [
          {
            issue: "ABC-1",
            asked: 2,
            duplicates: 1,
            open: 0,
            answered: 2,
            withdrawn: 0,
            held: 0,
            via: { slack: 1, cli: 0, dash: 0, timeout: 1 },
            answer_ms: { p50: 3_600_000, p90: 7_200_000, max: 7_200_000 },
          },
          {
            issue: "ABC-2",
            asked: 1,
            duplicates: 0,
            open: 0,
            answered: 0,
            withdrawn: 1,
            held: 0,
            via: { slack: 0, cli: 0, dash: 0, timeout: 0 },
            answer_ms: null,
          },
        ],
        totals: {
          asked: 3,
          duplicates: 1,
          open: 0,
          answered: 2,
          withdrawn: 1,
          held: 0,
          via: { slack: 1, cli: 0, dash: 0, timeout: 1 },
          answer_ms: { p50: 3_600_000, p90: 7_200_000, max: 7_200_000 },
        },
      });
    });
  });
}

describe("ask@1 type funnel ()", () => {
  // admits: a one-way ask auto-answered by timeout; the schema funnel itself, pinned against loosening
  it("a one-way ask answered via timeout does not decode", () => {
    expect(Exit.isFailure(Schema.decodeUnknownExit(Ask)(ONE_WAY_TIMEOUT))).toBe(true);
  });

  // admits: control for the funnel: the two-way arm still admits timeout
  it("the same answer on a two-way ask decodes (control)", () => {
    const decoded = Schema.decodeUnknownSync(Ask)({ ...ONE_WAY_TIMEOUT, door: "two-way" });
    expect(decoded.answer?.via).toBe("timeout");
  });

  // admits: a server-sent one-way timeout record accepted by the client; decode at the wire
  it("the live layer reports a served one-way timeout record as asks-contract-mismatch", async () => {
    const h = await live({ seed: [ONE_WAY_TIMEOUT] });
    expect(slugOf(failure(await run(h.layer, (a) => a.get(ONE_WAY_TIMEOUT.id))))).toBe("asks-contract-mismatch");
  });

  // admits: an answered record with no answer (wait would print an empty line and exit 0); cross-field rule, runtime decode
  it("answered without an answer, or an answer on an open ask, does not decode", () => {
    expect(Exit.isFailure(Schema.decodeUnknownExit(Ask)({ ...ONE_WAY_TIMEOUT, door: "two-way", answer: null }))).toBe(true);
    expect(Exit.isFailure(Schema.decodeUnknownExit(Ask)({ ...ONE_WAY_TIMEOUT, door: "two-way", state: "open" }))).toBe(true);
  });

  // admits: an ambiguous answer decoding; cross-field filter, runtime decode
  it("an answer carrying both option and text does not decode", () => {
    const both = { ...ONE_WAY_TIMEOUT, door: "two-way", answer: { option: "a", text: "a", by: "@ana", at: "x", via: "slack" } };
    expect(Exit.isFailure(Schema.decodeUnknownExit(Ask)(both))).toBe(true);
  });
});

describe("gatewayAsks paging", () => {
  // admits: boundary-io: a listing that stops at page one silently hides asks from `eris ask list`.
  it("reads every page of a listing longer than one", async () => {
    const h = await live({ seed: Array.from({ length: 101 }, (_, i) => wireAsk({ id: `ask_${i}` })) });
    expect(value(await run(h.layer, (a) => a.list({}))).length).toBe(101);
  });

  // admits: boundary-io: a full page of long asks is past a 1 MiB reply cap, and then no ask can be listed.
  it("reads a page of long asks", async () => {
    const h = await live({ seed: Array.from({ length: 100 }, (_, i) => wireAsk({ id: `ask_${i}`, question: "漢".repeat(4_000) })) });
    expect(value(await run(h.layer, (a) => a.list({}))).length).toBe(100);
  });
});
