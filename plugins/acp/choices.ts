/**
 * choices.ts — a routine pick the agent puts to the operator with an `eris-choice:` line: what to ask,
 * what to tell the agent afterwards.
 *
 * The agent writes `eris-choice: <question>` on a line by itself for a yes/no step (a repair to apply, a
 * harmonize to run), or `eris-choice: <question> | <option> | <option> ...` for a pick among several.
 * The first becomes a two-button form (Approve, Skip); the second is asked in the chat, because a form
 * with more than two options is not known to render on every Workbench host.
 *
 * Invariants:
 *  - a choice records nothing: this module imports no gateway, runs no process and writes no file, so an
 *    answer never becomes a gate receipt (a one-way door is `eris-door:`, doors.ts);
 *  - only an exact `approve` reads `approved`; a skip, a decline, a cancel, a timeout and a host with no
 *    forms read as not approved;
 *  - text shown to the operator or handed back to the agent passes `AcpSanitizer.outbound` first, and a
 *    question that looks like it holds a credential is not shown.
 */

import * as Result from "effect/Result";
import { type ElicitationCreateParams, ElicitationResult } from "./contract";
import { AcpSanitizer } from "./sanitizer";
import { HeraSchema } from "@sibylline-labs/hera/schema";

/** How long a form waits for the operator before the choice reads as unanswered. */
export const CHOICE_FORM_TIMEOUT_MS = 10 * 60_000;
/** How many choices one prompt of the operator's may ask in forms; past it they go to the chat. */
export const CHOICES_PER_PROMPT = 3;
/** The longest question or option a line may carry; the rest is cut. */
export const CHOICE_TEXT_MAX = 400;
/** The most options a pick lists. */
export const CHOICE_OPTIONS_MAX = 8;

export const CHOICE_FIELD = "choice";
const APPROVE = "approve";
const SKIP = "skip";

export interface Choice {
  readonly question: string;
  /** Empty for a yes/no choice; the listed options for a pick. */
  readonly options: ReadonlyArray<string>;
}

export type ChoiceAnswer = "approved" | "skipped" | "cancelled";

/** The choice an `eris-choice:` line's text names. */
export function parseChoice(text: string): Choice {
  const parts = text.split("|").map((p) => p.trim().slice(0, CHOICE_TEXT_MAX)).filter((p) => p !== "");
  return { question: parts[0] ?? text.trim().slice(0, CHOICE_TEXT_MAX), options: parts.slice(1, 1 + CHOICE_OPTIONS_MAX) };
}

/** A choice a form can carry: yes/no only. */
export const isBinary = (c: Choice): boolean => c.options.length === 0;

/** The question as shown, or null when it looks like it holds a credential. */
export function shown(c: Choice): Choice | null {
  const fields: Record<string, string> = { question: c.question, ...Object.fromEntries(c.options.map((o, i) => [`o${i}`, o])) };
  const clean = AcpSanitizer.outbound<string>(fields);
  if (clean.kind !== "clean") return null;
  return { question: clean.fields.question ?? c.question, options: c.options.map((o, i) => clean.fields[`o${i}`] ?? o) };
}

/** The two-button form for a yes/no choice. */
export function choiceForm(sessionId: string, c: Choice): ElicitationCreateParams {
  return {
    sessionId,
    mode: "form",
    message: `${c.question}\n\nApprove to have the agent go ahead, or Skip to leave it.`,
    requestedSchema: {
      type: "object",
      properties: {
        [CHOICE_FIELD]: {
          type: "string",
          title: "Your answer",
          oneOf: [
            { const: APPROVE, title: "Approve" },
            { const: SKIP, title: "Skip" },
          ],
        },
      },
      required: [CHOICE_FIELD],
    },
  };
}

const decode = HeraSchema.decodeResult(ElicitationResult);

/** What a choice form's answer says. Anything short of an exact approve or skip is not an answer. */
export function readChoice(answer: unknown): ChoiceAnswer {
  const r = decode(answer);
  if (Result.isFailure(r)) return "cancelled";
  const { action, content } = r.success;
  if (action === "accept" && content?.[CHOICE_FIELD] === APPROVE) return "approved";
  if (action === "decline" || (action === "accept" && content?.[CHOICE_FIELD] === SKIP)) return "skipped";
  return "cancelled";
}

/** The chat message for a host that cannot show the form, a pick among several, or an answer that was not a decision. */
export function chatChoice(c: Choice, why: string): string {
  const list = c.options.length === 0 ? "" : `\n${c.options.map((o, i) => `  ${i + 1}. ${o}`).join("\n")}\n`;
  return `\n\n**Needs your answer** (${why}): ${c.question}${list}\nReply here; nothing goes ahead until you do.\n`;
}

/** What the agent is told once the operator has answered each choice of the turn, or not. */
export function choiceFollowUp(answered: ReadonlyArray<{ readonly choice: Choice; readonly answer: ChoiceAnswer | "chat" }>): string {
  const lines = answered.map(({ choice, answer }) => {
    const said =
      answer === "approved" ? "The user approved it in a form: go ahead with that step, and only that step." : answer === "skipped" ? "The user skipped it in a form: leave it, and say so." : "The user was asked in the chat: wait for their reply and end your turn.";
    return `- ${choice.question}\n  ${said}`;
  });
  return ["[eris] You asked the user to choose. Their answers:", ...lines, "An answer is permission for that step only. It records no gate receipt and signs off no one-way door."].join("\n");
}
