/**
 * capacity.ts — how many loops this machine runs, how many it may, and whether its memory allows one more:
 * `eris loop capacity`, and the cap `eris loop launch --max-loops` enforces (docs/LOOP.md#capacity).
 *
 * A machine measures only itself. Another host is measured by its own eris (place.ts).
 *
 * The same database holds one row per (issue, loop) while an unforced launch of it is starting, so two
 * launches cannot both pass the live-session check before either session exists (holdLaunch).
 *
 * A capped launch takes a ticket: a row in `~/.eris/loop/starting.db`, numbered in the order they were taken
 * and removed when the launch ends. It then counts the older tickets first and the live sessions second, so
 * a launch that finishes between the two reads is counted twice, never missed.
 *
 * Invariants:
 *  - capped launches on one machine never bring it over the cap, however many start at once; under
 *    contention one may be refused while a slot is still free;
 *  - a launch with no cap takes no ticket, so a capped one counts it only once its session exists;
 *  - a Rex session that cannot be asked about counts as live;
 *  - unknown memory pressure never refuses, and a `warn` level does not either;
 *  - at most one unforced launch of a loop on an issue is starting on one machine at a time.
 */
import * as Schema from "effect/Schema";
import { type Run } from "./deps";
import { type RexBlockState, type RexRecord } from "./rex";
/** Loops one machine runs at once when nothing sets a cap: a starting guess for a 16 GB laptop, not a measured limit. */
export declare const DEFAULT_MAX_LOOPS = 10;
declare const HostPolicy: Schema.Struct<{
    /** Loops at once; 0 keeps `--host auto` off the machine. */
    readonly max_loops: Schema.optionalKey<Schema.Int>;
    /** The only runtimes `--host auto` may place there. */
    readonly runtimes: Schema.optionalKey<Schema.$Array<Schema.String>>;
    /** The only repositories, as `owner/repo`, `--host auto` may place there. */
    readonly repos: Schema.optionalKey<Schema.$Array<Schema.String>>;
}>;
export type HostPolicy = typeof HostPolicy.Type;
export interface HostsPolicy {
    /** What the file says of the host called `label`, in any case. */
    readonly of: (label: string) => HostPolicy;
    readonly cloudOverflow: boolean;
}
export declare const hostsFile: (home: string) => string;
/** `~/.eris/hosts.json`; no file is no policy, and one that cannot be read or does not decode is refused. */
export declare function readHostsPolicy(home: string): HostsPolicy;
/** `--max-loops`'s value; anything but a whole number from 0 to 1000 is `loop-usage`. */
export declare function normaliseMaxLoops(raw: string | undefined): number | undefined;
/** This machine's cap: the lower of its own `local.max_loops` and the one a launcher passed. */
export declare function capOf(home: string, passed: number | undefined): number;
export interface RexLoop {
    readonly rec: RexRecord;
    readonly slug: string;
    readonly state: RexBlockState;
    /** This machine's ledger holds the issue's claim for this very session. */
    readonly claimed: boolean;
}
/** The recorded Claude loops in Rex that `want` picks, with what Rex says of each; runs no `rex` when none is recorded. */
export declare function rexLoops(run: Run, want: (l: {
    readonly slug: string;
    readonly issue: string;
}) => boolean): Promise<ReadonlyArray<RexLoop>>;
export interface Ticket {
    /** Launches that took a ticket before this one and are still at it. */
    readonly older: number;
    readonly drop: () => void;
}
/**
 * Reserve (`issue`, `slug`) for the launch in progress, or refuse with `loop-usage` while another launch
 * on this machine holds it. The caller drops it once the loop's session exists or the launch has failed.
 */
export declare function holdLaunch(run: Run, issue: string, slug: string): Pick<Ticket, "drop">;
export declare const PRESSURES: readonly ["normal", "warn", "critical"];
export type Pressure = (typeof PRESSURES)[number];
/** macOS `kern.memorystatus_vm_pressure_level`: 1 normal, 2 warn, 4 critical. */
export declare const darwinPressure: (text: string) => Pressure | null;
/** Linux `/proc/meminfo`: under a tenth of the memory available is `warn`, under a twentieth `critical`. */
export declare function linuxPressure(meminfo: string): Pressure | null;
/** One machine's load, as `loop capacity --output json` prints it. */
export declare const Capacity: Schema.Struct<{
    readonly loops: Schema.Int;
    /** Capped launches in progress, whose sessions may not be counted in `loops` yet. */
    readonly starting: Schema.Int;
    readonly max_loops: Schema.Int;
    /** null when this machine does not say. */
    readonly memory: Schema.NullOr<Schema.Literals<readonly ["normal", "warn", "critical"]>>;
    /** The runtimes a loop can use there. */
    readonly runtimes: Schema.$Array<Schema.String>;
    /** Whether a login serves the directory it was asked in. */
    readonly signed_in: Schema.Boolean;
}>;
export type Capacity = typeof Capacity.Type;
/** Why the machine takes no more loops, or null when it has room. */
export declare function fullBecause(c: Pick<Capacity, "loops" | "starting" | "max_loops" | "memory">): string | null;
/** This machine's load, for the org `cwd` acts as. */
export declare function capacityHere(run: Run, passed: number | undefined, cwd?: string): Promise<Capacity>;
/**
 * Hold one of this machine's slots for the launch in progress, or refuse with `loop-no-capacity`. The
 * caller drops the ticket once the loop's session exists or the launch has failed.
 */
export declare function takeSlot(run: Run, passed: number): Promise<Ticket>;
export {};
