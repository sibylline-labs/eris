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
import type * as Layer from "effect/Layer";
import { type RunResult, type Runner, type VerbContext } from "../../src/cli/gateway";
import { AsksAdapter, type Ask, type AskCounters, type AskerHop } from "./adapter";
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
/**
 * `--option <id>` or `--option <id>=<label>`: the id the answer names, and the
 * label the operator reads (the id when none is given). Validated by `AskCreate`.
 */
export declare function optionOf(raw: string): {
    readonly id: string;
    readonly label: string;
};
/**
 * The asker chain, from the actor gate receipts resolve: the session
 * that launched this one when there is one, then this session or human. The
 * service appends the verified principal as the last hop.
 */
export declare function askerChain(r: ResolvedActor): AskerHop[];
/** The session link, when the actor has one: the deep link the operator follows. */
export declare function contextLinks(r: ResolvedActor): string[];
/** `24h` or `7d` within 90 days → hours; anything else is null. */
export declare function parseSinceHours(raw: string): number | null;
/** Format a wait in ms as `<n>h`/`<n>m`/`<n>s`, or `-` when null. */
export declare function formatWaitMs(ms: number | null | undefined): string;
/** One `stats` row: issue (or `total`), asked, +duplicates, open, answered, withdrawn, p50, p90, timeouts, held. */
export declare function statsRow(label: string, c: AskCounters): string;
/** The answer as stdout carries it: the option, else the free text. */
export declare function answerText(ask: Ask): string;
/** One `list` row: id, state, blocking, door, issue[#pr], answer or -, question. */
export declare function listRow(a: Ask): string;
/** `show`'s text rendering: one `key<TAB>value` line per fact. */
export declare function showLines(a: Ask): string[];
/** `eris ask`, with what the build supplies; `deps` is what a test substitutes. */
export declare function runAsk(args: string[], ctx: VerbContext, defaults: AskDefaults, deps?: AskDeps): Promise<number>;
