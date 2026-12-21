/**
 * doors.ts — a one-way door the agent names with an `eris-door:` line: what to ask the operator, what
 * to tell the agent afterwards, and the `door-signoff` receipt an approval records.
 *
 * The agent writes `eris-door: [KEY] <what> [sign: <https url>]` on a line by itself and ends its turn.
 * The proxy asks the host with `doorSignoffForm` and passes the answer back in a follow-up prompt.
 *
 * Invariants:
 *  - only `readDoorSignoff`'s `approved` records a receipt; a deny, a cancel, a timeout and a host with
 *    no forms record nothing;
 *  - the receipt's grant is the operator's form answer, never the agent's words, and it is recorded by
 *    this eris, not by the agent;
 *  - a sign URL is shown only when it is a plain https URL with no credentials in it;
 *  - text bound for the receipt passes `AcpSanitizer.outbound` first: a secret in it records nothing;
 *  - Workbench doors are non-unlock only (`merge`, `deploy`, and `effect` unlock sign-offs require a
 *    committed, pushed artifact on the PR branch), and `followUp` refuses to tell the agent to go ahead
 *    whenever `recordSignoff` fails.
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import { fn } from "@sibylline-labs/hera/cli";
import { UNLOCK_ACTIONS } from "eris/gates-contract";
import { type GitCtx, nodeRunner, runGit, selfArgv } from "../../src/cli/gateway";
import type { DoorSignoff } from "./contract";
import { AcpSanitizer } from "./sanitizer";

/** How long a form waits for the operator before the door reads as unanswered. */
export const DOOR_FORM_TIMEOUT_MS = 10 * 60_000;
/** How many doors one prompt of the operator's may ask in forms; past it they go to the chat. */
export const DOORS_PER_PROMPT = 3;
const RECORD_TIMEOUT_MS = 60_000;

export interface Door {
  readonly issue: string | undefined;
  readonly what: string;
  readonly signUrl: string | undefined;
}

const KEY = /^([A-Z][A-Z0-9]{1,9}-\d{1,7})\b[\s:,-]*/;
const SIGN = /\s*\(?sign:\s*(https:\/\/[^\s)]{1,2048})\)?\s*$/i;

/** A sign URL fit to show: https, a host, no user or password. */
function safeUrl(raw: string): string | undefined {
  try {
    const u = new URL(raw);
    return u.protocol === "https:" && u.username === "" && u.password === "" && u.hostname !== "" ? u.toString() : undefined;
  } catch {
    return undefined;
  }
}

/** The door an `eris-door:` line's text names. */
export function parseDoor(text: string): Door {
  let rest = text.trim();
  const sign = SIGN.exec(rest);
  if (sign !== null) rest = rest.slice(0, sign.index).trim();
  const key = KEY.exec(rest);
  if (key !== null) rest = rest.slice(key[0].length).trim();
  return { issue: key?.[1], what: rest === "" ? text.trim() : rest, signUrl: sign === null ? undefined : safeUrl(sign[1]!) };
}

/** The question the form asks. */
export function formMessage(d: Door): string {
  const on = d.issue === undefined ? "" : ` (${d.issue})`;
  const sign = d.signUrl === undefined ? "" : `\n\nThis needs a Mandate signature too: sign it at ${d.signUrl} before you approve.`;
  return `The agent wants to take a step that cannot be undone${on}:\n\n${d.what}${sign}\n\nApprove only if you want it to go ahead.`;
}

/** The chat message for a host that cannot show the form, or an answer that was not a decision. */
export function chatQuestion(d: Door, why: string): string {
  const sign = d.signUrl === undefined ? "" : ` Sign the Mandate request at ${d.signUrl} first.`;
  return `\n\n**Needs your sign-off** (${why}): ${d.what}${d.issue === undefined ? "" : ` (${d.issue})`}.${sign} Reply here to approve or deny; nothing goes ahead until you do.\n`;
}

/** Outcome of attempting to record a Workbench `door-signoff` receipt. */
export interface DoorRecordResult {
  readonly ok: boolean;
  readonly message: string;
}

const UNLOCK_ACTION_SET: ReadonlySet<string> = new Set(UNLOCK_ACTIONS);

/** An unlock action (`merge`, `deploy`, `effect`) named by `what`, or undefined. */
function unlockActionIn(what: string): string | undefined {
  for (const raw of what.split(/\r?\n/)) {
    const trimmed = raw.trim();
    const lower = trimmed.toLowerCase();
    if (UNLOCK_ACTION_SET.has(lower)) return lower;
    if (lower.startsWith("door:")) {
      const action = lower.slice("door:".length).trim();
      if (UNLOCK_ACTION_SET.has(action)) return action;
    }
  }
  return undefined;
}

/** What the agent is told once the operator has answered, or not. */
export function followUp(d: Door, answer: DoorSignoff, recorded?: DoorRecordResult): string {
  const said =
    answer === "approved"
      ? recorded?.ok === true
        ? `The user approved it in a form. ${recorded.message} Go ahead with that step, and only that step.`
        : `The user approved it in a form, but no door-signoff receipt was recorded${recorded !== undefined && recorded.message !== "" ? `: ${recorded.message}` : "."} Do not take that step. Say so to the user and stop.`
      : answer === "denied"
        ? "The user denied it in a form. Do not take that step. Say what you will do instead, or stop."
        : "The user did not answer the form. Do not take that step. Ask in the chat and end your turn.";
  return `[eris] The step you named as one that cannot be undone: ${d.what}${d.issue === undefined ? "" : ` (${d.issue})`}.\n${said}`;
}

export interface RecordInput {
  readonly door: Door;
  readonly cwd: string;
  readonly git: GitCtx;
  readonly env: Readonly<Record<string, string | undefined>>;
}

/** Record `door-signoff` for an approved non-unlock door; returns structured pass/fail with the message for the agent and log. */
export const recordSignoff = fn("Acp.recordSignoff")(function* (i: RecordInput): Effect.fn.Return<DoorRecordResult> {
  const { door } = i;
  if (door.issue === undefined) return { ok: false, message: "No issue was named, so no door-signoff receipt was recorded." };
  const clean = AcpSanitizer.outbound({ what: door.what });
  if (clean.kind !== "clean") return { ok: false, message: "The step's text looked like it held a credential, so no door-signoff receipt was recorded." };
  const what = clean.fields.what ?? door.what;
  const unlockAction = unlockActionIn(what);
  if (unlockAction !== undefined) {
    return {
      ok: false,
      message: `Unlock sign-offs (door: ${unlockAction}) require a committed, pushed artifact on the PR branch; Workbench cannot sign them with a .git file note, so no door-signoff receipt was recorded.`,
    };
  }
  const dir = yield* Effect.promise(() => runGit(i.git, i.cwd, ["rev-parse", "--absolute-git-dir"]));
  if (dir.kind !== "ok") return { ok: false, message: "This folder is not a git repository, so no door-signoff receipt was recorded." };
  const at = new Date().toISOString();
  const note = join(dir.stdout.toString("utf8").trim(), "eris", door.issue, `door-${at.replace(/[:.]/g, "-")}.md`);
  const wrote = yield* Effect.try({
    try: () => {
      mkdirSync(join(note, ".."), { recursive: true, mode: 0o700 });
      writeFileSync(note, `# Door sign-off (${door.issue})\n\nAt: ${at}\nStep: ${what}\nAnswer: approve, in a Linear Workbench form\n`, { mode: 0o600 });
    },
    catch: () => "unwritable",
  }).pipe(Effect.as(true), Effect.orElseSucceed(() => false));
  if (!wrote) return { ok: false, message: "The sign-off note could not be written, so no door-signoff receipt was recorded." };
  const argv = [...selfArgv(), "gate", "record", "door-signoff", "--issue", door.issue, "--verdict", "PASS", "--artifact", note, "--evidence", `door: ${what}`, "--authorized", `Workbench operator asked: approve ${what}`];
  const r = yield* Effect.promise(() => nodeRunner.run(argv, { timeoutMs: RECORD_TIMEOUT_MS, cwd: i.cwd, env: { ...i.env } }));
  return r.kind === "ok"
    ? { ok: true, message: `A door-signoff receipt was recorded on ${door.issue}.` }
    : { ok: false, message: `Recording the door-signoff receipt on ${door.issue} failed.` };
});
