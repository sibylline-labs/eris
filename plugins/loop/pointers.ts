/**
 * pointers.ts — this machine's record of each loop it launched on another host or in the cloud: which host
 * runs the session and where in Rex it is (docs/LOOP.md#hosts).
 *
 * One file per session, `~/.eris/loop/pointers/<session>.json`. It is not a claim: the host that runs the
 * loop holds the claim and its ledger entry, and `stop` and `reap` here release only what
 * `~/.eris/loop/claims/` names, so a pointer never lives there. The verbs that follow it are in route.ts. A
 * cloud run (`host` is `demeter`) has no eris of its own to hold a claim, so its claim is in the ledger here.
 *
 * Invariants:
 *  - a pointer outlives the hand-back, since the session can still be read and resumed. It goes only when
 *    the host says the session was stopped or is gone, never because the host did not answer;
 *  - a record is written whole and owner-only (dir 0700, file 0600);
 *  - `rex.server` is the host's label, the name `rex -S` reaches it by from this machine; for a cloud run it
 *    is the server here that shows the run;
 *  - a record that does not decode reads as absent.
 */

import { readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import * as Schema from "effect/Schema";
import { RexCoords } from "./claims";
import type { Run } from "./deps";
import { ISSUE_RE } from "./names";
import { decodeOr, parseJson, writeOwnerOnly } from "./rex";

export const LoopPointer = Schema.Struct({
  issue: Schema.String,
  loop: Schema.String,
  /** The session's name on its host, `eris-loop-<slug>-<issue>`. */
  name: Schema.String,
  runtime: Schema.String,
  model: Schema.String,
  session_id: Schema.String,
  /** The Rex host's label, or `demeter`. */
  host: Schema.String,
  /** The repo's checkout on the host; for a cloud run, the one here it was launched from. */
  cwd: Schema.String,
  /** The org a cloud run was started in; absent on a Rex host's pointer, and when the bearer named none. */
  org: Schema.optionalKey(Schema.String),
  created_at: Schema.String,
  /** The claim the launch took on the host; absent for an unclaimed launch. */
  claim_id: Schema.optionalKey(Schema.String),
  /** Where its Rex window was when it was launched or last opened; absent when it ran headless. */
  rex: Schema.optionalKey(RexCoords),
});
export type LoopPointer = typeof LoopPointer.Type;

export const pointersDir = (home: string): string => join(home, ".eris", "loop", "pointers");

const pointerFile = (home: string, session: string): string => join(pointersDir(home), `${session.replace(/[^A-Za-z0-9._-]/g, "_")}.json`);

/** Record a loop on another host; a failure only warns, since the loop is already running there. */
export function writePointer(run: Run, pointer: LoopPointer): void {
  try {
    writeOwnerOnly(pointersDir(run.home), pointerFile(run.home, pointer.session_id), JSON.stringify(pointer));
  } catch (e) {
    run.warn(`eris loop: could not record session ${pointer.session_id} on ${pointer.host}: ${(e as Error).message}`);
  }
}

/** Forget a session on another host. The session itself is untouched. */
export function dropPointer(home: string, session: string): void {
  rmSync(pointerFile(home, session), { force: true });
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

/** The pointers `ref` names, in the first tier that matches: session id (or block id), then exact name, then issue key. */
export function matchPointers(home: string, ref: string): ReadonlyArray<LoopPointer> {
  const clean = ref.trim();
  if (clean === "") return [];
  const all = listPointers(home);
  const byId = all.filter((p) => p.session_id === clean || p.rex?.block_id === clean);
  if (byId.length > 0) return byId;
  const byName = all.filter((p) => p.name.toLowerCase() === clean.toLowerCase());
  if (byName.length > 0) return byName;
  return ISSUE_RE.test(clean) ? all.filter((p) => p.issue === clean.toUpperCase()) : [];
}
