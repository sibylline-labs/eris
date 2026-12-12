/**
 * stages.ts — a loop's plan: the work profile's stages as ACP `plan` entries, and the line the agent
 * writes to say which stage it is on.
 *
 * The runtime sends no plan of its own, so the agent is asked to write `eris-stage: <id>` on a line by
 * itself when it starts a stage. The line is taken out of the message and moves the live plan. It is what
 * the agent says, shown to the operator; a gate receipt is what proves a stage.
 *
 * Invariants:
 *  - text that is not a stage line reaches the host whole and in order, however it was split into
 *    chunks; only a line that may still become one is held, and `flush` lets go of it;
 *  - a plan starts with every entry pending: nothing is shown as begun before the agent says so.
 */

import { HeraSchema } from "@sibylline-labs/hera/schema";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { gateMode, type GateDoctrinePolicy } from "eris/gates-contract";

export interface Stage {
  readonly id: string;
  readonly title: string;
}

const TITLES: Readonly<Record<string, string>> = {
  "understand-scope": "Understand the scope",
  "premise-gate": "Check what the work rests on",
  "define-future": "State the target design",
  "sdk-check": "Check what the libraries already provide",
  "state-machine-gate": "Check state changes and retries",
  "plan-review": "Review the implementation plan",
  "final-gates": "Verify the change",
};
const IMPLEMENT: Stage = { id: "implement", title: "Implement the change" };
const PULL_REQUEST: Stage = { id: "pull-request", title: "Open the pull request with its evidence" };
/** The stage id that marks the whole plan finished. */
export const DONE = "done";

/** The stages of a loop: the profile's gates that the posture leaves on, with the work between planning and verification. */
export function stagesOf(gates: ReadonlyArray<string>, policy: GateDoctrinePolicy | null): ReadonlyArray<Stage> {
  const on = ["understand-scope", ...gates.filter((g) => g !== "understand-scope")].filter((g) => gateMode(policy, g) !== "off").map((id): Stage => ({ id, title: TITLES[id] ?? id.replaceAll("-", " ") }));
  const verify = on.findIndex((s) => s.id === "final-gates");
  const at = verify === -1 ? on.length : verify;
  return [...on.slice(0, at), IMPLEMENT, ...on.slice(at), PULL_REQUEST];
}

/** A plan update for `stages` with the agent on `current` (null: not started; `done`: finished). */
export function planUpdate(stages: ReadonlyArray<Stage>, current: string | null) {
  const at = current === null ? -1 : current === DONE ? stages.length : stages.findIndex((s) => s.id === current);
  return {
    sessionUpdate: "plan" as const,
    entries: stages.map((s, i) => ({ content: s.title, priority: "medium" as const, status: i < at ? ("completed" as const) : i === at ? ("in_progress" as const) : ("pending" as const) })),
  };
}

const StageId = HeraSchema.decodeResult(Schema.String.check(Schema.isPattern(/^[a-z0-9]+(-[a-z0-9]+)*$/, { expected: "a stage id" })));
const PREFIX = "eris-stage:";
/** Longer than any stage line: a held line past this is prose. */
const LINE_MAX = 120;

/** The stage a whole line names, or null when it is not a stage line. */
function stageOn(line: string): string | null {
  const bare = line.trim().replaceAll("`", "").replaceAll("*", "");
  if (!bare.startsWith(PREFIX)) return null;
  const id = StageId(bare.slice(PREFIX.length).trim());
  return Result.isFailure(id) ? null : id.success;
}

const mayBeStage = (partial: string): boolean => {
  const bare = partial.trimStart().replace(/^[`*]+/, "");
  return partial.length <= LINE_MAX && (PREFIX.startsWith(bare) || bare.startsWith(PREFIX));
};

/** Takes stage lines out of one message's streamed text. */
export class StageFilter {
  private held = "";
  private lineStart = true;

  push(text: string): { readonly text: string; readonly stages: ReadonlyArray<string> } {
    const stages: string[] = [];
    let out = "";
    let rest = this.held + text;
    this.held = "";
    while (rest !== "") {
      const nl = rest.indexOf("\n");
      if (nl === -1) {
        if (this.lineStart && mayBeStage(rest)) this.held = rest;
        else {
          out += rest;
          this.lineStart = false;
        }
        break;
      }
      const line = rest.slice(0, nl);
      const stage = this.lineStart ? stageOn(line) : null;
      if (stage === null) out += rest.slice(0, nl + 1);
      else stages.push(stage);
      this.lineStart = true;
      rest = rest.slice(nl + 1);
    }
    return { text: out, stages };
  }

  /** What was held when the message ended: a stage line with no newline, or text to show. */
  flush(): { readonly text: string; readonly stages: ReadonlyArray<string> } {
    const held = this.held;
    this.held = "";
    this.lineStart = true;
    const stage = stageOn(held);
    return stage === null ? { text: held, stages: [] } : { text: "", stages: [stage] };
  }
}
