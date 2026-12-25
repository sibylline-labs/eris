/**
 * handoff.ts — the one place a mandate bearer leaves eris: the stdout payload of `eris mandate request`
 * (a claim token, or the handle with `--wait`) and `eris mandate mint`, read by the caller's shell.
 *
 * Invariants:
 *  - Callers pass the verb's own `hctx` and `Redacted` values; nothing here writes to stderr or a log
 *    (rule `mandate-handoff-stdout-only` holds the call sites to that).
 *  - A bearer is revealed only into the one string handed to stdout, never returned.
 */
import type * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
/** The one thing a handoff needs of a verb's ctx: where its stdout goes. */
export interface HandoffCtx {
    readonly stdout: (text: string) => void;
}
export type HandoffField = string | number | Redacted.Redacted<string>;
/** One tab-separated line on `sink`: plain fields as is, `Redacted` fields revealed. */
export declare function emitBearerLine(hctx: HandoffCtx, fields: ReadonlyArray<HandoffField>): Effect.Effect<void>;
/**
 * One JSON object on `sink`: a top-level `Redacted` member is revealed, any other member is
 * serialised as is. Revealed before `JSON.stringify` because `Redacted` has a `toJSON` that
 * would hide it from a replacer.
 */
export declare function emitBearerJson(hctx: HandoffCtx, record: Readonly<Record<string, unknown>>): Effect.Effect<void>;
