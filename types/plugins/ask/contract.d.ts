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
/** The record version the asks API serves. */
export declare const ASK_SCHEMA = "ask@1";
export declare const AskDoor: Schema.Literals<readonly ["one-way", "two-way"]>;
export type AskDoor = typeof AskDoor.Type;
export declare const AskState: Schema.Literals<readonly ["open", "answered", "withdrawn", "held"]>;
export type AskState = typeof AskState.Type;
/** How an answer arrived. `timeout` is the doctrine's two-way fallback to `recommend`. */
export declare const AnswerVia: Schema.Literals<readonly ["slack", "cli", "dash", "timeout"]>;
/** A one-way ask is never answered by timeout: the literal is absent, so decode refuses it. */
export declare const OneWayAnswerVia: Schema.Literals<readonly ["slack", "cli", "dash"]>;
/** An option id, as the service accepts it. */
export declare const OPTION_ID: RegExp;
export declare const AskOption: Schema.Struct<{
    readonly id: Schema.String;
    readonly label: Schema.String;
}>;
export type AskOption = typeof AskOption.Type;
export declare const TwoWayAnswer: Schema.Struct<{
    readonly via: Schema.Literals<readonly ["slack", "cli", "dash", "timeout"]>;
    readonly option: Schema.optionalKey<Schema.String>;
    readonly text: Schema.optionalKey<Schema.String>;
    readonly by: Schema.String;
    readonly at: Schema.String;
}>;
export declare const OneWayAnswer: Schema.Struct<{
    readonly via: Schema.Literals<readonly ["slack", "cli", "dash"]>;
    readonly option: Schema.optionalKey<Schema.String>;
    readonly text: Schema.optionalKey<Schema.String>;
    readonly by: Schema.String;
    readonly at: Schema.String;
}>;
export type AskAnswer = typeof TwoWayAnswer.Type;
/** A GitHub `owner/name`, lowercase: the bus `gh:` subject grammar, which `binds.repo` must match. */
export declare const GH_REPO: RegExp;
export declare const AskBinds: Schema.Struct<{
    readonly issue: import("@sibylline-labs/hera/schema").BrandedIdSchema<"LinearIdentifier">;
    readonly pr: Schema.optionalKey<Schema.Number>;
    /** The PR's repository (`owner/name`, lowercase); with `pr` it puts `gh:pr:<repo>#<pr>` on the ask's bus events. */
    readonly repo: Schema.optionalKey<Schema.String>;
    readonly head_sha: Schema.optionalKey<Schema.String>;
}>;
export type AskBinds = typeof AskBinds.Type;
/** One hop of the asker chain; the service appends the verified principal as the last. */
export declare const AskerHop: Schema.Struct<{
    readonly kind: Schema.String;
    readonly name: Schema.String;
}>;
export type AskerHop = typeof AskerHop.Type;
/** An operator's rejection of every option: beside `answer`, which stays null. */
export declare const AskHold: Schema.Struct<{
    readonly by: Schema.String;
    readonly at: Schema.String;
    readonly via: Schema.Literals<readonly ["slack", "cli", "dash"]>;
    readonly reason: Schema.optionalKey<Schema.String>;
}>;
export type AskHold = typeof AskHold.Type;
export declare const OneWayAsk: Schema.Struct<{
    readonly door: Schema.Literal<"one-way">;
    readonly answer: Schema.NullOr<Schema.Struct<{
        readonly via: Schema.Literals<readonly ["slack", "cli", "dash"]>;
        readonly option: Schema.optionalKey<Schema.String>;
        readonly text: Schema.optionalKey<Schema.String>;
        readonly by: Schema.String;
        readonly at: Schema.String;
    }>>;
    readonly schema: Schema.Literal<"ask@1">;
    readonly id: Schema.String;
    readonly question: Schema.String;
    readonly options: Schema.$Array<Schema.Struct<{
        readonly id: Schema.String;
        readonly label: Schema.String;
    }>>;
    readonly free_text: Schema.Boolean;
    readonly recommend: Schema.NullOr<Schema.String>;
    readonly blocking: Schema.Boolean;
    readonly binds: Schema.Struct<{
        readonly issue: import("@sibylline-labs/hera/schema").BrandedIdSchema<"LinearIdentifier">;
        readonly pr: Schema.optionalKey<Schema.Number>;
        /** The PR's repository (`owner/name`, lowercase); with `pr` it puts `gh:pr:<repo>#<pr>` on the ask's bus events. */
        readonly repo: Schema.optionalKey<Schema.String>;
        readonly head_sha: Schema.optionalKey<Schema.String>;
    }>;
    readonly asker: Schema.$Array<Schema.Struct<{
        readonly kind: Schema.String;
        readonly name: Schema.String;
    }>>;
    readonly context_links: Schema.$Array<Schema.String>;
    readonly state: Schema.Literals<readonly ["open", "answered", "withdrawn", "held"]>;
    readonly hold: Schema.optionalKey<Schema.NullOr<Schema.Struct<{
        readonly by: Schema.String;
        readonly at: Schema.String;
        readonly via: Schema.Literals<readonly ["slack", "cli", "dash"]>;
        readonly reason: Schema.optionalKey<Schema.String>;
    }>>>;
    readonly created_at: Schema.String;
    readonly timeout_at: Schema.optionalKey<Schema.NullOr<Schema.String>>;
    readonly sign_url: Schema.optionalKey<Schema.String>;
    readonly duplicates: Schema.optionalKey<Schema.Number>;
}>;
export declare const TwoWayAsk: Schema.Struct<{
    readonly door: Schema.Literal<"two-way">;
    readonly answer: Schema.NullOr<Schema.Struct<{
        readonly via: Schema.Literals<readonly ["slack", "cli", "dash", "timeout"]>;
        readonly option: Schema.optionalKey<Schema.String>;
        readonly text: Schema.optionalKey<Schema.String>;
        readonly by: Schema.String;
        readonly at: Schema.String;
    }>>;
    readonly schema: Schema.Literal<"ask@1">;
    readonly id: Schema.String;
    readonly question: Schema.String;
    readonly options: Schema.$Array<Schema.Struct<{
        readonly id: Schema.String;
        readonly label: Schema.String;
    }>>;
    readonly free_text: Schema.Boolean;
    readonly recommend: Schema.NullOr<Schema.String>;
    readonly blocking: Schema.Boolean;
    readonly binds: Schema.Struct<{
        readonly issue: import("@sibylline-labs/hera/schema").BrandedIdSchema<"LinearIdentifier">;
        readonly pr: Schema.optionalKey<Schema.Number>;
        /** The PR's repository (`owner/name`, lowercase); with `pr` it puts `gh:pr:<repo>#<pr>` on the ask's bus events. */
        readonly repo: Schema.optionalKey<Schema.String>;
        readonly head_sha: Schema.optionalKey<Schema.String>;
    }>;
    readonly asker: Schema.$Array<Schema.Struct<{
        readonly kind: Schema.String;
        readonly name: Schema.String;
    }>>;
    readonly context_links: Schema.$Array<Schema.String>;
    readonly state: Schema.Literals<readonly ["open", "answered", "withdrawn", "held"]>;
    readonly hold: Schema.optionalKey<Schema.NullOr<Schema.Struct<{
        readonly by: Schema.String;
        readonly at: Schema.String;
        readonly via: Schema.Literals<readonly ["slack", "cli", "dash"]>;
        readonly reason: Schema.optionalKey<Schema.String>;
    }>>>;
    readonly created_at: Schema.String;
    readonly timeout_at: Schema.optionalKey<Schema.NullOr<Schema.String>>;
    readonly sign_url: Schema.optionalKey<Schema.String>;
    readonly duplicates: Schema.optionalKey<Schema.Number>;
}>;
/** One `ask@1` record as every read answers it (extras such as the service's `notice` are ignored). */
export declare const Ask: Schema.Union<readonly [Schema.Struct<{
    readonly door: Schema.Literal<"one-way">;
    readonly answer: Schema.NullOr<Schema.Struct<{
        readonly via: Schema.Literals<readonly ["slack", "cli", "dash"]>;
        readonly option: Schema.optionalKey<Schema.String>;
        readonly text: Schema.optionalKey<Schema.String>;
        readonly by: Schema.String;
        readonly at: Schema.String;
    }>>;
    readonly schema: Schema.Literal<"ask@1">;
    readonly id: Schema.String;
    readonly question: Schema.String;
    readonly options: Schema.$Array<Schema.Struct<{
        readonly id: Schema.String;
        readonly label: Schema.String;
    }>>;
    readonly free_text: Schema.Boolean;
    readonly recommend: Schema.NullOr<Schema.String>;
    readonly blocking: Schema.Boolean;
    readonly binds: Schema.Struct<{
        readonly issue: import("@sibylline-labs/hera/schema").BrandedIdSchema<"LinearIdentifier">;
        readonly pr: Schema.optionalKey<Schema.Number>;
        /** The PR's repository (`owner/name`, lowercase); with `pr` it puts `gh:pr:<repo>#<pr>` on the ask's bus events. */
        readonly repo: Schema.optionalKey<Schema.String>;
        readonly head_sha: Schema.optionalKey<Schema.String>;
    }>;
    readonly asker: Schema.$Array<Schema.Struct<{
        readonly kind: Schema.String;
        readonly name: Schema.String;
    }>>;
    readonly context_links: Schema.$Array<Schema.String>;
    readonly state: Schema.Literals<readonly ["open", "answered", "withdrawn", "held"]>;
    readonly hold: Schema.optionalKey<Schema.NullOr<Schema.Struct<{
        readonly by: Schema.String;
        readonly at: Schema.String;
        readonly via: Schema.Literals<readonly ["slack", "cli", "dash"]>;
        readonly reason: Schema.optionalKey<Schema.String>;
    }>>>;
    readonly created_at: Schema.String;
    readonly timeout_at: Schema.optionalKey<Schema.NullOr<Schema.String>>;
    readonly sign_url: Schema.optionalKey<Schema.String>;
    readonly duplicates: Schema.optionalKey<Schema.Number>;
}>, Schema.Struct<{
    readonly door: Schema.Literal<"two-way">;
    readonly answer: Schema.NullOr<Schema.Struct<{
        readonly via: Schema.Literals<readonly ["slack", "cli", "dash", "timeout"]>;
        readonly option: Schema.optionalKey<Schema.String>;
        readonly text: Schema.optionalKey<Schema.String>;
        readonly by: Schema.String;
        readonly at: Schema.String;
    }>>;
    readonly schema: Schema.Literal<"ask@1">;
    readonly id: Schema.String;
    readonly question: Schema.String;
    readonly options: Schema.$Array<Schema.Struct<{
        readonly id: Schema.String;
        readonly label: Schema.String;
    }>>;
    readonly free_text: Schema.Boolean;
    readonly recommend: Schema.NullOr<Schema.String>;
    readonly blocking: Schema.Boolean;
    readonly binds: Schema.Struct<{
        readonly issue: import("@sibylline-labs/hera/schema").BrandedIdSchema<"LinearIdentifier">;
        readonly pr: Schema.optionalKey<Schema.Number>;
        /** The PR's repository (`owner/name`, lowercase); with `pr` it puts `gh:pr:<repo>#<pr>` on the ask's bus events. */
        readonly repo: Schema.optionalKey<Schema.String>;
        readonly head_sha: Schema.optionalKey<Schema.String>;
    }>;
    readonly asker: Schema.$Array<Schema.Struct<{
        readonly kind: Schema.String;
        readonly name: Schema.String;
    }>>;
    readonly context_links: Schema.$Array<Schema.String>;
    readonly state: Schema.Literals<readonly ["open", "answered", "withdrawn", "held"]>;
    readonly hold: Schema.optionalKey<Schema.NullOr<Schema.Struct<{
        readonly by: Schema.String;
        readonly at: Schema.String;
        readonly via: Schema.Literals<readonly ["slack", "cli", "dash"]>;
        readonly reason: Schema.optionalKey<Schema.String>;
    }>>>;
    readonly created_at: Schema.String;
    readonly timeout_at: Schema.optionalKey<Schema.NullOr<Schema.String>>;
    readonly sign_url: Schema.optionalKey<Schema.String>;
    readonly duplicates: Schema.optionalKey<Schema.Number>;
}>]>;
export type Ask = typeof Ask.Type;
/** The asking session and its open-ask budget, sent on create. */
export declare const AskSession: Schema.Struct<{
    readonly key: Schema.String;
    readonly budget: Schema.Number;
}>;
export type AskSession = typeof AskSession.Type;
/** What `create` sends: the service's `CreateInput`; it assigns id, state, created_at and the last asker hop. */
export declare const AskCreate: Schema.Struct<{
    readonly question: Schema.String;
    readonly options: Schema.$Array<Schema.Struct<{
        readonly id: Schema.String;
        readonly label: Schema.String;
    }>>;
    readonly free_text: Schema.Boolean;
    readonly recommend: Schema.optionalKey<Schema.String>;
    readonly blocking: Schema.Boolean;
    readonly door: Schema.Literals<readonly ["one-way", "two-way"]>;
    readonly binds: Schema.Struct<{
        readonly issue: import("@sibylline-labs/hera/schema").BrandedIdSchema<"LinearIdentifier">;
        readonly pr: Schema.optionalKey<Schema.Number>;
        /** The PR's repository (`owner/name`, lowercase); with `pr` it puts `gh:pr:<repo>#<pr>` on the ask's bus events. */
        readonly repo: Schema.optionalKey<Schema.String>;
        readonly head_sha: Schema.optionalKey<Schema.String>;
    }>;
    readonly asker: Schema.$Array<Schema.Struct<{
        readonly kind: Schema.String;
        readonly name: Schema.String;
    }>>;
    readonly context_links: Schema.$Array<Schema.String>;
    /** The Dash Mandate request page (`<dash>/mandate/requests/<ULID>`); the service refuses any other origin. */
    readonly sign_url: Schema.optionalKey<Schema.String>;
    readonly timeout_hours: Schema.optionalKey<Schema.Number>;
    readonly session: Schema.optionalKey<Schema.Struct<{
        readonly key: Schema.String;
        readonly budget: Schema.Number;
    }>>;
}>;
export type AskCreate = typeof AskCreate.Type;
/** A question as its de-dup cluster compares it. */
export declare function normalizeQuestion(question: string): string;
export declare const AskAnswerMs: Schema.Struct<{
    readonly p50: Schema.Number;
    readonly p90: Schema.Number;
    readonly max: Schema.Number;
}>;
export type AskAnswerMs = typeof AskAnswerMs.Type;
export declare const AskViaCounts: Schema.Struct<{
    readonly slack: Schema.Number;
    readonly cli: Schema.Number;
    readonly dash: Schema.Number;
    readonly timeout: Schema.Number;
}>;
export type AskViaCounts = typeof AskViaCounts.Type;
export declare const AskIssueMetrics: Schema.Struct<{
    readonly asked: Schema.Number;
    readonly duplicates: Schema.Number;
    readonly open: Schema.Number;
    readonly answered: Schema.Number;
    readonly withdrawn: Schema.Number;
    readonly held: Schema.optionalKey<Schema.Number>;
    readonly via: Schema.Struct<{
        readonly slack: Schema.Number;
        readonly cli: Schema.Number;
        readonly dash: Schema.Number;
        readonly timeout: Schema.Number;
    }>;
    readonly answer_ms: Schema.NullOr<Schema.Struct<{
        readonly p50: Schema.Number;
        readonly p90: Schema.Number;
        readonly max: Schema.Number;
    }>>;
    readonly issue: import("@sibylline-labs/hera/schema").BrandedIdSchema<"LinearIdentifier">;
}>;
export type AskIssueMetrics = typeof AskIssueMetrics.Type;
export declare const AskCounters: Schema.Struct<{
    asked: Schema.Number;
    duplicates: Schema.Number;
    open: Schema.Number;
    answered: Schema.Number;
    withdrawn: Schema.Number;
    /** Absent on a server that does not serve holds. */
    held: Schema.optionalKey<Schema.Number>;
    via: Schema.Struct<{
        readonly slack: Schema.Number;
        readonly cli: Schema.Number;
        readonly dash: Schema.Number;
        readonly timeout: Schema.Number;
    }>;
    answer_ms: Schema.NullOr<Schema.Struct<{
        readonly p50: Schema.Number;
        readonly p90: Schema.Number;
        readonly max: Schema.Number;
    }>>;
}>;
export type AskCounters = typeof AskCounters.Type;
/** `GET /v1/asks/metrics?since=<ISO>`: asks per issue and time-to-answer. */
export declare const AskMetrics: Schema.Struct<{
    readonly since: Schema.String;
    readonly truncated: Schema.Boolean;
    readonly issues: Schema.$Array<Schema.Struct<{
        readonly asked: Schema.Number;
        readonly duplicates: Schema.Number;
        readonly open: Schema.Number;
        readonly answered: Schema.Number;
        readonly withdrawn: Schema.Number;
        readonly held: Schema.optionalKey<Schema.Number>;
        readonly via: Schema.Struct<{
            readonly slack: Schema.Number;
            readonly cli: Schema.Number;
            readonly dash: Schema.Number;
            readonly timeout: Schema.Number;
        }>;
        readonly answer_ms: Schema.NullOr<Schema.Struct<{
            readonly p50: Schema.Number;
            readonly p90: Schema.Number;
            readonly max: Schema.Number;
        }>>;
        readonly issue: import("@sibylline-labs/hera/schema").BrandedIdSchema<"LinearIdentifier">;
    }>>;
    readonly totals: Schema.Struct<{
        asked: Schema.Number;
        duplicates: Schema.Number;
        open: Schema.Number;
        answered: Schema.Number;
        withdrawn: Schema.Number;
        /** Absent on a server that does not serve holds. */
        held: Schema.optionalKey<Schema.Number>;
        via: Schema.Struct<{
            readonly slack: Schema.Number;
            readonly cli: Schema.Number;
            readonly dash: Schema.Number;
            readonly timeout: Schema.Number;
        }>;
        answer_ms: Schema.NullOr<Schema.Struct<{
            readonly p50: Schema.Number;
            readonly p90: Schema.Number;
            readonly max: Schema.Number;
        }>>;
    }>;
}>;
export type AskMetrics = typeof AskMetrics.Type;
/** One open ask listed in a 409 `ask_budget_exceeded` refusal. */
export declare const BudgetOpenAsk: Schema.Struct<{
    readonly id: Schema.String;
    readonly issue: Schema.String;
    readonly question: Schema.String;
}>;
export type BudgetOpenAsk = typeof BudgetOpenAsk.Type;
/** A listing filter; an absent member does not filter. `limit` caps the rows (the service's default 50, at most `ASKS_LIST_MAX`). */
export interface AskQuery {
    readonly issue?: string | undefined;
    readonly state?: AskState | undefined;
    readonly blocking?: boolean | undefined;
    readonly limit?: number | undefined;
}
/** The most rows one listing returns (the service's `LIST_MAX`); the route has no cursor, so a full page may be partial. */
export declare const ASKS_LIST_MAX = 100;
/** The rows a listing returns when `limit` is absent (the service's default). */
export declare const ASKS_LIST_DEFAULT = 50;
/** A listing came back full, so asks past the page may be missing: a partial listing never reads as complete. */
export declare function asksListingTruncated(what: string): ErisError;
/** The `eris login` credential and its refusal, shared by every gateway client. */
export { authorization, loginBearer, loginRequired, type LoginBearer as AsksAuth } from "../../src/cli/gateway";
export type AsksError = RateLimitedError | ErisError;
export declare function asksForbidden(code: string): ErisError;
export declare function asksUnreachable(what: string): ErisError;
export declare function asksContractMismatch(what: string): ErisError;
export declare function askNotFound(id: string): ErisError;
/** The ask is no longer open: withdrawn, or (for withdraw) already answered. `state` is null when the store said only "not open" (409). */
export declare function askClosed(id: string, state: string | null): ErisError;
/** The operator held the ask, so the asker parks its work. Exit 4, a code `ErisError` cannot carry, so this is the block's fields. */
export declare function askHeld(id: string, hold: AskHold | null): {
    readonly slug: "ask-held";
    readonly what: string;
    readonly fix: string;
    readonly docs: string;
};
/** A one-way ask is withdrawn (and answered) by a person, not a service (403 human_required). */
export declare function askHumanRequired(id: string): ErisError;
/** The asking session already holds its budget of open asks (409 ask_budget_exceeded). */
export declare function askBudgetExceeded(budget: number, open: ReadonlyArray<BudgetOpenAsk>): ErisError;
/** A consumer's edge: a rate limit becomes `asks-rate-limited` (exit 3). */
export declare function toErisError(err: AsksError): ErisError;
