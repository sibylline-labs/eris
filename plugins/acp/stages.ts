/**
 * stages.ts — a loop's plan: the work profile's stages as ACP `plan` entries, and the line the agent
 * writes to say which stage it is on.
 *
 * The runtime sends no plan of its own, so the agent is asked to write `eris-stage: <id>` on a line by
 * itself when it starts a stage. The line is taken out of the message and moves the live plan. It is what
 * the agent says, shown to the operator; a gate receipt is what proves a stage. The same filter takes out
 * `eris-door: <what>` lines (doors.ts) and the worker's quiet marker, which the proxy puts back only
 * when the turn may end quietly. From a reviewer it also takes `eris-finding: {json}` lines and the
 * `eris-review: done` that ends them (review.ts).
 *
 * Invariants:
 *  - text that is not a line the filter takes reaches the host whole and in order, however it was split
 *    into chunks; only a line that may still become one is held, and `flush` lets go of it;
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
export function stagesOf(gates: ReadonlyArray<string>, policy: GateDoctrinePolicy | null, profile?: string): ReadonlyArray<Stage> {
  const on = ["understand-scope", ...gates.filter((g) => g !== "understand-scope")].filter((g) => gateMode(policy, g, profile) !== "off").map((id): Stage => ({ id, title: TITLES[id] ?? id.replaceAll("-", " ") }));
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
const DOOR_PREFIX = "eris-door:";
const CHOICE_PREFIX = "eris-choice:";
/** The worker's marker that finishes a reply without notifying anyone. */
export const QUIET_MARKER = "<!-- linear:status:quiet -->";
/** The worker's marker that finishes a reply without notifying anyone and keeps listening for what the session says next. */
export const WAITING_MARKER = "<!-- linear:status:waiting -->";
const FINDING_PREFIX = "eris-finding:";
const REVIEW_DONE = "eris-review: done";
/** Longer than any line the filter takes out: a held line past this is prose. */
const LINE_MAX = 600;
/** The same for a finding, which carries its explanation. */
const FINDING_LINE_MAX = 1_000_000;
/** The longest door a line may name; the rest is cut. */
export const DOOR_TEXT_MAX = 500;

/** The markdown an agent may put before a line the filter takes: a list mark, a quote, emphasis, a code tick. */
const LEAD = /^(?:[-*>`]+\s*)+/;
const bare = (line: string): string => line.trim().replaceAll("`", "").replaceAll("*", "");

/** The stage a whole line names, or null when it is not a stage line. */
function stageOn(line: string): string | null {
  const b = bare(line);
  if (!b.startsWith(PREFIX)) return null;
  const id = StageId(b.slice(PREFIX.length).trim());
  return Result.isFailure(id) ? null : id.success;
}

/** The door a whole line asks about, or null. */
function doorOn(line: string): string | null {
  const b = bare(line);
  if (!b.startsWith(DOOR_PREFIX)) return null;
  const what = b.slice(DOOR_PREFIX.length).trim().slice(0, DOOR_TEXT_MAX);
  return what === "" ? null : what;
}

/** The choice a whole line asks about, or null. */
function choiceOn(line: string): string | null {
  const b = bare(line);
  if (!b.startsWith(CHOICE_PREFIX)) return null;
  const what = b.slice(CHOICE_PREFIX.length).trim();
  return what === "" ? null : what;
}

/** The JSON a whole finding line carries, or null. Its own backticks and asterisks are kept: they are code. */
function findingOn(line: string): string | null {
  const b = line.trim().replace(LEAD, "");
  if (!b.startsWith(FINDING_PREFIX)) return null;
  const json = b.slice(FINDING_PREFIX.length).trim();
  return json.endsWith("}") ? json : json.replace(/[`*]+$/, "");
}

const isQuiet = (line: string): boolean => line.trim() === QUIET_MARKER;

const mayBeTaken = (partial: string): boolean => {
  const b = partial.trimStart().replace(LEAD, "");
  if (b.startsWith(FINDING_PREFIX)) return partial.length <= FINDING_LINE_MAX;
  return partial.length <= LINE_MAX && [PREFIX, DOOR_PREFIX, CHOICE_PREFIX, QUIET_MARKER, FINDING_PREFIX, REVIEW_DONE].some((p) => p.startsWith(b) || b.startsWith(p));
};

export interface Taken {
  readonly text: string;
  readonly stages: ReadonlyArray<string>;
  readonly doors: ReadonlyArray<string>;
  /** The text of each `eris-choice:` line. */
  readonly choices: ReadonlyArray<string>;
  /** The JSON of each finding line. */
  readonly findings: ReadonlyArray<string>;
  /** The message held the line that ends a review. */
  readonly reviewed: boolean;
  /** The message held the quiet marker on a line of its own. */
  readonly quiet: boolean;
}

type Taking = { text: string; stages: string[]; doors: string[]; choices: string[]; findings: string[]; reviewed: boolean; quiet: boolean };
const nothing = (): Taking => ({ text: "", stages: [], doors: [], choices: [], findings: [], reviewed: false, quiet: false });

/** Takes stage lines, door lines and the quiet marker out of one message's streamed text. */
export class StageFilter {
  private held = "";
  /** `review`: also take a reviewer's finding lines and the line that ends them; no other role's text loses them. */
  constructor(private readonly review = false) {}
  private lineStart = true;

  push(text: string): Taken {
    const out = nothing();
    let rest = this.held + text;
    this.held = "";
    while (rest !== "") {
      const nl = rest.indexOf("\n");
      if (nl === -1) {
        if (this.lineStart && mayBeTaken(rest)) this.held = rest;
        else {
          out.text += rest;
          this.lineStart = false;
        }
        break;
      }
      const line = rest.slice(0, nl);
      if (!this.take(line, out)) out.text += rest.slice(0, nl + 1);
      this.lineStart = true;
      rest = rest.slice(nl + 1);
    }
    return out;
  }

  /** What was held when the message ended: a line to take out with no newline, or text to show. */
  flush(): Taken {
    const held = this.held;
    this.held = "";
    const wasStart = this.lineStart;
    this.lineStart = true;
    const out = nothing();
    if (!(wasStart && this.take(held, out))) out.text = held;
    return out;
  }

  private take(line: string, out: Taking): boolean {
    if (!this.lineStart) return false;
    const stage = stageOn(line);
    if (stage !== null) return (out.stages.push(stage), true);
    const door = doorOn(line);
    if (door !== null) return (out.doors.push(door), true);
    const choice = choiceOn(line);
    if (choice !== null) return (out.choices.push(choice), true);
    const finding = this.review ? findingOn(line) : null;
    if (finding !== null) return (out.findings.push(finding), true);
    if (this.review && bare(line.trim().replace(LEAD, "")) === REVIEW_DONE) return (out.reviewed = true);
    if (isQuiet(line)) return (out.quiet = true);
    return false;
  }
}
