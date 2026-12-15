/**
 * verb-status.ts — `eris bus status`: what the running bus daemon is, so a stray or stale one
 * is visible. It asks the daemon over bus.sock and never starts one.
 *
 *   text: one `key  value` line per fact, then one line per session (`<pid>[ (<key>)]  <patterns>`)
 *   json: one object, the daemon's status reply plus `dir`
 */
import type { VerbContext } from "../../src/cli/gateway";
export declare function runBusStatus(args: string[], ctx: VerbContext): Promise<number>;
