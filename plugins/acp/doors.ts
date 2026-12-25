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
 *  - a sign URL is shown only when it is a plain https URL on an allow-listed Mandate signing host
 *    with no credentials, query, or fragment;
 *  - text bound for the receipt passes `AcpSanitizer.outbound` first: a secret in it records nothing;
 *  - Workbench doors are non-unlock only (`merge`, `deploy`, and `effect` unlock sign-offs require a
 *    committed, pushed artifact on the PR branch), and `followUp` refuses to tell the agent to go ahead
 *    whenever `recordSignoff` fails.
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import { fn } from "@sibylline-labs/hera/cli";
import { GATES_APPROVE_URL, UNLOCK_ACTIONS } from "eris/gates-contract";
import { DEFAULT_YAKS_URL, type GitCtx, nodeRunner, runGit, selfArgv } from "../../src/cli/gateway";
import type { DoorSignoff } from "./contract";
import { AcpSanitizer } from "./sanitizer";

/** How long a form waits for the operator before the door reads as unanswered. */
export const DOOR_FORM_TIMEOUT_MS = 10 * 60_000;
/** How many doors one prompt of the operator's may ask in forms; past it they go to the chat. */
export const DOORS_PER_PROMPT = 3;
const RECORD_TIMEOUT_MS = 60_000;

const DEFAULT_SIGN_HOST = new URL(GATES_APPROVE_URL).host.toLowerCase();
const DEFAULT_GATEWAY_ORIGIN = new URL(DEFAULT_YAKS_URL).origin.toLowerCase();
/** Default allow-list of Mandate signing hosts (`host` or `host:port`, lowercased). */
export const DEFAULT_SIGN_HOSTS: ReadonlySet<string> = new Set([DEFAULT_SIGN_HOST]);

export interface Door {
  readonly issue: string | undefined;
  readonly what: string;
  readonly signUrl: string | undefined;
}

const KEY = /^([A-Z][A-Z0-9]{1,9}-\d{1,7})\b[\s:,-]*/;
const ISSUE_KEY = /^[A-Z][A-Z0-9]{1,9}-\d{1,7}$/;
const SIGN_TOKEN = /\(?\bsign:\s*((?:[a-z][a-z0-9+.-]*:|\/\/)[^\s)]{1,2048})\)?/gi;
const UNSAFE_URL_CHARS = /[\u0000-\u001f\u007f\\?#]/;
const UNSAFE_PATH_SEGMENT = /(?:^|\/)(?:\.{1,2}|%2e%2e|%2e)(?:\/|$)|%2f|%5c/i;
const FULL_SHA = /^[0-9a-f]{40}$/i;

/** Normalize an explicit allow-list of `host` / `host:port` entries; invalid entries are dropped fail-closed. */
function normalizeSignHosts(hosts: ReadonlySet<string> | ReadonlyArray<string> | undefined): ReadonlySet<string> {
  if (hosts === undefined) return DEFAULT_SIGN_HOSTS;
  const out = new Set<string>();
  for (const raw of hosts) {
    const h = raw.trim().toLowerCase();
    if (h === "" || /[\s/@?#\\]/.test(h)) continue;
    try {
      const u = new URL(`https://${h}`);
      if (u.protocol === "https:" && u.username === "" && u.password === "" && u.pathname === "/" && u.search === "" && u.hash === "" && u.host !== "") {
        out.add(u.host.toLowerCase());
      }
    } catch {
      // ignore malformed host entries fail-closed
    }
  }
  return out;
}

/** Derive the Mandate signing host allow-list from a configured gateway URL (`undefined`/blank -> `DEFAULT_SIGN_HOSTS`; `null` or malformed/non-`https:`/query/fragment -> empty fail-closed; default gateway -> `DEFAULT_SIGN_HOSTS`; custom `https:` gateway -> its host). */
export function signHostsForGateway(gatewayUrl: string | null | undefined): ReadonlySet<string> {
  if (gatewayUrl === null) return new Set();
  if (gatewayUrl === undefined || gatewayUrl.trim() === "") return DEFAULT_SIGN_HOSTS;
  const trimmed = gatewayUrl.trim();
  if (UNSAFE_URL_CHARS.test(trimmed)) return new Set();
  try {
    const u = new URL(trimmed);
    if (u.protocol !== "https:" || u.username !== "" || u.password !== "" || u.hostname === "" || u.search !== "" || u.hash !== "") return new Set();
    if (u.origin.toLowerCase() === DEFAULT_GATEWAY_ORIGIN) return DEFAULT_SIGN_HOSTS;
    return new Set([u.host.toLowerCase()]);
  } catch {
    return new Set();
  }
}

/** A sign URL fit to show: https, allow-listed host, no user/password, no query/fragment/backslash/control chars, and no dot-segment traversal. */
function safeUrl(raw: string, allowedHosts: ReadonlySet<string> = DEFAULT_SIGN_HOSTS): string | undefined {
  if (UNSAFE_URL_CHARS.test(raw)) return undefined;
  try {
    const u = new URL(raw);
    if (u.protocol !== "https:" || u.username !== "" || u.password !== "" || u.hostname === "" || u.search !== "" || u.hash !== "") return undefined;
    const afterScheme = raw.slice("https://".length);
    const slash = afterScheme.indexOf("/");
    const rawPath = slash === -1 ? "" : afterScheme.slice(slash);
    if (rawPath !== "" && UNSAFE_PATH_SEGMENT.test(rawPath)) return undefined;
    return allowedHosts.has(u.host.toLowerCase()) ? u.toString() : undefined;
  } catch {
    return undefined;
  }
}

/** The door an `eris-door:` line's text names. Strips every `sign:` URL anywhere in the line so rejected URLs never leak into `what`. */
export function parseDoor(text: string, allowedHosts?: ReadonlySet<string> | ReadonlyArray<string>): Door {
  const hosts = normalizeSignHosts(allowedHosts);
  let signUrl: string | undefined;
  let unsafeSign = false;
  let sawSign = false;
  const stripped = text
    .trim()
    .replace(SIGN_TOKEN, (_full, url: string) => {
      const parsed = safeUrl(url, hosts);
      if (parsed === undefined) unsafeSign = true;
      else if (!sawSign) signUrl = parsed;
      sawSign = true;
      return " ";
    })
    .replace(/\s{2,}/g, " ")
    .replace(/\s+([.,;!?])/g, "$1")
    .trim();
  const withoutSign = stripped;
  const key = KEY.exec(stripped);
  const what = key !== null ? stripped.slice(key[0].length).trim() : withoutSign;
  return { issue: key?.[1], what, signUrl: unsafeSign ? undefined : signUrl };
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

/** Pre-flight classification of a parsed Workbench door before showing a form or chat prompt. */
export type DoorPreflight =
  | { readonly kind: "ok"; readonly what: string; readonly signUrl: string | undefined }
  | { readonly kind: "credential" }
  | { readonly kind: "unlock"; readonly action: string; readonly message: string };

export interface DoorPreflightOptions {
  /** Raw `eris-door:` text before `sign:` stripping, so credentials inside stripped or disallowed `sign:` URLs still fail closed. */
  readonly raw?: string | undefined;
  /** Allowed Mandate signing hosts; defaults to `DEFAULT_SIGN_HOSTS`. */
  readonly allowedSignHosts?: ReadonlySet<string> | ReadonlyArray<string> | undefined;
}

const UNLOCK_ACTION_SET: ReadonlySet<string> = new Set(UNLOCK_ACTIONS);

/** An unlock action (`merge`, `deploy`, `effect`) named by `what` after NFKC and invisible-char normalization, or undefined. */
function unlockActionIn(what: string): string | undefined {
  for (const raw of what.normalize("NFKC").split(/\r\n|[\r\n\u2028\u2029]/)) {
    const cleaned = raw.replace(/[\p{Cf}\p{Cc}\u034F]/gu, "").trim();
    const lower = cleaned.toLowerCase();
    if (UNLOCK_ACTION_SET.has(lower)) return lower;
    const m = /^door\s*:\s*(\S+)$/i.exec(cleaned);
    if (m !== null) {
      const action = m[1]!.toLowerCase();
      if (UNLOCK_ACTION_SET.has(action)) return action;
    }
  }
  return undefined;
}

/** Validate a Workbench door before showing it to the operator or recording a sign-off. */
export function doorPreflight(d: Door, opts?: DoorPreflightOptions): DoorPreflight {
  const clean = AcpSanitizer.outbound({ what: d.what, signUrl: d.signUrl, raw: opts?.raw });
  if (clean.kind !== "clean") return { kind: "credential" };
  const what = clean.fields.what ?? d.what;
  const action = unlockActionIn(what);
  if (action !== undefined) {
    return {
      kind: "unlock",
      action,
      message: `Unlock sign-offs (door: ${action}) require a committed, pushed artifact on the PR branch; Workbench cannot sign them with a .git file note, so no door-signoff receipt was recorded.`,
    };
  }
  const hosts = normalizeSignHosts(opts?.allowedSignHosts);
  const rawSignUrl = clean.fields.signUrl ?? d.signUrl;
  const signUrl = rawSignUrl === undefined ? undefined : safeUrl(rawSignUrl, hosts);
  return { kind: "ok", what, signUrl };
}

/** What the agent is told when a Workbench door is refused before soliciting operator approval. */
export function doorBlocked(d: Door, why: string): string {
  return `[eris] The step you named as one that cannot be undone: ${d.what}${d.issue === undefined ? "" : ` (${d.issue})`}.\n${why} Do not take that step. Say so to the user and stop.`;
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
  /** Pre-form HEAD SHA snapshotted before waiting on the operator (`null` for unborn HEAD); refuses if HEAD moved. */
  readonly expectedHead?: string | null | undefined;
}

/** Current git HEAD commit SHA for `cwd`, or null when `cwd` is not a git repo or has no commit yet. */
export const headShaOf = fn("Acp.headShaOf")(function* (git: GitCtx, cwd: string): Effect.fn.Return<string | null> {
  const r = yield* Effect.promise(() => runGit(git, cwd, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"]));
  if (r.kind !== "ok") return null;
  const sha = r.stdout.toString("utf8").trim();
  return FULL_SHA.test(sha) ? sha.toLowerCase() : null;
});

/** Record `door-signoff` for an approved non-unlock door; returns structured pass/fail with the message for the agent and log. */
export const recordSignoff = fn("Acp.recordSignoff")(function* (i: RecordInput): Effect.fn.Return<DoorRecordResult> {
  const { door } = i;
  if (door.issue === undefined) return { ok: false, message: "No issue was named, so no door-signoff receipt was recorded." };
  if (!ISSUE_KEY.test(door.issue)) return { ok: false, message: "The issue key is invalid, so no door-signoff receipt was recorded." };
  const preflight = doorPreflight(door);
  if (preflight.kind === "credential") return { ok: false, message: "The step's text looked like it held a credential, so no door-signoff receipt was recorded." };
  if (preflight.kind === "unlock") return { ok: false, message: preflight.message };
  const what = preflight.what;
  if (what.trim() === "") return { ok: false, message: "No step description was named, so no door-signoff receipt was recorded." };
  const dir = yield* Effect.promise(() => runGit(i.git, i.cwd, ["rev-parse", "--absolute-git-dir"]));
  if (dir.kind !== "ok") return { ok: false, message: "This folder is not a git repository, so no door-signoff receipt was recorded." };
  const currentHead = yield* headShaOf(i.git, i.cwd);
  if (i.expectedHead !== undefined) {
    if (i.expectedHead === null || !FULL_SHA.test(i.expectedHead) || currentHead === null || currentHead !== i.expectedHead.toLowerCase()) {
      return { ok: false, message: "The repository HEAD could not be verified or changed while waiting for sign-off, so no door-signoff receipt was recorded." };
    }
  }
  const at = new Date().toISOString();
  const note = join(dir.stdout.toString("utf8").trim(), "eris", door.issue, `door-${at.replace(/[:.]/g, "-")}.md`);
  const wrote = yield* Effect.try({
    try: () => {
      mkdirSync(join(note, ".."), { recursive: true, mode: 0o700 });
      writeFileSync(note, `# Door sign-off (${door.issue})\n\nAt: ${at}\nHead: ${currentHead ?? "(unborn)"}\nStep: ${what}\nAnswer: approve, in a Linear Workbench form\n`, { mode: 0o600 });
    },
    catch: () => "unwritable",
  }).pipe(Effect.as(true), Effect.orElseSucceed(() => false));
  if (!wrote) return { ok: false, message: "The sign-off note could not be written, so no door-signoff receipt was recorded." };
  const argv = [...selfArgv(), "gate", "record", "door-signoff", "--issue", door.issue, "--verdict", "PASS", "--artifact", note, "--evidence", `door: ${what}`, "--authorized", `Workbench operator asked: approve ${what}`];
  const r = yield* Effect.promise(() => nodeRunner.run(argv, { timeoutMs: RECORD_TIMEOUT_MS, cwd: i.cwd, env: { ...i.env } }));
  if (r.kind !== "ok") return { ok: false, message: `Recording the door-signoff receipt on ${door.issue} failed.` };
  if (i.expectedHead !== undefined) {
    const postHead = yield* headShaOf(i.git, i.cwd);
    if (postHead === null || postHead !== currentHead) {
      return { ok: false, message: "The repository HEAD changed while recording the door-signoff receipt; do not take that step." };
    }
  }
  return { ok: true, message: `A door-signoff receipt was recorded on ${door.issue}.` };
});
