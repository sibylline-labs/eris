/**
 * brief.ts — what `eris acp` tells the agent ahead of the operator's words: the role, the doctrine and
 * profile in force, the stages to work through, and how to hand the evidence back.
 *
 * Invariants:
 *  - it names an MCP tool only when the session was handed that tool's server, and gives a fallback for
 *    one a host may not carry (a Workbench worker's `linear` server had no `submit_diff_evidence`);
 *  - it asks for gate receipts only when a login resolves; signed out, it says not to;
 *  - a one-way door is always left for a human to answer: the agent names it on an `eris-door:` line and
 *    stops, and eris asks the user (doors.ts);
 *  - a TPM is told to end a routine child report quietly and never one that needs the user.
 */

import type { AcpRole, ExecutionPolicy, SurfacesFile } from "eris/gates-contract";
import { acpTargetName } from "./contract";
import { DONE, QUIET_MARKER, type Stage } from "./stages";
import type { ChildRouting, WorkspaceRepo } from "./tpm";

export interface BriefInput {
  readonly exec: ExecutionPolicy;
  readonly doctrine: string;
  readonly stages: ReadonlyArray<Stage>;
  readonly surfaces: SurfacesFile | null;
  /** The MCP servers the host gave the session, by name. */
  readonly servers: ReadonlyArray<string>;
  readonly signedIn: boolean;
  /** The repositories a TPM coordinates; empty for the other roles. */
  readonly repos?: ReadonlyArray<WorkspaceRepo>;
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

function tpmLines(i: BriefInput): string[] {
  const repos = i.repos ?? [];
  const has = (server: string): boolean => i.servers.includes(server);
  return [
    ...(repos.length === 0
      ? ["No repository was found in this folder."]
      : ["The repositories you coordinate (path, and the `owner/name` a child's new worktree checks out):", ...repos.map((r) => `  - ${r.path}${r.repository === null ? " (no GitHub remote: a child cannot open a new worktree of it)" : `: ${r.repository}`}`)]),
    has("linear_workbench")
      ? [
          "Give each issue that will open its own pull request to its own child: call the `linear_workbench` server's `spawn_agent` with",
          '`target: "eris-loop"`, `relation: "child"`, `worktree: "new"`, `repository: "<owner/name>"` from the list above, a short `name`, and a complete `task` that starts with the issue key (the child does not see this conversation).',
          "Leave `model` out unless a line below names one for that issue; the child's own doctrine chooses it. Put any routing words a line below gives for an issue on the last line of that child's task, word for word.",
          "A repository with hooks or MCP settings waits once per device for the user to trust it: if a child stops on that, tell the user which repository and wait.",
        ].join("\n")
      : "This session has no `linear_workbench` server, so you cannot start child agents: say so if the user asks for one.",
    `A child's report reaches you as a message. When it finished routine work and needs nothing from the user, reply with only \`${QUIET_MARKER}\` on its own line.`,
    "When a child stopped with an error, waits on the user, names a step that cannot be undone, or its pull request is ready to merge, reply without that marker, so the user is told.",
  ];
}

const ROUTE_LINES_MAX = 10;

/** What this prompt adds on top of the brief: initiatives to load and words for children. Empty when it adds nothing. */
export function turnNote(input: { readonly initiatives: ReadonlyArray<string>; readonly children: ReadonlyArray<ChildRouting>; readonly signedIn: boolean }): string {
  const lines = [
    ...(input.initiatives.length === 0
      ? []
      : [
          `The user named ${input.initiatives.length === 1 ? "an initiative" : "initiatives"}: ${input.initiatives.join(", ")}. Before you plan, read ${input.initiatives.length === 1 ? "it" : "each"} with the \`linear\` server, list its projects and their open issues${input.signedIn ? ", and run `eris socrates consult --brief --project <name>` for each project (a project that is not enrolled is skipped with a WARN)" : ""}.`,
        ]),
    ...input.children.slice(0, ROUTE_LINES_MAX).map((c) => `For ${c.issue}: end its task with the line "${c.words.replaceAll('"', "'")}"${c.model === undefined ? "" : ` and pass \`model: "${c.model}"\` to \`spawn_agent\``}.`),
  ];
  return lines.length === 0 ? "" : ["[eris turn]", ...lines, "[end of eris turn]"].join("\n");
}

/** The brief as a prompt's first text block. */
export function brief(i: BriefInput): string {
  return [
    "[eris session]",
    `Agent: ${acpTargetName(i.exec.role)}. ${ROLE[i.exec.role]}`,
    `Doctrine: ${i.doctrine}. Work profile: ${i.exec.profile}.`,
    ...(i.exec.role === "loop" ? loopLines(i) : i.exec.role === "tpm" ? tpmLines(i) : []),
    i.exec.role !== "review" && i.exec.doorSignoff === "human"
      ? "Before a step that cannot be undone (a production deploy, a destructive migration, a public contract, a merge that needs a human), write `eris-door: <ISSUE-KEY> <the step>` on a line by itself, adding `sign: <url>` when a Mandate request needs signing, and end your turn. Eris asks the user and tells you their answer; only that answer is a sign-off. Never record a door-signoff receipt yourself."
      : "Name each step that cannot be undone before you take it.",
    "[end of eris session]",
  ].join("\n");
}
