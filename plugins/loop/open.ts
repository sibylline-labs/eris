/**
 * open.ts — `eris loop open <ref>` (alias `attach`): focus a Rex loop's block on its server and
 * select its session and window in the connected Rex app, or attach a Rex window on demand for a
 * headless session whose runtime offers `attach`.
 *
 * Invariants:
 *  - a ref naming a legacy headless session with no attachable runtime is refused (`loop-usage`, exit 2);
 *  - a ref naming an attachable runtime session with no live Rex block (unattached, closed or exited)
 *    opens a Rex window on demand (`--multiplexer rex` rules), persists its coordinates, cleans up
 *    any prior exited block best-effort, and focuses/selects it in Rex.app; when a live Rex block
 *    already exists, `open` focuses and selects it without opening a duplicate;
 *  - a ref naming only a registered Workbench session opens a new Rex window at its checkout
 *    (workbench.ts); a ref naming a loop opens that loop, whatever else the ref names;
 *  - when a ref names several sessions, the single working one wins; two working or several
 *    finished matches refuse with `loop-session-ambiguous`;
 *  - both `rex focus` and `rex do session.select` run by immutable coordinates (`-S`, `session_id`,
 *    `window_id`, `block_id`), never by mutable label.
 */

import { randomBytes } from "node:crypto";
import { statSync } from "node:fs";
import { sessionAmbiguous } from "./claude";
import { childEnv, type Run, runtimeEnv } from "./deps";
import { launchFailed, usage } from "./failure";
import { loopOf } from "./names";
import {
  openRexWindow,
  resolveMultiplexer,
  REX_SESSION_DEFAULT,
  rexClose,
  type RexCoords,
  rexOpenInApp,
  rexUnsetNames,
  writeRexRecord,
} from "./rex";
import { isWorking, matchSessions, notFound, rexCoordsOf, sessionIdOf, sessionNameOf } from "./sessions";
import { sessionReceipt } from "./stop";
import { openWorkbench, workbenchMatches } from "./workbench";

export interface Opened {
  readonly session: string;
  readonly name: string;
  readonly rex: RexCoords;
  /** The Rex host the loop runs on, when it is not this machine. */
  readonly host?: string;
}

/** Existing `raw` directory, else `fallback`. */
export function existingDir(raw: string | undefined, fallback: string): string {
  const clean = (raw ?? "").trim();
  if (clean === "") return fallback;
  try {
    return statSync(clean).isDirectory() ? clean : fallback;
  } catch {
    return fallback;
  }
}

/** `opened <ISSUE> → loop <slug> · <id> · <block_id>[ · on <host>]` for a loop session, else `opened <name|id> · <id> · <block_id>`. */
export const openReceipt = (r: Opened, legacyPrefixes: ReadonlyArray<string>): string =>
  `${sessionReceipt("opened", r.session, r.name, legacyPrefixes)} · ${r.rex.block_id}${r.host !== undefined ? ` · on ${r.host}` : ""}`;

/** Focus the Rex block for `ref` and select its tab in the connected Rex app, or the one labelled `app` (attaching on demand when supported). */
export async function openLoop(run: Run, ref: string | undefined, app?: string): Promise<Opened> {
  const clean = ref?.trim() ?? "";
  if (clean === "") usage("open requires <session id|name|ISSUE>");
  const matches = await matchSessions(run, clean);
  const workbench = workbenchMatches(run, clean);
  if (matches.length === 0 && workbench.length > 0) return openWorkbench(run, clean, workbench, app);
  if (matches.length === 0) notFound(run, clean);
  let target = matches[0]!;
  if (matches.length > 1) {
    const working = matches.filter(isWorking);
    if (working.length === 1) target = working[0]!;
    else sessionAmbiguous(clean, matches.map(sessionIdOf));
  }
  const id = sessionIdOf(target);
  const name = sessionNameOf(target) || id;

  if (target.kind === "runtime" && target.rt.attach !== undefined) {
    if (target.rex !== undefined && target.rex.state.kind === "live") {
      await rexOpenInApp(run, target.rex.rec.rex, app);
      return { session: id, name, rex: target.rex.rec.rex };
    }
    if (target.rex === undefined || target.rex.state.kind === "closed" || target.rex.state.kind === "exited") {
      const host = (await resolveMultiplexer(run, "rex"))!;
      const cwd = existingDir(target.session.cwd ?? target.rex?.rec.cwd, run.cwd);
      const attachArgv = target.rt.attach(runtimeEnv(run, cwd), { id, cwd });
      if (attachArgv === null) launchFailed(`runtime '${target.runtime}' returned no command to attach in Rex`);
      const env = childEnv(run.env, run.scrub);
      const unset = rexUnsetNames(run.env, run.scrub, env);
      const l = loopOf(name, run.legacyPrefixes);
      const windowLabel = l !== null ? `${l.slug}-${l.issue}` : name;
      const sessionLabel = target.rex?.rec.rex_session ?? REX_SESSION_DEFAULT;
      const coords = await openRexWindow(run, {
        host,
        sessionLabel,
        windowLabel,
        cwd,
        argv: attachArgv,
        env,
        unset,
        idempotencyKey: `eris-loop-open:${target.runtime}:${id}:${randomBytes(6).toString("hex")}`,
      });
      const createdAt = new Date(run.now()).toISOString().replace(/\.\d{3}Z$/, "+00:00");
      writeRexRecord(run, {
        id,
        name,
        runtime: target.runtime,
        cwd,
        model: target.rex?.rec.model ?? "",
        created_at: createdAt,
        rex: coords,
        rex_session: sessionLabel,
      });
      if (target.rex?.state.kind === "exited") {
        try {
          await rexClose(run, target.rex.rec.rex);
        } catch {
          // old exited TUI block cleanup is best effort after the new window is live
        }
      }
      await rexOpenInApp(run, coords, app);
      return { session: id, name, rex: coords };
    }
  }

  const coords = rexCoordsOf(target);
  if (coords === undefined && workbench.length > 0) return openWorkbench(run, clean, workbench, app);
  if (coords === undefined) {
    usage(
      `session ${id} (${name}) is not running in Rex`,
      "Only loops launched in Rex (or runtimes with Rex attach) can be opened in Rex; use 'eris loop status <ref>' to inspect a headless session.",
    );
  }
  await rexOpenInApp(run, coords, app);
  return { session: id, name, rex: coords };
}
