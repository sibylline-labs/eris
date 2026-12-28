/**
 * The bus machine ids this eris connects as: the daemon's `<host slug>-<8 hex>` and `eris bus pull`'s
 * `pull-<host slug>`. The slug is lowercase `[a-z0-9-]`, at most `HOST_SLUG_MAX` characters, `host`
 * when empty; the id is decoded through `BusMachineId`, so a result is always one the hub accepts.
 */
import * as Result from "effect/Result";
import { BusMachineId } from "../../packages/bus-contract/src/index";
/** The daemon's machine id, minted once per bus store: `<host slug>-<8 hex>`. */
export declare function daemonMachineId(hostname: string, hex8: string): Result.Result<BusMachineId, unknown>;
/** This device's id, from `<home>/.eris/device-id`; null when there is none to read. The bus only reads it. */
export declare function readDeviceId(home: string): string | null;
/** The id `eris bus pull` connects as: one hub subscriber row per member and host, never the daemon's. */
export declare function pullMachineId(hostname: string): BusMachineId;
