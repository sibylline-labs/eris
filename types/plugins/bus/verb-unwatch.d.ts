/**
 * verb-unwatch.ts — `eris bus unwatch <subject|glob>... | --all [--session <pid>] [--session-key <key>]`
 *: remove one or more patterns (or all patterns with `--all`) from both the live
 * attached session in `sessions` and `session_patterns` in `bus.sqlite`, leaving `handled` acks
 * intact. stdout is `<pid>\t<pattern>` per removed pattern (or `<pid>\t--all\t<count>` when `--all`
 * removes > 0; 0 lines when `--all` removes 0 or a named pattern was already absent).
 */
import type { VerbContext } from "../../src/cli/gateway";
export declare function runBusUnwatch(args: string[], ctx: VerbContext): Promise<number>;
