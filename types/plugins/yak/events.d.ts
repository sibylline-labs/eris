/**
 * events.ts — `eris events list` and `eris events parked`: one org's archived events for a
 * product and UTC day, and the operator's parked lines, over `GET /v1/events` and
 * `GET /v1/events/parked`. Loaded only when `eris events` dispatches (the manifest is ./index.ts).
 *
 * The routes are reads only. The org is the bearer's: nothing here names one. `parked` is
 * the operator's read; the server answers 404 to every other org, and that is reported as
 * `events-not-found`, not hidden.
 *
 * Invariants:
 *   - `--day` is a real UTC calendar date (default: today, UTC), `--limit` a whole number
 *     in 1..500 and `--product` a lowercase word: each is refused before a request is sent.
 *   - Bodies are parsed against schemas that keep unknown keys, so `--output json` prints
 *     the server's body, and the text rendering reads only the fields below.
 *   - A page's `next_cursor` goes to stderr (stdout is payload only).
 *   - Every failure is the failure block on stderr, nothing on stdout, exit 1.
 */
import { type VerbContext } from "../../src/cli/plugin";
import { type AdminDeps } from "./yak-admin";
export type EventsSlug = "events-invalid" | "events-not-found" | "events-unavailable" | "events-unknown-command";
/** The products the archive answers for: the gateway's closed product set. A name outside it is answered 400 `invalid_query`. */
export declare const EVENT_PRODUCTS: readonly ["accounts", "yak", "graph", "socrates", "linear-proxy", "gates", "bus", "mandate"];
export declare const EVENTS_USAGE: string;
export declare const EVENTS_LIST_USAGE: string;
export declare function runEvents(args: string[], ctx: VerbContext, deps?: AdminDeps): Promise<number>;
