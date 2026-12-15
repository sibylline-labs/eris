/**
 * verb-handoff.ts — `eris bus pause` and `eris bus resume --channel-session <id>`: hold a bound
 * session while a tool moves it to another machine, and take it back (session-sync.ts has the states).
 * stdout is `<session>\t<state>`, or `{session, state}` with `--output json`.
 *
 * `pause` never starts a daemon: with none running nothing is delivered to the session. `resume` starts
 * one, because the session hears nothing until a daemon attaches it.
 */
import type { VerbContext } from "../../src/cli/gateway";
export declare const runBusPause: (args: string[], ctx: VerbContext) => Promise<number>;
export declare const runBusResume: (args: string[], ctx: VerbContext) => Promise<number>;
