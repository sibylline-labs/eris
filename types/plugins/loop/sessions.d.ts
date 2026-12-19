/**
 * sessions.ts — a `<ref>` resolved over every runtime a run has: the built-in Claude Code jobs
 * (claude.ts), the Rex session index (rex.ts) and each supplied runtime's `find` (runtime.ts,
 * docs/LOOP.md#distribution-seams).
 *
 * Invariants:
 *  - the Claude jobs resolve in their own tiers (`matchJobs`); a supplied runtime's matches and
 *    Rex sessions join them, so an issue key names a loop whichever runtime or multiplexer runs it;
 *  - a supplied runtime session with a matching Rex index record resolves as ONE `{kind: "runtime",
 *    ..., rex}` entry (never duplicated into a second `{kind: "rex"}` entry); a ref naming its Rex
 *    `block_id` resolves back to that runtime session too;
 *  - `findSession` (stop, resume): more than one match across all runtimes is
 *    `loop-session-ambiguous`, none is `loop-session-not-found`;
 *  - with an empty Rex index no verb runs `rex`.
 */
import { type ClaudeJob } from "./claude";
import { type Run } from "./deps";
import { type RexBlockState, type RexCoords, type RexRecord } from "./rex";
import type { LoopRuntime, LoopRuntimeSession } from "./runtime";
/** A Rex terminal attached to a supplied runtime's session. */
export interface RexAttachment {
    readonly rec: RexRecord;
    readonly state: RexBlockState;
}
/** A session a ref named: a legacy Claude job, a Rex-hosted session, or a supplied runtime's session (optionally attached in Rex). */
export type LoopSession = {
    readonly kind: "claude";
    readonly job: ClaudeJob;
} | {
    readonly kind: "rex";
    readonly rec: RexRecord;
    readonly state: RexBlockState;
} | {
    readonly kind: "runtime";
    readonly runtime: string;
    readonly rt: LoopRuntime;
    readonly session: LoopRuntimeSession;
    readonly rex?: RexAttachment;
};
export declare const sessionIdOf: (s: LoopSession) => string;
export declare const sessionNameOf: (s: LoopSession) => string;
export declare const sessionStateOf: (s: LoopSession) => string;
export declare const isWorking: (s: LoopSession) => boolean;
export declare const rexCoordsOf: (s: LoopSession) => RexCoords | undefined;
/** Every session `ref` names: the Claude jobs' first matching tier, each runtime's matches, and Rex sessions (deduplicated with supplied runtimes). */
export declare function matchSessions(run: Run, ref: string): Promise<ReadonlyArray<LoopSession>>;
/** No session matched `ref`. */
export declare const notFound: (run: Run, ref: string) => never;
/** The one session `ref` names; several is `loop-session-ambiguous`, none `loop-session-not-found`. */
export declare function findSession(run: Run, ref: string): Promise<LoopSession>;
