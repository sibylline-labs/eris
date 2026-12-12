/**
 * open.ts — `eris loop open <ref>` (alias `attach`): focus a Rex loop's block on its server and
 * select its session and window in the connected Rex app.
 *
 * Invariants:
 *  - a ref naming a legacy headless session (no Rex coordinates) is refused (`loop-usage`, exit 2);
 *  - a ref naming only a registered Workbench session opens a new Rex window at its checkout
 *    (workbench.ts); a ref naming a Rex loop opens that loop, whatever else the ref names;
 *  - when a ref names several sessions, the single working one wins; two working or several
 *    finished matches refuse with `loop-session-ambiguous`;
 *  - both `rex focus` and `rex do session.select` run by immutable coordinates (`-S`, `session_id`,
 *    `window_id`, `block_id`), never by mutable label.
 */

import { sessionAmbiguous } from "./claude";
import type { Run } from "./deps";
import { usage } from "./failure";
import { type RexCoords, rexOpenInApp } from "./rex";
import { isWorking, matchSessions, notFound, rexCoordsOf, sessionIdOf, sessionNameOf } from "./sessions";
import { sessionReceipt } from "./stop";
import { openWorkbench, workbenchMatches } from "./workbench";

export interface Opened {
  readonly session: string;
  readonly name: string;
  readonly rex: RexCoords;
}

/** `opened <ISSUE> → loop <slug> · <id> · <block_id>` for a loop session, else `opened <name|id> · <id> · <block_id>`. */
export const openReceipt = (r: Opened, legacyPrefixes: ReadonlyArray<string>): string =>
  `${sessionReceipt("opened", r.session, r.name, legacyPrefixes)} · ${r.rex.block_id}`;

/** Focus the Rex block for `ref` and select its tab in the connected Rex app. */
export async function openLoop(run: Run, ref: string | undefined): Promise<Opened> {
  const clean = ref?.trim() ?? "";
  if (clean === "") usage("open requires <session id|name|ISSUE>");
  const matches = await matchSessions(run, clean);
  const workbench = workbenchMatches(run, clean);
  if (matches.length === 0 && workbench.length > 0) return openWorkbench(run, clean, workbench);
  if (matches.length === 0) notFound(run, clean);
  let target = matches[0]!;
  if (matches.length > 1) {
    const working = matches.filter(isWorking);
    if (working.length === 1) target = working[0]!;
    else sessionAmbiguous(clean, matches.map(sessionIdOf));
  }
  const coords = rexCoordsOf(target);
  const id = sessionIdOf(target);
  const name = sessionNameOf(target) || id;
  if (coords === undefined && workbench.length > 0) return openWorkbench(run, clean, workbench);
  if (coords === undefined) {
    usage(
      `session ${id} (${name}) is not running in Rex`,
      "Only loops launched in Rex can be opened in Rex; use 'eris loop status <ref>' to inspect a headless session.",
    );
  }
  await rexOpenInApp(run, coords);
  return { session: id, name, rex: coords };
}
