/**
 * brief.ts — what `eris acp` tells the agent ahead of the operator's words: the role, the doctrine and
 * profile in force, the stages to work through, and how to hand the evidence back.
 *
 * Invariants:
 *  - it names an MCP tool only when the session was handed that tool's server, and gives a fallback for
 *    one a host may not carry (a Workbench worker's `linear` server had no `submit_diff_evidence`);
 *  - it asks for gate receipts only when a login resolves; signed out, it says not to;
 *  - a one-way door is always left for a human to answer in the chat.
 */

import type { AcpRole, ExecutionPolicy, SurfacesFile } from "eris/gates-contract";
import { DONE, type Stage } from "./stages";
import { acpTargetName } from "./contract";

export interface BriefInput {
  readonly exec: ExecutionPolicy;
  readonly doctrine: string;
  readonly stages: ReadonlyArray<Stage>;
  readonly surfaces: SurfacesFile | null;
  /** The MCP servers the host gave the session, by name. */
  readonly servers: ReadonlyArray<string>;
  readonly signedIn: boolean;
}

/** The most surfaces, and globs of one surface, a brief lists. */
const SURFACES_MAX = 20;
const GLOBS_MAX = 8;

const ROLE: Readonly<Record<AcpRole, string>> = {
  loop: "You work one issue from its description to a pull request, in this worktree.",
  tpm: "You coordinate work across issues from this folder. The folder is the user's own: do not commit, discard or stash what is in it.",
  review: "You review a pull request. Do not edit files, commit or push; report what you find with the file and line.",
};

const listed = (surfaces: SurfacesFile): string[] => {
  const all = Object.entries(surfaces.surfaces);
  return [
    ...all.slice(0, SURFACES_MAX).map(([name, s]) => `  - ${name}: ${s.paths.slice(0, GLOBS_MAX).join(", ")}${s.paths.length > GLOBS_MAX ? ", ..." : ""}`),
    ...(all.length > SURFACES_MAX ? [`  - and ${all.length - SURFACES_MAX} more in .claude/surfaces.yml`] : []),
  ];
};

function loopLines(i: BriefInput): string[] {
  const has = (server: string): boolean => i.servers.includes(server);
  const evidence = [
    ...(has("linear") ? ["if the `linear` server has a `submit_diff_evidence` tool, call it with what you ran and what it showed; if it has none, put that evidence in the pull request's description"] : []),
    ...(has("linear_workbench") ? ["call the `linear_workbench` server's `monitor_pull_request` tool with the pull request's URL"] : []),
  ];
  return [
    "Work through these stages in order:",
    ...i.stages.map((s) => `  - ${s.id}: ${s.title}`),
    `When you start a stage, write \`eris-stage: <id>\` on a line by itself, and \`eris-stage: ${DONE}\` once the last one is finished. The user sees these as a live plan, so write one only when it is true.`,
    ...(i.surfaces === null || Object.keys(i.surfaces.surfaces).length === 0
      ? []
      : ["This repository registers these surfaces. If the change comes to touch one and the profile is spine, say so and continue on the deep profile:", ...listed(i.surfaces)]),
    `Once the pull request is open${evidence.length === 0 ? ", say in your last message what you verified and how." : `: ${evidence.join("; then ")}.`}`,
    "Evidence is what you observed: quote the command and its result, and say plainly what you did not check. Never put a credential in it.",
    i.signedIn
      ? "Record each gate stage as you pass it: `eris gate record <stage> --issue <KEY> --verdict PASS --artifact <file>`. If that fails, say so and carry on."
      : "Nobody is signed in to eris here, so record no gate receipts and run no eris command that needs a login.",
  ];
}

/** The brief as a prompt's first text block. */
export function brief(i: BriefInput): string {
  return [
    "[eris session]",
    `Agent: ${acpTargetName(i.exec.role)}. ${ROLE[i.exec.role]}`,
    `Doctrine: ${i.doctrine}. Work profile: ${i.exec.profile}.`,
    ...(i.exec.role === "loop" ? loopLines(i) : []),
    i.exec.doorSignoff === "human"
      ? "Before a step that cannot be undone (a production deploy, a destructive migration, a public contract), stop and ask the user in the chat. Only their explicit yes is a sign-off."
      : "Name each step that cannot be undone before you take it.",
    "[end of eris session]",
  ].join("\n");
}
