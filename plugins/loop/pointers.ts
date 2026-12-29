/**
 * pointers.ts — this machine's record of each loop it launched on another host: which host runs the
 * session and where in that host's Rex it is (docs/LOOP.md#hosts).
 *
 * One file per session, `~/.eris/loop/pointers/<session>.json`. It is not a claim: the host that runs the
 * loop holds the claim and its ledger entry, and `stop` and `reap` here release only what
 * `~/.eris/loop/claims/` names, so a pointer never lives there.
 *
 * Invariants:
 *  - a record is written whole and owner-only (dir 0700, file 0600);
 *  - `rex.server` is the host's label, the name `rex -S` reaches it by from this machine;
 *  - a record that does not decode reads as absent.
 */

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import * as Schema from "effect/Schema";
import { RexCoords } from "./claims";
import type { Run } from "./deps";
import { decodeOr, parseJson, writeOwnerOnly } from "./rex";

export const LoopPointer = Schema.Struct({
  issue: Schema.String,
  loop: Schema.String,
  /** The session's name on its host, `eris-loop-<slug>-<issue>`. */
  name: Schema.String,
  runtime: Schema.String,
  model: Schema.String,
  session_id: Schema.String,
  /** The Rex host's label. */
  host: Schema.String,
  /** The repo's checkout on the host. */
  cwd: Schema.String,
  created_at: Schema.String,
  /** The claim the host holds for the loop; absent for an unclaimed launch. */
  claim_id: Schema.optionalKey(Schema.String),
  /** Absent when the session runs headless on the host. */
  rex: Schema.optionalKey(RexCoords),
});
export type LoopPointer = typeof LoopPointer.Type;

export const pointersDir = (home: string): string => join(home, ".eris", "loop", "pointers");

/** Record a loop on another host; a failure only warns, since the loop is already running there. */
export function writePointer(run: Run, pointer: LoopPointer): void {
  const dir = pointersDir(run.home);
  try {
    writeOwnerOnly(dir, join(dir, `${pointer.session_id.replace(/[^A-Za-z0-9._-]/g, "_")}.json`), JSON.stringify(pointer));
  } catch (e) {
    run.warn(`eris loop: could not record session ${pointer.session_id} on ${pointer.host}: ${(e as Error).message}`);
  }
}

/** Every pointer that decodes, sorted by file name. */
export function listPointers(home: string): ReadonlyArray<LoopPointer> {
  let names: string[];
  try {
    names = readdirSync(pointersDir(home)).filter((f) => f.endsWith(".json") && !f.startsWith(".")).sort();
  } catch {
    return [];
  }
  return names.flatMap((f) => {
    try {
      return decodeOr(LoopPointer, parseJson(readFileSync(join(pointersDir(home), f), "utf8"))) ?? [];
    } catch {
      return [];
    }
  });
}
