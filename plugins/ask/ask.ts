/**
 * ask.ts — `eris ask`: the one verb an agent asks the
 * operator through. The question becomes an `ask@1` record in the asks service,
 * which delivers it (Slack) and records the answer. eris never answers an ask
 * and never reaches Slack.
 *
 *   eris ask "<q>" --issue <KEY> [...]   create; stdout: the id
 *   eris ask wait <id> [--timeout]        block until answered; stdout: the answer
 *   eris ask show <id>                    one ask, with its hold reason
 *   eris ask list [--open] [--issue]      one tab-separated row per ask
 *   eris ask withdraw <id> [--note <t>]   withdraw an open ask; stdout: the id
 *
 * Each subcommand is a `HeraCli.verb` over an `AsksAdapter` layer: the asks API
 * on the `eris login` credential in production, any layer a test injects. The
 * asker is the actor chain gate receipts carry (`resolveActor`).
 *
 * Exit status: 0 done (wait: answered); 2 `ask-usage`, nothing sent; 3 a
 * precondition (no login, not found, closed, unreachable, contract mismatch,
 * rate limited); 4 `ask-held` (wait: the operator held the ask); 124
 * `ask-wait-timeout`, the ask still open.
 */

import { homedir } from "node:os";
import { join } from "node:path";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import type * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { ErisError, HeraCli, fn } from "@sibylline-labs/hera/cli";
import { fromOutcome, heraCtx, info, loginLayer, nodeRunner, ok, parseDuration, readEnv, remoteSlug, renderFailureBlock, runErisVerb, sanitizeDisplay, warn, type RunResult, type Runner, type VerbContext } from "../../src/cli/gateway";
import * as Result from "effect/Result";
import {
  AskCreate,
  GH_REPO,
  AsksAdapter,
  askClosed,
  askHeld,
  gatewayAsks,
  loginBearer,
  toErisError,
  type Ask,
  type AskCounters,
  type AskerHop,
  type AsksError,
} from "./adapter";
import { activePosture, effectiveAsk, fail, invalidDoctrine, readDoctrineFile, succeed } from "eris/gates-contract";
import { groupArgs, readVerbArgs, usageLine } from "./verbs";
import type { AskDefaults, AskActor as ResolvedActor } from "./index";

export interface AskDeps {
  fetchImpl?: typeof fetch;
  /** Runs git. */
  runner?: Runner;
  cwd?: string;
  now?: () => Date;
  /** An `AsksAdapter` layer to run on instead of the asks API (tests). Skips the login read. */
  layer?: Layer.Layer<AsksAdapter>;
  /** `wait`'s poll interval in ms (default 5000). */
  pollMs?: number;
  /** A doctrine file to read instead of the org's pulled tree (tests). */
  doctrineFile?: string;
  /** Runs another `eris` verb (the bus auto-subscribe); tests inject. */
  eris?: (argv: readonly string[]) => Promise<RunResult>;
}

const cwdOf = (deps: AskDeps): string => deps.cwd ?? process.cwd();

const POLL_MS = 5000;
/** Consecutive transient read failures `wait` re-polls through before it gives up (exit 3). */
const MAX_MISSES = 12;
const TRANSIENT: ReadonlySet<string> = new Set(["asks-store-unreachable", "asks-rate-limited"]);

const USAGE = `Usage: eris ask <command>

Ask the operator a question. The question is stored as an ask@1 record by
the asks service, which delivers it (Slack) and records the answer; eris never
answers an ask itself. Signed in with 'eris login'.

Commands:
  "<question>" --issue <KEY> [--option <id>[=<label>]]... [--recommend <id>]
               [--blocking] [--door one-way|two-way] [--pr <N>]
               [--link <https-url>]... [--sign-url <https-url>] [--actor <who>]
                          Create the ask; print its id
  wait <id> [--timeout <n>s|<n>m|<n>h]
                          Block until answered; print the answer
  show <id>               Print one ask, with its answer or hold reason
  list [--open] [--issue <KEY>]
                          One tab-separated row per ask
  withdraw <id> [--note <text>]
                          Withdraw an open or held ask
  stats [--since <n>d|<n>h]
                          One tab-separated row per issue and a total row

Flags (create):
  --issue      The Linear issue the ask binds (required)
  --option     One answer choice: <id>, or <id>=<label> (the id the answer
               names: lowercase letters, digits, - or _; the label the operator
               reads). Repeat for each. None means a free-text answer; one
               alone is refused (an ask has none or at least two)
  --recommend  The option id you recommend; one of the --option ids
  --blocking   The ask blocks the gates, closes and merges bound to the issue
               (or --pr) until answered
  --door       one-way or two-way (default two-way). A one-way ask is never
               answered by a timeout
  --pr         The PR number the ask binds, beside the issue; the checkout's
               origin repo rides along so the ask reaches gh:pr:<repo>#<n>
  --link       An https:// link the operator can follow (the PR, a doc, a
               dashboard); repeat for each, at most 20 with the session link.
               The Slack card labels each by its path
  --sign-url   The Dash Mandate request to sign (<dash>/mandate/requests/<id>);
               the card shows a Sign in Dash button. The service refuses
               any other origin or path
  --actor      Who is asking (default: <session name> · <runtime> in a Claude
               or OpenCode session, else @<Name> from git config)

Flags (wait):
  --timeout    Stop waiting after <n>s, <n>m or <n>h (exit 124, the ask stays
               open). Without it, wait blocks until the ask is answered
               or withdrawn. A read that fails transiently is retried
               on the next poll, up to 12 in a row. A held ask exits 4,
               its reason (if any) on stdout

Flags (list):
  --open       Only open asks
  --issue      Only asks bound to this issue

Flags (withdraw):
  --note       Posted in the withdrawal reply on the ask's Linear issue (at most
               2000 characters), so an ask answered in chat still lands on the
               thread with the answer quoted

Flags (stats):
  --since      Count asks created in the last <n>d or <n>h, up to 90d (default 7d)

Exit status: 0 done (wait: answered, the option id or text on stdout); 2 the
arguments were refused, nothing sent; 3 not signed in, not found, withdrawn,
over the session budget, unreachable or refused by the asks API; 4 wait:
the ask is held; 124 wait --timeout elapsed.
See docs/ASK.md.
`;

const CREATE_HELP = `Usage: ${usageLine("ask")}\n\n${USAGE.slice(USAGE.indexOf("Flags (create):"), USAGE.indexOf("Flags (wait):"))}`;
const WAIT_HELP = `Usage: ${usageLine("ask wait")}\n\n${USAGE.slice(USAGE.indexOf("Flags (wait):"), USAGE.indexOf("Flags (list):"))}`;
const SHOW_HELP = `Usage: ${usageLine("ask show")}\n\nPrint one ask: state, question, options, answer or hold reason. --output json prints the ask@1 record.\n`;
const LIST_HELP = `Usage: ${usageLine("ask list")}\n\n${USAGE.slice(USAGE.indexOf("Flags (list):"), USAGE.indexOf("Flags (stats):"))}`;
const WITHDRAW_HELP = `Usage: ${usageLine("ask withdraw")}\n\nWithdraw an open or held ask. An answered or withdrawn ask is ask-closed (exit 3).\n\n${USAGE.slice(USAGE.indexOf("Flags (withdraw):"), USAGE.indexOf("Flags (stats):"))}`;
const STATS_HELP = `Usage: ${usageLine("ask stats")}\n\n${USAGE.slice(USAGE.indexOf("Flags (stats):"), USAGE.indexOf("Exit status:"))}`;

const nonBlank = (expected: string) => Schema.String.check(Schema.isPattern(/\S/, { expected }));

const DURATION = /^([1-9][0-9]*)(s|m|h)$/;
const SINCE_DURATION = /^([1-9][0-9]*)(h|d)$/;
const UNIT_MS = { s: 1000, m: 60_000, h: 3_600_000, d: 24 * 3_600_000 } as const;
const STATS_MAX_HOURS = 90 * 24;

/**
 * `--option <id>` or `--option <id>=<label>`: the id the answer names, and the
 * label the operator reads (the id when none is given). Validated by `AskCreate`.
 */
export function optionOf(raw: string): { readonly id: string; readonly label: string } {
  const eq = raw.indexOf("=");
  return eq === -1 ? { id: raw, label: raw } : { id: raw.slice(0, eq), label: raw.slice(eq + 1) };
}

/**
 * The asker chain, from the actor gate receipts resolve: the session
 * that launched this one when there is one, then this session or human. The
 * service appends the verified principal as the last hop.
 */
export function askerChain(r: ResolvedActor): AskerHop[] {
  const self: AskerHop = r.actorInfo !== undefined ? { kind: r.actorInfo.kind, name: r.actorInfo.name } : { kind: "human", name: r.actor };
  const parent = r.actorInfo?.launched_by;
  return parent !== undefined ? [{ kind: "session", name: parent }, self] : [self];
}

/** The session link, when the actor has one: the deep link the operator follows. */
export function contextLinks(r: ResolvedActor): string[] {
  const url = r.actorInfo?.url;
  return url !== undefined && url.startsWith("https://") ? [url] : [];
}

const WithdrawArgs = Schema.Struct({ id: nonBlank("<id>"), note: Schema.optionalKey(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(2000, { expected: "--note of at most 2000 characters" }))) });
const WaitArgs = Schema.Struct({
  id: nonBlank("<id>"),
  timeout: Schema.optionalKey(Schema.String.check(Schema.isPattern(DURATION, { expected: "--timeout as <n>s, <n>m or <n>h" }))),
});
const ListArgs = Schema.Struct({ open: Schema.Boolean, issue: Schema.optionalKey(Schema.String) });

/** `24h` or `7d` within 90 days → hours; anything else is null. */
export function parseSinceHours(raw: string): number | null {
  const m = SINCE_DURATION.exec(raw);
  if (m === null) return null;
  const hours = Number(m[1]) * (m[2] === "d" ? 24 : 1);
  return hours >= 1 && hours <= STATS_MAX_HOURS ? hours : null;
}

const StatsArgs = Schema.Struct({
  since: Schema.String.check(
    Schema.makeFilter((s) => parseSinceHours(s) !== null, {
      expected: "--since as <n>h or <n>d (at most 90d)",
    }),
  ),
});

/** Format a wait in ms as `<n>h`/`<n>m`/`<n>s`, or `-` when null. */
export function formatWaitMs(ms: number | null | undefined): string {
  if (ms === null || ms === undefined) return "-";
  if (ms >= UNIT_MS.h && ms % UNIT_MS.h === 0) return `${ms / UNIT_MS.h}h`;
  if (ms >= UNIT_MS.m && ms % UNIT_MS.m === 0) return `${ms / UNIT_MS.m}m`;
  return `${Math.round(ms / 1000)}s`;
}

/** One `stats` row: issue (or `total`), asked, +duplicates, open, answered, withdrawn, p50, p90, timeouts, held. */
export function statsRow(label: string, c: AskCounters): string {
  return [
    label,
    String(c.asked),
    `+${c.duplicates}`,
    String(c.open),
    String(c.answered),
    String(c.withdrawn),
    formatWaitMs(c.answer_ms?.p50),
    formatWaitMs(c.answer_ms?.p90),
    String(c.via.timeout),
    String(c.held ?? 0),
  ].join("\t");
}

/** The answer as stdout carries it: the option, else the free text. */
export function answerText(ask: Ask): string {
  return ask.answer?.option ?? ask.answer?.text ?? "";
}

const tsv = (s: string) => s.replace(/[\t\r\n]+/g, " ");

/** One `list` row: id, state, blocking, door, issue[#pr], answer or -, question. */
export function listRow(a: Ask): string {
  const bind = a.binds.pr !== undefined ? `${a.binds.issue}#${a.binds.pr}` : a.binds.issue;
  const answer = a.state === "answered" ? answerText(a) : "-";
  return [a.id, a.state, a.blocking ? "blocking" : "-", a.door, bind, tsv(answer) || "-", tsv(a.question)].join("\t");
}

/** `show`'s text rendering: one `key<TAB>value` line per fact. */
export function showLines(a: Ask): string[] {
  const rows: Array<readonly [string, string | undefined]> = [
    ["id", a.id],
    ["state", a.state],
    ["blocking", a.blocking ? "yes" : "no"],
    ["door", a.door],
    ["issue", a.binds.pr !== undefined ? `${a.binds.issue}#${a.binds.pr}` : a.binds.issue],
    ["question", a.question],
    ...a.options.map((o) => ["option", `${o.id}=${o.label}`] as const),
    ["recommend", a.recommend ?? undefined],
    ["answer", a.answer === null ? undefined : answerText(a)],
    ["held_by", a.hold ? `${a.hold.by} via ${a.hold.via} at ${a.hold.at}` : undefined],
    ["hold_reason", a.hold?.reason],
    ...a.context_links.map((l) => ["link", l] as const),
  ];
  return rows.flatMap(([k, v]) => (v === undefined ? [] : [`${k}\t${sanitizeDisplay(tsv(v))}`]));
}

const edge = <A>(eff: Effect.Effect<A, AsksError>): Effect.Effect<A, ErisError> => Effect.mapError(eff, toErisError);

/** The asks API on the `eris login` credential, read when the verb's layer is built (after argument decode). */
function liveLayer(ctx: VerbContext, deps: AskDeps): Layer.Layer<AsksAdapter, ErisError> {
  if (deps.layer !== undefined) return deps.layer;
  return loginLayer(
    ctx.env,
    ctx.env.HOME ?? homedir(),
    (login) => gatewayAsks({ baseUrl: login.url, auth: loginBearer(login.token), fetch: deps.fetchImpl }),
    deps.cwd ?? process.cwd(),
    { surface: "tracker" },
  );
}

/**
 * The checkout's `origin` as the lowercase `owner/name` the service puts on a `gh:pr` subject, or
 * undefined when there is no origin, it is not a hosted `owner/name`, or it lies outside the grammar
 * (a create the service would refuse whole). The ask is still made, with its issue and team subjects.
 */
async function originRepo(deps: AskDeps, ctx: VerbContext): Promise<string | undefined> {
  const r = await (deps.runner ?? nodeRunner).run(["git", "remote", "get-url", "origin"], {
    timeoutMs: 30_000,
    cwd: cwdOf(deps),
    env: ctx.env,
  });
  const slug = r.kind === "ok" ? remoteSlug(r.stdout.toString("utf8"))?.toLowerCase() : undefined;
  return slug !== undefined && GH_REPO.test(slug) ? slug : undefined;
}

/** The active posture's policy from the doctrine that governs `issue`; undefined when none is pulled. */
const activePolicy = fn("AskCli.activePolicy")(function* (ctx: VerbContext, deps: AskDeps, defaults: AskDefaults, issue: string) {
  const file = deps.doctrineFile ?? (yield* fromOutcome(yield* Effect.promise(() => defaults.pulled(ctx, { cwd: cwdOf(deps), issue }))))?.doctrineFile;
  if (file === undefined) return undefined;
  const read = yield* fromOutcome(readDoctrineFile(file));
  if (read === null) return undefined;
  const invalid = invalidDoctrine(file, read);
  return activePosture(yield* fromOutcome(invalid === null ? succeed(read) : fail(invalid)))?.policy;
});

const SESSION_ENVS = ["ERIS_SESSION_ID", "OPENCODE_SESSION_ID", "CLAUDE_CODE_SESSION_ID"] as const;
const BUS_TIMEOUT_MS = 15_000;

/**
 * Wake the asking session on its ask: subscribe it to the issue's events when a bus daemon runs.
 * `bus status` is asked first because `bus subscribe` would start a daemon. No `--type`: that filter
 * covers the whole session and drops every other event it subscribes to. Never fails the create.
 */
async function autoSubscribe(ctx: VerbContext, deps: AskDeps, issue: string): Promise<void> {
  if (!SESSION_ENVS.some((name) => (readEnv(ctx.env, name) ?? "").trim() !== "")) return;
  const run = deps.eris ?? ((argv: readonly string[]) => runErisVerb(argv, { env: ctx.env, timeoutMs: BUS_TIMEOUT_MS, cwd: cwdOf(deps) }));
  const subscribe = ["bus", "subscribe", "--from-now", `linear:issue:${issue}`];
  const failed = async (argv: readonly string[]): Promise<string | null> => {
    const r = await run(argv);
    if (r.kind === "ok") return null;
    return /^slug: ([a-z0-9-]+)$/m.exec("stderr" in r ? r.stderr.toString() : "")?.[1] ?? r.kind;
  };
  const why = (await failed(["bus", "status"])) ?? (await failed(subscribe));
  if (why === null) return;
  const key = (readEnv(ctx.env, "OPENCODE_SESSION_ID") ?? "").trim() !== "" ? [...subscribe.slice(0, 3), '--session-key "$OPENCODE_SESSION_ID"', ...subscribe.slice(3)] : subscribe;
  warn(`this session will not wake on the ask (${why}): run 'eris bus run --detach', then 'eris ${key.join(" ")}'`, ctx.stderr);
}

async function runCreate(args: string[], ctx: VerbContext, deps: AskDeps, defaults: AskDefaults): Promise<number> {
  const a = readVerbArgs("ask", args, ctx, { help: CREATE_HELP });
  if (a === null) return 0;
  const f = a.flags;
  const [question = ""] = a.pos;
  const layer = liveLayer(ctx, deps);
  let createdOn: string | undefined;
  const actor = await defaults.resolveActor(ctx, { flag: f["--actor"], cwd: cwdOf(deps) });
  const verb = HeraCli.verb({
    name: "eris ask",
    slug: "ask-usage",
    args: AskCreate,
    layer,
    handler: (args, hctx) =>
      fn("AskCli.create")(function* () {
        const effAsk = effectiveAsk(yield* activePolicy(ctx, deps, defaults, args.binds.issue));
        const canTimeout = args.door === "two-way" && args.recommend !== undefined;
        if (effAsk.two_way_timeout_hours !== null && !canTimeout) {
          const why = args.door === "one-way" ? "one-way asks never time out" : "no --recommend to proceed with";
          info(`no timeout set (${why}; doctrine two_way_timeout is ${effAsk.two_way_timeout_hours}h)`, ctx.stderr);
        }
        const timeoutHours = effAsk.two_way_timeout_hours !== null && canTimeout ? effAsk.two_way_timeout_hours : undefined;
        const digest = effAsk.digest !== "off" ? effAsk.digest : undefined;
        const sessionKey = args.asker.at(-1)?.name ?? actor.actor;
        const asks = yield* AsksAdapter.current;
        const created = yield* edge(
          asks.create({
            ...args,
            ...(timeoutHours !== undefined ? { timeout_hours: timeoutHours } : {}),
            ...(digest !== undefined ? { digest } : {}),
            session: { key: sessionKey, budget: effAsk.session_budget },
          }),
        );
        createdOn = created.binds.issue;
        hctx.stdout(`${created.id}\n`);
        if ((created.duplicates ?? 0) > 0) {
          ok(`joined open ask ${created.id} on ${created.binds.issue} (+${created.duplicates})`, ctx.stderr);
        } else {
          ok(`asked on ${args.binds.issue} (${args.blocking ? "blocking" : "non-blocking"}, ${created.door}): ${created.id}`, ctx.stderr);
        }
      })(),
  });
  const options = (f["--option"] ?? []).map(optionOf);
  const rawPr = f["--pr"];
  const repo = rawPr === undefined ? undefined : await originRepo(deps, ctx);
  const code = await verb.run(
    {
      question,
      options,
      free_text: options.length === 0,
      ...(f["--recommend"] !== undefined ? { recommend: f["--recommend"] } : {}),
      blocking: f["--blocking"] === true,
      door: f["--door"] ?? "two-way",
      binds: {
        issue: f["--issue"] ?? "",
        ...(rawPr !== undefined ? { pr: /^[1-9][0-9]*$/.test(rawPr) ? Number(rawPr) : rawPr } : {}),
        ...(repo !== undefined ? { repo } : {}),
      },
      asker: askerChain(actor),
      context_links: [...contextLinks(actor), ...(f["--link"] ?? [])],
      ...(f["--sign-url"] !== undefined ? { sign_url: f["--sign-url"] } : {}),
    },
    heraCtx(ctx, deps.cwd),
  );
  if (createdOn !== undefined) await autoSubscribe(ctx, deps, createdOn);
  return code;
}

async function runWait(args: string[], ctx: VerbContext, deps: AskDeps): Promise<number> {
  const a = readVerbArgs("ask wait", args, ctx, { help: WAIT_HELP });
  if (a === null) return 0;
  const [id = ""] = a.pos;
  const layer = liveLayer(ctx, deps);
  const pollMs = deps.pollMs ?? POLL_MS;
  const now = deps.now ?? (() => new Date());
  // Exit 4 is outside `ErisError`'s codes, so the handler hands the held ask out and the block is written here.
  let held: Ask | undefined;
  const verb = HeraCli.verb({
    name: "eris ask wait",
    slug: "ask-usage",
    args: WaitArgs,
    layer,
    handler: (args, hctx) =>
      fn("AskCli.wait")(function* () {
        const timeoutMs = args.timeout === undefined ? null : parseDuration(args.timeout);
        const asks = yield* AsksAdapter.current;
        const deadline = timeoutMs === null ? null : now().getTime() + timeoutMs;
        let misses = 0;
        for (;;) {
          const read = yield* Effect.result(edge(asks.get(args.id)));
          if (Result.isFailure(read)) {
            // A blip is not a closed ask: re-poll through an unreachable or rate-limited store.
            if (!TRANSIENT.has(read.failure.slug) || ++misses > MAX_MISSES) return yield* read.failure;
            yield* Effect.sleep(Duration.millis(pollMs));
            continue;
          }
          misses = 0;
          const cur = read.success;
          if (cur.state === "answered") {
            hctx.stdout(`${answerText(cur)}\n`);
            const label = cur.options.find((o) => o.id === cur.answer?.option)?.label;
            ok(`ask ${cur.id} answered${label !== undefined ? ` "${label}"` : ""} by ${cur.answer?.by ?? "?"} via ${cur.answer?.via ?? "?"}`, ctx.stderr);
            return;
          }
          if (cur.state === "held") {
            held = cur;
            if (cur.hold?.reason !== undefined) hctx.stdout(`${cur.hold.reason}\n`);
            return;
          }
          if (cur.state !== "open") return yield* askClosed(cur.id, cur.state);
          if (deadline !== null && now().getTime() >= deadline) {
            return yield* ErisError.timeout("ask-wait-timeout", {
              what: `ask ${cur.id} is still open after ${args.timeout}`,
              fix: `Wait again: eris ask wait ${cur.id}; or withdraw it: eris ask withdraw ${cur.id}`,
              docs: "docs/ERRORS.md#ask-wait-timeout",
            });
          }
          yield* Effect.sleep(Duration.millis(pollMs));
        }
      })(),
  });
  const code = await verb.run({ id, ...(a.flags["--timeout"] !== undefined ? { timeout: a.flags["--timeout"] } : {}) }, heraCtx(ctx, deps.cwd));
  if (held === undefined) return code;
  const block = askHeld(held.id, held.hold ?? null);
  ctx.stderr.write(renderFailureBlock({ ...block, what: sanitizeDisplay(block.what) }, ctx.erisDir));
  return 4;
}

async function runShow(args: string[], ctx: VerbContext, deps: AskDeps): Promise<number> {
  const a = readVerbArgs("ask show", args, ctx, { help: SHOW_HELP });
  if (a === null) return 0;
  const [id = ""] = a.pos;
  const layer = liveLayer(ctx, deps);
  const verb = HeraCli.verb({
    name: "eris ask show",
    slug: "ask-usage",
    args: Schema.Struct({ id: nonBlank("<id>") }),
    layer,
    handler: (args, hctx) =>
      fn("AskCli.show")(function* () {
        const asks = yield* AsksAdapter.current;
        const ask = yield* edge(asks.get(args.id));
        if (hctx.isJson) {
          hctx.stdout(`${JSON.stringify(ask)}\n`);
          return;
        }
        for (const line of showLines(ask)) hctx.stdout(`${line}\n`);
      })(),
  });
  return verb.run({ id }, heraCtx(ctx, deps.cwd));
}

async function runList(args: string[], ctx: VerbContext, deps: AskDeps): Promise<number> {
  const a = readVerbArgs("ask list", args, ctx, { help: LIST_HELP });
  if (a === null) return 0;
  const layer = liveLayer(ctx, deps);
  const verb = HeraCli.verb({
    name: "eris ask list",
    slug: "ask-usage",
    args: ListArgs,
    layer,
    handler: (args, hctx) =>
      fn("AskCli.list")(function* () {
        const asks = yield* AsksAdapter.current;
        const rows = yield* edge(asks.list({ ...(args.open ? { state: "open" as const } : {}), ...(args.issue !== undefined ? { issue: args.issue } : {}) }));
        for (const row of rows) hctx.stdout(`${listRow(row)}\n`);
      })(),
  });
  return verb.run({ open: a.flags["--open"] === true, ...(a.flags["--issue"] !== undefined ? { issue: a.flags["--issue"] } : {}) }, heraCtx(ctx, deps.cwd));
}

async function runWithdraw(args: string[], ctx: VerbContext, deps: AskDeps): Promise<number> {
  const a = readVerbArgs("ask withdraw", args, ctx, { help: WITHDRAW_HELP });
  if (a === null) return 0;
  const [id = ""] = a.pos;
  const layer = liveLayer(ctx, deps);
  const verb = HeraCli.verb({
    name: "eris ask withdraw",
    slug: "ask-usage",
    args: WithdrawArgs,
    layer,
    handler: (args, hctx) =>
      fn("AskCli.withdraw")(function* () {
        const asks = yield* AsksAdapter.current;
        const done = yield* edge(asks.withdraw(args.id, args.note));
        hctx.stdout(`${done.id}\n`);
        ok(`withdrew ask ${done.id} on ${done.binds.issue}`, ctx.stderr);
      })(),
  });
  return verb.run({ id, ...(a.flags["--note"] !== undefined ? { note: a.flags["--note"] } : {}) }, heraCtx(ctx, deps.cwd));
}

async function runStats(args: string[], ctx: VerbContext, deps: AskDeps): Promise<number> {
  const a = readVerbArgs("ask stats", args, ctx, { help: STATS_HELP });
  if (a === null) return 0;
  const layer = liveLayer(ctx, deps);
  const now = deps.now ?? (() => new Date());
  const verb = HeraCli.verb({
    name: "eris ask stats",
    slug: "ask-usage",
    args: StatsArgs,
    layer,
    handler: (args, hctx) =>
      fn("AskCli.stats")(function* () {
        const hours = parseSinceHours(args.since) ?? 7 * 24;
        const sinceIso = new Date(now().getTime() - hours * UNIT_MS.h).toISOString();
        const asks = yield* AsksAdapter.current;
        const m = yield* edge(asks.metrics(sinceIso));
        if (hctx.isJson) {
          hctx.stdout(`${JSON.stringify(m)}\n`);
          return;
        }
        for (const row of m.issues) hctx.stdout(`${statsRow(row.issue, row)}\n`);
        hctx.stdout(`${statsRow("total", m.totals)}\n`);
      })(),
  });
  return verb.run({ since: a.flags["--since"] ?? "7d" }, heraCtx(ctx, deps.cwd));
}

/** `eris ask`, with what the build supplies; `deps` is what a test substitutes. */
export async function runAsk(args: string[], ctx: VerbContext, defaults: AskDefaults, deps: AskDeps = {}): Promise<number> {
  const g = groupArgs("ask", args);
  switch (g.kind) {
    case "sub":
      return (g.sub === "wait" ? runWait : g.sub === "show" ? runShow : g.sub === "list" ? runList : g.sub === "stats" ? runStats : runWithdraw)(g.rest, ctx, deps);
    case "bare":
      // `eris ask ""` is a blank question (refused at decode), not the usage page.
      if (args.length > 0) return runCreate(args, ctx, deps, defaults);
      ctx.stdout.write(USAGE);
      return 0;
    case "help":
      ctx.stdout.write(USAGE);
      return 0;
    case "unknown":
      return runCreate(args, ctx, deps, defaults);
  }
}
