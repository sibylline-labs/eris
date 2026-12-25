/**
 * verb-roster.ts — `eris bus roster [--active-within <dur>]`: the org's live
 * channel sessions, as the hub last pushed them to this directory's bus daemon. It asks the daemon
 * over bus.sock and never starts one: a fresh daemon holds no roster until the hub sends one, so
 * starting one could only print a wrong "empty".
 *
 *   text: one tab-separated line per session:
 *         session runtime state agent issue repo lane caller_session attached_at last_active_at
 *         (`-` for absent; last_active_at is last so positional readers keep their columns)
 *   json: one object `{ received_at, sessions }`
 *
 * `--active-within` keeps only the sessions whose `last_active_at` is inside the window;
 * a session with none (an older hub, or no recorded activity) is left out.
 *
 * No answer is never an empty roster: no daemon, a daemon whose hub link is not
 * connected, or no roster since the last connect each exit 1 with `bus-roster-unavailable`.
 */
import type { VerbContext } from "../../src/cli/gateway";
export declare function runBusRoster(args: string[], ctx: VerbContext): Promise<number>;
