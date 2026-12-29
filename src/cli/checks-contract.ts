/**
 * checks-contract.ts — `checks/v1`, the wire shapes of `/v1/checks/*`: what one check run sends, and
 * the summary read back.
 *
 * Invariants:
 *  - A run is metadata only. A finding is a kebab-case slug and a count, so neither a message, a path
 *    nor a diff fits in one. The server refuses a body with any other key.
 *  - Every bound here is the server's own; a run outside one is never sent.
 */

import * as Schema from "effect/Schema";

export const CHECK_RUNS_PATH = "/v1/checks/runs";
export const CHECKS_SUMMARY_PATH = "/v1/checks/summary";
const CONTRACT = Schema.Literal("checks/v1");

/** The most distinct slugs one run counts, and the largest count. */
export const CHECK_SLUGS_MAX = 64;
export const CHECK_COUNT_MAX = 1_000_000;
/** How long a run is kept, and so the widest window a summary covers. */
export const CHECK_DAYS_MAX = 90;
export const CHECK_DURATION_MAX_MS = 86_400_000;

const matching = (max: number, pattern: RegExp, expected: string) => Schema.String.check(Schema.isMaxLength(max, { expected }), Schema.isPattern(pattern, { expected }));

export const CheckTool = matching(64, /^[a-z0-9]+(?:[-.][a-z0-9]+)*$/, "a check's name: lower case, digits, - or ., at most 64 characters");
export const CheckRepo = matching(200, /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/, "a repository as owner/name");
export const CheckSlug = matching(64, /^[a-z0-9]+(?:-[a-z0-9]+)*$/, "a kebab-case finding slug of at most 64 characters");
export const CheckVerdict = Schema.Literals(["pass", "fail"]);
export type CheckVerdict = typeof CheckVerdict.Type;
export const CheckSource = Schema.Literals(["ci", "local-agent", "local-human"]);
export type CheckSource = typeof CheckSource.Type;

const Count = (minimum: number) => Schema.Int.check(Schema.isBetween({ minimum, maximum: CHECK_COUNT_MAX }));
/** What git allows in a ref name: no whitespace and no control character. */
const Ref = matching(255, /^[^\s\p{Cc}~^:?*[\\]+$/u, "a git ref");

const countsWithinTotal = Schema.makeFilter(
  (run: { readonly finding_counts: Readonly<Record<string, number>>; readonly total_findings: number }) => Object.values(run.finding_counts).reduce((sum, n) => sum + n, 0) <= run.total_findings,
  { expected: "total_findings no lower than the sum of finding_counts" },
);

/** The body of `POST /v1/checks/runs`. */
export const CheckRunSubmission = Schema.Struct({
  tool: CheckTool,
  verdict: CheckVerdict,
  source: CheckSource,
  repo: CheckRepo,
  ref: Ref,
  commit_sha: Schema.optionalKey(matching(64, /^[0-9a-f]{7,64}$/, "a hex commit sha")),
  duration_ms: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: CHECK_DURATION_MAX_MS })),
  finding_counts: Schema.Record(CheckSlug, Count(1)).check(Schema.isMaxProperties(CHECK_SLUGS_MAX)),
  total_findings: Count(0),
}).check(countsWithinTotal);
export type CheckRunSubmission = typeof CheckRunSubmission.Type;

const Total = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
const Tally = { runs: Total, passed: Total, failed: Total };

/** The reply of `GET /v1/checks/summary`. Each breakdown is largest first. */
export const ChecksSummary = Schema.Struct({
  contract: CONTRACT,
  days: Schema.Int,
  /** `pass_rate` is null when the window holds no run. */
  totals: Schema.Struct({ ...Tally, pass_rate: Schema.NullOr(Schema.Number) }),
  by_tool: Schema.Array(Schema.Struct({ tool: CheckTool, ...Tally })),
  by_source: Schema.Array(Schema.Struct({ source: CheckSource, ...Tally })),
  /** Over failing runs alone: how many carried the slug, and how many findings they counted for it. */
  top_slugs: Schema.Array(Schema.Struct({ slug: CheckSlug, runs: Total, findings: Total })),
  /** A catch: a failing run that carried the slug, then a pass of the same check on the same repo and ref within a day. */
  catches: Schema.Struct({ total: Total, by_slug: Schema.Array(Schema.Struct({ slug: CheckSlug, catches: Total })) }),
});
export type ChecksSummary = typeof ChecksSummary.Type;
