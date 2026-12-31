/**
 * contract.ts — the `ask@1` record as eris reads and writes it: the values every layer returns, what
 * `create` sends, and the error union every operation fails with.
 *
 * The asks service is the system of record. eris holds no Slack credential and never answers an ask
 * itself; which surfaces an ask touches is derived from the PR diff by the service, never declared here.
 *
 * Type funnel: a `door: one-way` ask's answer has no `timeout` member in its `via` literals, so a
 * one-way ask auto-answered by timeout does not decode. `options` is empty (free text) or holds at
 * least two.
 *
 * Errors: `RateLimitedError` (never auto-retried) stays typed inside a layer; everything else is an
 * `ErisError` precondition (exit 3), so a loop branches on 0 versus 3. `toErisError` is a consumer's edge.
 */

import * as Schema from "effect/Schema";
import { ErisError, RateLimitedError } from "@sibylline-labs/hera/cli";
import { HeraSchema } from "@sibylline-labs/hera/schema";
import { ASK_TIMEOUT_FLOOR_HOURS, ASK_TIMEOUT_MAX_HOURS, SESSION_BUDGET_MAX } from "eris/gates-contract";

/** The record version the asks API serves. */
export const ASK_SCHEMA = "ask@1";

export const AskDoor = Schema.Literals(["one-way", "two-way"]);
export type AskDoor = typeof AskDoor.Type;

export const AskState = Schema.Literals(["open", "answered", "withdrawn", "held"]);
export type AskState = typeof AskState.Type;

/** How an answer arrived. `timeout` is the doctrine's two-way fallback to `recommend`. */
export const AnswerVia = Schema.Literals(["slack", "cli", "dash", "timeout"]);
/** A one-way ask is never answered by timeout: the literal is absent, so decode refuses it. */
export const OneWayAnswerVia = Schema.Literals(["slack", "cli", "dash"]);

/** An option id, as the service accepts it. */
export const OPTION_ID = /^[a-z0-9][a-z0-9_-]{0,39}$/;
/** One line: no control characters, so a label cannot add lines to the notice it is quoted in. */
const ONE_LINE = /^[^\u0000-\u001f\u007f]{1,200}$/;

export const AskOption = Schema.Struct({
  id: Schema.String.check(Schema.isPattern(OPTION_ID, { expected: "an option id: lowercase letters, digits, - or _, at most 40" })),
  label: Schema.String.check(Schema.isPattern(ONE_LINE, { expected: "an option label: one line, at most 200 characters" })),
});
export type AskOption = typeof AskOption.Type;

const answerFields = {
  /** The chosen option's id. */
  option: Schema.optionalKey(Schema.String),
  text: Schema.optionalKey(Schema.String),
  by: Schema.String,
  at: Schema.String,
};

const oneOfOptionOrText = Schema.makeFilter((a: { readonly option?: string; readonly text?: string }) => (a.option === undefined) !== (a.text === undefined), {
  expected: "an answer carrying exactly one of option or text",
});

export const TwoWayAnswer = Schema.Struct({ ...answerFields, via: AnswerVia }).check(oneOfOptionOrText);
export const OneWayAnswer = Schema.Struct({ ...answerFields, via: OneWayAnswerVia }).check(oneOfOptionOrText);
export type AskAnswer = typeof TwoWayAnswer.Type;

/** A GitHub `owner/name`, lowercase: the bus `gh:` subject grammar, which `binds.repo` must match. */
export const GH_REPO = /^[a-z0-9][a-z0-9-]{0,38}\/[a-z0-9._-]{1,100}$/;

export const AskBinds = Schema.Struct({
  issue: HeraSchema.LinearIdentifier,
  pr: Schema.optionalKey(Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(1))),
  /** The PR's repository (`owner/name`, lowercase); with `pr` it puts `gh:pr:<repo>#<pr>` on the ask's bus events. */
  repo: Schema.optionalKey(Schema.String.check(Schema.isPattern(GH_REPO, { expected: "a lowercase owner/name" }))),
  head_sha: Schema.optionalKey(Schema.String),
});
export type AskBinds = typeof AskBinds.Type;

/** One hop of the asker chain; the service appends the verified principal as the last. */
export const AskerHop = Schema.Struct({ kind: Schema.String, name: Schema.String });
export type AskerHop = typeof AskerHop.Type;

/** An operator's rejection of every option: beside `answer`, which stays null. */
export const AskHold = Schema.Struct({
  by: Schema.String,
  at: Schema.String,
  via: OneWayAnswerVia,
  reason: Schema.optionalKey(Schema.String),
});
export type AskHold = typeof AskHold.Type;

const recordFields = {
  schema: Schema.Literal(ASK_SCHEMA),
  id: Schema.String,
  question: Schema.String,
  options: Schema.Array(AskOption),
  free_text: Schema.Boolean,
  /** An option id, or null. */
  recommend: Schema.NullOr(Schema.String),
  blocking: Schema.Boolean,
  binds: AskBinds,
  asker: Schema.Array(AskerHop),
  context_links: Schema.Array(Schema.String),
  state: AskState,
  /** Set when the ask was held, and kept after its release. */
  hold: Schema.optionalKey(Schema.NullOr(AskHold)),
  created_at: Schema.String,
  /** When the timeout job answers with `recommend`; absent on an older server's record. */
  timeout_at: Schema.optionalKey(Schema.NullOr(Schema.String)),
  /** The Dash Mandate request the answer needs signed; absent on most asks and on an older server's record. */
  sign_url: Schema.optionalKey(Schema.String),
  /** Repeat arrivals folded into this open ask; absent on an older server's record. */
  duplicates: Schema.optionalKey(Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0))),
};

export const OneWayAsk = Schema.Struct({ ...recordFields, door: Schema.Literal("one-way"), answer: Schema.NullOr(OneWayAnswer) });
export const TwoWayAsk = Schema.Struct({ ...recordFields, door: Schema.Literal("two-way"), answer: Schema.NullOr(TwoWayAnswer) });

/** One `ask@1` record as every read answers it (extras such as the service's `notice` are ignored). */
export const Ask = Schema.Union([OneWayAsk, TwoWayAsk]).check(
  Schema.makeFilter((a) => (a.free_text ? a.options.length === 0 : a.options.length >= 2), {
    expected: "two or more options, or none and free_text",
  }),
  Schema.makeFilter((a) => (a.state === "answered") === (a.answer !== null), { expected: "an answer exactly when the state is answered" }),
);
export type Ask = typeof Ask.Type;

/** The service's `LINKS_MAX`: the most context links one ask carries. */
const LINKS_MAX = 20;
/** An `https:` URL as the service's `HTTPS_URL` takes it: no whitespace, at most 2000 characters after the scheme. */
const HTTPS_URL = /^https:\/\/[^\s]{1,2000}$/;
const LinkUrl = Schema.String.check(Schema.isPattern(HTTPS_URL, { expected: "--link as an https:// URL" }));
const SignUrl = Schema.String.check(Schema.isPattern(HTTPS_URL, { expected: "--sign-url as an https:// URL" }));

const SessionKey = Schema.String.check(Schema.isPattern(ONE_LINE, { expected: "a session key: one line, at most 200 characters" }));

/** The asking session and its open-ask budget, sent on create. */
export const AskSession = Schema.Struct({
  key: SessionKey,
  budget: Schema.Number.check(
    Schema.makeFilter((n) => Number.isInteger(n) && n >= 1 && n <= SESSION_BUDGET_MAX, {
      expected: `an integer budget from 1 to ${SESSION_BUDGET_MAX}`,
    }),
  ),
});
export type AskSession = typeof AskSession.Type;

/** What `create` sends: the service's `CreateInput`; it assigns id, state, created_at and the last asker hop. */
export const AskCreate = Schema.Struct({
  question: Schema.String.check(Schema.isPattern(/\S/, { expected: "a non-empty <question>" })),
  options: Schema.Array(AskOption),
  free_text: Schema.Boolean,
  recommend: Schema.optionalKey(Schema.String),
  blocking: Schema.Boolean,
  door: AskDoor,
  binds: AskBinds,
  asker: Schema.Array(AskerHop),
  context_links: Schema.Array(LinkUrl).check(Schema.isMaxLength(LINKS_MAX, { expected: "at most 20 links (--link and the session link)" })),
  /** The Dash Mandate request page (`<dash>/mandate/requests/<ULID>`); the service refuses any other origin. */
  sign_url: Schema.optionalKey(SignUrl),
  timeout_hours: Schema.optionalKey(
    Schema.Number.check(
      Schema.makeFilter((n) => Number.isInteger(n) && n >= ASK_TIMEOUT_FLOOR_HOURS && n <= ASK_TIMEOUT_MAX_HOURS, {
        expected: `timeout_hours from ${ASK_TIMEOUT_FLOOR_HOURS} to ${ASK_TIMEOUT_MAX_HOURS}`,
      }),
    ),
  ),
  session: Schema.optionalKey(AskSession),
}).check(
  Schema.makeFilter((a) => (a.free_text ? a.options.length === 0 : a.options.length >= 2), {
    expected: "no --option (free text) or at least two",
  }),
  Schema.makeFilter((a) => new Set(a.options.map((o) => o.id)).size === a.options.length, { expected: "distinct option ids" }),
  Schema.makeFilter((a) => a.recommend === undefined || a.options.some((o) => o.id === a.recommend), {
    expected: "--recommend to name one of the --option ids",
  }),
  Schema.makeFilter((a) => a.timeout_hours === undefined || (a.door === "two-way" && a.recommend !== undefined), {
    expected: "timeout_hours only on a two-way ask with --recommend (a one-way ask never times out)",
  }),
);
export type AskCreate = typeof AskCreate.Type;

/** A question as its de-dup cluster compares it. */
export function normalizeQuestion(question: string): string {
  return question.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim().replace(/[?.! ]+$/, "");
}

export const AskAnswerMs = Schema.Struct({
  p50: Schema.Number,
  p90: Schema.Number,
  max: Schema.Number,
});
export type AskAnswerMs = typeof AskAnswerMs.Type;

export const AskViaCounts = Schema.Struct({
  slack: Schema.Number,
  cli: Schema.Number,
  dash: Schema.Number,
  timeout: Schema.Number,
});
export type AskViaCounts = typeof AskViaCounts.Type;

const countersFields = {
  asked: Schema.Number,
  duplicates: Schema.Number,
  open: Schema.Number,
  answered: Schema.Number,
  withdrawn: Schema.Number,
  /** Absent on a server that does not serve holds. */
  held: Schema.optionalKey(Schema.Number),
  via: AskViaCounts,
  answer_ms: Schema.NullOr(AskAnswerMs),
};

export const AskIssueMetrics = Schema.Struct({
  issue: HeraSchema.LinearIdentifier,
  ...countersFields,
});
export type AskIssueMetrics = typeof AskIssueMetrics.Type;

export const AskCounters = Schema.Struct(countersFields);
export type AskCounters = typeof AskCounters.Type;

/** `GET /v1/asks/metrics?since=<ISO>`: asks per issue and time-to-answer. */
export const AskMetrics = Schema.Struct({
  since: Schema.String,
  truncated: Schema.Boolean,
  issues: Schema.Array(AskIssueMetrics),
  totals: AskCounters,
});
export type AskMetrics = typeof AskMetrics.Type;

/** One open ask listed in a 409 `ask_budget_exceeded` refusal. */
export const BudgetOpenAsk = Schema.Struct({
  id: Schema.String,
  issue: Schema.String,
  question: Schema.String,
});
export type BudgetOpenAsk = typeof BudgetOpenAsk.Type;

/** A listing filter; an absent member does not filter. `limit` caps the rows (the service's default 50, at most `ASKS_LIST_MAX`). */
export interface AskQuery {
  readonly issue?: string | undefined;
  readonly state?: AskState | undefined;
  readonly blocking?: boolean | undefined;
  readonly limit?: number | undefined;
}

/** The most rows one listing returns (the service's `LIST_MAX`); the route has no cursor, so a full page may be partial. */
export const ASKS_LIST_MAX = 100;
/** The rows a listing returns when `limit` is absent (the service's default). */
export const ASKS_LIST_DEFAULT = 50;

/** A listing came back full, so asks past the page may be missing: a partial listing never reads as complete. */
export function asksListingTruncated(what: string): ErisError {
  return ErisError.precondition("asks-listing-truncated", {
    what: `${what}; asks past that page may be open, so the check fails closed`,
    fix: "Answer or withdraw stale asks to bring the open blocking set under the page, or page the asks route and update eris.",
    docs: "docs/ERRORS.md#asks-listing-truncated",
  });
}

/** The `eris login` credential and its refusal, shared by every gateway client. */
export { authorization, loginBearer, loginRequired, type LoginBearer as AsksAuth } from "../../src/cli/gateway";

export type AsksError = RateLimitedError | ErisError;

const docs = (slug: string) => `docs/ERRORS.md#${slug}`;

export function asksForbidden(code: string): ErisError {
  return ErisError.precondition("asks-store-forbidden", {
    what: `the asks API refused the token (${code})`,
    fix: "Sign in with an account whose org may raise asks ('eris login'), or ask the org admin to grant it.",
    docs: docs("asks-store-forbidden"),
  });
}

export function asksUnreachable(what: string): ErisError {
  return ErisError.precondition("asks-store-unreachable", {
    what,
    fix: "Re-run once the asks API answers. A create that timed out may still have landed: run 'eris ask list --issue <KEY>' before asking again.",
    docs: docs("asks-store-unreachable"),
  });
}

export function asksContractMismatch(what: string): ErisError {
  return ErisError.precondition("asks-contract-mismatch", {
    what,
    fix: "Update eris ('eris update'); if it persists, the service and this client disagree on the ask@1 contract.",
    docs: docs("asks-contract-mismatch"),
  });
}

export function askNotFound(id: string): ErisError {
  return ErisError.precondition("ask-not-found", {
    what: `there is no ask ${id} visible to your org`,
    fix: "Check the id 'eris ask' printed, or find it with 'eris ask list --issue <KEY>'.",
    docs: docs("ask-not-found"),
  });
}

/** The ask is no longer open: withdrawn, or (for withdraw) already answered. `state` is null when the store said only "not open" (409). */
export function askClosed(id: string, state: string | null): ErisError {
  return ErisError.precondition("ask-closed", {
    what: state === null ? `ask ${id} is no longer open` : `ask ${id} is ${state}, not open`,
    fix: state === "answered" ? `Read the answer: eris ask list --issue <KEY>` : "Raise a new ask if the question still stands: eris ask \"<question>\" --issue <KEY>",
    docs: docs("ask-closed"),
  });
}

/** The operator held the ask, so the asker parks its work. Exit 4, a code `ErisError` cannot carry, so this is the block's fields. */
export function askHeld(id: string, hold: AskHold | null): { readonly slug: "ask-held"; readonly what: string; readonly fix: string; readonly docs: string } {
  return {
    slug: "ask-held",
    what: `ask ${id} is held${hold === null ? "" : ` (rejected by ${hold.by} via ${hold.via})`}`,
    fix: `Save your work and stop; read it with 'eris ask show ${id}'. A person releases it with 'eris ask withdraw ${id} --note <direction>'.`,
    docs: docs("ask-held"),
  };
}

/** A one-way ask is withdrawn (and answered) by a person, not a service (403 human_required). */
export function askHumanRequired(id: string): ErisError {
  return ErisError.precondition("ask-human-required", {
    what: `ask ${id} is one-way: only a person may withdraw it`,
    fix: "Leave it for the operator to answer, or ask a person signed in with 'eris login' (a user, not a service token) to withdraw it.",
    docs: docs("ask-human-required"),
  });
}

/** The asking session already holds its budget of open asks (409 ask_budget_exceeded). */
export function askBudgetExceeded(budget: number, open: ReadonlyArray<BudgetOpenAsk>): ErisError {
  const listed = open.map((a) => `${a.id} ${a.issue} ${a.question.replace(/[\r\n]+/g, " ")}`).join("; ");
  return ErisError.precondition("ask-budget-exceeded", {
    what: `the session already holds ${budget} open ask(s)${listed === "" ? "" : `: ${listed}`}`,
    fix: "Wait for an answer ('eris ask list --open'), withdraw a superseded ask ('eris ask withdraw <id>'), or batch related questions before asking another.",
    docs: docs("ask-budget-exceeded"),
  });
}

/** A consumer's edge: a rate limit becomes `asks-rate-limited` (exit 3). */
export function toErisError(err: AsksError): ErisError {
  if (!RateLimitedError.is(err)) return err;
  return ErisError.precondition("asks-rate-limited", {
    what: "the asks API rate-limited the call (HTTP 429)",
    fix: err.retryAfterSeconds !== null ? `Wait ${err.retryAfterSeconds}s and re-run.` : "Wait a minute and re-run.",
    docs: docs("asks-rate-limited"),
    cause: err,
  });
}
