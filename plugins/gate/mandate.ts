/**
 * mandate.ts — local validation for `eris gate skip --mandate`, `eris gate record --mandate`,
 * `eris surface unlock --mandate`, and `ERIS_MANDATE`.
 *
 * Invariants:
 *  - This module never spends a mandate use and never calls a mandate service. The gates store
 *    spends one use atomically with the Receipt v3 stamp when `POST /v1/gates/receipts` carries
 *    `mandate_handle`.
 *  - This is the single file that reads `ERIS_MANDATE` and `flags["--mandate"]` (enforced by
 *    `mandate-handle-single-reader`).
 *  - It validates only what is known locally: handle shape (`mnd_<26-ULID>_<43-b64url>`),
 *    presenting session (`session:<id>`), and the act's canonical scope: `gate:skip`,
 *    `review:endorse`, `door:signoff`, `gate:lower_impact` or `surface:unlock`. The store reads
 *    the same act from the receipt, so a record that names no single act is refused before
 *    anything is sent.
 *  - The validated `MandateHandle` is immediately wrapped in `effect/Redacted` and unwrapped only in
 *    `packages/gates-contract/src/client.ts` (enforced by `mandate-handle-confined`). No refusal
 *    ever echoes the handle (enforced by `mandate-handle-unprinted`).
 */

import * as Redacted from "effect/Redacted";
import {
  BLEED_REDUCING,
  DOOR_SIGNOFF,
  DOOR_SIGNOFF_VERB,
  doorSignoffScope,
  extractReviewEndorseFinding,
  GATE_BLOCKING_SEVERITIES,
  GATE_LOWER_IMPACT_VERB,
  GATE_NAME,
  GATE_SKIP_VERB,
  GATE_USER_IMPACTS,
  type GateActor,
  type GateReviewFinding,
  type GateReviewReport,
  type GateUserImpact,
  type GateVerdict,
  gateLowerImpactScope,
  gateSkipScope,
  independenceFailure,
  isAtOrAfterCutover,
  isSubagentActor,
  MANDATE_SESSION_RE,
  type MandateHandle,
  parseMandateHandle,
  REMEDIATE_GATE,
  REVIEW_ENDORSE_VERB,
  reviewReceiptBindingFailure,
  SURFACE_NAME,
  SURFACE_UNLOCK_VERB,
  surfaceUnlockScope,
  UNLOCK_ACTIONS,
} from "eris/gates-contract";
import { readEnv } from "../../src/cli/plugin";
import { precondition } from "./failure";

/** The gate whose passing human-signed receipt approves wider monotone rows. */
export const SURFACE_WIDEN = "surface-widen";

/** Whether Mandate or prose cutover is active for a receipt write or unlock fix hint (fail-closed on missing/malformed server Date). */
export type ProseCutoverState =
  | { readonly active: false }
  | { readonly active: true; readonly reason: "mandate-active" }
  | { readonly active: true; readonly reason: "server-time-missing"; readonly cutoverAt: string }
  | { readonly active: true; readonly reason: "past-cutover"; readonly cutoverAt: string };

/**
 * Evaluate whether prose-only `--authorized` grants are retired on this org.
 * Fails closed when `mandateActive` is true, when any known server/receipt/client timestamp is at
 * or after `proseCutoverAt`, or when `proseCutoverAt` is set without a valid HTTP `Date` header.
 */
export function proseCutoverState(input: {
  readonly mandateActive?: boolean | undefined;
  readonly proseCutoverAt?: string | undefined;
  readonly serverTime?: string | undefined;
  readonly receiptCreatedAt?: Iterable<string> | undefined;
  readonly now: Date;
}): ProseCutoverState {
  if (input.mandateActive === true) return { active: true, reason: "mandate-active" };
  const cutover = input.proseCutoverAt;
  if (cutover === undefined) return { active: false };
  const serverTimeMissing = input.serverTime === undefined || input.serverTime === "";
  let receiptPast = false;
  if (input.receiptCreatedAt !== undefined) {
    for (const at of input.receiptCreatedAt) {
      if (isAtOrAfterCutover(at, cutover)) {
        receiptPast = true;
        break;
      }
    }
  }
  const serverPast = (!serverTimeMissing && isAtOrAfterCutover(input.serverTime, cutover)) || receiptPast;
  const clientTime = Number.isFinite(input.now.getTime()) ? input.now.toISOString() : "";
  const clientPast = isAtOrAfterCutover(clientTime, cutover);
  if (serverTimeMissing && !receiptPast) return { active: true, reason: "server-time-missing", cutoverAt: cutover };
  if (serverPast || clientPast) return { active: true, reason: "past-cutover", cutoverAt: cutover };
  return { active: false };
}

const MANDATE_ISSUE_KEY_RE = /^[A-Z][A-Z0-9]{0,15}-[1-9][0-9]{0,8}$/;
const KNOWN_HARD_RULES: ReadonlySet<string> = new Set(["foreign-deploy", "data-destroying-effect"]);
const UNSAFE_CMD_CHARS_RE = /[\r\n\t"'`$\\;\p{Cc}]/u;

function safeIssueKey(issue: string): string {
  return MANDATE_ISSUE_KEY_RE.test(issue) ? issue : "<KEY>";
}

function safeArtifactToken(artifact: string | undefined, fallback: string): string {
  if (artifact === undefined || artifact === "" || BEARER_PREFIX_RE.test(artifact) || UNSAFE_CMD_CHARS_RE.test(artifact)) return fallback;
  return artifact;
}

/** Exact `eris mandate request` and `eris gate record --mandate` commands for a `door:signoff` cutover gate. */
export function doorSignoffMandateCommands(input: {
  readonly gate: string;
  readonly issue: string;
  readonly door?: string | undefined;
  readonly verdict?: "PASS" | "AMENDED" | undefined;
  readonly artifact?: string | undefined;
  readonly hardRule?: string | undefined;
  readonly reviewReport?: boolean | undefined;
}): { readonly scope: string; readonly requestCmd: string; readonly recordCmd: string } {
  const verdict = input.verdict ?? "PASS";
  const issueKey = safeIssueKey(input.issue);
  const doorCandidate = input.door !== undefined && !BEARER_PREFIX_RE.test(input.door) ? input.door : undefined;
  const validScope = doorCandidate !== undefined && issueKey !== "<KEY>" ? doorSignoffScope(doorCandidate, issueKey) : null;
  const doorName =
    validScope !== null
      ? doorCandidate
      : doorCandidate !== undefined && doorSignoffScope(doorCandidate, "ABC-1") !== null
        ? doorCandidate
        : undefined;
  const scope = validScope ?? `sr:us:mandate:${DOOR_SIGNOFF_VERB}?door=${doorName ?? "<door>"}&work_ref=linear:${issueKey}`;
  const requestCmd = `eris mandate request --scope "${scope}" --wait`;

  // Direct self-named doors and review-stale doors to the gate `acceptanceOf` actually accepts.
  if (doorName !== undefined && SELF_NAMED_DOORS.has(doorName)) {
    const targetVerdict = doorName === REMEDIATE_GATE ? "PASS" : verdict;
    const art = safeArtifactToken(input.artifact, doorName === SURFACE_WIDEN ? "<committed-note-on-pr-branch>" : "<artifact>");
    return {
      scope,
      requestCmd,
      recordCmd: `eris gate record ${doorName} --issue ${issueKey} --verdict ${targetVerdict} --artifact ${art} --mandate <handle>`,
    };
  }
  if (input.reviewReport === true || (doorName !== undefined && doorName.startsWith(STALE_REVIEW))) {
    const rawGate = doorName !== undefined && doorName.startsWith(STALE_REVIEW) ? doorName.slice(STALE_REVIEW.length) : input.gate;
    const reviewGate = GATE_NAME.test(rawGate) && !BEARER_PREFIX_RE.test(rawGate) ? rawGate : "<gate>";
    const staleDoor = `${STALE_REVIEW}${reviewGate}`;
    return {
      scope,
      requestCmd,
      recordCmd: `eris gate record ${reviewGate} --issue ${issueKey} --verdict ${verdict} --review-report <file> --evidence "door: ${staleDoor}" --mandate <handle>`,
    };
  }
  const doorDisplay = doorName ?? "<door>";
  const isUnlockAction = doorName !== undefined && (UNLOCK_ACTIONS as readonly string[]).includes(doorName);
  const art = safeArtifactToken(input.artifact, isUnlockAction ? "<committed-note-on-pr-branch>" : "<artifact>");
  const hardRulePart = input.hardRule !== undefined && KNOWN_HARD_RULES.has(input.hardRule) ? ` --evidence "hard-rule: ${input.hardRule}"` : "";
  return {
    scope,
    requestCmd,
    recordCmd: `eris gate record ${DOOR_SIGNOFF} --issue ${issueKey} --verdict ${verdict} --artifact ${art} --evidence "door: ${doorDisplay}"${hardRulePart} --mandate <handle>`,
  };
}

/** Exact `eris mandate request` and `eris gate record --mandate` commands for a `gate:lower_impact` cutover lowering. */
export function lowerImpactMandateCommands(input: {
  readonly gate: string;
  readonly issue: string;
  readonly impact: GateUserImpact;
  readonly verdict?: "PASS" | "AMENDED" | undefined;
  readonly artifact?: string | undefined;
}): { readonly scope: string; readonly requestCmd: string; readonly recordCmd: string } {
  const verdict = input.verdict ?? "PASS";
  const issueKey = safeIssueKey(input.issue);
  const safeGate = GATE_NAME.test(input.gate) && !BEARER_PREFIX_RE.test(input.gate) ? input.gate : "<gate>";
  const safeImpact = (GATE_USER_IMPACTS as readonly string[]).includes(input.impact) ? input.impact : "<impact>";
  const scope =
    (issueKey !== "<KEY>" ? gateLowerImpactScope(safeImpact, issueKey) : null) ??
    `sr:us:mandate:${GATE_LOWER_IMPACT_VERB}?impact=${safeImpact}&work_ref=linear:${issueKey}`;
  const art = safeArtifactToken(input.artifact, "<artifact>");
  return {
    scope,
    requestCmd: `eris mandate request --scope "${scope}" --wait`,
    recordCmd: `eris gate record ${safeGate} --issue ${issueKey} --verdict ${verdict} --artifact ${art} --impact ${safeImpact} --mandate <handle>`,
  };
}

/** The authority verb `eris gate skip --mandate` presents. */
export const MANDATE_VERB = GATE_SKIP_VERB;
/** The authority verb `eris gate record --review-report --mandate` presents. */
export const MANDATE_RECORD_VERB = REVIEW_ENDORSE_VERB;
/** The authority verb `eris surface unlock --mandate` presents. */
export const MANDATE_SURFACE_UNLOCK_VERB = SURFACE_UNLOCK_VERB;
/** The env var a session hands its handle in when it passes no `--mandate` (and no `--authorized`). */
export const MANDATE_ENV = "ERIS_MANDATE";

/** Canonical mandate scope for skipping `gate` on `issue`, or null when the target cannot form one. */
export function mandateScope(gate: string, issue: string): string | null {
  return gateSkipScope(gate, issue);
}

function parseValidatedHandle(raw: string): MandateHandle {
  const parsed = parseMandateHandle(raw);
  if (parsed === null) {
    precondition(
      "mandate-handle-malformed",
      "the mandate handle is not a mnd_<org>_<secret> handle",
      "Pass the handle the mandate's holder gave you, unchanged, in --mandate or ERIS_MANDATE.",
    );
  }
  return parsed;
}

const SESSION_BEARER_TOKEN_RE = /(?:^|[:.-])(?:mnd|mct|sib)_|(?:mnd|mct|sib)_[0-9A-HJKMNP-TV-Z]{10,}/i;
const BEARER_PREFIX_RE = /(?:mnd|mct|sib|ghp)_/i;

function requireSessionActor(actor: string, actLabel: string): void {
  const suffix = actor.startsWith("session:") ? actor.slice("session:".length) : "";
  if (
    !actor.startsWith("session:") ||
    suffix.length === 0 ||
    !MANDATE_SESSION_RE.test(actor) ||
    !/[A-Za-z0-9]/.test(suffix) ||
    /^session:/i.test(suffix) ||
    isSubagentActor(actor) ||
    SESSION_BEARER_TOKEN_RE.test(suffix)
  ) {
    const fix =
      actLabel === "record"
        ? "Run the record from the agent session that holds the mandate (with CLAUDE_CODE_SESSION_ID or OPENCODE_SESSION_ID set)."
        : `Run the ${actLabel} from the agent session that holds the mandate (or pass --actor session:<id>).`;
    precondition("mandate-session-required", "a mandate is presented from a session, and the actor is not a valid session:<id>", fix);
  }
}

export interface MandateSkipInput {
  readonly flags: { readonly "--mandate"?: string | undefined; readonly "--authorized"?: string | undefined };
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly gate: string;
  readonly issue: string;
  readonly actor: string;
}

/**
 * Resolve and locally validate the mandate handle for `eris gate skip`, returning a redacted
 * `MandateHandle` when mandate mode applies or `undefined` otherwise.
 *
 * Precedence:
 *  - Explicit `--mandate` always enters mandate mode (even when empty, which fails closed with
 *    `mandate-handle-malformed`, and even beside `--authorized`, which becomes non-authoritative context).
 *  - `ERIS_MANDATE` enters mandate mode only when `--authorized` is absent and the env value is
 *    non-blank (an empty/whitespace `ERIS_MANDATE` is treated as unset).
 */
export function resolveMandateSkip(input: MandateSkipInput): Redacted.Redacted<MandateHandle> | undefined {
  const flag = input.flags["--mandate"];
  const envRaw = input.flags["--authorized"] === undefined ? readEnv(input.env, MANDATE_ENV) : undefined;
  const envVal = envRaw !== undefined && envRaw.trim() !== "" ? envRaw : undefined;
  if (flag === undefined && envVal === undefined) return undefined;

  const parsed = parseValidatedHandle(flag !== undefined ? flag : envVal!);
  requireSessionActor(input.actor, "skip");
  if (mandateScope(input.gate, input.issue) === null) {
    precondition(
      "mandate-act-unsupported",
      "the gate and issue do not form a mandate scope",
      "Name a kebab-case gate and an issue key (eris gate skip <gate> --issue <KEY>).",
    );
  }
  return Redacted.make(parsed);
}

/** A human acceptance a passing record makes, and the verb a mandate covers it with. */
export type AcceptanceVerb = typeof DOOR_SIGNOFF_VERB | typeof GATE_LOWER_IMPACT_VERB;
/** Every non-skip, non-`review:endorse` mandate verb a receipt write can stamp. */
export type ReceiptMandateVerb = AcceptanceVerb | typeof SURFACE_UNLOCK_VERB;

/** Gates whose passing receipt signs the door of their own name. */
const SELF_NAMED_DOORS: ReadonlySet<string> = new Set([BLEED_REDUCING, REMEDIATE_GATE, SURFACE_WIDEN]);
const DOOR_LINE = "door: ";
const STALE_REVIEW = "review-stale:";

/**
 * The acceptance a record makes, read as the store reads it from the receipt: a `door-signoff` names
 * one door on a `door: <door>` line, `bleed-reducing`, `remediate` and `surface-widen` sign their own
 * name, a review report is accepted as stale by the line `door: review-stale:<gate>`, and any other
 * record without a report lowers the class to its `--impact`. `undefined` when it makes none.
 *
 * An act no check would read is refused, so no use is spent on it: a `remediate` that is not a PASS, a
 * door signed on another gate's receipt, a class nothing is above, or a report that does not pass.
 */
function acceptanceOf(input: MandateRecordInput): { readonly verb: AcceptanceVerb; readonly scope: string } | undefined {
  const { gate, issue } = input;
  const lines = input.evidence.flatMap((e) => e.split(/\r\n|\r|\n/));
  const doors = [...new Set(lines.filter((l) => l.startsWith(DOOR_LINE)).map((l) => l.slice(DOOR_LINE.length)))];
  const stale = `${STALE_REVIEW}${gate}`;
  let door: string | undefined;
  if (gate === DOOR_SIGNOFF) {
    if (doors.length !== 1) {
      precondition(
        "mandate-act-unsupported",
        `a door-signoff mandate covers one door, and the evidence names ${doors.length}`,
        "Pass exactly one --evidence 'door: <door>' line; record each door on its own receipt.",
      );
    }
    door = doors[0];
    if (door !== undefined && (SELF_NAMED_DOORS.has(door) || door.startsWith(STALE_REVIEW))) {
      precondition(
        "mandate-act-unsupported",
        `'door: ${door}' is not signed on a door-signoff`,
        "Record it on its own gate: 'eris gate record remediate|surface-widen|bleed-reducing', or the review's gate with its --review-report.",
      );
    }
  } else if (gate === REMEDIATE_GATE && input.verdict === "AMENDED") {
    precondition("mandate-act-unsupported", "only a remediate PASS clears a hand-off", "Record it with --verdict PASS, or record without --mandate.");
  } else if (SELF_NAMED_DOORS.has(gate)) door = gate;
  else if (input.hasReports && doors.includes(stale)) door = stale;
  else if (!input.hasReports && input.verdict !== "BLOCKING" && input.verdict !== "SKIPPED" && doors.length === 1 && doors[0] === gate) door = gate;

  const verb = door !== undefined ? DOOR_SIGNOFF_VERB : GATE_LOWER_IMPACT_VERB;
  if (door === undefined && (input.hasReports || input.impact === undefined)) return undefined;
  if (door === undefined && input.impact === "U3") {
    precondition("mandate-act-unsupported", "U3 is the highest class and lowers nothing", "Record it without --mandate.");
  }
  if (input.hasReports) {
    const reports = input.readReports();
    const open = reports.some((r) => r.findings.some((f) => f.status === "open" && (GATE_BLOCKING_SEVERITIES as readonly string[]).includes(f.severity)));
    const fault = open ? "it still carries open blocking/major findings" : reportEndorsable(reports, input.actor, input.actorInfo);
    if (fault !== null) {
      precondition(
        "mandate-act-unsupported",
        `a mandate covers a passing review-report: ${fault}`,
        "Resolve the open findings and record as the independent fresh-context reviewer session that produced the report, or record without --mandate.",
      );
    }
  }
  const scope = door !== undefined ? doorSignoffScope(door, issue) : gateLowerImpactScope(input.impact!, issue);
  if (scope === null) {
    precondition(
      "mandate-act-unsupported",
      `the ${door !== undefined ? "door" : "impact class"} and issue do not form a mandate scope`,
      "Name the door as the check prints it (for example 'door: merge' or 'door: U1:auth') and an issue key (--issue <KEY>).",
    );
  }
  return { verb, scope };
}

export interface MandateRecordInput {
  readonly flags: { readonly "--mandate"?: string | undefined; readonly "--authorized"?: string | undefined };
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly gate: string;
  /** The `--evidence` lines, which name the door a sign-off covers. */
  readonly evidence: ReadonlyArray<string>;
  readonly impact?: GateUserImpact | undefined;
  readonly issue: string;
  readonly actor: string;
  readonly actorInfo?: GateActor | undefined;
  readonly verdict?: GateVerdict | undefined;
  readonly hasReports: boolean;
  /** Lazily reads and parses the `--review-report` files once, only when mandate resolution needs them. */
  readonly readReports: () => ReadonlyArray<GateReviewReport>;
}

export type MandateRecordResolution =
  | {
      readonly mode: "acceptance";
      readonly mandate: Redacted.Redacted<MandateHandle>;
      readonly verb: AcceptanceVerb;
      readonly scope: string;
    }
  | {
      readonly mode: "explicit";
      readonly mandate: Redacted.Redacted<MandateHandle>;
      readonly finding: GateReviewFinding;
      readonly findingId: string;
      readonly scope: string;
    }
  | {
      readonly mode: "env";
      /** Deferred handle+session validator, invoked only after `recordGate` confirms the refutation is not already endorsed. */
      readonly resolveMandate: () => Redacted.Redacted<MandateHandle>;
      readonly finding: GateReviewFinding;
      readonly findingId: string;
      readonly scope: string;
    };

/**
 * Resolve and locally validate the mandate handle for `eris gate record`, returning a redacted
 * `MandateHandle` with the acceptance it covers, or (with a deferred env validator) the extracted
 * `(finding, scope)` when `review:endorse` applies, or `undefined` otherwise.
 *
 * Precedence:
 *  - Explicit `--mandate` always enters mandate mode (validating handle shape and session before
 *    reading reports, then requiring a non-BLOCKING verdict and either an acceptance or a single
 *    refuted blocking/major finding with 0 open ones; `--authorized` beside it is context only).
 *  - An acceptance is covered only by an explicit `--mandate`: a session's ambient `ERIS_MANDATE`
 *    would otherwise be spent by every record that carries `--impact`.
 *  - `ERIS_MANDATE` enters mandate mode only when `--authorized` is absent, `--review-report` is
 *    given, verdict is not `BLOCKING`, and `extractReviewEndorseFinding` finds one refuted
 *    blocking/major finding; handle/session validation is deferred until `recordGate` confirms the
 *    refutation is not already endorsed under the gateway's `mandate_active` posture (so ambient
 *    `ERIS_MANDATE` never breaks already-endorsed or non-session second-reviewer records).
 */
function reportEndorsable(reports: ReadonlyArray<GateReviewReport>, actor: string, actorInfo?: GateActor): string | null {
  for (const r of reports) {
    const binding = reviewReceiptBindingFailure(r, { actor, actor_info: actorInfo });
    if (binding !== null) return binding;
    const indep = independenceFailure(r);
    if (indep !== null) return indep.why;
  }
  return null;
}

export function resolveMandateRecord(input: MandateRecordInput): MandateRecordResolution | undefined {
  const flag = input.flags["--mandate"];
  if (flag !== undefined) {
    const parsed = parseValidatedHandle(flag);
    requireSessionActor(input.actor, "record");
    if (input.verdict === "BLOCKING") {
      precondition(
        "mandate-act-unsupported",
        "a mandate covers a PASS or AMENDED record, not BLOCKING",
        "Record PASS/AMENDED (with --review-report, resolve open findings first or omit --verdict to derive it), or record without --mandate.",
      );
    }
    const acceptance = acceptanceOf(input);
    if (acceptance !== undefined) return { mode: "acceptance", mandate: Redacted.make(parsed), ...acceptance };
    if (!input.hasReports) {
      precondition(
        "mandate-act-unsupported",
        "this record signs no door, lowers no impact class and carries no --review-report to endorse",
        "Pass --impact <class> to lower the class or --review-report <path> with one refuted blocking or major finding, use 'eris gate skip --mandate' for a skip, or record without --mandate.",
      );
    }
    const reports = input.readReports();
    const extracted = extractReviewEndorseFinding(reports, input.issue);
    if (!extracted.ok) {
      precondition(
        "mandate-act-unsupported",
        extracted.detail,
        "Pass a review-report@1 with 0 open blocking/major findings and exactly 1 refuted blocking/major finding.",
      );
    }
    const badReport = reportEndorsable(reports, input.actor, input.actorInfo);
    if (badReport !== null) {
      precondition(
        "mandate-act-unsupported",
        `review:endorse requires a passing review-report: ${badReport}`,
        "Record as the independent fresh-context reviewer session that produced the report, or record without --mandate.",
      );
    }
    return { mode: "explicit", mandate: Redacted.make(parsed), finding: extracted.finding, findingId: extracted.findingId, scope: extracted.scope };
  }

  if (input.flags["--authorized"] !== undefined || !input.hasReports || input.verdict === "BLOCKING") return undefined;
  const envRaw = readEnv(input.env, MANDATE_ENV);
  const envVal = envRaw !== undefined && envRaw.trim() !== "" ? envRaw : undefined;
  if (envVal === undefined) return undefined;

  const reports = input.readReports();
  const extracted = extractReviewEndorseFinding(reports, input.issue);
  if (!extracted.ok) return undefined;
  if (reportEndorsable(reports, input.actor, input.actorInfo) !== null) return undefined;

  return {
    mode: "env",
    resolveMandate: () => {
      const parsed = parseValidatedHandle(envVal);
      requireSessionActor(input.actor, "record");
      return Redacted.make(parsed);
    },
    finding: extracted.finding,
    findingId: extracted.findingId,
    scope: extracted.scope,
  };
}

export interface MandateSurfaceUnlockInput {
  readonly flags: { readonly "--mandate"?: string | undefined; readonly "--authorized"?: string | undefined };
  readonly surface: string;
  readonly actor: string;
  /** Lazily resolves the surface's ledger from the registry, only when `--mandate` is presented. */
  readonly resolveLedger: () => string;
}

/** Locally verify the presenting session and canonical `surface:unlock` scope for `(surface, ledger)`. */
export function assertMandateSurfaceUnlockTarget(actor: string, surface: string, ledger: string): void {
  requireSessionActor(actor, "unlock");
  if (surfaceUnlockScope(surface, ledger) === null) {
    precondition(
      "mandate-act-unsupported",
      "the surface and ledger do not form a surface:unlock mandate scope",
      "Name a kebab-case surface in the registry whose ledger is a valid issue key (for example ABC-123).",
    );
  }
}

/**
 * Resolve and locally validate an explicit `--mandate` handle for `eris surface unlock`, returning
 * a redacted `MandateHandle` when mandate mode applies or `undefined` otherwise.
 *
 * Precedence:
 *  - Explicit `--mandate` always enters mandate mode (validating handle shape, session actor,
 *    and surface-name syntax before reading the registry or making any request; `--authorized`
 *    beside it is context only).
 *  - Ambient `ERIS_MANDATE` is never read: `surface:unlock` requires a direct human passkey root,
 *    never a session's delegated child mandate.
 */
export function resolveMandateSurfaceUnlock(input: MandateSurfaceUnlockInput): Redacted.Redacted<MandateHandle> | undefined {
  const flag = input.flags["--mandate"];
  if (flag === undefined) return undefined;

  const parsed = parseValidatedHandle(flag);
  requireSessionActor(input.actor, "unlock");
  if (!SURFACE_NAME.test(input.surface) || BEARER_PREFIX_RE.test(input.surface)) {
    precondition(
      "mandate-act-unsupported",
      "the surface name does not form a surface:unlock mandate scope",
      "Name a kebab-case surface in the registry (eris surface unlock <surface> --mandate <handle>).",
    );
  }
  const ledger = input.resolveLedger();
  assertMandateSurfaceUnlockTarget(input.actor, input.surface, ledger);
  return Redacted.make(parsed);
}
