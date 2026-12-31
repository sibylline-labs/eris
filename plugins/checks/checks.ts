/**
 * checks.ts — `eris checks report` and `eris checks stats`, loaded only when `eris checks` dispatches.
 *
 *   eris checks report --tool <name> --verdict pass|fail [--slug <slug>=<n>]... [--duration-ms <n>]
 *   eris checks stats [--repo <owner/name>] [--days <n>] [--source all|local|ci] [--output json]
 *
 * Invariants:
 *  - `report` sends through the client eris's own checks use (`sendCheckRun`), so it exits 0 whether or
 *    not the run was recorded: a CI step never fails because metrics were down. Bad arguments exit 2.
 *  - `stats` fails closed: with no login, a refusal or a reply off the contract, stdout stays empty.
 *  - `stats` reads on the `eris login` bearer, never on `ERIS_CHECKS_TOKEN`, which may only upload.
 */

import { homedir } from "node:os";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { decodeResult, ErisError, fn, HeraCli } from "@sibylline-labs/hera/cli";
import {
  authorization,
  bindRows,
  CHECK_COUNT_MAX,
  CHECK_DAYS_MAX,
  CHECK_DURATION_MAX_MS,
  CheckRepo,
  type CheckRunDeps,
  CHECKS_SUMMARY_PATH,
  CheckSlug,
  ChecksSummary,
  CheckTool,
  CheckVerdict,
  CliExit,
  heraCtx,
  httpAnswer,
  jsonOf,
  loginBearer,
  loginCredential,
  loginRequired,
  renderFailureBlock,
  sendCheckRun,
  shownWord,
  type VerbContext,
} from "../../src/cli/gateway";
import plugin from "./index";

const { readVerbArgs, usageLine, groupArgs } = bindRows(plugin.rows);

const READ_TIMEOUT_MS = 30_000;
const REPLY_MAX_BYTES = 1024 * 1024;

export const CHECKS_USAGE = `Usage: eris checks <command>

Commands:
  report  Record the verdict of a check eris does not run itself, such as a CI script's
  stats   What ran, what failed, and what was caught and then fixed

eris's own checks report themselves. Set ERIS_QUIET_NOTICES=1 to silence the
warning a run prints when it could not be recorded.

Run 'eris checks <command> --help' for its flags.
`;

const REPORT_USAGE = `Usage: ${usageLine("checks report")}

Record one check's verdict. The repository, branch and commit are read from this
checkout. Only those, the verdict and the counts are sent: never a message, a
path or a diff.

  --tool <name>       the check's name: lower case, digits, - or . (lint-boundaries)
  --verdict pass|fail what it decided
  --slug <slug>=<n>   a kebab-case finding slug and its count; repeat for each
  --duration-ms <n>   how long the check took, in milliseconds (default 0)

The credential is ERIS_CHECKS_TOKEN (an upload-only token, with ERIS_YAKS_URL
naming its gateway), else ERIS_YAKS_TOKEN, else 'eris login'.

Exit status: 0 recorded, or not recorded with a WARN on stderr; 2 invalid arguments.
See docs/CHECKS.md.
`;

const STATS_USAGE = `Usage: ${usageLine("checks stats")}

What your org's checks did: runs by check and source, the slugs failing runs
carried most, and catches. A catch is a failing run followed within a day by a
passing run of the same check on the same repository and branch.

  --repo <owner/name>    only this repository
  --days <n>             how many days back, 1 to ${CHECK_DAYS_MAX} (default 7)
  --source all|local|ci  only CI runs, or only local ones (default all)
  --output json          the summary as the service sends it

Sign in first with 'eris login'.

Exit status: 0 printed; 2 invalid arguments; 3 not signed in, refused or unreachable.
See docs/CHECKS.md.
`;

const wholeNumber = (name: string, minimum: number, maximum: number) => {
  const expected = `${name} as a whole number from ${minimum} to ${maximum}`;
  return Schema.Number.check(Schema.makeFilter((n: number) => Number.isInteger(n) && n >= minimum && n <= maximum, { expected }));
};

const ReportArgs = Schema.Struct({
  tool: CheckTool,
  verdict: CheckVerdict,
  slugs: Schema.Array(Schema.Struct({ slug: CheckSlug, count: wholeNumber("--slug <slug>=<n>, n", 1, CHECK_COUNT_MAX) })),
  duration_ms: wholeNumber("--duration-ms", 0, CHECK_DURATION_MAX_MS),
});

const StatsArgs = Schema.Struct({
  repo: Schema.optionalKey(CheckRepo),
  days: Schema.optionalKey(wholeNumber("--days", 1, CHECK_DAYS_MAX)),
  source: Schema.Literals(["all", "local", "ci"]),
});

/** `12` as a number, and anything that is not plain digits as NaN, which the argument schema refuses. */
const digits = (raw: string): number => (/^[0-9]{1,15}$/.test(raw) ? Number(raw) : Number.NaN);

/** `edge-key=2` as a slug and its count; a bare slug counts once. */
function slugCount(raw: string): { readonly slug: string; readonly count: number } {
  const eq = raw.lastIndexOf("=");
  return eq === -1 ? { slug: raw, count: 1 } : { slug: raw.slice(0, eq), count: digits(raw.slice(eq + 1)) };
}

/** `eris checks ...`: the group's usage, or one of its verbs. `deps` is what a test substitutes. */
export async function runChecks(args: string[], ctx: VerbContext, deps: CheckRunDeps = {}): Promise<number> {
  const g = groupArgs("checks", args);
  if (g.kind === "sub") return g.sub === "report" ? runReport(g.rest, ctx, deps) : runStats(g.rest, ctx, deps);
  if (g.kind === "unknown") {
    ctx.stderr.write(renderFailureBlock({ slug: "checks-unknown-verb", what: `unknown checks command '${shownWord(g.sub)}'`, fix: "use one of: report, stats\nrun 'eris checks --help' for the command list" }, ctx.erisDir));
    throw new CliExit(1);
  }
  ctx.stdout.write(CHECKS_USAGE);
  return 0;
}

async function runReport(args: string[], ctx: VerbContext, deps: CheckRunDeps): Promise<number> {
  const a = readVerbArgs("checks report", args, ctx, { help: REPORT_USAGE });
  if (a === null) return 0;
  const f = a.flags;
  const verb = HeraCli.verb({
    name: "eris checks report",
    slug: "checks-usage",
    args: ReportArgs,
    handler: ({ tool, verdict, slugs, duration_ms }) => Effect.promise(() => sendCheckRun(ctx, { tool, verdict, findings: slugs }, duration_ms, deps)),
  });
  return verb.run(
    {
      ...(f["--tool"] !== undefined ? { tool: f["--tool"] } : {}),
      ...(f["--verdict"] !== undefined ? { verdict: f["--verdict"] } : {}),
      slugs: (f["--slug"] ?? []).map(slugCount),
      duration_ms: f["--duration-ms"] === undefined ? 0 : digits(f["--duration-ms"]),
    },
    heraCtx(ctx, deps.cwd),
  );
}

async function runStats(args: string[], ctx: VerbContext, deps: CheckRunDeps): Promise<number> {
  const a = readVerbArgs("checks stats", args, ctx, { help: STATS_USAGE });
  if (a === null) return 0;
  const f = a.flags;
  const verb = HeraCli.verb({
    name: "eris checks stats",
    slug: "checks-usage",
    args: StatsArgs,
    handler: (asked, hctx) =>
      fn("Checks.stats")(function* () {
        const summary = yield* readSummary(ctx, asked, deps);
        hctx.stdout(hctx.isJson ? `${JSON.stringify(summary)}\n` : statsText(summary, asked.repo));
      })(),
  });
  return verb.run(
    {
      ...(f["--repo"] !== undefined ? { repo: f["--repo"] } : {}),
      ...(f["--days"] !== undefined ? { days: digits(f["--days"]) } : {}),
      source: f["--source"] ?? "all",
    },
    heraCtx(ctx, deps.cwd),
  );
}

const LOGIN_URL_FIX = "Check that the URL 'eris login' wrote is a gateway that serves /v1/checks.";

const readSummary = fn("Checks.readSummary")(function* (ctx: VerbContext, asked: typeof StatsArgs.Type, deps: CheckRunDeps) {
  const login = yield* loginCredential(ctx.env, deps.home ?? ctx.env.HOME ?? homedir(), deps.cwd);
  const query = new URLSearchParams();
  if (asked.days !== undefined) query.set("days", String(asked.days));
  if (asked.repo !== undefined) query.set("repo", asked.repo);
  if (asked.source !== "all") query.set("source", asked.source);
  const url = `${login.url.replace(/\/+$/, "")}${CHECKS_SUMMARY_PATH}`;
  const sent = yield* Effect.promise(() =>
    httpAnswer({
      method: "GET",
      url: query.size === 0 ? url : `${url}?${query}`,
      headers: { authorization: authorization(loginBearer(login.token)), accept: "application/json, application/problem+json" },
      timeoutMs: READ_TIMEOUT_MS,
      maxBytes: REPLY_MAX_BYTES,
      fetch: deps.fetch,
    }),
  );
  if (sent.kind !== "answer") {
    const why = sent.kind === "timeout" ? `no answer within ${READ_TIMEOUT_MS / 1000}s` : "the connection failed";
    return yield* ErisError.precondition("checks-unreachable", { what: `cannot reach ${url}: ${why}`, fix: "Check your connection and the URL 'eris login' wrote, then run the command again.", docs: "docs/ERRORS.md#checks-unreachable" });
  }
  if (sent.status === 401) return yield* loginRequired("the checks service rejected this login");
  if (sent.status === 403) {
    const fix = "Sign in as a member with 'eris login'. An upload-only token can report runs but not read them.";
    return yield* ErisError.precondition("checks-refused", { what: "this credential may not read check runs (HTTP 403)", fix, docs: "docs/ERRORS.md#checks-refused" });
  }
  if (sent.status >= 500) {
    return yield* ErisError.precondition("checks-unreachable", { what: `${url} answered HTTP ${sent.status}`, fix: "Run the command again in a moment.", docs: "docs/ERRORS.md#checks-unreachable" });
  }
  if (sent.status !== 200) return yield* ErisError.precondition("checks-refused", { what: `${url} answered HTTP ${sent.status}`, fix: LOGIN_URL_FIX, docs: "docs/ERRORS.md#checks-refused" });
  const summary = decodeResult(ChecksSummary, jsonOf(sent.text));
  if (summary._tag === "Failure") {
    const what = `${url} answered with something that is not a checks/v1 summary`;
    return yield* ErisError.precondition("checks-bad-response", { what, fix: `${LOGIN_URL_FIX} If it is, update eris.`, docs: "docs/ERRORS.md#checks-bad-response" });
  }
  return summary.success;
});

const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

/** `rows` under `title`, the first column left-aligned and the rest right-aligned; nothing for no rows. */
function table(title: string, head: readonly string[], rows: ReadonlyArray<readonly (string | number)[]>): string {
  if (rows.length === 0) return "";
  const cells = [head, ...rows.map((row) => row.map(String))];
  const widths = head.map((_, i) => Math.max(...cells.map((row) => row[i]!.length)));
  const lines = cells.map((row) => `  ${row.map((cell, i) => (i === 0 ? cell.padEnd(widths[i]!) : cell.padStart(widths[i]!))).join("  ")}`);
  return `\n${title}\n${lines.join("\n")}\n`;
}

/** The text rendering of a summary. */
export function statsText(s: ChecksSummary, repo?: string): string {
  const window = `last ${plural(s.days, "day")}${repo === undefined ? "" : `, ${repo}`}`;
  if (s.totals.runs === 0) return `No check runs recorded (${window}).\n`;
  const rate = s.totals.pass_rate === null ? "" : ` (${Math.round(s.totals.pass_rate * 100)}% pass)`;
  const caught = new Map(s.catches.by_slug.map((c) => [c.slug, c.catches]));
  return [
    `${plural(s.totals.runs, "check run")} (${window}): ${s.totals.passed} passed, ${s.totals.failed} failed${rate}\n`,
    `${plural(s.catches.total, "catch", "catches")}: a failure fixed within a day\n`,
    table("Source", ["", "runs", "passed", "failed"], s.by_source.map((r) => [r.source, r.runs, r.passed, r.failed])),
    table("Check", ["", "runs", "passed", "failed"], s.by_tool.map((r) => [r.tool, r.runs, r.passed, r.failed])),
    table("Top findings", ["", "findings", "failed runs", "catches"], s.top_slugs.map((r) => [r.slug, r.findings, r.runs, caught.get(r.slug) ?? 0])),
  ].join("");
}
