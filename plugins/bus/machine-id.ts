/**
 * The bus machine ids this eris connects as: the daemon's `<host slug>-<8 hex>` and `eris bus pull`'s
 * `pull-<host slug>`. The slug is lowercase `[a-z0-9-]`, at most `HOST_SLUG_MAX` characters, `host`
 * when empty; the id is decoded through `BusMachineId`, so a result is always one the hub accepts.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as Result from "effect/Result";
import { HeraSchema } from "@sibylline-labs/hera/core";
import { BusMachineId } from "eris/bus-contract";

const HOST_SLUG_MAX = 40;
const decodeMachineId = HeraSchema.decodeResult(BusMachineId);

function hostSlug(hostname: string): string {
  const slug = hostname
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, HOST_SLUG_MAX)
    .replace(/^-+|-+$/g, "");
  return slug === "" ? "host" : slug;
}

/** The daemon's machine id, minted once per bus store: `<host slug>-<8 hex>`. */
export function daemonMachineId(hostname: string, hex8: string): Result.Result<BusMachineId, unknown> {
  return decodeMachineId(`${hostSlug(hostname)}-${hex8}`);
}

/** The longest device id read, in characters. */
const DEVICE_ID_MAX = 200;

/** This device's id, from `<home>/.eris/device-id`; null when there is none to read. The bus only reads it. */
export function readDeviceId(home: string): string | null {
  let id: string;
  try {
    id = readFileSync(join(home, ".eris", "device-id"), "utf8").trim();
  } catch {
    return null;
  }
  return id === "" || id.length > DEVICE_ID_MAX ? null : id;
}

/** The id `eris bus pull` connects as: one hub subscriber row per member and host, never the daemon's. */
export function pullMachineId(hostname: string): BusMachineId {
  return Result.getOrThrow(decodeMachineId(`pull-${hostSlug(hostname)}`));
}
