/**
 * verb-reads.ts — the hub reads over HTTP: `eris bus machines` (`GET /v1/bus/machines`) lists the
 * org's bus machines, and `eris bus recent [--limit <n>]` (`GET /v1/bus/recent`) lists the newest
 * events' headers. Both authenticate with the `eris login` bearer and need no daemon, session or
 * `bus.sock`; nothing is acked or moved.
 *
 * The server decides whose rows are shown: an org admin sees every member's machines and a member
 * their own, and a pull request event is withheld from a member who cannot read its repo.
 *
 * stdout is one tab-separated line per row, or with `--output json` one object; diagnostics go to
 * stderr. Text the hub sent is printed through `sanitizeDisplay`.
 */
import type { VerbContext } from "../../src/cli/gateway";
/** List the org's bus machines. */
export declare function runBusMachines(args: string[], ctx: VerbContext): Promise<number>;
/** List the newest events' headers. */
export declare function runBusRecent(args: string[], ctx: VerbContext): Promise<number>;
