/**
 * verb-duck.ts — `eris bus duck --repo <owner/name> --title <title> [--active-within <dur>] [<text>]`:
 * publish one `duck.context` announcement on `repo:<owner/name>`, the passive channel a session reads
 * as context and never wakes for.
 *
 * Invariants:
 *  - The message is always `duck.context` delivered as `context`: a duck never wakes a session.
 *  - `--repo` is required and never defaulted from the working directory: a duck
 *    that reaches the wrong repo's sessions is worse than a refusal.
 *  - `bus-channel@1` has no TTL field, so the announcement's 4 h life is the `expires` line of its
 *    body, which a reader honours; the hub keeps the frame for its own 24 h.
 *
 * Publishing, screening and output are `publish.ts`'s, shared with `eris bus send`.
 */
import type { VerbContext } from "../../src/cli/gateway";
/** How long a duck announcement stays current, in milliseconds. */
export declare const DUCK_TTL_MS: number;
/** The body a duck frame carries: the title, the moment it stops being current, then the text. */
export declare function duckBody(title: string, text: string, now: Date): string;
export interface BusDuckDeps {
    /** The text stdin would carry; tests inject it. */
    readonly stdin?: string;
    readonly now?: () => Date;
}
export declare function runBusDuck(args: string[], ctx: VerbContext, deps?: BusDuckDeps): Promise<number>;
