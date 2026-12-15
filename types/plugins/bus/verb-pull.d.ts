/**
 * verb-pull.ts — `eris bus pull [<subject|glob>] [--since <seq|duration>] [--limit <n>] [--type <t>]
 * [--action <a>]`: print the org's recent bus events and exit. It asks the hub for a
 * replay under its own machine id (`pull-<host>`, pull.ts), filters on the
 * client, and prints a table, or with `--output json` one `bus-envelope@1` per line. It sends no
 * ack, moves no cursor and needs no daemon, session or `bus.sock`: nothing here reaches
 * `ensureFor`, `ask` or the bus directory.
 *
 * stdout carries the events only; a scan note ("older events not searched") is an `INFO` line on
 * stderr. Only the enumerated envelope columns are printed in the table, each through
 * `sanitizeDisplay`: an `actor_trust="external"` event is data, never rendered as prose.
 */
import { ErisError } from "@sibylline-labs/hera/cli";
import type { BusType, SubjectPattern } from "../../packages/bus-contract/src/index";
import type { PullFailure, PulledEvent } from "./pull";
import type { VerbContext } from "../../src/cli/gateway";
/** `--since` as typed: a seq to scan after, or a duration back from now. */
export type Since = {
    readonly kind: "seq";
    readonly seq: number;
} | {
    readonly kind: "duration";
    readonly ms: number;
};
export declare function parseSince(raw: string): Since | null;
export interface PullFilter {
    readonly pattern: SubjectPattern | null;
    readonly type: BusType | null;
    readonly action: string | null;
    /** Keep rows that occurred at or after this instant (ms since the epoch). */
    readonly notBeforeMs: number | null;
}
export declare const noFilter: PullFilter;
export declare function isFiltered(filter: PullFilter): boolean;
/** The newest `limit` events that pass `filter`, oldest first. */
export declare function selectEvents(events: readonly PulledEvent[], filter: PullFilter, limit: number): PulledEvent[];
/** The refusal that names a failed pull's fix. */
export declare function refusalFor(failure: PullFailure): ErisError;
/** The compact table: one line per event, only the enumerated envelope fields. */
export declare function renderTable(events: readonly PulledEvent[]): string;
export declare function runBusPull(args: string[], ctx: VerbContext): Promise<number>;
