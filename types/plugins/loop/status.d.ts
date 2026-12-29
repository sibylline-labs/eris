/**
 * status.ts — `eris loop status <ref>`: a session's state, read from its job directory and the claim
 * ledger. The text is `<id> · <name> · <state>`, then `detail:`, `needs:`, `claim:` (the ledger), `also:`
 * (the other sessions the ref names), one `in-flight:` line per running tool call (and a `stalled:` line
 * for one past the budget), then the newest message.
 *
 * A ref resolves over the Claude jobs and every supplied runtime's sessions together (sessions.ts); a
 * supplied runtime's session is rendered by its runtime, handed the `claim:` and `also:` values.
 *
 * Invariants:
 *  - `status` with no ref lists every session and its cockpit (`rex`, `workbench` or `headless`), and each
 *    loop launched on another host without asking that host; a ref naming one is route.ts's; a
 *    ref prints a `cockpit:` line, and a ref naming only a registered Workbench session prints its
 *    record, the checkout the worker names and the claim the ledger holds for its issue;
 *  - several sessions matching one ref show the single working one, else the newest (`updatedAt`, then
 *    `createdAt`, then the later id), across runtimes; more than one working is `loop-session-ambiguous`;
 *  - elapsed time is the verb's clock against the job's own timestamps;
 *  - a Claude job `working` in `state.json` whose `claude agents --json` row is `idle`, unchanged for
 *    `IDLE_STALL_MS`, is flagged `stalled:`; an unreadable listing says nothing;
 *  - the newest message keeps its last `STATUS_TEXT_MAX` characters (a blocked session's question ends it);
 *  - every line read from disk is decoded from `unknown`; one that does not decode is skipped.
 */
import * as Schema from "effect/Schema";
import { type Run } from "./deps";
/** Longest message `status` prints; the tail is kept. */
export declare const STATUS_TEXT_MAX = 4000;
/** A tool call running this long is stalled. */
export declare const COMMAND_BUDGET_MS: number;
/** A job `working` in `state.json` but `idle` in `claude agents --json` this long is stalled. */
export declare const IDLE_STALL_MS: number;
/** `raw` decoded through `schema`, or null. */
export declare function decodeOr<S extends Schema.Top>(schema: S, raw: unknown): S["Type"] | null;
/** The rows of `raw` (when it is an array) that decode through `schema`. */
export declare const decodeRows: <S extends Schema.Top>(schema: S, raw: unknown) => ReadonlyArray<S["Type"]>;
export interface InFlightCall {
    readonly kind: string;
    readonly label: string;
    readonly elapsedS: number;
    readonly stalled: boolean;
}
/** A working job's running tool calls: its unfinished `fan` entries, else its transcript's unanswered `tool_use` blocks. A job in any other state runs nothing. */
export declare function inFlightCalls(jobDir: string, nowMs: number): ReadonlyArray<InFlightCall>;
/** The status text for the session `ref` names (ends with a newline); with no `ref`, every session and its cockpit. */
export declare function loopStatus(run: Run, ref: string | undefined): Promise<string>;
