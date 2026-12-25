/**
 * start.ts — the tracker move a Workbench `eris-loop` session makes when it starts an issue, the one
 * `eris loop launch` makes for a launched session.
 *
 * Invariants:
 *  - an issue moves to In Progress only while its state is unstarted; a started or closed issue stands;
 *  - it only warns, once, on failure: the session is already running and its turn goes on;
 *  - it runs only when a login resolved, so a standalone session changes nothing on the tracker.
 */

import { type GatesEndpoint, getIssue, transitionIssue } from "eris/gates-contract";

/** State types of an issue not started yet. */
const UNSTARTED = new Set(["triage", "backlog", "unstarted"]);

export async function moveToStarted(ep: GatesEndpoint, issue: string, warn: (line: string) => void): Promise<void> {
  const found = await getIssue(ep, issue);
  if (!found.ok) return warn(`could not move ${issue} to In Progress: ${found.failure.slug}: ${found.failure.what}`);
  if (!UNSTARTED.has(found.value.state.type)) return;
  const moved = await transitionIssue(ep, issue, { type: "started", name: "In Progress" });
  if (!moved.ok) warn(`could not move ${issue} to In Progress: ${moved.failure.slug}: ${moved.failure.what}`);
}
