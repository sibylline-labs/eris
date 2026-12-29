/**
 * place.ts — `eris loop launch --host auto` and `eris loop capacity`: measure this machine and every Rex
 * host, rank the ones with room, and hand the launch to the least loaded (docs/LOOP.md#auto-placement).
 *
 * This file launches nothing itself. `launchAuto` is handed launch.ts's own launch as `place` and calls it
 * with a host's name, so a placed launch is the one `--host <that name>` runs.
 *
 * Invariants:
 *  - a host is measured by its own eris (`loop capacity`), all at once, each step under its own deadline; one
 *    that is asleep, unreachable or unfit is one line on stderr and never fails the launch;
 *  - every placed launch carries the cap, which its machine checks again before it claims, so a host that
 *    filled up since it was measured refuses and the next one is tried;
 *  - any other refusal ends the launch: a loop may exist by then, and a second must not;
 *  - a cloud run is started only when `overflow` says it was asked for, and only once no host took the loop.
 */
import { Capacity } from "./capacity";
import { type Run } from "./deps";
import type { Launched } from "./launch";
/** A machine that answered, or why it was passed over. */
export type HostLoad = ({
    readonly host: string;
} & Capacity & {
    readonly skipped?: string;
}) | {
    readonly host: string;
    readonly skipped: string;
};
type Measured = Extract<HostLoad, Capacity>;
/** Where `--host auto` put a loop, and what every machine said. */
export interface Placement {
    readonly host: string;
    readonly hosts: ReadonlyArray<HostLoad>;
}
/** This machine's load. */
export declare const measureHere: (run: Run, maxLoops?: number, cwd?: string) => Promise<Measured>;
/** This machine and every Rex host, measured at once, this machine first. */
export declare function measureAll(run: Run, cwd: string | null, maxLoops?: number): Promise<ReadonlyArray<HostLoad>>;
/** One Rex host's load, or its refusal. */
export declare function measureHost(run: Run, label: string, maxLoops?: number): Promise<HostLoad>;
/** Least loaded first: machines short of memory last, then the smaller share of the cap in use, then the order given. */
export declare function rank<L extends Pick<Capacity, "loops" | "starting" | "max_loops" | "memory">>(loads: ReadonlyArray<L>): ReadonlyArray<L>;
export interface AutoLaunch {
    readonly cwd: string;
    readonly runtime: string;
    /** `--max-loops`, which lowers every machine's cap. */
    readonly maxLoops: number | undefined;
    /** Whether a paid cloud run may take the loop when no host does. */
    readonly overflow: boolean;
    /** This build can start the runtime only in the cloud, so no machine is measured. */
    readonly cloudOnly: boolean;
    /** Launch on the host so named, with its cap; `HOST_DEMETER` takes none. */
    readonly place: (host: string, maxLoops: number | undefined) => Promise<Launched>;
}
/** Launch on the least loaded machine that takes the loop, else in the cloud when that was asked for, else refuse. */
export declare function launchAuto(run: Run, o: AutoLaunch): Promise<Launched>;
/** `loop capacity`'s text: one line a machine. */
export declare const loadLine: (l: HostLoad) => string;
export {};
